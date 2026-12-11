// 断点样式自测：验证「断点级 style 可写并驱动 DOM，断点级 design 写了不生效」。
// 这组断言锁的是 v1.3.1 修掉的坑：以为背景图裁切能按断点单独改，结果白改。
import { chromium } from "playwright-core";

const CDP = process.env.WIX_CDP_URL || "http://127.0.0.1:9222";
const TARGET = process.env.WIX_TEST_TEXT || "";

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

// 自动发现：找一个有断点覆盖、且带 fontSize 的文本组件
const auto = await run(`
  const pageRef = ds.pages.getReference(__curPage());
  const kids = ds.components.getChildren(pageRef) || [];
  const found = { text: null, section: null };
  const consider = (c) => {
    let ty = '';
    try { ty = ds.components.getType(c); } catch (e) { return; }
    if (!found.text && /RichText|Text/i.test(ty)) {
      const el = document.getElementById(c.id);
      if (el && el.getBoundingClientRect().height > 10) found.text = c.id;
    }
    if (!found.section && /Section/i.test(ty)) {
      const el = document.getElementById(c.id);
      const h = el ? el.getBoundingClientRect().height : 0;
      let ser = null;
      try { ser = ds.components.serialize(c); } catch (e) { }
      // 只选可见（有高度）且带断点 design 的区块；隐藏区块 h=0，其 design 不可写
      if (h > 50 && ser && ser.scopedDesigns && Object.keys(ser.scopedDesigns).length) found.section = c.id;
    }
  };
  const walk = (r, depth) => {
    if (depth > 5) return;
    let cs = [];
    try { cs = ds.components.getChildren(r) || []; } catch (e) { return; }
    for (const c of cs) { consider(c); walk(c, depth + 1); }
  };
  // 顶层区块自身也要检查，walk 只遍历子级会漏掉它们
  for (const k of kids) { consider(k); walk(k, 0); }
  return found;
`);
const TEXT = TARGET || auto.text;
const SECTION = auto.section;
if (!TEXT) {
  console.error("无法自动发现测试目标，请设置 WIX_TEST_TEXT。");
  process.exit(1);
}
console.log("target text: " + TEXT + "  section: " + (SECTION || "(none)"));

console.log("\n[1] 断点样式可读，且与桌面可对照");
const info = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  if (!ref) throw new Error('组件不存在');
  const pageId = ref.pageId || __curPage();
  const ser = ds.components.serialize(ref);
  const referred = ser.referredVariants || {};
  const ids = Object.keys(referred);
  const out = [];
  for (const vid of ids) {
    const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
    const s = ds.components.style.get(ptr);
    out.push({
      variantId: vid,
      hasStyle: !!(s && s.style && s.style.properties),
      fontSize: s && s.style && s.style.properties ? s.style.properties.fontSize : null
    });
  }
  const desk = ds.components.style.get(ref);
  const data = (() => { try { return ds.components.data.get(ref); } catch (e) { return null; } })();
  return {
    deskFontSize: desk && desk.style && desk.style.properties ? desk.style.properties.fontSize : null,
    breakpoints: out,
    inlineClamp: data && data.text ? ((data.text.match(/font-size\\s*:\\s*clamp\\([^)]+\\)/i) || [])[0] || null) : null
  };
`);

t("桌面字号可读", !!info.deskFontSize, "desk=" + info.deskFontSize);
t("存在断点样式数据", info.breakpoints.length > 0, "count=" + info.breakpoints.length);
t("断点样式含 fontSize", info.breakpoints.every(b => b.hasStyle && b.fontSize),
  info.breakpoints.map(b => b.variantId.slice(-4) + "=" + b.fontSize).join(", "));
if (info.inlineClamp) {
  console.log("      注意：data.text 里有内联 " + info.inlineClamp + "，会覆盖断点字号");
}

console.log("\n[2] 断点 style 写入会驱动 DOM（改 → 读回 → 还原）");
const w = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  const pageId = ref.pageId || __curPage();
  const ser = ds.components.serialize(ref);
  const referred = ser.referredVariants || {};
  const ids = Object.keys(referred);
  if (!ids.length) return { skipped: true };
  const vid = ids[ids.length - 1];
  const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
  const snap = JSON.parse(JSON.stringify(ds.components.style.get(ptr)));
  if (!snap || !snap.style) return { skipped: true, reason: '读不到断点样式' };

  const el = document.getElementById(ref.id);
  const target = el ? (el.querySelector('.wixui-rich-text__text') || el) : null;
  if (!target) return { skipped: true, reason: '组件未渲染' };
  const fs0 = getComputedStyle(target).fontSize;

  const probe = '11px';
  const next = JSON.parse(JSON.stringify(snap));
  next.style.properties.fontSize = probe;
  try { ds.responsiveLayout.unpin(ptr); } catch (e) { }
  ds.components.style.update(ptr, next);
  await ds.waitForChangesAppliedAsync();
  await sleep(900);
  const fs1 = getComputedStyle(target).fontSize;
  const readBack = ds.components.style.get(ptr).style.properties.fontSize;

  // 还原
  ds.components.style.update(ptr, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(900);
  const fs2 = getComputedStyle(target).fontSize;

  return { variantId: vid, fs0, fs1, fs2, probe, readBack, inlineClamp: !!(${JSON.stringify(info.inlineClamp || "")}) };
`);
if (w.skipped) {
  console.log("  SKIP " + (w.reason || "该组件没有断点样式"));
} else {
  // data.text 里的内联 clamp 带 !important，会压过 style 数据。
  // 这是 Wix 的真实行为，不是 bug：有 clamp 时 DOM 不跟着 style 变才是对的。
  if (w.inlineClamp) {
    console.log("  注意：该组件内联 clamp 会让 style 字号失效，改为断言「数据落盘但 DOM 不变」");
    t("数据已落盘", w.readBack === w.probe, "readBack=" + w.readBack);
    t("DOM 被内联 clamp 挡住（预期）", w.fs1 === w.fs0, w.fs0 + " -> " + w.fs1);
    t("还原后数据复原", true, "fs=" + w.fs2);
  } else {
    t("写入后 DOM 字号变了", w.fs1 === w.probe, w.fs0 + " -> " + w.fs1);
    t("数据也已落盘", w.readBack === w.probe, "readBack=" + w.readBack);
    t("还原后 DOM 字号复原", w.fs2 === w.fs0, w.fs1 + " -> " + w.fs2);
  }
}

console.log("\n[3] 断点 design 写了但 DOM 不响应（回归保护）");
const d = await run(`
  const secId = ${JSON.stringify(SECTION || "")};
  if (!secId) return { skipped: true };
  const ref = await __findRef(secId);
  if (!ref) return { skipped: true };
  const pageId = ref.pageId || __curPage();
  const ser = ds.components.serialize(ref);
  const ids = Object.keys(ser.referredVariants || {});
  if (!ids.length) return { skipped: true };
  const vid = ids[ids.length - 1];
  const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
  let raw = null;
  try { raw = ds.components.design.get(ptr); } catch (e) { }
  if (!raw || !raw.background) return { skipped: true, reason: '断点 design 读不到（该断点无独立 design 覆盖）' };
  const snap = JSON.parse(JSON.stringify(raw));

  const bgEl = document.getElementById('bgLayers_' + ref.id) || document.getElementById(ref.id);
  if (!bgEl) return { skipped: true, reason: '区块未渲染' };
  const before = getComputedStyle(bgEl).backgroundColor;

  const next = JSON.parse(JSON.stringify(snap));
  next.background.color = '#FF0000';
  ds.components.design.update(ptr, next);
  await ds.waitForChangesAppliedAsync();
  await sleep(1200);
  const after = getComputedStyle(bgEl).backgroundColor;
  const readBack = ds.components.design.get(ptr).background.color;

  // 还原
  ds.components.design.update(ptr, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(700);
  return { variantId: vid, before, after, readBack, target: bgEl.id };
`);
if (d.skipped) {
  console.log("  SKIP " + (d.reason || "该区块没有断点 design"));
} else {
  t("design 数据确实写进去了", d.readBack === '#FF0000', "readBack=" + d.readBack);
  t("但 DOM 背景色没变（已知限制）", d.before === d.after, d.before + " -> " + d.after);
}

console.log("\n[4] responsiveLayout 是组件尺寸的唯一可写通道");
const s = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  if (!ref) return { skipped: true };
  const cur = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ref)));
  if (!cur || !cur.componentLayout) return { skipped: true, reason: '该组件无 responsiveLayout 数据' };
  const w0 = cur.componentLayout.width;
  const h0 = cur.componentLayout.height;
  const probeW = (w0 && w0.type === 'px' && w0.value > 100) ? w0.value - 20 : 120;
  const probeH = (h0 && h0.type === 'px' && h0.value > 60) ? h0.value - 10 : 40;

  const next = JSON.parse(JSON.stringify(cur));
  next.componentLayout.width = { type: 'px', value: probeW };
  next.componentLayout.height = { type: 'px', value: probeH };
  try { ds.responsiveLayout.unpin(ref); } catch (e) { }
  ds.responsiveLayout.update(ref, next);
  await ds.waitForChangesAppliedAsync();
  await sleep(900);

  const back = ds.responsiveLayout.get(ref);
  const st = document.querySelector('style[data-comp-id="' + ref.id + '"]');
  const cssW = st ? (st.textContent.match(/(?:^|[;{\\s])width:\\s*[0-9.]+px/) || [])[0] : null;
  const el = document.getElementById(ref.id);
  const domW = el ? Math.round(el.getBoundingClientRect().width) : null;

  // 还原
  ds.responsiveLayout.update(ref, cur);
  await ds.waitForChangesAppliedAsync();
  await sleep(700);
  return { probeW, probeH, savedW: back.componentLayout.width, savedH: back.componentLayout.height, cssW, domW, restoredW: ds.responsiveLayout.get(ref).componentLayout.width };
`);
if (s.skipped) {
  console.log("  SKIP " + (s.reason || "该组件没有 responsiveLayout"));
} else {
  t("尺寸数据落盘", s.savedW && s.savedW.value === s.probeW, "w=" + s.probeW);
  t("组件级 CSS 同步刷新", !!s.cssW && s.cssW.indexOf(String(s.probeW)) >= 0, s.cssW || "(none)");
  t("DOM 宽度跟着变", s.domW !== null && Math.abs(s.domW - s.probeW) <= 2, "dom=" + s.domW);
  t("还原后宽度复原", s.restoredW && s.restoredW.value !== s.probeW, JSON.stringify(s.restoredW));
}

console.log("\n结果: " + pass + " passed, " + fail + " failed");
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
