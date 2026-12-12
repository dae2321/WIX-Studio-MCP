#!/usr/bin/env node
/**
 * wixcdp.mjs — 直连 CDP 的 Wix Studio 编辑器命令行（不经 Trae MCP 进程，便于脚本化与排障）。
 * 用法：node skill/scripts/wixcdp.mjs <cmd> [args...]
 * 依赖：playwright-core、mcp/lib/guard.mjs（由 pw.mjs 统一解析）
 */
import pw, { choose } from './pw.mjs';
const { chromium } = pw;
import fs from 'node:fs';
import path from 'node:path';

const CDP = process.env.WIX_CDP_URL || 'http://127.0.0.1:9222';
const META = process.env.WIX_METASITE || '';
const [, , cmd = 'status', ...argv] = process.argv;
// 支持 --site=<metaSiteId> 指定多开编辑器中的目标站点
const args = argv.filter((a) => !a.startsWith('--site='));
const siteArg = (argv.find((a) => a.startsWith('--site=')) || '').split('=')[1];
const META_SITE = siteArg || META;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function frame() {
  const browser = await chromium.connectOverCDP(CDP, { timeout: 20000 });
  const cands = [];
  for (const ctx of browser.contexts()) {
    for (const p of ctx.pages()) {
      if (/editor\.wix\.com/.test(p.url()) && /\/studio\//.test(p.url())) cands.push(p);
    }
  }
  const page = choose(cands, META_SITE || process.env.WIX_METASITE, META_SITE ? undefined : process.env.WIX_EDITOR_URL);
  if (!page) {
    throw new Error(
      '没有找到 Studio 编辑器标签页' +
        (META_SITE ? `（metaSiteId=${META_SITE}）` : '') +
        '；当前候选：' + cands.map((p) => p.url().slice(0, 90)).join(' | ')
    );
  }
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const f = page.frames().find((x) => /renderer\/render\/document/.test(x.url()));
    if (f) {
      try {
        const ready = await f.evaluate(() => !!window.documentServices && window.didLoadDocumentServices === true);
        if (ready) return { browser, page, f };
      } catch { /* 帧还在加载 */ }
    }
    await sleep(300);
  }
  throw new Error('编辑器未就绪（40s）');
}

function wrap(body) {
  return `(async () => {
    const ds = window.documentServices;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const comp = (id) => ({ id, type: 'DESKTOP' });
    const curPage = () => {
      const cur = ds.pages.getCurrentPageId();
      const ids = ds.pages.getPagesData().map(p => p.id);
      return ids.includes(cur) ? cur : ids[0];
    };
    async function findRef(id) {
      const pages = ds.pages.getPagesData().map(p => p.id);
      const stack = [ds.pages.getReference(curPage())];
      while (stack.length) {
        const r = stack.pop();
        if (r && r.id === id) return r;
        let kids = [];
        try { kids = ds.components.getChildren(r) || []; } catch (e) {}
        for (const k of kids) stack.push(k);
      }
      return comp(id);
    }
    ${body}
  })()`;
}

async function run(body) {
  const { browser, f } = await frame();
  try {
    return await f.evaluate(wrap(body));
  } finally {
    await browser.close().catch(() => {});
  }
}

const out = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));

if (cmd === 'status') {
  out(await run(`
    return {
      url: location.href,
      pageId: curPage(),
      pages: ds.pages.getPagesData().map(p => ({ id: p.id, title: p.title })),
      canvas: { w: document.documentElement.clientWidth },
      device: ds.deviceType ? ds.deviceType.get() : null
    };`));
} else if (cmd === 'pages') {
  out(await run(`return ds.pages.getPagesData().map(p => ({ id: p.id, title: p.title, type: p.type }));`));
} else if (cmd === 'structure') {
  out(await run(`
    const walk = async (ref, depth) => {
      let type = ''; let kids = [];
      try { type = ds.components.getType(ref); } catch (e) {}
      try { kids = ds.components.getChildren(ref) || []; } catch (e) {}
      let text = null;
      try {
        const d = ds.components.data.get(ref);
        const t = d && (d.text || (d.text && d.text.text));
        if (typeof t === 'string' && t.trim()) text = t.trim().slice(0, 60);
      } catch (e) {}
      const node = { id: ref.id, type, text, children: [] };
      if (depth <= 0) return node;
      for (const k of kids) node.children.push(await walk(k, depth - 1));
      return node;
    };
    return await walk(ds.pages.getReference(curPage()), Number('${args[0] || 2}'));`));
} else if (cmd === 'audit') {
  out(await run(`
    const pageRef = ds.pages.getReference(curPage());
    const kids = ds.components.getChildren(pageRef) || [];
    const sections = kids.filter(k => /Section/i.test((() => { try { return ds.components.getType(k); } catch (e) { return ''; } })()));
    const sx = window.scrollX || 0, sy = window.scrollY || 0;
    const B = (el) => { const b = el.getBoundingClientRect(); return { x: Math.round(b.x + sx), y: Math.round(b.y + sy), w: Math.round(b.width), h: Math.round(b.height) }; };
    const res = [];
    for (let i = 0; i < sections.length; i++) {
      const k = sections[i]; const el = document.getElementById(k.id);
      let hidden = false;
      try { const rl = await ds.components.responsiveLayout.get(k); hidden = !!(rl.componentLayout && rl.componentLayout.hidden); } catch (e) {}
      const texts = el ? [...el.querySelectorAll('h1,h2,h3,p')].map(e => e.textContent.trim()).filter(Boolean).slice(0, 6) : [];
      res.push({ nth: i + 1, id: k.id, hidden, box: el ? B(el) : null, texts });
    }
    return { canvas: document.documentElement.clientWidth, sections: res };`));
} else if (cmd === 'shot') {
  // page.screenshot() 在 Studio 编辑器里常因动画/字体超时，改用 CDP 直接抓图
  const { browser, page } = await frame();
  const target = path.resolve(args[0] || '.tmp/shot.png');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(target, Buffer.from(data, 'base64'));
  await browser.close().catch(() => {});
  console.log('SAVED ' + target);
} else if (cmd === 'texts') {
  // 列出页面所有文本组件 id 与内容，便于批量替换
  out(await run(`
    const pageRef = ds.pages.getReference(curPage());
    const res = [];
    const stack = [pageRef];
    while (stack.length) {
      const ref = stack.pop();
      let kids = [];
      try { kids = ds.components.getChildren(ref) || []; } catch (e) {}
      for (const k of kids) stack.push(k);
      let d = null;
      try { d = ds.components.data.get(ref); } catch (e) { continue; }
      const t = d && d.text;
      const s = typeof t === 'string' ? t : (t && t.text);
      if (typeof s === 'string' && s.trim()) {
        let type = ''; try { type = ds.components.getType(ref); } catch (e) {}
        res.push({ id: ref.id, type, text: s.trim().slice(0, 80) });
      }
    }
    return res;`));
} else if (cmd === 'eval') {
  out(await run(fs.readFileSync(args[0], 'utf8')));
} else {
  console.log('可用命令: status | pages | structure [depth] | audit | shot [file] | texts | eval <jsFile>');
}
