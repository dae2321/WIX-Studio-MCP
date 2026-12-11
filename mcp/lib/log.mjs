// 结构化日志：同时写 stderr 与 .state/logs/YYYY-MM-DD.jsonl
// stdout 是 MCP 协议通道，绝不能写日志，否则会污染 JSON-RPC 流。
import fs from "node:fs";
import path from "node:path";
import { LOG_DIR, ensureState } from "./paths.mjs";

const LOG_LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const LOG_LEVEL = LOG_LEVELS[process.env.WIX_LOG_LEVEL] || LOG_LEVELS.info;

export function logAt(level, event, fields) {
  if (LOG_LEVELS[level] < LOG_LEVEL) return;
  const rec = {
    ts: new Date().toISOString(),
    level,
    event,
    pid: process.pid,
    ...(fields || {})
  };
  try {
    ensureState();
    const day = rec.ts.slice(0, 10);
    fs.appendFileSync(path.join(LOG_DIR, day + ".jsonl"), JSON.stringify(rec) + "\n", "utf8");
  } catch (e) { /* 日志失败不能影响主流程 */ }
  const extra = Object.keys(fields || {}).length ? " " + JSON.stringify(fields) : "";
  process.stderr.write("[" + rec.ts + "][" + level + "] " + event + extra + "\n");
}

export const log = {
  debug: (event, fields) => logAt("debug", event, fields),
  info: (event, fields) => logAt("info", event, fields),
  warn: (event, fields) => logAt("warn", event, fields),
  error: (event, fields) => logAt("error", event, fields)
};
