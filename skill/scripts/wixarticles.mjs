#!/usr/bin/env node
/**
 * wixarticles.mjs — 把首页复制出来的 4 个页面改写成文章页。
 * 先把目标页多余区块隐藏，只留第一个区块，再用模板重排成大标题 + 正文结构。
 */
import pw, { choose } from './pw.mjs';
import path from 'node:path';
const { chromium } = pw;

const CDP = process.env.WIX_CDP_URL || 'http://127.0.0.1:9222';
const [, , cmd = 'run', ...argv] = process.argv;
const args = argv.filter((a) => !a.startsWith('--'));
const siteArg = (argv.find((a) => a.startsWith('--site=')) || '').split('=')[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openFrame() {
  const browser = await chromium.connectOverCDP(CDP, { timeout: 20000 });
  const cands = [];
  for (const ctx of browser.contexts()) {
    for (const p of ctx.pages()) {
      if (/editor\.wix\.com/.test(p.url()) && /\/studio\//.test(p.url()) && !/html\/editor/.test(p.url())) cands.push(p);
    }
  }
  const page = choose(cands, siteArg || process.env.WIX_METASITE, siteArg ? undefined : process.env.WIX_EDITOR_URL);
  if (!page) throw new Error('找不到编辑器标签页');
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const f = page.frames().find((x) => /renderer\/render\/document/.test(x.url()));
    if (f) {
      try { if (await f.evaluate(() => !!window.documentServices && window.didLoadDocumentServices === true)) return { browser, page, f }; } catch {}
    }
    await sleep(300);
  }
  throw new Error('编辑器未就绪');
}

const RUNTIME = `
  const ds = window.documentServices;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const REF = (id) => ({ id, type: 'DESKTOP' });
  const curPage = () => { const c = ds.pages.getCurrentPageId(); const ids = ds.pages.getPagesData().map(p => p.id); return ids.includes(c) ? c : ids[0]; };
  const kidsOf = (r) => (ds.components.getChildren(r) || []);
  const typeOf = (r) => { try { return ds.components.getType(r); } catch (e) { return ''; } };
  const boxOf = (id) => { const el = document.getElementById(id); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const wait = async (ms) => { await ds.waitForChangesAppliedAsync(); await sleep(ms || 900); };
  const sectionsOf = (pid) => kidsOf(REF(pid)).filter(k => /Section/i.test(typeOf(k)));
  const TEXT_TPL = 'comp-kd5pdf7t';

  async function setSectionBg(secRef, color) {
    const s = ds.components.style.get(secRef);
    const n = JSON.parse(JSON.stringify(s)); delete n.id;
    n.style.properties = { ...n.style.properties, bg: color, 'alpha-bg': '1' };
    n.style.propertiesSource = { ...n.style.propertiesSource, bg: 'value', 'alpha-bg': 'value' };
    ds.components.style.update(secRef, n);
    const d = ds.components.design.get(secRef);
    if (d && d.background) { const dn = JSON.parse(JSON.stringify(d)); dn.background.color = color; dn.background.colorOpacity = 1; dn.background.colorOverlay = ''; dn.background.colorOverlayOpacity = 0; ds.components.design.update(secRef, dn); }
    await wait(900);
  }
  async function setSectionGrid(secRef, { rows = 1, cols = 1, pad = {}, gapPx = 0 }) {
    const l = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(secRef)));
    l.containerLayout.rows = Array.from({ length: rows }, () => ({ type: 'MinMaxSize', min: { type: 'auto' }, max: { type: 'auto' } }));
    const w = Array.isArray(cols) ? cols : Array.from({ length: cols }, () => 1);
    l.containerLayout.columns = w.map(v => ({ type: 'MinMaxSize', min: { type: 'fr', value: v }, max: { type: 'fr', value: v } }));
    const p = (v) => ({ type: 'spx', value: v || 0 });
    l.containerLayout.padding = { top: p(pad.top), bottom: p(pad.bottom), left: p(pad.left), right: p(pad.right) };
    if (gapPx) { l.containerLayout.rowGap = { type: 'spx', value: gapPx }; l.containerLayout.columnGap = { type: 'spx', value: gapPx }; }
    l.componentLayout.minHeight = { type: 'px', value: 0 };
    l.componentLayout.height = { type: 'auto' };
    await ds.components.responsiveLayout.update(secRef, l);
    await wait(900);
  }
  async function addText(parentRef, html, area) {
    const d = ds.components.duplicate(REF(TEXT_TPL), parentRef);
    const ref = REF(d.id);
    let rl = null;
    for (let i = 0; i < 20; i++) { await sleep(300); try { rl = await ds.components.responsiveLayout.get(ref); } catch (e) {} if (rl && rl.itemLayout) break; }
    if (!rl) throw new Error('布局未就绪 ' + d.id);
    const nx = JSON.parse(JSON.stringify(rl));
    if (area) nx.itemLayout.gridArea = area;
    nx.itemLayout.alignSelf = 'start';
    nx.itemLayout.justifySelf = 'stretch';
    nx.itemLayout.margins = { top: { type: 'spx', value: 0 }, bottom: { type: 'spx', value: 0 }, left: { type: 'spx', value: 0 }, right: { type: 'spx', value: 0 } };
    nx.componentLayout.width = { type: 'percentage', value: 100 };
    nx.componentLayout.maxWidth = { type: 'px', value: 99999 };
    await ds.components.responsiveLayout.update(ref, nx);
    await sleep(320);
    // 模板自带 textAlign:center → 强制左对齐
    const st = ds.components.style.get(ref);
    if (st && st.style) {
      const sn = JSON.parse(JSON.stringify(st));
      delete sn.id;
      sn.style.properties = { ...sn.style.properties, textAlign: 'left' };
      sn.style.propertiesSource = { ...sn.style.propertiesSource, textAlign: 'value' };
      ds.components.style.update(ref, sn);
      await sleep(180);
    }
    const data = ds.components.data.get(ref);
    ds.components.data.update(ref, { ...data, text: html });
    await sleep(420);
    return d.id;
  }
`;

async function run(body) {
  const { browser, f } = await openFrame();
  try {
    return await f.evaluate(`(async () => {\n${RUNTIME}\n${body}\n})()`);
  } finally {
    await browser.close().catch(() => {});
  }
}

const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
import { ARTICLES } from './site-content.mjs';

if (cmd === 'run') {
  const key = args[0];
  const pageId = args[1];
  const spec = ARTICLES[key];
  if (!spec) throw new Error('未知文章：' + key + '，可选 ' + Object.keys(ARTICLES).join(', '));
  const res = await run(`
    const pageId = ${JSON.stringify(pageId)};
    ds.pages.navigateTo(pageId);
    await sleep(4500);
    await wait(1500);
    const pageRef = REF(pageId);
    const log = [];
    const secs = sectionsOf(pageId);
    log.push({ step: 'sections-before', ids: secs.map(s => s.id) });

    // 第一个区块做文章容器，其余隐藏
    if (!secs.length) throw new Error('页面没有区块');
    const mainSec = secs[0];
    for (let i = 1; i < secs.length; i++) {
      try {
        const rl = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(secs[i])));
        if (!rl.componentLayout) rl.componentLayout = {};
        rl.componentLayout.hidden = true;
        await ds.components.responsiveLayout.update(secs[i], rl);
        await sleep(200);
      } catch (e) {}
    }
    // 清空主区块子项
    for (const k of kidsOf(mainSec)) { try { ds.components.remove(k); } catch (e) {} await sleep(220); }
    await wait(800);

    const spec = ${JSON.stringify(spec)};
    await setSectionGrid(mainSec, spec.grid);
    if (spec.bg) await setSectionBg(mainSec, spec.bg);

    const created = [];
    for (let i = 0; i < spec.items.length; i++) {
      const it = spec.items[i];
      const area = { rowStart: i + 1, rowEnd: i + 2, columnStart: 1, columnEnd: 2 };
      const id = await addText(mainSec, it, area);
      created.push(id);
    }
    await wait(1200);
    return { key: ${JSON.stringify(key)}, pageId, section: mainSec.id, created, secBox: boxOf(mainSec.id) };`);
  out(res);
} else if (cmd === 'goto') {
  out(await run(`ds.pages.navigateTo(${JSON.stringify(args[0])}); await sleep(4000); return { cur: curPage() };`));
} else {
  console.log('用法: node wixarticles.mjs run <key> <pageId>  |  goto <pageId>');
}
