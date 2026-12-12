import { fileURLToPath } from "node:url";
// 独立实例自测：验证日志落盘、工具埋点、重试、进程容错
// 通过 stdio 起一个真实 MCP 子进程，走 MCP 协议调用，再看 .state/logs。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.join(HERE, ".state", "logs");

const child = spawn(process.execPath, [path.join(HERE, "server.js")], {
  cwd: HERE,
  env: { ...process.env, WIX_LOG_LEVEL: "debug" },
  stdio: ["pipe", "pipe", "pipe"]
});

let stderrBuf = "";
let stdoutBuf = "";
child.stderr.on("data", (d) => { stderrBuf += d.toString(); });
child.stdout.on("data", (d) => { stdoutBuf += d.toString(); });

function send(obj) { child.stdin.write(JSON.stringify(obj) + "\n"); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1) initialize
send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "selftest", version: "1.0.0" } } });
await sleep(2500);
send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
await sleep(500);

// 2) tools/list —— 验证 86 个工具都还在
send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
await sleep(2500);

// 3) 调一个不依赖浏览器的工具（wix_sites 会碰 CDP；wix_auth_status 只读文件）
send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "wix_auth_status", arguments: { probe: true } } });
await sleep(9000);

const parseLines = (buf) => buf.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const msgs = parseLines(stdoutBuf);

const init = msgs.find((m) => m.id === 1);
const list = msgs.find((m) => m.id === 2);
const call = msgs.find((m) => m.id === 3);

console.log("=== 协议响应 ===");
console.log("initialize:", init && init.result ? "OK server=" + init.result.serverInfo.name + " v" + init.result.serverInfo.version : "FAIL");
console.log("tools/list:", list && list.result ? "count=" + list.result.tools.length : "FAIL");
console.log("wix_auth_status:", call && call.result ? (call.result.isError ? "isError" : "OK") : "FAIL");
if (call && call.result) console.log("  ->", (call.result.content || []).map((c) => c.text).join("").replace(/\s+/g, " ").slice(0, 160));

console.log("\n=== stderr 日志样本 ===");
stderrBuf.split("\n").filter(Boolean).slice(0, 12).forEach((l) => console.log("  " + l.slice(0, 190)));

const day = new Date().toISOString().slice(0, 10);
const logFile = path.join(LOG_DIR, day + ".jsonl");
console.log("\n=== 落盘日志 ===");
if (fs.existsSync(logFile)) {
  const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
  console.log("文件:", logFile);
  console.log("条数:", lines.length);
  const events = {};
  for (const l of lines) { try { const j = JSON.parse(l); events[j.event] = (events[j.event] || 0) + 1; } catch { } }
  console.log("事件分布:", JSON.stringify(events));
} else {
  console.log("日志文件不存在:", logFile);
}

child.kill("SIGTERM");
await sleep(1200);
console.log("\n进程已退出:", child.exitCode !== null ? "code=" + child.exitCode : "仍在运行（将被强制结束）");
if (child.exitCode === null) child.kill("SIGKILL");
