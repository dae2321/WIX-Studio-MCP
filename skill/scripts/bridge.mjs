// 连接本机 browser-use 桥（Edge 扩展），提供 JSON-RPC 调用。
// 可用环境变量 WIX_BRIDGE_EXE 指定 browser-mcp 可执行文件路径。
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DEFAULT_EXE = path.join(
  os.homedir(),
  '.workbuddy',
  'native-runtimes',
  'browser-use',
  'browser-use',
  'bin',
  'browser-mcp.exe'
);

export function resolveBridgeExe() {
  const candidates = [process.env.WIX_BRIDGE_EXE, DEFAULT_EXE, 'browser-mcp'];
  for (const p of candidates) {
    if (!p) continue;
    if (p === 'browser-mcp') return p;
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    '未找到 browser-mcp。请设置 WIX_BRIDGE_EXE 指向 browser-use 的 browser-mcp 可执行文件。'
  );
}

let child = null;
let buf = '';
let nextId = 1;
const pending = new Map();
let timer = null;

export async function init() {
  if (child) return;
  const exe = resolveBridgeExe();
  child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdout.on('data', d => { buf += d.toString(); });
  child.stderr.on('data', () => {});
  child.on('exit', () => { child = null; });

  timer = setInterval(() => {
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      let o;
      try { o = JSON.parse(t); } catch { continue; }
      if (o.id && pending.has(o.id)) {
        const { resolve, reject } = pending.get(o.id);
        pending.delete(o.id);
        if (o.error) reject(new Error(JSON.stringify(o.error)));
        else resolve(o.result);
      }
    }
  }, 50);

  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'wix-studio-editor', version: '1.0.0' }
  });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
}

function send(obj) {
  child.stdin.write(JSON.stringify(obj) + '\n');
}

function rpc(method, params, timeoutMs = 90000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error('调用超时: ' + method));
      }
    }, timeoutMs);
  });
}

export async function call(name, args = {}, timeoutMs) {
  const r = await rpc('tools/call', { name, arguments: args }, timeoutMs);
  const content = r?.content || [];
  const text = content.map(c => c.text).filter(Boolean).join('\n');
  return { text, raw: r };
}

export function parseResult(text) {
  try {
    const o = JSON.parse(text);
    return o.result ?? o;
  } catch {
    return text;
  }
}

export function close() {
  if (timer) clearInterval(timer);
  if (child) child.kill();
  child = null;
}
