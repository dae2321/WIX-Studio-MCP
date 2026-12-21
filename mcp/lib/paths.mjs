// 路径与状态目录：所有模块共用，避免各自拼路径导致不一致
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HERE = path.dirname(fileURLToPath(import.meta.url));
// 注意：lib/ 在项目根下一层，所以 HERE 是 lib 目录，根目录要回退一级
export const ROOT = path.dirname(HERE);

export const STATE_DIR = process.env.WIX_STATE_DIR || path.join(ROOT, ".state");
export const SHOT_DIR = path.join(STATE_DIR, "shots");
export const LOG_DIR = path.join(STATE_DIR, "logs");
export const BASELINE_FILE = path.join(STATE_DIR, "baseline.json");
export const CONFIG_FILE = path.join(STATE_DIR, "config.json");
export const OAUTH_FILE = path.join(STATE_DIR, "wix-oauth.json");
export const BACKUP_DIR = path.join(STATE_DIR, "code-backups");
// 布局快照：responsiveLayout.update 不进编辑器撤销历史，只能靠这里回滚
export const LAYOUT_DIR = path.join(STATE_DIR, "layout-backups");

export const VERSION = "2.10.3";

export function ensureState() {
  for (const d of [STATE_DIR, SHOT_DIR, LOG_DIR, BACKUP_DIR, LAYOUT_DIR]) {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  }
}

export function readJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) { return fallback; }
}

export function writeJson(file, data) {
  ensureState();
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}
