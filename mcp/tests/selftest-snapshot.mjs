// 快照/还原核心逻辑自测：不启动 MCP，直接跑与 server.js 相同的表达式。
// 覆盖 style / layout 两类，验证「改坏 → 用快照回写」能逐字节还原。
import { chromium } from "playwright-core";

const CDP = process.env.WIX_CDP_URL || "http://127.0.0.1:9222";
const TARGET = process.env.WIX_TEST_COMPONENT || "comp-mx5vsvx4";
// 文本组件才有带 metaData.sig 的 ComponentStyle（Section 的 style 没有 sig）
const TEXT_TARGET = process.env.WIX_TEST_TEXT || "comp-mx5vsvxp";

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

console.log("\n[1] style 往返");
const styleRes = await run(`
  const ref = await __findRef(${JSON.stringify(TARGET)});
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
  const restored = JSON.stringify(ds.components.style.get(ref));
  return { brokenVal, identical: restored === snapStr, len: snapStr.length, canUndo: ds.history.canUndo() };
`);
t("改坏后值变了", styleRes.brokenVal === "0.33", "alpha-bg=" + styleRes.brokenVal);
t("还原后逐字节一致", styleRes.identical, "len=" + styleRes.len);
t("确认不可撤销", styleRes.canUndo === false, "canUndo=" + styleRes.canUndo);

console.log("\n[2] layout 往返");
const layoutRes = await run(`
  const ref = await __findRef(${JSON.stringify(TARGET)});
  const snap = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ref)));
  const snapStr = JSON.stringify(snap);
  const el = document.getElementById(ref.id);
  const h0 = Math.round(el.getBoundingClientRect().height);
  const broken = JSON.parse(snapStr);
  broken.itemLayout = broken.itemLayout || {};
  broken.itemLayout.margins = broken.itemLayout.margins || {};
  broken.itemLayout.margins.top = { type: 'spx', value: 40 };
  broken.componentLayout.height = { type: 'px', value: 200 };
  ds.responsiveLayout.update(ref, broken);
  await ds.waitForChangesAppliedAsync();
  await sleep(800);
  const h1 = Math.round(el.getBoundingClientRect().height);
  await ds.responsiveLayout.update(ref, snap);
  await ds.waitForChangesAppliedAsync();
  await sleep(1200);
  const h2 = Math.round(el.getBoundingClientRect().height);
  const restored = JSON.stringify(ds.responsiveLayout.get(ref));
  return { h0, h1, h2, identical: restored === snapStr, canUndo: ds.history.canUndo() };
`);
t("改坏后高度变化", layoutRes.h1 !== layoutRes.h0, layoutRes.h0 + " -> " + layoutRes.h1);
t("还原后高度复原", layoutRes.h2 === layoutRes.h0, layoutRes.h1 + " -> " + layoutRes.h2);
t("还原后 JSON 一致", layoutRes.identical);
t("确认不可撤销", layoutRes.canUndo === false, "canUndo=" + layoutRes.canUndo);

console.log("\n[3] 兼容旧快照格式（{layout} 单键）");
const compatRes = await run(`
  const ref = await __findRef(${JSON.stringify(TARGET)});
  const cur = ds.responsiveLayout.get(ref);
  // 模拟旧格式：items[id] = { found, type, layout }
  const oldItems = { ${JSON.stringify(TARGET)}: { found: true, layout: cur } };
  const vals = {};
  // 复刻 server.js 的兼容分支
  for (const id of Object.keys(oldItems)) {
    const it = oldItems[id];
    const v = it.values || {};
    if (it.layout !== undefined && v.layout === undefined) v.layout = it.layout;
    vals[id] = v;
  }
  return { hasLayout: !!vals[${JSON.stringify(TARGET)}].layout };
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
  const ref = await __findRef(${JSON.stringify(TEXT_TARGET)});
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
  const ref = await __findRef(${JSON.stringify(TEXT_TARGET)});
  const cur = ds.components.style.get(ref);
  ${NORMALIZE_SRC}
  // 模拟磁盘往返：重排 metaData 的键
  const reordered = JSON.parse(JSON.stringify(cur));
  reordered.metaData = {
    isPreset: reordered.metaData.isPreset,
    schemaVersion: reordered.metaData.schemaVersion,
    isHidden: reordered.metaData.isHidden,
    sig: reordered.metaData.sig,
    pageId: reordered.metaData.pageId
  };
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
  const ref = await __findRef(${JSON.stringify(TEXT_TARGET)});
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
    fontSize: after.style.properties.fontSize
  };
`);
t("字号已复原", roundTrip.fontSize === "33px", "fontSize=" + roundTrip.fontSize);
console.log("       sig: " + roundTrip.sigBefore + " -> " + roundTrip.sigAfter);
t("原逻辑误报 match:false", roundTrip.rawMatch === false);
t("normalize 后 match:true", roundTrip.normMatch === true);

console.log("\n结果: " + pass + " passed, " + fail + " failed");
await browser.close().catch(() => {});
process.exit(fail ? 1 : 0);
