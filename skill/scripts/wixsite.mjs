#!/usr/bin/env node
/**
 * wixsite.mjs — Beyond the Classroom 站点骨架生成器。
 *
 * 依据 beyond-the-classroom.html 的结构生成 Wix Studio 页面骨架：
 *   Home / Feature / Opinion / Video / About Us
 *
 * 已验证的编辑器约束（2026-12-12）：
 *   1. ds.components.add() 不落盘 → 只能 duplicate + 改内容
 *   2. 区块 = responsive.components.Section，容器网格用 containerLayout.rows/columns
 *   3. 区块高度自适应内容，行用 min:{type:'auto'} / max:{type:'auto'}
 *   4. 富文本内联 style 生效；gap / justify-content / class / <style> 会被剥离
 *      → 多列布局必须用容器网格的 columns + 子项 gridArea，不能靠富文本
 *   5. 区块背景：components.style.update → properties.bg + alpha-bg（全量对象回写）
 *
 * 用法：
 *   node skill/scripts/wixsite.mjs state
 *   node skill/scripts/wixsite.mjs home        # 生成/重建首页
 *   node skill/scripts/wixsite.mjs pages       # 建其余四页
 *   node skill/scripts/wixsite.mjs all
 * 参数：--site=<metaSiteId>
 */
import pw, { choose } from './pw.mjs';
import fs from 'node:fs';
import path from 'node:path';
const { chromium } = pw;

const CDP = process.env.WIX_CDP_URL || 'http://127.0.0.1:9222';
const [, , cmd = 'state', ...argv] = process.argv;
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
      try {
        if (await f.evaluate(() => !!window.documentServices && window.didLoadDocumentServices === true)) return { browser, page, f };
      } catch { /* loading */ }
    }
    await sleep(300);
  }
  throw new Error('编辑器未就绪');
}

// ---------------------------------------------------------------- 注入到编辑器页面内的运行库
const RUNTIME = `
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
  const boxOf = (id) => { const el = document.getElementById(id); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
  const wait = async (ms) => { await ds.waitForChangesAppliedAsync(); await sleep(ms || 900); };
  const sectionsOf = (pageId) => kidsOf(REF(pageId)).filter(k => /Section/i.test(typeOf(k)));
  // 找一个可复制的富文本模板（页脚版权行永远存在）
  const TEXT_TPL = 'comp-kd5pdf7t';

  // 设置区块背景。
  // 关键：只改 components.style 的 bg/alpha-bg 不够——渲染层还有一个白色层
  // （bgLayers_xxx 里的 div，颜色来自 components.design.background.color），
  // 必须两处同时改，否则永远是白底。
  async function setSectionBg(secRef, color) {
    const s = ds.components.style.get(secRef);
    const n = JSON.parse(JSON.stringify(s));
    delete n.id;
    n.style.properties = { ...n.style.properties, bg: color, 'alpha-bg': '1' };
    n.style.propertiesSource = { ...n.style.propertiesSource, bg: 'value', 'alpha-bg': 'value' };
    ds.components.style.update(secRef, n);

    const d = ds.components.design.get(secRef);
    if (d && d.background) {
      const dn = JSON.parse(JSON.stringify(d));
      dn.background.color = color;
      dn.background.colorOpacity = 1;
      dn.background.colorOverlay = '';
      dn.background.colorOverlayOpacity = 0;
      ds.components.design.update(secRef, dn);
    }
    await wait(1200);
    const el = document.getElementById(secRef.id);
    return el ? getComputedStyle(el).backgroundColor : null;
  }

  // 配置区块网格
  async function setSectionGrid(secRef, { rows = 1, cols = 1, pad = {}, gapPx = 0 }) {
    const l = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(secRef)));
    l.containerLayout.rows = Array.from({ length: rows }, () => ({ type: 'MinMaxSize', min: { type: 'auto' }, max: { type: 'auto' } }));
    const weights = Array.isArray(cols) ? cols : Array.from({ length: cols }, () => 1);
    l.containerLayout.columns = weights.map((w) => ({ type: 'MinMaxSize', min: { type: 'fr', value: w }, max: { type: 'fr', value: w } }));
    const p = (v) => ({ type: 'spx', value: v || 0 });
    l.containerLayout.padding = { top: p(pad.top), bottom: p(pad.bottom), left: p(pad.left), right: p(pad.right) };
    if (gapPx) {
      l.containerLayout.rowGap = { type: 'spx', value: gapPx };
      l.containerLayout.columnGap = { type: 'spx', value: gapPx };
    }
    l.componentLayout.minHeight = { type: 'px', value: 0 };
    l.componentLayout.height = { type: 'auto' };
    await ds.components.responsiveLayout.update(secRef, l);
    await wait(900);
    return true;
  }

  // 新建区块：复制一个现有区块 → 清空子项 → 配置网格
  async function newSection(srcSectionId, grid) {
    const pageRef = REF(curPage());
    const dup = ds.components.duplicate(REF(srcSectionId), pageRef);
    await wait(1200);
    for (const k of kidsOf(dup)) { try { ds.components.remove(k); } catch (e) {} await sleep(250); }
    await wait(700);
    await setSectionGrid(dup, grid || {});
    // 重排行号
    const order = kidsOf(pageRef).map(k => k.id);
    for (let i = 0; i < order.length; i++) {
      try {
        const rl = await ds.components.responsiveLayout.get(REF(order[i]));
        if (!rl.itemLayout || !rl.itemLayout.gridArea) continue;
        if (rl.itemLayout.gridArea.rowStart === i + 1) continue;
        const nx = JSON.parse(JSON.stringify(rl));
        nx.itemLayout.gridArea = { rowStart: i + 1, rowEnd: i + 2, columnStart: 1, columnEnd: 2 };
        await ds.components.responsiveLayout.update(REF(order[i]), nx);
        await sleep(120);
      } catch (e) {}
    }
    await wait(800);
    return dup.id;
  }

  // 往容器里加富文本，返回 id
  async function addText(parentRef, html, area) {
    const d = ds.components.duplicate(REF(TEXT_TPL), parentRef);
    const ref = REF(d.id);
    // 新组件刚创建时 responsiveLayout 可能还读不到，轮询等它就绪
    let rl = null;
    for (let i = 0; i < 20; i++) {
      await sleep(300);
      try { rl = await ds.components.responsiveLayout.get(ref); } catch (e) { rl = null; }
      if (rl && rl.itemLayout) break;
    }
    if (!rl || !rl.itemLayout) throw new Error('新文本组件布局未就绪: ' + d.id);
    const nx = JSON.parse(JSON.stringify(rl));
    if (area) nx.itemLayout.gridArea = area;
    nx.itemLayout.alignSelf = 'start';
    nx.itemLayout.justifySelf = 'stretch';
    nx.itemLayout.margins = { top: { type: 'spx', value: 0 }, bottom: { type: 'spx', value: 0 }, left: { type: 'spx', value: 0 }, right: { type: 'spx', value: 0 } };
    // 模板自带的 width:62.5% 会让子项只有列宽的 62.5%，必须改成 100%
    nx.componentLayout.width = { type: 'percentage', value: 100 };
    nx.componentLayout.maxWidth = { type: 'px', value: 99999 };
    await ds.components.responsiveLayout.update(ref, nx);
    await sleep(320);
    // 模板自带 textAlign:center，不改会整页居中；同时去掉 14px 默认字号干扰
    const st = ds.components.style.get(ref);
    if (st && st.style) {
      const sn = JSON.parse(JSON.stringify(st));
      delete sn.id;
      sn.style.properties = { ...sn.style.properties, textAlign: 'left' };
      sn.style.propertiesSource = { ...sn.style.propertiesSource, textAlign: 'value' };
      ds.components.style.update(ref, sn);
      await sleep(200);
    }
    const data = ds.components.data.get(ref);
    ds.components.data.update(ref, { ...data, text: html });
    await sleep(420);
    return d.id;
  }

  async function setMargins(id, m) {
    const ref = REF(id);
    const rl = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(ref)));
    const p = (v) => ({ type: 'spx', value: v || 0 });
    rl.itemLayout.margins = { top: p(m.top), bottom: p(m.bottom), left: p(m.left), right: p(m.right) };
    await ds.components.responsiveLayout.update(ref, rl);
    await sleep(300);
  }

  // 移动端（含平板）断点布局写入。
  // 必须用 ds.breakpoints.get(页面ref) 拿断点 → ds.variants.getPointerWithVariants
  // → ds.responsiveLayout.unpin(ptr) → ds.responsiveLayout.update(ptr, data)。
  // 用 ds.components.variants.getPointer 或 components.layout.update 都会静默失败。
  async function writeBreakpoint(compRef, opts) {
    const pageRef = REF(curPage());
    const bp = ds.breakpoints.get(pageRef);
    const results = [];
    for (let i = 0; i < bp.pointers.length; i++) {
      const vdef = bp.pointers[i];
      const max = bp.values[i] && bp.values[i].max;
      if (!Number.isFinite(max) || max >= 2147483647) continue; // 跳过桌面
      if (opts.onlyMobile && max > 800) continue;                // 只要手机
      const ptr = ds.variants.getPointerWithVariants(compRef, vdef);
      try { ds.responsiveLayout.unpin(ptr); } catch (e) {}
      const base = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(compRef)));
      delete base.id;
      const p = (x) => ({ type: 'spx', value: x });
      if (opts.pad) base.containerLayout.padding = { top: p(opts.pad.top), bottom: p(opts.pad.bottom), left: p(opts.pad.left), right: p(opts.pad.right) };
      if (opts.rowsAuto) base.containerLayout.rows = base.containerLayout.rows.map(() => ({ type: 'MinMaxSize', min: { type: 'auto' }, max: { type: 'auto' } }));
      if (opts.cols) base.containerLayout.columns = opts.cols.map((w) => ({ type: 'MinMaxSize', min: { type: 'fr', value: w }, max: { type: 'fr', value: w } }));
      if (opts.minHeightPx !== undefined) { base.componentLayout.minHeight = { type: 'px', value: opts.minHeightPx }; }
      ds.responsiveLayout.update(ptr, base);
      await sleep(500);
      const back = ds.responsiveLayout.get(ptr);
      results.push({ variant: vdef.id, padLeft: back && back.containerLayout && back.containerLayout.padding ? back.containerLayout.padding.left.value : null });
    }
    await wait(1500);
    return results;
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

// ---------------------------------------------------------------- 站点内容定义
import { PAGES } from './site-content.mjs';

// ---------------------------------------------------------------- 命令实现
if (cmd === 'state') {
  out(await run(`
    const pageId = curPage();
    const res = [];
    const secs = sectionsOf(pageId);
    for (let i = 0; i < secs.length; i++) {
      const el = document.getElementById(secs[i].id);
      const texts = el ? [...el.querySelectorAll('h1,h2,h3,p')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 6) : [];
      res.push({ nth: i + 1, id: secs[i].id, box: boxOf(secs[i].id), kids: kidsOf(secs[i]).length, texts });
    }
    return { pageId, canvas: document.documentElement.clientWidth, sections: res };`));
} else if (cmd === 'build') {
  const pageKey = args[0];
  const spec = PAGES[pageKey];
  if (!spec) throw new Error('未知页面：' + pageKey + '，可选：' + Object.keys(PAGES).join(', '));
  const result = await run(`
    const pageId = curPage();
    const pageRef = REF(pageId);
    const log = [];
    const spec = ${JSON.stringify(spec)};

    // 1) 保存/清理：把现有区块全部隐藏（不删除，便于回退）
    const existing = sectionsOf(pageId);
    const srcId = existing[0] ? existing[0].id : null;
    log.push({ step: 'existing', ids: existing.map(s => s.id) });

    // 2) 把原区块当模板（保留一个），其余隐藏
    for (let i = 1; i < existing.length; i++) {
      try {
        const rl = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(existing[i])));
        if (!rl.componentLayout) rl.componentLayout = {};
        rl.componentLayout.hidden = true;
        await ds.components.responsiveLayout.update(existing[i], rl);
      } catch (e) {}
    }

    // 3) 逐个区块搭建
    let firstSection = true;
    for (const sec of spec.sections) {
      let secId;
      if (firstSection && srcId) {
        // 复用第一个区块作为模板
        secId = srcId;
        for (const k of kidsOf(REF(secId))) { try { ds.components.remove(k); } catch (e) {} await sleep(250); }
        await wait(700);
        await setSectionGrid(REF(secId), sec.grid);
        const order = kidsOf(pageRef).map(k => k.id);
        for (let i = 0; i < order.length; i++) {
          try {
            const rl = await ds.components.responsiveLayout.get(REF(order[i]));
            if (!rl.itemLayout || !rl.itemLayout.gridArea) continue;
            if (rl.itemLayout.gridArea.rowStart === i + 1) continue;
            const nx = JSON.parse(JSON.stringify(rl));
            nx.itemLayout.gridArea = { rowStart: i + 1, rowEnd: i + 2, columnStart: 1, columnEnd: 2 };
            await ds.components.responsiveLayout.update(REF(order[i]), nx);
            await sleep(120);
          } catch (e) {}
        }
        await wait(600);
      } else {
        secId = await newSection(srcId, sec.grid);
      }
      firstSection = false;
      const secRef = REF(secId);

      // 背景
      if (sec.bg) await setSectionBg(secRef, sec.bg);

      // 子项
      const created = [];
      for (const item of sec.items) {
        const html = item.html;
        const area = {
          rowStart: item.row,
          rowEnd: item.row + (item.rowSpan || 1),
          columnStart: item.col,
          columnEnd: item.col + (item.colSpan || 1)
        };
        const id = await addText(secRef, html, area);
        if (item.marginTop) await setMargins(id, { top: item.marginTop });
        created.push({ id, row: item.row, col: item.col });
      }
      log.push({ step: 'section', id: secId, name: sec.name, kids: created, box: boxOf(secId) });
    }
    await wait(1500);
    return { page: ${JSON.stringify(pageKey)}, canvas: document.documentElement.clientWidth, log, sections: sectionsOf(pageId).map(s => ({ id: s.id, box: boxOf(s.id) })) };`);
  out(result);
} else if (cmd === 'pages') {
  // 建其余四页（复制首页骨架后改写内容）
  const names = args.length ? args : ['Feature', 'Opinion', 'Video', 'About Us'];
  const res = await run(`
    const out = [];
    for (const title of ${JSON.stringify(names)}) {
      try {
        const r = ds.pages.duplicate(curPage(), title);
        out.push({ title, created: r });
        await sleep(1500);
      } catch (e) { out.push({ title, err: String(e.message) }); }
    }
    await wait(1500);
    return { out, pages: ds.pages.getPagesData().map(p => ({ id: p.id, title: p.title })) };`);
  out(res);
} else if (cmd === 'list') {
  out(await run(`
    return {
      pages: ds.pages.getPagesData().map(p => ({ id: p.id, title: p.title })),
      current: curPage(),
      canvas: document.documentElement.clientWidth
    };`));
} else if (cmd === 'goto') {
  out(await run(`ds.pages.navigateTo(${JSON.stringify(args[0])}); await sleep(3000); return { now: curPage() };`));
} else if (cmd === 'save') {
  out(await run(`ds.save(); await sleep(3000); return { saved: true, page: curPage() };`));
} else if (cmd === 'shot') {
  const { browser, page } = await openFrame();
  const target = path.resolve(args[0] || '.tmp/shot.png');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  await browser.close().catch(() => {});
  console.log('SAVED ' + target);
} else {
  console.log(`
wixsite.mjs — Beyond the Classroom 骨架生成器

  state                 当前页区块概览
  list                  页面列表
  goto <pageId>         切换页面
  build <pageKey>       按 site-content.mjs 的定义重建页面
  pages [名称...]       复制生成其它页面
  save                  保存草稿
  shot [file]           截图

  参数：--site=<metaSiteId>
`);
}
