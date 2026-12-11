// 验证重试：故意连一个不存在的端口，应看到 retry.attempt + 指数退避，最后 retry.gaveup
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HERE = "d:/User/Desktop/工作/261201红下ZS&ANGEL GUARDIAN官网wix+0/tools/wix-studio-mcp";
const day = new Date().toISOString().slice(0, 10);
const logFile = path.join(HERE, ".state", "logs", day + ".jsonl");
const before = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).length : 0;

// 用一个只导出 withRetry 逻辑的探针：直接 import server.js 会启动服务，所以这里内联同一份实现做对照
// 更可靠的做法：让 MCP 去连一个坏端点，触发 official 通道重试
const child = spawn("node", [path.join(HERE, "server.js")], {
  cwd: HERE,
  env: {
    ...process.env,
    WIX_LOG_LEVEL: "debug",
    WIX_OFFICIAL_MCP_URL: "http://127.0.0.1:9/mcp", // 必然连不上
    WIX_RETRY_MAX: "3",
    WIX_RETRY_BASE_MS: "200"
  },
  stdio: ["pipe", "pipe", "pipe"]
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

// 触发官方通道：probe 会连 official 端点
send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "wix_auth_status", arguments: { probe: true } } });
await sleep(15000);

console.log("=== stderr（应出现 retry.* 事件）===");
const errLines = err.split("\n").filter(Boolean);
errLines.forEach((l) => console.log("  " + l.slice(0, 200)));

const retryHits = errLines.filter((l) => /retry\./.test(l));
console.log("\n重试日志条数:", retryHits.length);
console.log("重试机制:", retryHits.length > 0 ? "PASS 已触发" : "FAIL 未触发");

const after = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).length : 0;
console.log("\n新增落盘日志:", after - before);
if (after > before) {
  fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).slice(before).forEach((l) => {
    try { const j = JSON.parse(l); console.log("  " + j.level + " " + j.event + " " + JSON.stringify({ ...j, ts: undefined, level: undefined, event: undefined, pid: undefined })); } catch { }
  });
}

child.kill();
await sleep(800);
if (child.exitCode === null) child.kill("SIGKILL");
