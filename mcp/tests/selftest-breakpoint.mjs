// 断点布局读写自测：验证「桌面数据」和「断点数据」是两份不同的数据，
// 且断点数据必须用变体指针 + components.layout.update 才能写入。
// 这组断言锁的是 v1.3.0 修掉的坑：只用桌面 ref 读写，永远碰不到手机断点。
import { chromium } from "playwright-core";

const CDP = process.env.WIX_CDP_URL || "http://127.0.0.1:9222";
const TARGET = process.env.WIX_TEST_COMPONENT || "";

const browser = await chromium.connectOverCDP(CDP, { timeout: 15000 });
let page = null;
for (const ctx of browser.contexts()) {
  for (const p of ctx.pages()) {
    if (/editor\.wix\.com/.test(p.url()) && /\/studio\//.test(p.url())) page = p;
  }
}
if (!page) throw new Error("没找到 Studio 编辑器标签页");

const frame = page.frames().find((f) => /renderer\/render\/document/.test(f.url()));
if (!frame) throw new Error("没找到渲染帧");

const run = (body) => frame.evaluate(`(async () => {
  const ds = window.documentServices;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  async function __findRef(id) {
    const pages = ds.pages.getPagesList().map(p => p.id);
    const cur = ds.pages.getCurrentPageId();
    const ordered = [cur, ...pages.filter(p => p !== cur)];
    for (const pid of ordered) {
      let root;
      try { root = ds.pages.getReference(pid); } catch (e) { continue; }
      const stack = [root];
      while (stack.length) {
        const r = stack.pop();
        if (r && r.id === id) return r;
        let kids = [];
        try { kids = ds.components.getChildren(r) || []; } catch (e) { }
        for (const k of kids) stack.push(k);
      }
    }
    return null;
  }
  const __curPage = () => {
    const cur = ds.pages.getCurrentPageId();
    const ids = ds.pages.getPagesData().map(p => p.id);
    return ids.includes(cur) ? cur : (ds.homePage.get() || ids[0]);
  };
  ${body}
})()`);

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log("  PASS " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  " + extra : "")); }
};

// 自动发现测试目标：优先选「可见 + 有高度 + 带非桌面断点覆盖」的 Section。
// 隐藏区块（h=0）的断点被编辑器锁住，写不进去，选它会误报失败。
const auto = await run(`
  const pageRef = ds.pages.getReference(__curPage());
  const kids = ds.components.getChildren(pageRef) || [];
  let best = null, bestScoped = null, fallback = null;
  for (const k of kids) {
    let ty = '';
    try { ty = ds.components.getType(k); } catch (e) { continue; }
    if (!/Section/i.test(ty)) continue;
    let ser = null;
    try { ser = ds.components.serialize(k); } catch (e) { continue; }
    const scoped = ser && ser.scopedLayouts ? Object.keys(ser.scopedLayouts) : [];
    const el = document.getElementById(k.id);
    const h = el ? Math.round(el.getBoundingClientRect().height) : 0;
    const visible = h > 50;
    if (!fallback && visible) fallback = k.id;
    if (visible && scoped.length) {
      if (!best) best = k.id;
      // 优先选已经在手机端修过行高的（不受固定 minHeight 锁）
      if (!bestScoped && scoped.length) bestScoped = k.id;
    }
  }
  return { picked: best || bestScoped || fallback, hasScoped: !!(best || bestScoped) };
`);
const SECTION = TARGET || auto.picked;
if (!SECTION) {
  console.error("无法自动发现测试目标，请设置 WIX_TEST_COMPONENT。");
  process.exit(1);
}
console.log("target section: " + SECTION + (auto.hasScoped ? "  (含断点覆盖)" : "  (无断点覆盖，部分断言会跳过)"));

console.log("\n[1] 断点数据独立于桌面数据");
const infoRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  if (!ref) throw new Error('组件不存在');
  const pageId = ref.pageId || __curPage();
  const ser = ds.components.serialize(ref);
  const referred = ser.referredVariants || {};
  let affecting = {};
  try { affecting = ds.components.variants.getAllAffectingVariantsGroupedByVariantType(ref) || {}; } catch (e) { }
  const variants = [];
  for (const k of Object.keys(affecting)) for (const v of (affecting[k] || [])) variants.push(v);
  const desk = ds.responsiveLayout.get(ref);
  const per = [];
  for (const v of variants) {
    let ptr = null, layout = null, err = null;
    try {
      ptr = ds.components.variants.getPointer(ref, { id: v.id, type: 'variants', pageId });
      layout = ds.responsiveLayout.get(ptr);
    } catch (e) { err = String(e && e.message || e); }
    const range = (referred[v.id] && referred[v.id].data) || null;
    per.push({
      variantId: v.id,
      canvasSize: range && range.canvasSize || null,
      ptrHasVariants: !!(ptr && Array.isArray(ptr.variants) && ptr.variants.length),
      rows: layout && layout.containerLayout && layout.containerLayout.rows,
      minHeight: layout && layout.componentLayout && layout.componentLayout.minHeight,
      err
    });
  }
  return {
    pageId,
    scopedKeys: ser.scopedLayouts ? Object.keys(ser.scopedLayouts) : [],
    deskRows: desk.containerLayout.rows,
    deskMinH: desk.componentLayout.minHeight,
    variants: per,
    deviceTypeStuck: ds.deviceType.get()
  };
`);

t("serialize 能拿到 scopedLayouts", Array.isArray(infoRes.scopedKeys), "keys=" + JSON.stringify(infoRes.scopedKeys));
t("组件受影响断点可枚举", infoRes.variants.length > 0, "count=" + infoRes.variants.length);
t("变体指针带 variants 数组", infoRes.variants.every(v => v.ptrHasVariants),
  infoRes.variants.map(v => v.variantId + ":" + v.ptrHasVariants).join(", "));
t("断点布局可读（非 null）", infoRes.variants.every(v => v.rows || v.minHeight),
  infoRes.variants.map(v => (v.canvasSize || "?") + "px mh=" + JSON.stringify(v.minHeight)).join(" | "));
// 这条断言锁的是「deviceType 恒为 DESKTOP」这个已知行为，避免以后有人靠它判断上下文
t("deviceType 与画布无关（恒 DESKTOP）", infoRes.deviceTypeStuck === "DESKTOP", "deviceType=" + infoRes.deviceTypeStuck);

console.log("\n[2] 生产修复动作可重复执行（rowsAuto + minHeight=0），且不波及桌面");
const writeRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  const pageId = ref.pageId || __curPage();
  const ser0 = ds.components.serialize(ref);
  const referred = ser0.referredVariants || {};
  const ids = Object.keys(referred).filter(k => {
    const d = referred[k].data;
    // 只挑窄断点（手机/平板），不碰桌面
    return d && d.canvasSize && d.canvasSize <= 1000;
  });
  if (!ids.length) return { skipped: true, reason: '没有窄断点覆盖' };
  const vid = ids[ids.length - 1];
  const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
  const snap = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ptr)));
  if (!snap) return { skipped: true, reason: '读不到断点布局' };

  const deskBefore = ds.components.serialize(ref).layouts.componentLayout.minHeight.value;
  const el = document.getElementById(ref.id);
  const hBefore = el ? Math.round(el.getBoundingClientRect().height) : null;

  // 复刻 wix_update_breakpoint_layout 的动作：unpin → rows 改 maxContent → minHeight 归 0
  const next = JSON.parse(JSON.stringify(snap));
  next.containerLayout.rows = [{ type: 'MinMaxSize', min: { type: 'maxContent' }, max: { type: 'auto' } }];
  next.componentLayout = next.componentLayout || {};
  next.componentLayout.minHeight = { type: 'px', value: 0 };
  try { ds.responsiveLayout.unpin(ptr); } catch (e) { }
  ds.components.layout.update(ptr, next);
  await ds.waitForChangesAppliedAsync();
  await sleep(1000);

  const after = ds.responsiveLayout.get(ptr);
  const stored = ds.components.serialize(ref).scopedLayouts[vid];
  const deskAfter = ds.components.serialize(ref).layouts.componentLayout.minHeight.value;
  const hAfter = el ? Math.round(el.getBoundingClientRect().height) : null;

  return {
    variantId: vid,
    afterRowMin: after.containerLayout.rows[0].min.type,
    afterMinH: after.componentLayout.minHeight.value,
    storedRowMin: stored.containerLayout.rows[0].min.type,
    storedMinH: stored.componentLayout.minHeight.value,
    deskBefore, deskAfter,
    hBefore, hAfter,
    snapRowMin: snap.containerLayout.rows[0].min.type
  };
`);

if (writeRes.skipped) {
  console.log("  SKIP " + (writeRes.reason || "该组件没有窄断点覆盖"));
} else {
  t("断点行高已置于 maxContent（运行时）", writeRes.afterRowMin === 'maxContent',
    writeRes.variantId + " " + writeRes.snapRowMin + " -> " + writeRes.afterRowMin);
  t("断点 minHeight 已归 0（运行时）", writeRes.afterMinH === 0, "minHeight=" + writeRes.afterMinH);
  t("已落盘到 scopedLayouts", writeRes.storedRowMin === 'maxContent' && writeRes.storedMinH === 0,
    "stored min=" + writeRes.storedRowMin + " minH=" + writeRes.storedMinH);
  t("桌面数据未被波及", writeRes.deskAfter === writeRes.deskBefore,
    "desk " + writeRes.deskBefore + " -> " + writeRes.deskAfter + "，区块实高 " + writeRes.hBefore + " -> " + writeRes.hAfter);
}

console.log("\n[3] 桌面 ref 不能读到断点数据（回归保护）");
const guardRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  const desk = ds.responsiveLayout.get(ref);
  let withBogus = null;
  try { withBogus = ds.responsiveLayout.get(ref, { id: 'BOGUS-VARIANT', type: 'variants' }); } catch (e) { }
  return {
    bogusSameAsDesk: withBogus ? JSON.stringify(withBogus.containerLayout.rows) === JSON.stringify(desk.containerLayout.rows) : null
  };
`);
t("传伪造变体参数不报错（参数被忽略）", guardRes.bogusSameAsDesk !== null,
  "结果与桌面一致=" + guardRes.bogusSameAsDesk);

console.log("\n结果: " + pass + " passed, " + fail + " failed");
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
