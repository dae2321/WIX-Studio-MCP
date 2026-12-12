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

try {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'canvas', version: '1' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  const cv = await call('wix_set_canvas', { canvasWidth: 1485 });
  console.log('canvas: ' + JSON.stringify(cv));
  const a = await call('wix_sections_audit');
  if (a.__err) console.log('audit ERR ' + a.__err.slice(0, 150));
  else {
    console.log('canvas=' + a.canvasWidth + ' sections=' + a.sectionCount + ' overlaps=' + a.overlapCount);
    for (const s of a.sections) {
      console.log('  #' + s.nthOfType + ' ' + s.id + ' h=' + (s.box ? s.box.h : null) + ' hidden=' + s.hidden + ' padTop=' + (s.content ? s.content.padTop : '-') + ' padBot=' + (s.content ? s.content.padBot : '-'));
    }
  }
} catch (e) { console.log('FATAL ' + e.message); }
child.kill();
process.exit(0);
