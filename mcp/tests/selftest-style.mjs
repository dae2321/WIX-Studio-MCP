import { spawn } from 'node:child_process';
import path from 'node:path';

const cwd = path.join(process.cwd(), 'tools', 'wix-studio-mcp');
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

  const before = await call('wix_get_component_style', { componentId: 'comp-mx5w4d03__item1' });
  const orig = fontOf(before);
  console.log('orig fontSize=' + orig + ' keys=' + JSON.stringify(Object.keys(before || {})));

  if (orig) {
    const set = await call('wix_set_text_style', { componentId: 'comp-mx5w4d03__item1', fontSize: '35px' });
    console.log('set: ' + (set.__err ? 'ERR ' + set.__err.slice(0, 140) : JSON.stringify(set).slice(0, 160)));
    const after = await call('wix_get_component_style', { componentId: 'comp-mx5w4d03__item1' });
    const now = fontOf(after);
    console.log('after set fontSize=' + now + ' => ' + (now === '35px' ? 'PASS' : 'FAIL'));
    const back = await call('wix_set_text_style', { componentId: 'comp-mx5w4d03__item1', fontSize: orig });
    const fin = await call('wix_get_component_style', { componentId: 'comp-mx5w4d03__item1' });
    console.log('restore => ' + fontOf(fin) + ' (expect ' + orig + ') ' + (fontOf(fin) === orig ? 'PASS' : 'FAIL'));
  }
} catch (e) { console.log('FATAL ' + e.message); }
child.kill();
process.exit(0);
