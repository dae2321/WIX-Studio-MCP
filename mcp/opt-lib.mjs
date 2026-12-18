import { spawn } from 'node:child_process';

export function createMcp(cwd) {
  const child = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, WIX_CDP_URL: 'http://127.0.0.1:9222' },
    stdio: ['pipe', 'pipe', 'pipe'], cwd
  });
  let buf = ''; const pend = new Map(); let id = 1;
  child.stdout.on('data', d => {
    buf += d.toString(); let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      try { const m = JSON.parse(line); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } } catch (e) { }
    }
  });
  child.stderr.on('data', () => { });
  const rpc = (method, params, timeout = 150000) => new Promise((res, rej) => {
    const i = id++; const t = setTimeout(() => rej(new Error('timeout ' + method)), timeout);
    pend.set(i, m => { clearTimeout(t); res(m); });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n');
  });
  return {
    child, rpc,
    async init() {
      await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'opt', version: '1' } });
      child.stdin.write(JSON.stringify({ method: 'notifications/initialized' }) + '\n');
    },
    async call(name, args = {}) {
      const r = await rpc('tools/call', { name, arguments: args });
      const txt = r.result?.content?.[0]?.text ?? JSON.stringify(r);
      return { isError: !!r.result?.isError, text: txt, data: (() => { try { return JSON.parse(txt); } catch (e) { return null; } })() };
    },
    close() { child.kill('SIGTERM'); }
  };
}
