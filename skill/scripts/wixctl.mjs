#!/usr/bin/env node
// Wix Studio 编辑器 / Wix IDE 只读控制 CLI。
// 用法: node scripts/wixctl.mjs <命令> [参数...]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { init, call, parseResult, close } from './bridge.mjs';

const wait = ms => new Promise(r => setTimeout(r, ms));
const [, , cmd, ...args] = process.argv;

function outFile(p, fallback) {
  const target = p || fallback;
  fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
  return target;
}

function psExe() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

const CLIP_SENTINEL = '__WIX_CLIP_EMPTY__';

function readClipboardTo(file) {
  const target = path.resolve(file);
  const q = target.replace(/'/g, "''");
  execFileSync(psExe(), [
    '-NoProfile',
    '-Command',
    `Get-Clipboard -Raw | Set-Content -LiteralPath '${q}' -Encoding UTF8`
  ], { windowsHide: true });
  return fs.readFileSync(target, 'utf8');
}

function setClipboard(value) {
  const q = value.replace(/'/g, "''");
  execFileSync(psExe(), [
    '-NoProfile',
    '-Command',
    `Set-Clipboard -Value '${q}'`
  ], { windowsHide: true });
}

// 站点 ID 不写死在仓库里，从环境变量读取
const SITE_ID = process.env.WIX_SITE_ID || '';
if (!SITE_ID) {
  console.error('缺少 WIX_SITE_ID 环境变量，例如：\n  $env:WIX_SITE_ID = "<你的 metaSiteId>"');
  process.exit(1);
}
const IDE_URL = `https://ide.wix-code.com/${SITE_ID}?branchId=00000000-0000-0000-0000-000000000000`;

async function getContext() {
  const bl = await call('browsers_list', {});
  const browsers = parseResult(bl.text) || [];
  for (const b of browsers) {
    const bid = b.browser_id;
    const u = await call('user_open_tabs', { browser_id: bid });
    const userTabs = parseResult(u.text) || [];
    let controlled = [];
    try {
      const t = await call('tabs_list', { browser_id: bid });
      controlled = parseResult(t.text) || [];
    } catch { /* 旧版本可能没有 tabs_list */ }
    return { browser: b, bid, userTabs, controlled };
  }
  return null;
}

async function findTab(match) {
  const ctx = await getContext();
  if (!ctx) {
    console.log('NO_BROWSER: 没有已连接的浏览器。请确认 Edge 已打开并安装/启用浏览器控制扩展。');
    return null;
  }
  const { bid, userTabs, controlled } = ctx;
  const all = [...controlled];
  for (const t of userTabs) {
    if (!all.some(c => c.tab_id === t.tab_id)) all.push(t);
  }
  const re = new RegExp(match, 'i');
  const tab = all.find(t => re.test(t.url || ''));
  if (!tab) {
    console.log('NO_TAB: 未找到匹配 ' + match + ' 的标签页');
    console.log(all.map(t => `${t.tab_id} | ${t.url}`).join('\n'));
    return null;
  }
  const isControlled = controlled.some(c => c.tab_id === tab.tab_id);
  if (!isControlled) {
    try {
      await call('tabs_claim', { browser_id: bid, tab_id: tab.tab_id }, 20000);
    } catch (e) {
      console.log('CLAIM_FAIL: ' + e.message);
      return null;
    }
    await wait(600);
    try {
      await call('tab_url', { browser_id: bid, tab_id: tab.tab_id }, 10000);
    } catch {
      console.log('TAB_LOST: 标签页已关闭或不可控，请让用户重新打开。');
      return null;
    }
  }
  return { bid, tid: tab.tab_id, url: tab.url };
}

async function snapshot(bid, tid) {
  const d = await call('dom_cua_get_visible_dom', { browser_id: bid, tab_id: tid }, 30000);
  let s = d.text;
  try {
    s = JSON.parse(d.text).result.snapshot || d.text;
  } catch { /* 已是纯文本快照 */ }
  return s;
}

function findNodeByLabel(s, label) {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 1. 任意标签的完整文本内容，如 <a node_id=37>pages</a>、<button node_id=25>在 Wix IDE 中編碼</button>
  let m = s.match(new RegExp(`<\\w+ node_id=(\\d+)[^>]*>${esc}</\\w+>`));
  if (m) return { id: m[1], line: m[0] };
  // 2. 任意标签的 aria-label 完全匹配
  m = s.match(new RegExp(`<\\w+ node_id=(\\d+)[^>]*aria-label="${esc}"`));
  if (m) return { id: m[1], line: m[0] };
  return null;
}

async function focusEditor(bid, tid) {
  const s = await snapshot(bid, tid);
  const m = s.match(/<textarea node_id=(\d+)[^>]*role="textbox"/);
  if (m) {
    await call('dom_cua_click', { browser_id: bid, tab_id: tid, node_id: m[1] }, 20000);
  } else {
    await call('cua_click', { browser_id: bid, tab_id: tid, x: 600, y: 300 }, 20000);
  }
  await wait(350);
}

async function copyAll(bid, tid, target) {
  setClipboard(CLIP_SENTINEL);
  await focusEditor(bid, tid);
  await call('cua_keypress', { browser_id: bid, tab_id: tid, keys: ['Control', 'a'] }, 15000);
  await wait(300);
  await call('cua_keypress', { browser_id: bid, tab_id: tid, keys: ['Control', 'c'] }, 15000);
  await wait(700);
  const text = readClipboardTo(target);
  if (text.trim() === CLIP_SENTINEL) return { text: '', empty: true };
  return { text, empty: false };
}

async function quickOpen(bid, tid, name) {
  await call('cua_keypress', { browser_id: bid, tab_id: tid, keys: ['Control', 'p'] }, 15000);
  await wait(700);
  await call('cua_type', { browser_id: bid, tab_id: tid, text: name }, 15000);
  await wait(800);
  await call('cua_keypress', { browser_id: bid, tab_id: tid, keys: ['Enter'] }, 15000);
  await wait(1500);
  const s = await snapshot(bid, tid);
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    ok: new RegExp(`aria-label="${esc}(,|")`).test(s) || new RegExp(`(^|>)${esc}<`).test(s),
    snapshot: s
  };
}

async function main() {
  await init();

  if (cmd === 'list' || !cmd) {
    const bl = await call('browsers_list', {});
    const browsers = parseResult(bl.text) || [];
    if (!browsers.length) {
      console.log('NO_BROWSER');
      console.log('请确认 Edge 已打开、已登录 Wix，并且浏览器控制扩展已连接。');
      return;
    }
    for (const b of browsers) {
      console.log(`浏览器 #${b.browser_id} ${b.name || ''} family=${b.family || ''}`);
      const u = await call('user_open_tabs', { browser_id: b.browser_id });
      const tabs = parseResult(u.text) || [];
      for (const t of tabs) console.log(`  tab ${t.tab_id} | ${t.title || ''} | ${t.url}`);
    }
    return;
  }

  if (cmd === 'tabs') {
    const bl = await call('browsers_list', {});
    const b = (parseResult(bl.text) || [])[0];
    if (!b) return console.log('NO_BROWSER');
    const t = await call('user_open_tabs', { browser_id: b.browser_id });
    for (const x of parseResult(t.text) || []) console.log(`${x.tab_id} | ${x.title} | ${x.url}`);
    return;
  }

  if (cmd === 'shot') {
    const tab = await findTab(args[0] || 'editor\\.wix\\.com');
    if (!tab) return;
    const target = outFile(args[1], `.tmp/wixshot-${Date.now()}.png`);
    const s = await call('tab_screenshot', { browser_id: tab.bid, tab_id: tab.tid, format: 'png' }, 120000);
    const img = (s.raw?.content || []).find(c => c.type === 'image');
    if (!img) return console.log('NO_IMAGE');
    const b = Buffer.from(img.data, 'base64');
    fs.writeFileSync(target, b);
    console.log(`SAVED ${target} ${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`);
    return;
  }

  if (cmd === 'dom') {
    const tab = await findTab(args[0] || 'editor\\.wix\\.com');
    if (!tab) return;
    const s = await snapshot(tab.bid, tab.tid);
    const target = outFile(args[1], `.tmp/wixdom-${Date.now()}.txt`);
    fs.writeFileSync(target, s);
    const lines = s.split('\n').filter(l =>
      /<a node_id=\d+>/.test(l) || /aria-label=/.test(l) || /<button node_id=\d+/.test(l)
    );
    console.log(`SAVED ${target} (${s.length} chars)`);
    console.log(lines.slice(0, 120).join('\n'));
    return;
  }

  if (cmd === 'click' || cmd === 'expand') {
    const tab = await findTab(args[0] || 'ide\\.wix-code\\.com');
    if (!tab) return;
    const label = args.slice(1).join(' ');
    const s = await snapshot(tab.bid, tab.tid);
    const node = findNodeByLabel(s, label);
    if (!node) {
      console.log('NODE_NOT_FOUND: ' + label);
      console.log(s.split('\n').filter(l => /<a node_id=\d+>/.test(l)).slice(0, 40).join('\n'));
      return;
    }
    await call('dom_cua_click', { browser_id: tab.bid, tab_id: tab.tid, node_id: node.id }, 20000);
    await wait(1000);
    console.log('CLICKED node=' + node.id + ' ' + label);
    return;
  }

  if (cmd === 'key') {
    const tab = await findTab(args[0] || 'ide\\.wix-code\\.com');
    if (!tab) return;
    const keys = args[1].split('+');
    await call('cua_keypress', { browser_id: tab.bid, tab_id: tab.tid, keys }, 15000);
    await wait(400);
    console.log('KEY ' + args[1]);
    return;
  }

  if (cmd === 'copyall') {
    const tab = await findTab(args[0] || 'ide\\.wix-code\\.com');
    if (!tab) return;
    const target = outFile(args[1], `.tmp/wix-clip.txt`);
    const r = await copyAll(tab.bid, tab.tid, target);
    console.log(`SAVED ${target} LEN=${r.text.length}${r.empty ? ' EMPTY' : ''}`);
    console.log(r.text.slice(0, 400));
    return;
  }

  if (cmd === 'read') {
    const tab = await findTab(args[0] || 'ide\\.wix-code\\.com');
    if (!tab) return;
    const name = args[1];
    if (!name) return console.log('用法: wixctl.mjs read ide "文件名" [输出文件]');
    const opened = await quickOpen(tab.bid, tab.tid, name);
    if (!opened.ok) {
      console.log('OPEN_UNVERIFIED: 未确认打开 ' + name + '，已中止，避免读到错误文件。');
      console.log('提示：文件名需与 IDE 中一致（含扩展名），也可先用 dom/expand 查看。');
      return;
    }
    const target = outFile(args[2], `.tmp/${name.replace(/[\\/:*?"<>|]/g, '_')}`);
    const r = await copyAll(tab.bid, tab.tid, target);
    console.log(`SAVED ${target} LEN=${r.text.length}${r.empty ? ' EMPTY_FILE' : ''}`);
    console.log(r.text.slice(0, 400));
    return;
  }

  if (cmd === 'open') {
    const what = args[0] || 'ide';
    const url = args[1] || (what === 'ide' ? IDE_URL : '');
    if (!url) return console.log('用法: wixctl.mjs open ide [url]');
    const bl = await call('browsers_list', {});
    const b = (parseResult(bl.text) || [])[0];
    if (!b) return console.log('NO_BROWSER');
    const r = await call('tabs_new', { browser_id: b.browser_id, url }, 30000);
    console.log('OPENED ' + (parseResult(r.text)?.tab_id || '') + ' ' + url);
    return;
  }

  if (cmd === 'goto') {
    const tab = await findTab(args[0] || 'editor\\.wix\\.com');
    if (!tab) return;
    await call('tab_goto', { browser_id: tab.bid, tab_id: tab.tid, url: args[1] });
    console.log('GOTO ' + args[1]);
    return;
  }

  console.log('未知命令。可用: list | tabs | shot | dom | click | expand | key | read | copyall | open | goto');
}

main()
  .catch(e => {
    console.error('ERROR: ' + e.message);
    process.exitCode = 1;
  })
  .finally(() => {
    close();
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  });
