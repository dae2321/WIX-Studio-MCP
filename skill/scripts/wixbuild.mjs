#!/usr/bin/env node
/**
 * wixbuild.mjs — 站点骨架搭建引擎（直连 CDP）。
 *
 * 核心事实（2026-12-12 实测）：
 *   - ds.components.add()            → 只返回 id，不写入数据集（不可用）
 *   - ds.components.duplicate()      → 真实落盘，可跨容器复制
 *   - ds.components.data.update()    → 富文本 HTML 真实落盘
 *   - 富文本内联 style 生效：font-size/color/font-family/line-height/letter-spacing/
 *     margin/padding/background/border/display:flex/width/max-width
 *   - 被剥离：gap / justify-content / align-items / class / <style> 标签
 *   - 区块背景：components.style.update → style.properties['bg'] + ['alpha-bg']
 *
 * 用法：
 *   node skill/scripts/wixbuild.mjs <cmd> [args]
 *   --site=<metaSiteId> 指定目标站点
 */
import pw, { choose } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = pw;

const CDP = process.env.WIX_CDP_URL || 'http://127.0.0.1:9222';
const [, , cmd = 'help', ...argv] = process.argv;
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
  if (!page) throw new Error('找不到编辑器标签页' + (siteArg ? '（' + siteArg + '）' : ''));
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const f = page.frames().find((x) => /renderer\/render\/document/.test(x.url()));
    if (f) {
      try {
        const ready = await f.evaluate(() => !!window.documentServices && window.didLoadDocumentServices === true);
        if (ready) return { browser, page, f };
      } catch { /* loading */ }
    }
    await sleep(300);
  }
  throw new Error('编辑器未就绪（40s）');
}

const PRELUDE = `
  const ds = window.documentServices;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const REF = (id) => ({ id, type: 'DESKTOP' });
  const curPage = () => {
    const cur = ds.pages.getCurrentPageId();
    const ids = ds.pages.getPagesData().map(p => p.id);
    return ids.includes(cur) ? cur : ids[0];
  };
  const kidsOf = (ref) => (ds.components.getChildren(ref) || []);
  const typeOf = (ref) => { try { return ds.components.getType(ref); } catch (e) { return ''; } };
  const sectionsOf = (pageId) => kidsOf(REF(pageId)).filter(k => /Section/i.test(typeOf(k)));
  const boxOf = (id) => { const el = document.getElementById(id); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const htmlOf = (id) => { const el = document.getElementById(id); return el ? el.innerHTML : null; };
  const wait = async (ms) => { await ds.waitForChangesAppliedAsync(); await sleep(ms || 1200); };
`;

async function run(body) {
  const { browser, f } = await openFrame();
  try {
    return await f.evaluate(`(async () => {${PRELUDE}\n${body}\n})()`);
  } finally {
    await browser.close().catch(() => {});
  }
}

const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

// ---------------------------------------------------------------- 命令

if (cmd === 'state') {
  out(await run(`
    const pageId = curPage();
    const secs = [];
    for (const k of sectionsOf(pageId)) {
      let hidden = false, rows = null, pad = null;
      try { const l = await ds.components.responsiveLayout.get(k);
        hidden = !!(l.componentLayout && l.componentLayout.hidden);
        rows = l.containerLayout && l.containerLayout.rows ? l.containerLayout.rows.length : null;
        pad = l.containerLayout && l.containerLayout.padding;
      } catch (e) {}
      secs.push({ id: k.id, hidden, rows, pad, box: boxOf(k.id), kids: kidsOf(k).length });
    }
    return { pageId, pages: ds.pages.getPagesData().map(p => ({ id: p.id, title: p.title })), canvas: document.documentElement.clientWidth, sections: secs };`));
} else if (cmd === 'sections') {
  out(await run(`
    const pageId = curPage();
    const res = [];
    const secs = sectionsOf(pageId);
    for (let i = 0; i < secs.length; i++) {
      const s = secs[i];
      const el = document.getElementById(s.id);
      const texts = el ? [...el.querySelectorAll('h1,h2,h3,p')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 8) : [];
      res.push({ nth: i + 1, id: s.id, box: boxOf(s.id), kids: kidsOf(s).length, texts });
    }
    return res;`));
} else if (cmd === 'dump') {
  // 输出整页组件树到文件，供分析
  const tree = await run(`
    const pageId = curPage();
    const rows = [];
    const walk = async (ref, depth) => {
      let t = typeOf(ref), n = kidsOf(ref), text = null, cls = '';
      try { const d = ds.components.data.get(ref); const x = d && d.text; text = typeof x === 'string' ? x.replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 50) : null; } catch (e) {}
      try { const st = ds.components.style.get(ref); cls = st && st.skin ? st.skin.split('.').pop() : ''; } catch (e) {}
      rows.push({ depth, id: ref.id, type: t, skin: cls, text, box: boxOf(ref.id) });
      for (const k of n) await walk(k, depth + 1);
    };
    await walk(REF(pageId), 0);
    return rows;`);
  const target = path.resolve(args[0] || '.tmp/tree.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(tree, null, 2));
  console.log(`SAVED ${target} (${tree.length} nodes)`);
  out(tree.filter((r) => r.depth <= 2));
} else if (cmd === 'dup-section') {
  // 复制一个区块，返回新 id 与位置
  const [srcId, indexStr] = args;
  const res = await run(`
    const src = REF(${JSON.stringify(srcId)});
    const pageId = curPage();
    const pageRef = REF(pageId);
    const dup = ds.components.duplicate(src, pageRef);
    await wait(1500);
    // 重编号 gridArea 行，避免与原区块重叠
    const order = kidsOf(pageRef).map(k => k.id);
    for (let i = 0; i < order.length; i++) {
      try {
        const ref = REF(order[i]);
        const rl = await ds.components.responsiveLayout.get(ref);
        if (!rl.itemLayout || !rl.itemLayout.gridArea) continue;
        if (rl.itemLayout.gridArea.rowStart === i + 1) continue;
        const nx = JSON.parse(JSON.stringify(rl));
        nx.itemLayout.gridArea = { rowStart: i + 1, rowEnd: i + 2, columnStart: 1, columnEnd: 2 };
        await ds.components.responsiveLayout.update(ref, nx);
        await sleep(120);
      } catch (e) {}
    }
    await wait(1200);
    return { created: dup.id, order, box: boxOf(dup.id) };`);
  out(res);
} else if (cmd === 'del') {
  const ids = args;
  out(await run(`
    const removed = [];
    for (const id of ${JSON.stringify(ids)}) {
      try { ds.components.remove(REF(id)); removed.push(id); await sleep(500); } catch (e) { removed.push(id + ':ERR ' + e.message); }
    }
    await wait(1200);
    return { removed, pageKids: kidsOf(REF(curPage())).map(k => k.id) };`));
} else if (cmd === 'exec') {
  // 执行任意 JS 片段（从文件读）
  const file = args[0];
  if (!file) throw new Error('需要 js 文件路径');
  const body = fs.readFileSync(path.resolve(file), 'utf8');
  out(await run(body));
} else {
  console.log(`
wixbuild.mjs — 站点骨架搭建引擎

  state                      当前页概览（区块/画布/页列表）
  sections                   区块清单（序号/尺寸/子项数/文字摘要）
  dump [file]                导出完整组件树 JSON
  dup-section <sectionId>    复制区块 + 自动重排行号
  del <id...>                删除组件
  exec <jsFile>              执行 JS 片段（可用 PRELUDE 里的工具函数）

  全局参数：--site=<metaSiteId>
`);
}
