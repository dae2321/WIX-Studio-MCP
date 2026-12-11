// 聚焦测试：不 probe 的 wix_auth_status（只读本地文件，应立即返回），验证埋点是否生效
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = "d:/User/Desktop/工作/261201红下ZS&ANGEL GUARDIAN官网wix+0/tools/wix-studio-mcp";
const LOG_DIR = path.join(HERE, ".state", "logs");
const day = new Date().toISOString().slice(0, 10);
const logFile = path.join(LOG_DIR, day + ".jsonl");
const before = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).length : 0;

const child = spawn("node", [path.join(HERE, "server.js")], {
  cwd: HERE, env: { ...process.env, WIX_LOG_LEVEL: "debug" }, stdio: ["pipe", "pipe", "pipe"]
});
let out = "", err = "";
child.stdout.on("data", (d) => { out += d.toString(); });
child.stderr.on("data", (d) => { err += d.toString(); });
const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
await sleep(2000);
send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
await sleep(300);

// 纯本地读文件，不联网
send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "wix_auth_status", arguments: {} } });
await sleep(4000);

const msgs = out.split("\n").filter((l) => l.trim().startsWith("{")).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
const call = msgs.find((m) => m.id === 2);
console.log("工具响应:", call ? (call.result ? (call.result.isError ? "isError: " + (call.result.content[0] || {}).text : "OK: " + (call.result.content[0] || {}).text.replace(/\s+/g, " ").slice(0, 120)) : JSON.stringify(call).slice(0, 200)) : "无响应");

console.log("\nstderr:");
err.split("\n").filter(Boolean).forEach((l) => console.log("  " + l.slice(0, 170)));

const after = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).length : 0;
console.log("\n新增日志条数:", after - before);
if (after > before) {
  const lines = fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).slice(before);
  lines.forEach((l) => console.log("  " + l.slice(0, 200)));
}

child.kill();
await sleep(800);
if (child.exitCode === null) child.kill("SIGKILL");
