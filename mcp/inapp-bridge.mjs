#!/usr/bin/env node
// 内置浏览器桥的常驻进程入口。
//
//   node inapp-bridge.mjs               起桥（默认 127.0.0.1:9399），前台常驻
//   node inapp-bridge.mjs --status      只读查看桥状态（有没有页面客户端在线）
//   node inapp-bridge.mjs --print-client  打印要注入编辑器页面的客户端脚本
//   node inapp-bridge.mjs --port 9400   换端口（MCP 侧用 WIX_INAPP_PORT 对齐）
//
// 通常用后台方式启动：
//   PowerShell: Start-Process -WindowStyle Hidden node -ArgumentList 'inapp-bridge.mjs'
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startInappBridge, inappHealth, inappPort, inappClientSource, BRIDGE_INFO_FILE} from './lib/inapp-bridge.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };

const port = Number(opt('--port')) || inappPort();

if (flag('--print-client')) {
  process.stdout.write(inappClientSource(port));
  process.exit(0);
}

if (flag('--status')) {
  const h = await inappHealth(1200, port);
  if (!h) { console.log(JSON.stringify({running: false, port})); process.exit(1); }
  console.log(JSON.stringify({running: true, ...h}, null, 2));
  process.exit(0);
}

const existing = await inappHealth(800, port);
if (existing) {
  console.log(JSON.stringify({already: true, port, ...existing}));
  process.exit(0);
}

try {
  const b = await startInappBridge({port, quiet: false});
  const logFile = path.join(path.dirname(BRIDGE_INFO_FILE), 'inapp-bridge.log');
  try {
    fs.mkdirSync(path.dirname(logFile), {recursive: true});
  } catch { /* ignore */ }
  console.log('wix in-app bridge ready; pid=' + process.pid + ' port=' + port);
  // 常驻：不退出
  setInterval(() => {}, 1 << 30);
  const shutdown = async () => { try { await b.close(); } catch {} process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
} catch (e) {
  if (String(e && e.code) === 'EADDRINUSE') {
    console.log(JSON.stringify({error: 'port in use', port}));
    process.exit(2);
  }
  throw e;
}