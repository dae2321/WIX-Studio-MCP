// 依赖解析：脚本可能放在仓库 skill/scripts 下运行，也可能被复制到 Trae 技能目录运行。
// 因此运行时依赖（playwright-core、mcp/lib/guard.mjs）都按优先级动态查找。
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

// 仓库根：scripts 的上一级是 skill，再上一级是仓库根
const repoRoot = path.resolve(here, '..', '..');

// ---- playwright-core -------------------------------------------------------
const pwCandidates = [
  process.env.WIX_PW_PATH,
  path.join(repoRoot, 'mcp', 'node_modules', 'playwright-core'),
  'playwright-core'
].filter(Boolean);

let pw = null;
const errs = [];
for (const c of pwCandidates) {
  try {
    pw = require(c);
    break;
  } catch (e) {
    errs.push(`${c}: ${String(e.message).slice(0, 70)}`);
  }
}

if (!pw) {
  throw new Error(
    '未找到 playwright-core。请在仓库 mcp 目录执行 npm install，' +
    '或用环境变量 WIX_PW_PATH 指向 playwright-core 目录。\n尝试过：\n  ' + errs.join('\n  ')
  );
}

export default pw;
export const { chromium } = pw;

// ---- mcp/lib/guard.mjs（choose 等纯函数）----------------------------------
const guardPath = path.join(repoRoot, 'mcp', 'lib', 'guard.mjs');
if (!fs.existsSync(guardPath)) {
  throw new Error('未找到 mcp/lib/guard.mjs，请确认脚本位于仓库 skill/scripts 目录下：' + guardPath);
}
export const { choose, identity, matches } = await import(pathToFileURL(guardPath).href);
