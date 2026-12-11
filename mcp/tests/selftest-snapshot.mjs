// 快照/还原核心逻辑自测：不启动 MCP，直接跑与 server.js 相同的表达式。
// 覆盖 style / layout 两类，验证「改坏 → 用快照回写」能逐字节还原。
import { chromium } from "playwright-core";

const CDP = process.env.WIX_CDP_URL || "http://127.0.0.1:9222";
// 目标组件可通过环境变量指定；不指定时自动发现：
//   layout 用第一个 Section，style 用第一个 WRichText（只有文本组件带 metaData.sig）
const TARGET = process.env.WIX_TEST_COMPONENT || "";
const TEXT_TARGET = process.env.WIX_TEST_TEXT || "";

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
  ${body}
})()`);

let pass = 0, fail = 0;
const t = (name, cond, extra) => {
  if (cond) { pass++; console.log("  PASS " + name + (extra ? "  " + extra : "")); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  " + extra : "")); }
};

// 未显式指定目标时自动发现，避免把某个站点的组件 id 写死在仓库里。
// 选可见且高度 > 0 的区块，否则布局往返测不出高度变化。
const auto = await run(`
  const pageRef = ds.pages.getReference(ds.pages.getCurrentPageId());
  const kids = ds.components.getChildren(pageRef) || [];
  let sectionId = null, textId = null;
  const pickText = (r) => {
    let cs = [];
    try { cs = ds.components.getChildren(r) || []; } catch (e) { return; }
    for (const k of cs) {
      if (textId) return;
      let ty = '';
      try { ty = ds.components.getType(k); } catch (e) { }
      if (/RichText|Text/i.test(ty)) {
        try {
          const st = ds.components.style.get(k);
          if (st && st.metaData && typeof st.metaData.sig === 'string') { textId = k.id; return; }
        } catch (e) { }
      }
      pickText(k);
    }
  };
  for (const k of kids) {
    let ty = '';
    try { ty = ds.components.getType(k); } catch (e) { }
    if (!/Section/i.test(ty)) continue;
    if (!sectionId) {
      let hidden = false;
      try {
        const rl = ds.components.responsiveLayout.get(k);
        hidden = !!(rl.componentLayout && rl.componentLayout.hidden);
      } catch (e) { }
      const el = document.getElementById(k.id);
      const h = el ? Math.round(el.getBoundingClientRect().height) : 0;
      if (!hidden && h > 50) sectionId = k.id;
    }
  }
  // 文本组件从选中的区块里找，找不到就全页找
  if (sectionId) {
    const sec = kids.find(x => x.id === sectionId);
    if (sec) pickText(sec);
  }
  if (!textId) { for (const k of kids) { if (!textId) pickText(k); } }
  return { sectionId, textId };
`);
const SECTION = TARGET || auto.sectionId;
const TEXT = TEXT_TARGET || auto.textId;
if (!SECTION || !TEXT) {
  console.error("无法自动发现测试目标（Section=" + SECTION + ", Text=" + TEXT + "）。请设置 WIX_TEST_COMPONENT / WIX_TEST_TEXT。");
  process.exit(1);
}
console.log("targets: section=" + SECTION + "  text=" + TEXT);

console.log("\n[1] style 往返");
const styleRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  if (!ref) throw new Error('组件不存在');
  const snap = JSON.parse(JSON.stringify(ds.components.style.get(ref)));
  const snapStr = JSON.stringify(snap);
  const broken = JSON.parse(snapStr);
  broken.style = broken.style || {};
  broken.style.properties = { ...(broken.style.properties || {}), 'alpha-bg': '0.33' };
  ds.components.style.update(ref, broken);
  await ds.waitForChangesAppliedAsync();
  await sleep(600);
  const brokenVal = ds.components.style.get(ref).style.properties['alpha-bg'];
  await ds.components.style.update(ref, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(700);
  const after = ds.components.style.get(ref);
  // metaData.sig 每次写入都会重算，不能直接比原始 JSON
  const norm = (v) => { const c = JSON.parse(JSON.stringify(v)); if (c.metaData) delete c.metaData.sig; return JSON.stringify(c); };
  return { brokenVal, identical: norm(after) === norm(snap), sigChanged: after.metaData && snap.metaData && after.metaData.sig !== snap.metaData.sig, len: snapStr.length, canUndo: ds.history.canUndo() };
`);
t("改坏后值变了", styleRes.brokenVal === "0.33", "alpha-bg=" + styleRes.brokenVal);
t("还原后内容一致", styleRes.identical, "len=" + styleRes.len + (styleRes.sigChanged ? "  (sig 已重算，符合预期)" : ""));
t("确认不可撤销", styleRes.canUndo === false, "canUndo=" + styleRes.canUndo);

console.log("\n[2] layout 往返");
const layoutRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  const snap = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ref)));
  const snapStr = JSON.stringify(snap);
  const el = document.getElementById(ref.id);
  const h0 = Math.round(el.getBoundingClientRect().height);
  const m0 = JSON.stringify(snap.itemLayout && snap.itemLayout.margins && snap.itemLayout.margins.top);
  const broken = JSON.parse(snapStr);
  broken.itemLayout = broken.itemLayout || {};
  broken.itemLayout.margins = broken.itemLayout.margins || {};
  // 只改 marginTop：auto 高度的区块写死 height 不一定改变渲染高度，
  // 而 margin 一定会影响布局，用它验证往返更可靠
  broken.itemLayout.margins.top = { type: 'spx', value: 40 };
  ds.responsiveLayout.update(ref, broken);
  await ds.waitForChangesAppliedAsync();
  await sleep(800);
  const m1 = JSON.stringify(ds.responsiveLayout.get(ref).itemLayout.margins.top);
  const h1 = Math.round(el.getBoundingClientRect().height);
  await ds.responsiveLayout.update(ref, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(1200);
  const m2 = JSON.stringify(ds.responsiveLayout.get(ref).itemLayout.margins.top);
  const h2 = Math.round(el.getBoundingClientRect().height);
  const restored = JSON.stringify(ds.responsiveLayout.get(ref));
  return { h0, h1, h2, m0, m1, m2, identical: restored === snapStr, canUndo: ds.history.canUndo() };
`);
t("改坏后 marginTop 变了", layoutRes.m1 !== layoutRes.m0, layoutRes.m0 + " -> " + layoutRes.m1);
t("还原后 marginTop 复原", layoutRes.m2 === layoutRes.m0, layoutRes.m1 + " -> " + layoutRes.m2);
t("还原后高度复原", layoutRes.h2 === layoutRes.h0, layoutRes.h0 + " -> " + layoutRes.h1 + " -> " + layoutRes.h2);
t("还原后 JSON 一致", layoutRes.identical);
t("确认不可撤销", layoutRes.canUndo === false, "canUndo=" + layoutRes.canUndo);

console.log("\n[3] 兼容旧快照格式（{layout} 单键）");
const compatRes = await run(`
  const ref = await __findRef(${JSON.stringify(SECTION)});
  const cur = ds.responsiveLayout.get(ref);
  // 模拟旧格式：items[id] = { found, type, layout }
  const oldItems = { ${JSON.stringify(SECTION)}: { found: true, layout: cur } };
  const vals = {};
  // 复刻 server.js 的兼容分支
  for (const id of Object.keys(oldItems)) {
    const it = oldItems[id];
    const v = it.values || {};
    if (it.layout !== undefined && v.layout === undefined) v.layout = it.layout;
    vals[id] = v;
  }
  return { hasLayout: !!vals[${JSON.stringify(SECTION)}].layout };
`);
t("旧格式 {layout} 能被识别", compatRes.hasLayout);

// metaData.sig 每次写入都会被 Wix 重算；快照经磁盘读写后键顺序也会变。
// 两者都不能参与一致性比较，否则还原成功也会误报 match:false（v1.2.1 修过这两个 bug）
const NORMALIZE_SRC = `
  const normalize = (v) => {
    const sortDeep = (x) => {
      if (x === null || typeof x !== 'object') return x;
      if (Array.isArray(x)) return x.map(sortDeep);
      const o = {};
      for (const k of Object.keys(x).sort()) o[k] = sortDeep(x[k]);
      return o;
    };
    if (v === null || v === undefined) return JSON.stringify(v);
    const c = sortDeep(JSON.parse(JSON.stringify(v)));
    const drop = (o) => {
      if (!o || typeof o !== 'object') return;
      if (o.metaData && typeof o.metaData === 'object') delete o.metaData.sig;
      for (const k of Object.keys(o)) drop(o[k]);
    };
    drop(c);
    return JSON.stringify(c);
  };
`;

console.log("\n[4] match 判定要忽略 metaData.sig");
const sigRes = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  const cur = ds.components.style.get(ref);
  if (!cur.metaData) throw new Error('该组件样式没有 metaData，换一个文本组件');
  ${NORMALIZE_SRC}
  const onlySigDiff = JSON.parse(JSON.stringify(cur));
  onlySigDiff.metaData.sig = 'fake-000';
  const realDiff = JSON.parse(JSON.stringify(cur));
  realDiff.style.properties.fontSize = '20px';
  return {
    rawEqual: JSON.stringify(cur) === JSON.stringify(onlySigDiff),
    normEqual: normalize(cur) === normalize(onlySigDiff),
    detectsReal: normalize(cur) !== normalize(realDiff),
    curSig: cur.metaData && cur.metaData.sig
  };
`);
t("原逻辑会误报（sig 不同）", sigRes.rawEqual === false, "sig=" + sigRes.curSig);
t("normalize 后视为一致", sigRes.normEqual === true);
t("真改动仍能检出", sigRes.detectsReal === true);

// 快照写盘再读回，对象键顺序会变（isPreset,schemaVersion -> schemaVersion,isPreset），
// JSON.stringify 结果不相等，但内容其实一样
console.log("\n[4.1] match 判定要忽略键顺序");
const keyOrderRes = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  const cur = ds.components.style.get(ref);
  ${NORMALIZE_SRC}
  // 模拟磁盘往返：把 metaData 的键顺序完全反转
  const reordered = JSON.parse(JSON.stringify(cur));
  const meta = {};
  for (const k of Object.keys(cur.metaData).reverse()) meta[k] = cur.metaData[k];
  reordered.metaData = meta;
  const realDiff = JSON.parse(JSON.stringify(cur));
  realDiff.style.properties.fontSize = '20px';
  return {
    orderChanged: JSON.stringify(Object.keys(cur.metaData)) !== JSON.stringify(Object.keys(reordered.metaData)),
    rawEqual: JSON.stringify(cur) === JSON.stringify(reordered),
    normEqual: normalize(cur) === normalize(reordered),
    detectsReal: normalize(cur) !== normalize(realDiff)
  };
`);
t("键顺序确实变了", keyOrderRes.orderChanged === true);
t("原逻辑误报（键顺序不同）", keyOrderRes.rawEqual === false);
t("normalize 后视为一致", keyOrderRes.normEqual === true);
t("真改动仍能检出", keyOrderRes.detectsReal === true);

// 模拟"还原后 sig 变了"的完整场景
console.log("\n[5] 还原后 sig 变化不应误报");
const roundTrip = await run(`
  const ref = await __findRef(${JSON.stringify(TEXT)});
  const snap = JSON.parse(JSON.stringify(ds.components.style.get(ref)));
  if (!snap.metaData) throw new Error('该组件样式没有 metaData');
  ${NORMALIZE_SRC}
  const broken = JSON.parse(JSON.stringify(snap));
  broken.style.properties.fontSize = '20px';
  await ds.components.style.update(ref, broken);
  await ds.waitForChangesAppliedAsync();
  await sleep(500);
  await ds.components.style.update(ref, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(600);
  const after = ds.components.style.get(ref);
  return {
    rawMatch: JSON.stringify(after) === JSON.stringify(snap),
    normMatch: normalize(after) === normalize(snap),
    sigBefore: snap.metaData.sig,
    sigAfter: after.metaData.sig,
    fontSizeBefore: snap.style.properties.fontSize,
    fontSize: after.style.properties.fontSize
  };
`);
t("字号已复原", roundTrip.fontSize === roundTrip.fontSizeBefore,
  roundTrip.fontSizeBefore + " -> 20px -> " + roundTrip.fontSize);
console.log("       sig: " + roundTrip.sigBefore + " -> " + roundTrip.sigAfter);
t("原逻辑误报 match:false", roundTrip.rawMatch === false);
t("normalize 后 match:true", roundTrip.normMatch === true);

console.log("\n结果: " + pass + " passed, " + fail + " failed");
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
