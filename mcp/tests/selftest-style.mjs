import { spawn } from 'node:child_process';
import path from 'node:path';

import {fileURLToPath} from 'node:url';
import {identity} from '../lib/guard.mjs';
const cwd = fileURLToPath(new URL('../',import.meta.url));
const site = identity(process.env.WIX_EDITOR_URL)?.siteId;
if(!site||process.env.WIX_TEST_SITE_ID!==site)throw Error('仅在专用测试站运行，请设置 WIX_EDITOR_URL 和匹配的 WIX_TEST_SITE_ID');
const child = spawn('node', [path.join(cwd, 'server.js')], {
  cwd, env: { ...process.env, WIX_CDP_URL: 'http://127.0.0.1:9222' }, stdio: ['pipe', 'pipe', 'pipe']
});
let buf = '';
const pending = new Map();
child.stdout.on('data', d => {
  buf += d.toString(); let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    try { const m = JSON.parse(line); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch (e) {}
  }
});
child.stderr.on('data', d => console.error('[err] ' + d.toString().slice(0, 200)));
const send = o => child.stdin.write(JSON.stringify(o) + '\n');
let seq = 1;
const rpc = (method, params) => {
  const id = seq++;
  return new Promise((res, rej) => { pending.set(id, res); send({ jsonrpc: '2.0', id, method, params }); setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout')); } }, 180000); });
};
const call = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const t = r.result?.content?.[0]?.text || '';
  if (r.result?.isError) return { __err: t };
  try { return JSON.parse(t); } catch (e) { return { __raw: t.slice(0, 300) }; }
};
const fontOf = (r) => {
  const a = r && r.style && r.style.style && r.style.style.properties;
  if (a && a.fontSize) return a.fontSize;
  const b = r && r.style && r.style.properties;
  if (b && b.fontSize) return b.fontSize;
  return null;
};

try {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fix', version: '1' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });

  const cv = await call('wix_set_canvas', { canvasWidth: 1485 });
  console.log('canvas: ' + JSON.stringify(cv).slice(0, 220));

  // 目标组件自动发现：第一个页面的第一个区块里，找一个有 fontSize 的文本组件
  const pages = await call('wix_list_pages', {});
  const pid = Array.isArray(pages) && pages[0] ? pages[0].id : null;
  if (!pid) throw new Error('没有可用页面');
  const secs = await call('wix_list_sections', { pageId: pid });
  const secList = Array.isArray(secs) ? secs : (secs && Array.isArray(secs.sections) ? secs.sections : []);
  let targetId = process.env.WIX_TEST_TEXT || null;
  if (!targetId) {
    for (const s of secList) {
      const st = await call('wix_page_structure', { pageId: pid, rootId: s.id, textOnly: true, maxDepth: 4 });
      const flat = [];
      const walk = (n) => { if (!n) return; if (Array.isArray(n)) return n.forEach(walk); flat.push(n); if (n.children) walk(n.children); };
      walk(st);
      for (const n of flat) {
        if (!n || !n.id || !/comp-/.test(n.id)) continue;
        const stl = await call('wix_get_component_style', { componentId: n.id });
        if (fontOf(stl)) { targetId = n.id; break; }
      }
      if (targetId) break;
    }
  }
  if (!targetId) throw new Error('没找到带 fontSize 的文本组件，可用 WIX_TEST_TEXT 指定');
  console.log('target: ' + targetId);

  const before = await call('wix_get_component_style', { componentId: targetId });
  const orig = fontOf(before);
  console.log('orig fontSize=' + orig + ' keys=' + JSON.stringify(Object.keys(before || {})));

  if (orig) {
    const probe = orig === '35px' ? '30px' : '35px';
    const set = await call('wix_set_text_style', { componentId: targetId, fontSize: probe });
    console.log('set: ' + (set.__err ? 'ERR ' + set.__err.slice(0, 140) : JSON.stringify(set).slice(0, 160)));
    const after = await call('wix_get_component_style', { componentId: targetId });
    const now = fontOf(after);
    console.log('after set fontSize=' + now + ' => ' + (now === probe ? 'PASS' : 'FAIL'));
    await call('wix_set_text_style', { componentId: targetId, fontSize: orig });
    const fin = await call('wix_get_component_style', { componentId: targetId });
    console.log('restore => ' + fontOf(fin) + ' (expect ' + orig + ') ' + (fontOf(fin) === orig ? 'PASS' : 'FAIL'));
  }
} catch (e) { console.log('FATAL ' + e.message); }
child.kill();
process.exit(0);
