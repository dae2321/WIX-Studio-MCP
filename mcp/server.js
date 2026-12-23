#!/usr/bin/env node
import {breakpointEdit,mediaReady,renderedStyle} from "./lib/render-check.mjs";
import {waitForStudioMode} from "./lib/preview-review.mjs";
/**
 * wix-studio-mcp — 通过 CDP 驱动 Wix Studio 编辑器内部的 documentServices API。
 *
 * 前提：Edge 以 --remote-debugging-port=9222 启动，并已登录 Wix、打开 Studio 编辑器。
 *
 * 已验证（2026-12-10，My Site 129）：
 *   ds.pages.getPagesData() / getPagesList() / getReference(id)
 *   ds.pages.add(title) -> {id,type,pageId}
 *   ds.pages.duplicate(pageId, title) -> {id,type,pageId}
 *   ds.pages.remove(pageId)           需要传字符串 id
 *   ds.pages.navigateTo(pageId)
 *   ds.pages.data.get(pageId) / data.update(pageId, fullData)
 *   ds.components.getChildren(ref) / getType(ref) / data.get(ref) / data.update(ref, fullData)
 *   ds.components.layout.get(ref) / layout.update(ref, {x,y,width,height})
 *   ds.theme.colors.getAll() / ds.mainMenu.getMenu()
 *   ds.menu.getAll() / menu.addItem(menuId,item) / menu.removeItem(menuId,itemId)
 *   ds.wixCode.fileSystem: getRoots / getChildren(desc) / readFile(desc) / writeFile(desc, content) / deleteItem(desc)
 *   ds.save() / ds.publish() / ds.waitForChangesAppliedAsync()
 *
 * 2026-12-11 增补（首页改版实战）：
 *   ds.components.duplicate(ref, parent)                 复制区块
 *   ds.components.arrangement.moveToIndex(ref, index)   调整页面子项顺序
 *   ds.components.responsiveLayout.reorderGridPageSection(ref, index)
 *   ds.components.design.get/update                     区块背景（mediaRef 置 null 即去图）
 *   ds.components.remove(ref)                           删除组件
 *
 * 三条必须记住的约束（详见 skill 的 references/compat-cheatsheet.md）：
 *   1) global.css 里任何含组件 id 的选择器都会被加上 wixui- 前缀而失效，只能用结构选择器。
 *   2) 编译器会剥离 margin/padding/display/width/height；段间距只能改富文本内容。
 *   3) 区块顺序由 gridArea 行号决定，增删区块后必须重编号，否则重叠；
 *      同时 global.css 里的 nth-of-type 序号会整体错位，需要同步更新。
 *   4) ds.publish() 之后编辑器标签会被关闭，后续操作先调 wix_reopen_editor。
 */
import { identity, choose, matches, waitForPage } from "./lib/guard.mjs";
import {canonical,checkedWrite,attach,idleLease,mayStart} from './lib/session.mjs';
import { registerStudio } from "./lib/studio.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// ---- 公共层（lib/） --------------------------------------------------------
import {
  STATE_DIR, SHOT_DIR, LOG_DIR, BASELINE_FILE, CONFIG_FILE, LAYOUT_DIR,
  VERSION, ensureState, readJson, writeJson
} from "./lib/paths.mjs";
import { log } from "./lib/log.mjs";
import { withRetry } from "./lib/retry.mjs";
import { ok, fail, wrapTools } from "./lib/respond.mjs";
import { lineDiff, frameOffset, CSS_READ_BODY } from "./lib/wix-helpers.mjs";
import { registerOfficial } from "./lib/official.mjs";
import { patchInlineTextStyle, readInlineTextStyle, textStylePropsFromHtml } from "./lib/inline-style.mjs";
import { normalizeEvalCode } from "./lib/eval-code.mjs";

const cfg = readJson(CONFIG_FILE, {});

// cfg 已在顶部 import 之后读取；此处不再重复定义日志/重试/JSON 读写，
// 它们统一放在 lib/ 下（paths / log / retry / respond）。
import {profile,reserve} from './lib/browser-profile.mjs';
import {inappHealth as bridgeHealth,inappExec as bridgeExec,inappPort} from './lib/inapp-bridge.mjs';
const adapter=profile(process.env,process.env.WIX_CDP_URL||cfg.cdpUrl||"http://127.0.0.1:9222");
const CDP_URL=adapter.url;
const hostOnly=adapter.mode==='iab';
// 豆包内置浏览器桥只服务 WIX_AGENT=doubao 的会话；其它会话默认 Edge/CDP，不会悄悄连到别人的桥。
const bridgeMode=adapter.agent==='doubao';
// The desktop app owns authorization, navigation and the life of its tabs.
// An IAB-only process never discovers, starts or sends commands to a separate browser.
const inappHealth=hostOnly||!bridgeMode?async()=>null:bridgeHealth;
const inappExec=hostOnly||!bridgeMode?async()=>{throw Error(offlineHint())}:bridgeExec;
const DEFAULT_CHANNEL='其它会话默认专用 Edge（CDP 9222）；豆包会话走内置浏览器桥（node inapp-bridge.mjs + 注入页面客户端脚本，见 references/in-app-browser-runbook.md）。';
function offlineHint(){
 if(adapter.agent==='workbuddy')return 'WorkBuddy 内置浏览器由宿主通过 mcp__browser__* 控制，没有 JS 求值（ds）与 CDP，本工具在此通道不可用。替代：页面可见内容用 dom_cua_get_visible_dom + wix_iab_snapshot，点击/输入/截图用 dom_cua_* / cua_* / tab_screenshot + wix_iab_actions；写前预检用 wix_native_batch / wix_validate_rich_text / wix_responsive_review；站点数据（CMS、媒体、站点列表、页面 SEO 等）用官方 HTTP 工具 wix_cms_* / wix_media_batch / wix_official_call；状态用 wix_status / wix_environment_probe / wix_browser_status。';
 if(adapter.agent==='doubao')return '豆包内置浏览器桥（127.0.0.1:'+inappPort()+'/health 不通）：在 wix_studio/mcp 目录运行 `node inapp-bridge.mjs` 起桥，再按 references/in-app-browser-runbook.md 注入页面客户端脚本。豆包会话不会改用 Edge。';
 return adapter.mode==='embedded'
  ? '内置浏览器端点未响应：请确认已在 Agent 内置浏览器打开目标 Studio 编辑器，且客户端仍授权该调试端点。不会回退到 Edge。'
  : 'MCP 没有连上浏览器。'+DEFAULT_CHANNEL+'请启动专用 Edge（wix_start_here({startEdge:true}) 或 .\\start-edge.ps1），并确认 9222 端口可连接。';
}

// ---- 内置浏览器桥帧（无 CDP 时的通道） ---------------------------------------
// 桥帧模仿 Playwright Frame 的最小接口：evaluate(code) → POST /exec → 页面 w.eval(code)。
// 页面端在 preview-frame 作用域执行，所以 dsEval 拼出来的整段 `(async () => {...})()`
// 可以原样送过去，window/document/documentServices 都是画布帧的。
let inappFrameObj=null;
function inappSite(){ try{ return identity(EDITOR_URL)?.siteId||undefined; }catch(e){ return undefined; } }
function inappFrame(){
 if(inappFrameObj)return inappFrameObj;
 inappFrameObj={
  __inapp:true,
  isDetached:()=>false,
  url:()=>'inapp://preview-frame',
  async evaluate(fnOrCode,arg){
   let code;
   if(typeof fnOrCode==='function')code='(async () => ('+fnOrCode.toString()+')('+JSON.stringify(arg===undefined?null:arg)+'))()';
   else code=String(fnOrCode);
   const j=await inappExec(code, 120000, {site:inappSite()});
   if(j&&j.err)throw Error(j.err);
   if(j&&typeof j.ok==='string'){try{return JSON.parse(j.ok)}catch{return j.ok}}
   return null;
  }
 };
 return inappFrameObj;
}
// 顶层（编辑器外壳）求值：在编辑器主世界 window.eval 里跑，document 是编辑器外壳文档（不是画布帧）。
// 用于顶栏 DOM 操作（断点按钮等）。CDP 模式下退化为 editorPage.evaluate。
// body 是函数体（可 return）。
async function topEval(body, timeoutMs=60000){
 const code='(async () => { '+body+' })()';
 if(!(browser&&browser.isConnected())){
  const h=await inappHealth(800);
  if(h&&h.hasClient){
   const j=await inappExec(code, timeoutMs, {mode:'top', site:inappSite()});
   if(j&&j.err)throw Error(j.err);
   if(j&&typeof j.ok==='string'){try{return JSON.parse(j.ok)}catch{return j.ok}}
   return null;
  }
 }
 await ensureFrame();
 return editorPage.evaluate(code);
}
// 自动拉起桥：CDP 不在时，健康检查不通就在后台 spawn `node inapp-bridge.mjs`（detached，不随本进程退出），
// 最多等 waitMs；并发调用共用同一个启动 Promise。失败返回 null（调用方按「桥不可用」给原提示）。
let bridgeSpawning=null;
async function ensureInappBridge(waitMs=3500){
 if(hostOnly||!bridgeMode)return null;
 let h=await inappHealth(600);
 if(h)return h;
 if(!bridgeSpawning){
  const entry=path.join(path.dirname(fileURLToPath(import.meta.url)),'inapp-bridge.mjs');
  bridgeSpawning=(async()=>{
   try{
    if(fs.existsSync(entry)){
     const ch=spawn(process.execPath,[entry],{cwd:path.dirname(entry),detached:true,stdio:'ignore',windowsHide:true});
     ch.unref();
     log.info('inapp.bridge.spawn',{pid:ch.pid||null});
    }
   }catch(e){ log.warn('inapp.bridge.spawn.fail',{err:String(e&&e.message||e).slice(0,200)}); }
   const end=Date.now()+waitMs;
   while(Date.now()<end){
    await new Promise(r=>setTimeout(r,300));
    h=await inappHealth(500);
    if(h)return h;
   }
   return null;
  })().finally(()=>{bridgeSpawning=null;});
 }
 return bridgeSpawning;
}
// 桥是否可用：桥在跑 + 页面客户端在线（45 秒内轮询过）。桥没起会自动尝试拉起（免手动 Start-Process）。
// 桥在跑但客户端还没重连（刚重启桥 / 刚自动拉起 → 页面端 worker 约 1.5s 后才会回来）时，
// 不能立刻判离线：短等最多 3s 等 hasClient 变 true，等到就照常继续（实测：自动拉起后首调不再误报「没有连上」）。
async function inappReady(timeoutMs=1200){
 let h=await inappHealth(timeoutMs);
 if(!h)h=await ensureInappBridge(3500);
 if(!h)return null;
 if(h.hasClient)return h;
 const end=Date.now()+3000;
 while(Date.now()<end){
  await new Promise(r=>setTimeout(r,250));
  const h2=await inappHealth(600);
  if(h2&&h2.hasClient)return h2;
  if(h2)h=h2;
 }
 return h;
}
function newEditorTab(ctx){
 if(adapter.mode==='embedded')throw Error('请先在 Agent 内置浏览器中打开目标 Wix 编辑器，再重新绑定');
 return ctx.newPage();
}
// 编辑器地址不写死在源码里：优先环境变量，其次 .state/config.json（用 wix_set_config 写入）。
// 两者都没有时不阻塞启动（可先用 wix_sites 发现已打开的编辑器标签），
// 仅在没有现成标签页时才提示配置。
let EDITOR_URL = process.env.WIX_EDITOR_URL || (process.env.WIX_REQUIRE_TARGET==="1" ? "" : cfg.editorUrl) || "";

const EDITOR_URL_HINT =
  "未配置编辑器地址。三种方式任选：\n" +
  "  1) 设置环境变量 WIX_EDITOR_URL\n" +
  "  2) 调用 wix_set_config({ editorUrl: 'https://<你的站点>.editor.wix.com/studio/<pageId>?metaSiteId=<siteId>' })\n" +
  "  3) 手动在 Edge 里打开 Studio 编辑器，然后调用 wix_sites 自动发现";

let browser = null;
let editorPage = null;
let editorFrame = null;

let connectedBefore=false;
let keeperReady=false;
function forget(connection){
 if(browser!==connection)return;
 browser=null;editorPage=null;editorFrame=null;keeperReady=false;
}

// 守护标签：Wix 执行 publish 后会自动关闭当前编辑器标签。
// 如果它是 Edge 里唯一的标签，Edge 会连同窗口一起退出，CDP 端口随之消失，
// 表现为「用完浏览器就被关掉了」，下次调用只能重启 Edge 再重新登录。
// 因此连接后补一个空白守护标签，让浏览器永远不会退到 0 个标签。
async function ensureKeeperTab(){
  if(keeperReady)return;
  try{
    const ctx=browser?.contexts?.()[0];
    if(!ctx)return;
    if(ctx.pages().length>=2){keeperReady=true;return;}
    const p=await newEditorTab(ctx);
    await p.goto('about:blank',{timeout:10000}).catch(()=>{});
    keeperReady=true;
    log.info('browser.keeper.added',{});
  }catch(e){log.warn('browser.keeper.failed',{err:String(e?.message||e).slice(0,120)});}
}
const lease=idleLease(async()=>{
 const connection=browser;
 if(!connection)return;
 // Disconnect Playwright transport only.
 forget(connection);
 try{ await connection.close(); }catch{}
 log.info('cdp.idle.detached',{});
},Number(process.env.WIX_CDP_IDLE_MINUTES??15)*60000);
// Connect 前置 CDP 探测：端口未监听时先给出准确诊断，避免 connectOverCDP 白等 15 秒。
// 空闲释放（cdp.idle.detached）只丢弃连接引用，这里重新连上即可，不需要重启 Edge。
async function cdpAlive(){
  try{
    const ctl=new AbortController(),t=setTimeout(()=>ctl.abort(),2500);
    const r=await fetch(new URL('/json/version',CDP_URL),{signal:ctl.signal});
    clearTimeout(t);
    return r.ok;
  }catch{return false}
}
async function connect(explicit) {
  if(hostOnly)throw Error(offlineHint());
  const allow=adapter.dedicated && mayStart(explicit,connectedBefore,process.env.WIX_AUTO_EDGE);
  if (browser && browser.isConnected()) return browser;
  // 端口探测只用于「端口确实没开」时快速失败；端口开着就直接连，
  // 不在正常路径上加一次多余的 HTTP 往返。
  if(!(await cdpAlive()) && !allow){
    throw new Error(offlineHint());
  }
  try {
    browser = await attach(CDP_URL,url=>chromium.connectOverCDP(url,{timeout:15000}),allow);
    const current=browser;
    current.once("disconnected",()=>forget(current));
    connectedBefore=true;
    editorPage=null;editorFrame=null;keeperReady=false;
    if(adapter.dedicated && explicit!==false)await ensureKeeperTab();
  } catch (error) {
    if(!adapter.dedicated)throw Error("指定 CDP 连接失败，请检查授权端点；不会自动切换浏览器");
    if (/ETIMEDOUT|Timeout/i.test(error?.message)) throw Error("CDP 连接超时，请检查专用 Edge 端口以及当前沙箱的本机网络权限");
    if (!String(error?.message).includes("ECONNREFUSED")) throw error;
    throw new Error(offlineHint(), { cause: error });
  }
  return browser;
}

function matchesEditorTarget(url,target=EDITOR_URL){return matches(url,target)}
async function findEditorPage(){
  await connect();
  return choose(browser.contexts().flatMap(ctx=>ctx.pages()),null,EDITOR_URL);
}
async function ensureFrame() {
  if(hostOnly)throw Error(offlineHint());
  if(process.env.WIX_REQUIRE_TARGET==="1"&&!identity(EDITOR_URL)?.siteId)throw Error("请先调用 wix_start_here {}，核对站点后将对应 bootstrapArgs 传给 wix_bootstrap");
  if(EDITOR_URL&&!identity(EDITOR_URL))throw Error('无效 Wix Studio 目标');

  // 内置浏览器桥：没有 CDP（browser 未连接）时优先用桥。桥在跑但页面客户端离线时明确报错，
  // 不掉进 CDP 分支给一句「没连上浏览器」，免得误以为要去启 Edge。
  if (!(browser && browser.isConnected())) {
    const h = await inappReady(1200);
    if (h && h.hasClient) return inappFrame();
    if (h && !h.hasClient) throw Error('内置浏览器桥在跑（127.0.0.1:' + inappPort() + '），但编辑器页面没有连上：请按 references/in-app-browser-runbook.md 在内置浏览器编辑器标签注入客户端脚本（编辑器刷新或新开标签后都要重注）。');
  }

  // 快路径：缓存的帧还活着就直接用（绝大多数调用走这里，省掉一次跨进程探测）
  if (browser?.isConnected() && editorFrame && !editorFrame.isDetached() && editorPage && !editorPage.isClosed() && matchesEditorTarget(editorPage.url()) &&
      await findEditorPage()===editorPage &&
      await editorFrame.evaluate(()=>!!window.documentServices && window.didLoadDocumentServices===true).catch(()=>false)) return editorFrame;

  await connect();
  editorPage = await findEditorPage();
  if (!editorPage) {
    const ctx = browser.contexts()[0];
    if (!ctx) throw new Error("没有可用的浏览器上下文");
    if (!EDITOR_URL) throw new Error(EDITOR_URL_HINT);
    editorPage = await newEditorTab(ctx);
    await editorPage.goto(EDITOR_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
  }
  // 轮询等待 documentServices 就绪：250ms 一次，最多 40 秒
  const deadline = Date.now() + 40000;
  let lastErr = null;
  while (Date.now() < deadline) {
    const f = editorPage.frames().find((x) => /renderer\/render\/document/.test(x.url()));
    if (f) {
      try {
        const ok = await f.evaluate(() => !!window.documentServices && window.didLoadDocumentServices === true);
        if (ok && matchesEditorTarget(editorPage.url())) { editorFrame = f; return f; }
      } catch (e) { lastErr = e; }
    }
    await editorPage.waitForTimeout(250);
  }
  throw new Error(
    "Studio 编辑器未就绪（已等 40 秒）。请确认：" +
    "① Edge 里 Studio 编辑器标签仍开着；② 页面加载完成且没有弹窗遮挡；" +
    "③ 编辑器已登录未掉线。" +
    (lastErr ? " 最近错误：" + String(lastErr.message || lastErr).slice(0, 120) : "")
  );
}

async function dsEval(body) {
  const frame = await ensureFrame();
  return frame.evaluate(`(async () => {
    const ds = window.documentServices;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const comp = (id) => ({ id, type: 'DESKTOP' });
    async function __findRef(id) {
      const pages = ds.pages.getPagesList().map(p => p.id);
      const cur = ds.pages.getCurrentPageId();
      const ordered = [cur, ...pages.filter(p => p !== cur)];
      for (const pid of ordered) {
        let root;
        try { root = ds.pages.getReference(pid); } catch (e) { continue; }
        const stack = [root];
        while (stack.length) {
          const r = stack.pop();
          if (r && r.id === id) return { ref: r, pageId: pid };
          let kids = [];
          try { kids = ds.components.getChildren(r) || []; } catch (e) { }
          for (const k of kids) stack.push(k);
        }
      }
      return null;
    }
    async function __ref(id) {
      const found = await __findRef(id);
      return found ? found.ref : comp(id);
    }
    const __curPage = () => {
      const cur = ds.pages.getCurrentPageId();
      const ids = ds.pages.getPagesData().map(p => p.id);
      return ids.includes(cur) ? cur : (ds.homePage.get() || ids[0]);
    };
    ${body}
  })()`);
}

// ok / fail / wrapTools 已移入 lib/respond.mjs，在顶部 import。

// ---- 布局 / 样式快照 --------------------------------------------------------
// 实测（2026-12-11）：ds.responsiveLayout.update 与 ds.components.style.update
// 都不会进入可撤销的编辑器历史（写完后 ds.history.canUndo() 仍为 false，
// 快照 id 虽递增但无法撤销），所以改错没有 Ctrl+Z 可退。
// 所有布局/样式写入前先把完整数据落盘，出问题用 wix_layout_restore 还原。
// kind: 'layout' → responsiveLayout；'style' → components.style
//       'design' → components.design；'theme' → theme.colors；'pageBg' → pages.data
// kinds 可为数组（如 set_section_background 同时改 style + design）
async function snapshotState(ids, kinds, reason) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return null;
  const ks = Array.isArray(kinds) ? kinds : [kinds || "layout"];
  const snap = await dsEval(`
    const ids = ${JSON.stringify(list)};
    const kinds = ${JSON.stringify(ks)};
    const readOne = (ref, kind) => {
      if (kind === 'style') return ds.components.style.get(ref);
      if (kind === 'design') return ds.components.design.get(ref);
      return ds.responsiveLayout.get(ref);
    };
    const out = {};
    for (const id of ids) {
      try {
        if (kinds.indexOf('theme') >= 0) {
          const v = {};
          for (const c of ids) v[c] = ds.theme.colors.get(c);
          out[id] = { found: true, values: { theme: v } };
          continue;
        }
        if (kinds.indexOf('pageBg') >= 0) {
          out[id] = { found: true, values: { pageBg: ds.pages.data.get(id) && ds.pages.data.get(id).pageBackgrounds } };
          continue;
        }
        const ref = await __ref(id);
        const values = {};
        for (const k of kinds) values[k] = readOne(ref, k);
        out[id] = { found: true, type: ds.components.getType(ref), values };
      } catch (e) {
        out[id] = { found: false, error: String(e && e.message).slice(0, 120) };
      }
    }
    return { pageId: __curPage(), canvasWidth: window.innerWidth, items: out };`);
  ensureState();
  const label = ks.join("+");
  const file = path.join(LAYOUT_DIR, Date.now() + "-" + label + "-" + reason + "-" + list.length + "items.json");
  fs.writeFileSync(file, JSON.stringify({ savedAt: new Date().toISOString(), kind: label, kinds: ks, reason, ...snap }, null, 2), "utf8");
  log.info("state.backup", { file, kind: label, reason, count: list.length });
  return file;
}

// 布局快照（兼容旧调用）
async function snapshotLayout(ids, reason) {
  return snapshotState(ids, "layout", reason);
}

// 取当前页全部子项 id（重排/插入/删行前用，整页布局一起备份）
async function pageChildIds() {
  return dsEval(`
    const pageRef = ds.pages.getReference(__curPage());
    return (ds.components.getChildren(pageRef) || []).map(k => k.id);`);
}

// ---- 公共辅助（实现见 lib/wix-helpers.mjs）--------------------------------
import {checkTextWrites, checkVisualCode, requireLimitation, nativeAdvice, limitationHelp} from './lib/native-first.mjs';
import {LEGEND as TOOL_DOC_LEGEND} from './lib/tool-docs.mjs';
const nativeLimitation=z.string().trim().max(1000).optional().describe(limitationHelp);
const server = new McpServer({ name: "wix-studio-mcp", version: VERSION },{instructions:nativeAdvice+' '+limitationHelp+' '+TOOL_DOC_LEGEND});
// 内置浏览器桥在线时：只读工具并行（不走进程内串行队列、不拿跨进程命名管道锁），
// 页面端有 WORKERS 个 worker 并发执行，所以多个 CLI 进程 / 多个 MCP 请求可以同时读。
// 准确度优先：写工具（改文字/结构/保存/发布/回滚…）一律不放行，仍走串行队列 + 跨进程锁，
// 避免两个写请求同时改同一页互相覆盖。wix_eval 可写可读，默认串行；调用方传 parallel:true 才放行。
const INAPP_READONLY_TOOLS=/^wix_(status|list_pages|get_page|page_structure|list_components|get_component|get_component_style|get_responsive_layout|get_breakpoint_layout|get_breakpoint_style|get_theme|get_menu|diagnose_layout|list_sections|list_code|read_code|code_search|code_lint|css_get|css_diff|css_impact|css_plan|css_block_list|sections_audit|overflow_audit|rich_text_gap|measure|page_snapshot|page_audit|text_edit_check|validate_rich_text|environment_probe|ui_list_hooks|ui_panel_state|browser_status|browser_capabilities|sites|auth_status|official_tools|cms_list_collections|cms_get_collection|cms_query_items|cms_binding_audit|draft_check|project_review|workflow_plan|find_images|component_map|baseline_diff|code_backup|checkpoint)$/;
import {offlineTool,useHostRoute,reviewNative,reviewSchema} from './lib/responsive-review.mjs';
const inappParallel=async(name,a)=>{
 // Host-routed and offline calls should never launch the independent bridge or queue for a browser lock.
 if(offlineTool(name,a,adapter))return true;
 if(!bridgeMode)return false;
 if(browser&&browser.isConnected())return false;
 const h=await ensureInappBridge(3500);
 if(!(h&&h.hasClient))return false;
 if(name==='wix_eval')return !!(a&&a.parallel===true);
 return typeof name==='string'&&INAPP_READONLY_TOOLS.test(name);
};
const registered = wrapTools(server,lease,()=>reserve(adapter.key),inappParallel);

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------
server.tool(
  "wix_set_breakpoint",
  "切换编辑器断点（desktop/tablet/mobile），分别检查或修改各断点布局。",
  { device: z.enum(["desktop", "tablet", "mobile"]) },
  async ({ device }) => {
    try {
      await ensureFrame();
      const hooks = {
        desktop: "breakpoint-1001-up",
        tablet: "breakpoint-751-1000",
        mobile: "breakpoint-320-750"
      };
      const hook = hooks[device];

      // —— 内置浏览器桥模式：没有 Playwright，直接在外壳主世界用 DOM 点断点按钮，再用 ds 回读画布宽度 ——
      if (!(browser && browser.isConnected())) {
        const hb = await inappHealth(800);
        if (hb && hb.hasClient) {
          const clickRes = await topEval(`
            var hook = ${JSON.stringify(hook)};
            function fire(el){ el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); el.click(); }
            var el = document.querySelector('[data-hook="' + hook + '"]');
            if (!el || el.offsetParent === null) {
              var tr = document.querySelector('[data-hook="main-bar-item-BREAKPOINTS"]');
              if (tr) { fire(tr); await new Promise(function(r){ setTimeout(r, 500); }); }
              el = document.querySelector('[data-hook="' + hook + '"]');
            }
            if (!el) return {clicked:false, reason:'button not found'};
            fire(el);
            return {clicked:true};
          `);
          if (!clickRes || !clickRes.clicked) throw new Error("找不到断点按钮 " + hook + "（内置浏览器桥）。请确认编辑器已加载、且没有模态弹窗遮挡顶栏。");
          // 轮询画布宽度直到进入目标区间（最多 7 秒，250ms 一次）：比固定 sleep 2.5s 更稳，通常也更快。
          const rangeB = { desktop: [1001, 1e9], tablet: [751, 1000], mobile: [320, 750] }[device];
          editorFrame = null;
          let infoB = null, verifiedB = false, lastErrB = null;
          const deadlineB = Date.now() + 7000;
          while (Date.now() < deadlineB) {
            await new Promise(res => setTimeout(res, 250));
            try {
              const frameB = await ensureFrame();
              infoB = await frameB.evaluate(() => ({
                width: window.innerWidth,
                documentDeviceType: window.documentServices.deviceType.get()
              }));
            } catch (e) { lastErrB = e; continue; }
            if (infoB && infoB.width >= rangeB[0] && infoB.width <= rangeB[1]) { verifiedB = true; break; }
          }
          if (!infoB) throw new Error("切到断点 " + device + " 后读不到画布状态：" + String((lastErrB && lastErrB.message) || lastErrB || '无响应'));
          if (!verifiedB) {
            return ok({ breakpoint: device, canvasWidth: infoB.width, documentDeviceType: infoB.documentDeviceType, verified: false, channel: "inapp-bridge", note: "已点击断点按钮，但 7 秒内画布宽度没有进入 " + device + " 区间 " + rangeB[0] + "-" + rangeB[1] + "（当前 " + infoB.width + "），请检查顶栏状态或调 wix_set_canvas" });
          }
          return ok({ breakpoint: device, canvasWidth: infoB.width, documentDeviceType: infoB.documentDeviceType, verified: true, channel: "inapp-bridge" });
        }
      }

      // 断点按钮在顶栏的 BREAKPOINTS 下拉里，收起时点不到。
      // 旧实现直接 click 固定 selector + 15s 超时，只要面板是收起的就必超时，
      // 而且在遮挡/重渲染时也不会做任何回退。
      // 这里改成分级策略：DOM 直点 → 展开面板再点 → 面板内文案兜底。
      const inCanvas = async () => {
        try {
          const f = editorPage.frames().find(x => /renderer\/render\/document/.test(x.url()));
          if (!f) return false;
          return await f.evaluate(h => !!document.querySelector('[data-hook="' + h + '"]'), hook);
        } catch (e) { return false; }
      };

      const clickViaDom = async () => editorPage.evaluate(h => {
        const el = document.querySelector('[data-hook="' + h + '"]');
        if (!el) return false;
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        el.click();
        return true;
      }, hook);

      const openPanel = async () => {
        const trigger = editorPage.locator('[data-hook="main-bar-item-BREAKPOINTS"]');
        if (await trigger.count() === 0) return false;
        await trigger.first().click({ timeout: 4000 }).catch(() => {});
        await editorPage.waitForTimeout(450);
        return true;
      };

      let clicked = false;
      // 1) 按钮已在画布可见，直接点
      if (await inCanvas()) {
        clicked = await editorPage.click('[data-hook="' + hook + '"]', { timeout: 4000 }).then(() => true).catch(() => false);
      }
      // 2) 展开 BREAKPOINTS 面板后，用 DOM 直点（绕开遮挡与 actionability 检查）
      if (!clicked) {
        await openPanel();
        clicked = await clickViaDom().catch(() => false);
      }
      // 3) 面板内按可访问名兜底
      if (!clicked) {
        const label = { desktop: /Desktop/i, tablet: /Tablet/i, mobile: /Mobile/i }[device];
        const opt = editorPage.getByRole("button", { name: label });
        if (await opt.count()) clicked = await opt.first().click({ timeout: 3000 }).then(() => true).catch(() => false);
      }
      if (!clicked) {
        throw new Error("找不到断点按钮 " + hook + "。请确认编辑器已加载、且没有模态弹窗遮挡顶栏；必要时先调 wix_reopen_editor({reload:true})。");
      }

      await editorPage.waitForTimeout(2500);
      editorFrame = null;
      const frame = await ensureFrame();
      const info = await frame.evaluate(() => ({
        width: window.innerWidth,
        documentDeviceType: window.documentServices.deviceType.get()
      }));
      // 回读校验：切错断点却返回成功，会让后续量测结果误导整轮排版判断。
      // 注意：ds.deviceType.get() 是「文档的设计设备」（常驻 DESKTOP），
      // 并不是当前画布断点，用它校验会一直判失败。真正可信的是画布宽度。
      const range = { desktop: [1001, 1e9], tablet: [751, 1000], mobile: [320, 750] }[device];
      const verified = info.width >= range[0] && info.width <= range[1];
      if (!verified) {
        return ok({ breakpoint: device, canvasWidth: info.width, documentDeviceType: info.documentDeviceType, verified: false, note: "已点击断点按钮，但画布宽度 " + info.width + " 不在 " + device + " 区间 " + range[0] + "-" + range[1] + "，请检查顶栏状态或调 wix_set_canvas" });
      }
      return ok({ breakpoint: device, canvasWidth: info.width, documentDeviceType: info.documentDeviceType, verified: true });
    } catch (e) { return fail(e); }
  }
);

server.tool("wix_status", "检查 CDP 连接、Studio 编辑器与 documentServices 就绪状态；WorkBuddy 宿主内置浏览器模式返回宿主通道状态。", {}, async () => {
  try {
    if (hostOnly) return ok({ ...workbuddyIabStatus(VERSION), cdp: null, editorUrl: EDITOR_URL || null, ready: false, note: "宿主内置浏览器没有 CDP/documentServices：页面状态用 mcp__browser__tab_url / tab_title / dom_cua_get_visible_dom + wix_iab_snapshot 读取。" });
    const frame = await ensureFrame();
    const info = await frame.evaluate(() => ({
      url: location.href,
      loaded: window.didLoadDocumentServices,
      currentPageId: window.documentServices.pages.getCurrentPageId(),
      pageCount: window.documentServices.pages.getPagesData().length,
      lastSave: window.documentServices.getLastSaveInfo ? window.documentServices.getLastSaveInfo() : null
    }));
    return ok({ cdp: CDP_URL, editorUrl: editorPage ? editorPage.url() : (EDITOR_URL || 'inapp://in-app-browser'), frameUrl: frame.url(), ...info });
  } catch (e) { return fail(e); }
});

server.tool(
  "wix_open_editor",
  "打开或切换到 Studio 编辑器标签页（默认使用已配置的站点地址）。",
  { url: z.string().url().optional().describe("编辑器完整 URL；省略则使用默认站点") },
  async ({ url }) => {
    try {
      const hbOpen = await inappUiReady();
      if (hbOpen) return fail(new Error("桥模式下不需也不能由 MCP 新开/切换编辑器标签：请直接在豆包内置浏览器里打开目标 Studio 编辑器标签，再按 references/in-app-browser-runbook.md「零」注入客户端。"));
      await connect();
      const target = url || EDITOR_URL;
      if (!target) throw new Error(EDITOR_URL_HINT);
      if (!matchesEditorTarget(target, target)) throw new Error("请提供 Wix Studio 编辑器 URL");
      let page = choose(browser.contexts().flatMap(ctx=>ctx.pages()),null,target);
      if (!page) {
        const ctx = browser.contexts()[0];
        page = await newEditorTab(ctx);
        await page.goto(target, { waitUntil: "domcontentloaded", timeout: 90000 });
      }
      EDITOR_URL = target;
      editorPage = page;
      editorFrame = null;
      const frame = await ensureFrame();
      return ok({ opened: page.url(), frame: frame.url() });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_screenshot",
  "截取 Studio 编辑器当前窗口，返回 PNG（base64）。",
  { fullPage: z.boolean().optional().describe("是否整页截图，默认视口") },
  async ({ fullPage }) => {
    try {
      const hbShot = await inappUiReady();
      if (hbShot) return fail(new Error("wix_screenshot 需要 Playwright/CDP 的像素截图，内置浏览器桥不提供：请用 omni_device_use 的 tab.screenshot()；数据核对用 wix_measure / wix_sections_audit / wix_page_snapshot。"));
      await ensureFrame();
      let b64 = null;
      try {
        const cdp = await editorPage.context().newCDPSession(editorPage);
        const shot = await cdp.send("Page.captureScreenshot", {
          format: "png",
          fromSurface: true,
          captureBeyondViewport: !!fullPage
        });
        b64 = shot.data;
        await cdp.detach().catch(() => {});
      } catch {
        const buf = await editorPage.screenshot({
          fullPage: !!fullPage,
          type: "png",
          timeout: 120000,
          animations: "disabled",
          caret: "hide"
        });
        b64 = buf.toString("base64");
      }
      return {
        content: [
          { type: "text", text: `screenshot ${b64.length} base64 chars` },
          { type: "image", data: b64, mimeType: "image/png" }
        ]
      };
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 页面
// ---------------------------------------------------------------------------
server.tool("wix_list_pages", "列出全部页面：id、标题、slug、是否隐藏、是否可索引。", {}, async () => {
  try {
    const pages = await dsEval(`
      return ds.pages.getPagesData().map(p => ({
        id: p.id, title: p.title, slug: p.pageUriSEO,
        hidden: !!p.hidePage, indexable: p.indexable !== false,
        seoTitle: p.pageTitleSEO || '', description: p.descriptionSEO || '',
        isPopup: !!p.isPopup, underConstruction: !!p.underConstruction
      }));`);
    return ok(pages);
  } catch (e) { return fail(e); }
});

server.tool(
  "wix_get_page",
  "读取单个页面的完整设置（标题、slug、SEO、隐藏、索引）。",
  { pageId: z.string().describe("页面 id，例如 c1dmp") },
  async ({ pageId }) => {
    try {
      const data = await dsEval(`
        const d = ds.pages.data.get(${JSON.stringify(pageId)});
        return {
          id: d.id, title: d.title, slug: d.pageUriSEO, hidden: !!d.hidePage,
          indexable: d.indexable !== false, seoTitle: d.pageTitleSEO || '',
          description: d.descriptionSEO || '', keywords: d.metaKeywordsSEO || '',
          isPopup: !!d.isPopup, underConstruction: !!d.underConstruction,
          advancedSeoData: d.advancedSeoData || '',
          background: (() => { try { return ds.pages.background.get(d.id, 'desktop'); } catch (e) { return null; } })()
        };`);
      return ok(data);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_create_page",
  "新建空白页面，返回新页面 id。",
  { title: z.string().describe("页面标题") },
  async ({ title }) => {
    try {
      const res = await dsEval(`
        const r = ds.pages.add(${JSON.stringify(title)});
        await ds.waitForChangesAppliedAsync();
        const id = r && (r.id || r.pageId);
        if (id) {
          const d = ds.pages.data.get(id);
          ds.pages.data.update(id, { ...d, title: ${JSON.stringify(title)} });
          await ds.waitForChangesAppliedAsync();
        }
        return { ref: r, id };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_duplicate_page",
  "复制现有页面（含设计），可选设置新标题。",
  {
    sourcePageId: z.string().describe("被复制页面 id"),
    title: z.string().describe("新页面标题")
  },
  async ({ sourcePageId, title }) => {
    try {
      const res = await dsEval(`
        const r = ds.pages.duplicate(${JSON.stringify(sourcePageId)}, ${JSON.stringify(title)});
        await ds.waitForChangesAppliedAsync();
        const id = r && (r.id || r.pageId);
        if (id) {
          const d = ds.pages.data.get(id);
          ds.pages.data.update(id, { ...d, title: ${JSON.stringify(title)} });
          await ds.waitForChangesAppliedAsync();
        }
        return { ref: r, id, title: ${JSON.stringify(title)} };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_update_page",
  "更新页面标题、slug、SEO 标题/描述、隐藏与索引状态。",
  {
    pageId: z.string(),
    title: z.string().optional(),
    slug: z.string().optional().describe("URL slug，不含斜杠"),
    seoTitle: z.string().optional(),
    seoDescription: z.string().optional(),
    seoKeywords: z.string().optional(),
    hidden: z.boolean().optional(),
    indexable: z.boolean().optional()
  },
  async ({ pageId, title, slug, seoTitle, seoDescription, seoKeywords, hidden, indexable }) => {
    try {
      const patch = {};
      if (title !== undefined) patch.title = title;
      if (slug !== undefined) patch.pageUriSEO = slug;
      if (seoTitle !== undefined) patch.pageTitleSEO = seoTitle;
      if (seoDescription !== undefined) patch.descriptionSEO = seoDescription;
      if (seoKeywords !== undefined) patch.metaKeywordsSEO = seoKeywords;
      if (hidden !== undefined) patch.hidePage = hidden;
      if (indexable !== undefined) patch.indexable = indexable;
      const res = await dsEval(`
        const id = ${JSON.stringify(pageId)};
        const patch = ${JSON.stringify(patch)};
        const d = ds.pages.data.get(id);
        ds.pages.data.update(id, { ...d, ...patch });
        await ds.waitForChangesAppliedAsync();
        const now = ds.pages.data.get(id);
        return {
          id, title: now.title, slug: now.pageUriSEO, hidden: !!now.hidePage,
          indexable: now.indexable !== false, seoTitle: now.pageTitleSEO || '',
          description: now.descriptionSEO || ''
        };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_delete_page",
  "删除页面（不可撤销）。必须传 confirm=true。",
  { pageId: z.string(), confirm: z.boolean().describe("确认删除传 true") },
  async ({ pageId, confirm }) => {
    if (!confirm) return fail(new Error("删除页面需要 confirm=true"));
    try {
      const res = await dsEval(`
        const id = ${JSON.stringify(pageId)};
        ds.pages.remove(id);
        await sleep(2500);
        await ds.waitForChangesAppliedAsync();
        return { removed: id, pages: ds.pages.getPagesData().map(p => p.id) };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_navigate_page",
  "在编辑器中切换到指定页面并等待渲染。",
  { pageId: z.string() },
  async ({ pageId }) => {
    try {
      const res = await dsEval(`
        await (${waitForPage.toString()})(ds,${JSON.stringify(pageId)});
        await ds.waitForChangesAppliedAsync();
        return { currentPageId: ds.pages.getCurrentPageId() };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 内容 / 组件
// ---------------------------------------------------------------------------
server.tool(
  "wix_page_structure",
  "读取页面组件树（含文本预览），用于定位可编辑组件。",
  {
    pageId: z.string().optional().describe("省略则用当前页面"),
    maxDepth: z.number().int().min(1).max(8).optional().describe("默认 4"),
    textOnly: z.boolean().optional().describe("只返回带文本/图片/按钮的组件")
  },
  async ({ pageId, maxDepth, textOnly }) => {
    try {
      const res = await dsEval(`
        const pid = ${JSON.stringify(pageId || "")} || __curPage();
        const maxDepth = ${maxDepth || 4};
        const textOnly = ${textOnly ? "true" : "false"};
        const root = ds.pages.getReference(pid);
        function walk(ref, depth) {
          let type = '';
          try { type = ds.components.getType(ref); } catch (e) { type = ''; }
          let data = null;
          try { data = ds.components.data.get(ref); } catch (e) { }
          const node = { id: ref.id, type };
          if (data) {
            const t = data.text || (data.richText && data.richText.text);
            if (t) node.text = String(t).replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 120);
            if (data.image) node.image = { uri: data.image.uri, alt: data.image.alt };
            if (data.label) node.label = data.label;
            if (data.link) node.link = data.link;
          }
          if (depth < maxDepth) {
            let kids = [];
            try { kids = ds.components.getChildren(ref) || []; } catch (e) { }
            if (kids.length) node.children = kids.map(k => walk(k, depth + 1));
          }
          return node;
        }
        const tree = walk(root, 0);
        if (!textOnly) return tree;
        const prune = (n) => {
          const kids = (n.children || []).map(prune).filter(Boolean);
          if (n.text || n.image || n.label || kids.length) return { ...n, children: kids };
          return null;
        };
        return prune(tree);`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_list_components",
  "按类型筛选组件（Text/Image/Button 等），返回 id、类型与内容摘要。",
  {
    pageId: z.string().optional(),
    type: z.string().optional().describe("类型关键词，如 Text、Image、Button、Repeater"),
    limit: z.number().int().min(1).max(300).optional()
  },
  async ({ pageId, type, limit }) => {
    try {
      const res = await dsEval(`
        const pid = ${JSON.stringify(pageId || "")} || __curPage();
        const kw = ${JSON.stringify((type || "").toLowerCase())};
        const limit = ${limit || 100};
        const out = [];
        (function walk(ref, depth) {
          if (out.length >= limit || depth > 6) return;
          let t = '';
          try { t = ds.components.getType(ref); } catch (e) { }
          if (t && (!kw || t.toLowerCase().includes(kw))) {
            let d = null;
            try { d = ds.components.data.get(ref); } catch (e) { }
            const item = { id: ref.id, type: t };
            if (d) {
              const txt = d.text || (d.richText && d.richText.text);
              if (txt) item.text = String(txt).slice(0, 160);
              if (d.label) item.label = d.label;
              if (d.image) item.image = { uri: d.image.uri, alt: d.image.alt };
              if (d.link) item.link = d.link;
            }
            out.push(item);
          }
          let kids = [];
          try { kids = ds.components.getChildren(ref) || []; } catch (e) { }
          for (const k of kids) walk(k, depth + 1);
        })(ds.pages.getReference(pid), 0);
        return out;`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_get_component",
  "读取单个组件的数据与布局。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        let layout = null;
        try { layout = ds.components.layout.get(ref); } catch (e) { }
        return { id: ref.id, type: ds.components.getType(ref), data, layout };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_text",
  "每个原生文字组件只放一个标题或段落，可含行内样式。请先用 wix_validate_rich_text 检查。",
  { nativeLimitation,
    componentId: z.string(),
    html: z.string().describe("新的 HTML 文本")
  },
  async ({ componentId, html, nativeLimitation }) => {
    try {
      checkTextWrites([{componentId,html}],nativeLimitation);
      // 2.6.0：文字样式必须双写——把 html 首块级标签的内联样式镜像进组件级 style。
      // 用户之后在编辑器里进一次「编辑文字」，Wix 会按白名单重写 html（font:/color/margin 被洗），只有组件级这份能兜住。
      const mirror = textStylePropsFromHtml(html);
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        if (!data) throw new Error('组件不存在: ' + ref.id);
        const next = { ...data, text: ${JSON.stringify(html)} };
        if (data.richText && typeof data.richText === 'object') {
          next.richText = { ...data.richText, text: ${JSON.stringify(html)} };
        }
        ds.components.data.update(ref, next);
        await ds.waitForChangesAppliedAsync();
        const after = ds.components.data.get(ref);
        const mirror = ${JSON.stringify(mirror)};
        let mirrored = null;
        if (Object.keys(mirror).length) {
          try {
            const st = ds.components.style.get(ref);
            const stNext = JSON.parse(JSON.stringify(st));
            stNext.style = stNext.style || {};
            stNext.style.properties = { ...(stNext.style.properties || {}), ...mirror };
            ds.components.style.update(ref, stNext);
            await ds.waitForChangesAppliedAsync();
            mirrored = mirror;
          } catch (e) { mirrored = { error: String((e && e.message) || e).slice(0, 120) }; }
        }
        return { id: ref.id, text: after.text || (after.richText && after.richText.text), mirrored };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_texts",
  "整批检查文字结构后写入。标题、正文、单元格分组件，禁止富文本拼版。",
  { nativeLimitation,
    items: z.array(z.object({ componentId: z.string(), html: z.string() })).min(1)
  },
  async ({ items, nativeLimitation }) => {
    try {
      checkTextWrites(items,nativeLimitation);
      // 2.6.0：同 wix_set_text，逐条把内联样式镜像进组件级 style
      const mirrors = items.map((it) => textStylePropsFromHtml(it.html));
      const res = await dsEval(`
        const items = ${JSON.stringify(items)};
        const mirrors = ${JSON.stringify(mirrors)};
        const results = [];
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          const mirror = mirrors[i] || {};
          try {
            const ref = await __ref(it.componentId);
            const data = ds.components.data.get(ref);
            if (!data) throw new Error('组件不存在');
            const next = { ...data, text: it.html };
            if (data.richText && typeof data.richText === 'object') {
              next.richText = { ...data.richText, text: it.html };
            }
            ds.components.data.update(ref, next);
            let mirrored = null;
            if (Object.keys(mirror).length) {
              try {
                const st = ds.components.style.get(ref);
                const stNext = JSON.parse(JSON.stringify(st));
                stNext.style = stNext.style || {};
                stNext.style.properties = { ...(stNext.style.properties || {}), ...mirror };
                ds.components.style.update(ref, stNext);
                mirrored = mirror;
              } catch (e) { mirrored = { error: String((e && e.message) || e).slice(0, 120) }; }
            }
            results.push({ id: it.componentId, ok: true, mirrored });
          } catch (e) {
            results.push({ id: it.componentId, ok: false, error: e.message });
          }
        }
        await ds.waitForChangesAppliedAsync();
        return results;`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_find_images",
  "列出页面中的图片组件（含媒体 uri、alt、name）。",
  { pageId: z.string().optional() },
  async ({ pageId }) => {
    try {
      const res = await dsEval(`
        const pid = ${JSON.stringify(pageId || "")} || __curPage();
        const out = [];
        (function walk(ref, depth) {
          if (depth > 6 || out.length > 200) return;
          let t = '';
          try { t = ds.components.getType(ref); } catch (e) { }
          if (/Image|WPhoto/i.test(t)) {
            let d = null;
            try { d = ds.components.data.get(ref); } catch (e) { }
            if (d && d.image) out.push({ id: ref.id, type: t, ...d.image });
          }
          let kids = [];
          try { kids = ds.components.getChildren(ref) || []; } catch (e) { }
          for (const k of kids) walk(k, depth + 1);
        })(ds.pages.getReference(pid), 0);
        return out;`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_image",
  "替换图片组件的媒体 uri，可同时设置 alt/名称/尺寸。",
  {
    componentId: z.string(),
    uri: z.string().optional(),
    alt: z.string().optional(),
    name: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional()
  },
  async ({ componentId, uri, alt, name, width, height }) => {
    try {
      const patch = {};
      if (uri !== undefined) patch.uri = uri;
      if (alt !== undefined) patch.alt = alt;
      if (name !== undefined) patch.name = name;
      if (width !== undefined) patch.width = width;
      if (height !== undefined) patch.height = height;
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        if (!data) throw new Error('组件不存在');
        const next = {
          ...data,
          image: { ...(data.image || {}), ${uri !== undefined ? `uri: ${JSON.stringify(uri)},` : ""} ${alt !== undefined ? `alt: ${JSON.stringify(alt)},` : ""} ${name !== undefined ? `name: ${JSON.stringify(name)},` : ""} ${width !== undefined ? `width: ${width},` : ""} ${height !== undefined ? `height: ${height},` : ""} }
        };
        ds.components.data.update(ref, next);
        await ds.waitForChangesAppliedAsync();
        return { id: ref.id, image: ds.components.data.get(ref).image };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

function normalizeLink(link) {
  if (!link) return undefined;
  if (link.type) return link;
  if (!link.pageId && !link.url && !link.email && !link.phone) return undefined;
  if (link.pageId && !link.type) {
    const id = String(link.pageId).replace(/^#/, "");
    return { type: "PageLink", pageId: "#" + id, target: link.target || "_self" };
  }
  if (link.url && !link.type) {
    return { type: "ExternalLink", url: link.url, target: link.target || "_blank" };
  }
  if (link.email && !link.type) return { type: "EmailLink", email: link.email };
  if (link.phone && !link.type) return { type: "PhoneLink", phone: link.phone };
  return link;
}

server.tool(
  "wix_set_link",
  "设置组件链接（页面/外部 URL/邮箱/电话），可用于图片、按钮等。",
  {
    componentId: z.string(),
    pageId: z.string().optional(),
    url: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional(),
    raw: z.record(z.any()).optional().describe("直接传 Wix link 对象")
  },
  async ({ componentId, pageId, url, email, phone, raw }) => {
    try {
      const link = normalizeLink(raw || { pageId, url, email, phone });
      if (!link) throw new Error("需要 pageId/url/email/phone 或 raw 之一");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        if (!data) throw new Error('组件不存在');
        ds.components.data.update(ref, { ...data, link: ${JSON.stringify(link)} });
        await ds.waitForChangesAppliedAsync();
        return { id: ref.id, link: ds.components.data.get(ref).link };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_button",
  "设置按钮文字与链接。",
  {
    componentId: z.string(),
    label: z.string().optional(),
    pageId: z.string().optional(),
    url: z.string().optional(),
    email: z.string().optional(),
    phone: z.string().optional()
  },
  async ({ componentId, label, pageId, url, email, phone }) => {
    try {
      const link = normalizeLink({ pageId, url, email, phone });
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        if (!data) throw new Error('组件不存在');
        const next = { ...data };
        ${label !== undefined ? `next.label = ${JSON.stringify(label)};` : ""}
        ${link ? `next.link = ${JSON.stringify(link)};` : ""}
        ds.components.data.update(ref, next);
        await ds.waitForChangesAppliedAsync();
        const after = ds.components.data.get(ref);
        return { id: ref.id, label: after.label, link: after.link };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_layout",
  "移动或调整组件位置与尺寸。",
  {
    componentId: z.string(),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().optional(),
    height: z.number().optional()
  },
  async ({ componentId, x, y, width, height }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const cur = ds.components.layout.get(ref);
        const next = { ...cur };
        ${x !== undefined ? `next.x = ${x};` : ""}
        ${y !== undefined ? `next.y = ${y};` : ""}
        ${width !== undefined ? `next.width = ${width};` : ""}
        ${height !== undefined ? `next.height = ${height};` : ""}
        delete next.bounding;
        ds.components.layout.update(ref, next);
        await ds.waitForChangesAppliedAsync();
        return { id: ref.id, layout: ds.components.layout.get(ref) };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_duplicate_component",
  "复制组件（含子组件），返回新组件 id。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const parent = ds.components.getPage(ref);
        const r = ds.components.duplicate(ref, parent);
        await ds.waitForChangesAppliedAsync();
        return { source: ref.id, created: r };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_delete_component",
  "删除组件及其子组件，必须传 confirm=true。\n删除前会自动把该组件及其子树布局快照到 .state/layout-backups（删除本身无法用快照复原，快照只用于核对删除前的尺寸/位置）。",
  { componentId: z.string(), confirm: z.boolean() },
  async ({ componentId, confirm }) => {
    if (!confirm) return fail(new Error("删除组件需要 confirm=true"));
    try {
      const desc = await dsEval(`
        const root = await __ref(${JSON.stringify(componentId)});
        const ids = [];
        const stack = [root];
        while (stack.length) {
          const r = stack.pop();
          if (!r || !r.id) continue;
          ids.push(r.id);
          let kids = [];
          try { kids = ds.components.getChildren(r) || []; } catch (e) { }
          for (const k of kids) stack.push(k);
        }
        return ids;`);
      const backupFile = await snapshotLayout(desc, "delete");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        ds.components.remove(ref);
        await ds.waitForChangesAppliedAsync();
        return { removed: ref.id };`);
      return ok({ ...res, backupFile, snapshotted: desc.length });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 样式与布局
// ---------------------------------------------------------------------------
// 这些样式属性对富文本（WRichText）是"内联可见"的：写在 span/p 的 style 上。
// 只改组件级 style 会被内联样式覆盖（实测：调用成功但画布毫无变化），必须同步改写 HTML。
const INLINE_TEXT_PROPS = new Set([
  "color", "fontSize", "fontFamily", "fontWeight", "fontStyle",
  "textAlign", "lineHeight", "letterSpacing", "textDecoration"
]);

async function applyStylePatch(componentId, patch) {
  // 样式写入同样不进撤销历史，写前先快照
  const backupFile = await snapshotState([componentId], "style", "style");

  // 1) 读组件数据，判断是否富文本、需要同步哪些内联属性
  const before = await dsEval(`
    const ref = await __ref(${JSON.stringify(componentId)});
    const type = ds.components.getType(ref);
    let data = null;
    try { data = ds.components.data.get(ref); } catch (e) { }
    const isRich = /WRichText|StyledText/i.test(type || '') || (data && typeof data.text === 'string');
    return { id: ref.id, type, isRich: !!isRich, text: isRich && data ? (data.text || '') : '' };`);

  const textProps = {};
  for (const [k, v] of Object.entries(patch)) {
    if (INLINE_TEXT_PROPS.has(k) && v !== undefined && v !== null) textProps[k] = String(v);
  }

  let inline = null;
  if (before.isRich && Object.keys(textProps).length) {
    const r = patchInlineTextStyle(before.text, textProps);
    if (r.changed) {
      inline = { html: r.html, props: r.props };
      await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const data = ds.components.data.get(ref);
        const next = { ...data, text: ${JSON.stringify(r.html)} };
        if (data.richText && typeof data.richText === 'object') next.richText = { ...data.richText, text: ${JSON.stringify(r.html)} };
        ds.components.data.update(ref, next);
        await ds.waitForChangesAppliedAsync();`);
    }
  }

  // 2) 组件级样式照旧合并（对非富文本组件、以及布局类属性仍是主通道）
  const res = await dsEval(`
    const ref = await __ref(${JSON.stringify(componentId)});
    const style = JSON.parse(JSON.stringify(ds.components.style.get(ref)));
    style.style = style.style || {};
    style.style.properties = { ...(style.style.properties || {}), ...${JSON.stringify(patch)} };
    ds.components.style.update(ref, style);
    await ds.waitForChangesAppliedAsync();
    return { id: ref.id, style: ds.components.style.get(ref), effective:await (${renderedStyle.toString()})(ref.id,style.style.properties.bg) };`);

  const out = { ...res, backupFile };
  if (inline) {
    // 回读核对：内联样式是否真的写进去了
    const after = await dsEval(`
      const ref = await __ref(${JSON.stringify(componentId)});
      let d = null; try { d = ds.components.data.get(ref); } catch (e) { }
      return { text: d ? (d.text || '') : '' };`);
    out.inlinePatched = inline.props;
    out.inlineApplied = Object.fromEntries(
      Object.keys(textProps).map(k => [k, readInlineTextStyle(after.text, k)])
    );
  } else if (before.isRich && Object.keys(textProps).length) {
    out.note = "内联样式已是目标值，未重复写入";
  }
  return out;
}

server.tool(
  "wix_get_component_style",
  "读取组件样式（字体、颜色、背景、圆角、CSS）与设计数据。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const style = ds.components.style.get(ref);
        let design = null;
        try { design = ds.components.design.get(ref); } catch (e) { }
        return { id: ref.id, type: ds.components.getType(ref), style, design, effective:await (${renderedStyle.toString()})(ref.id,style?.style?.properties?.bg) };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_component_style",
  "通用样式覆盖：把 properties 合并进组件样式，适合背景、圆角、边框、阴影、$st-css 等。",
  {
    componentId: z.string(),
    properties: z.record(z.any()).describe("要覆盖的样式属性，如 {backgroundColor:'#000', cornerRadius:'20spx'}")
  },
  async ({ componentId, properties }) => {
    try {
      return ok(await applyStylePatch(componentId, properties));
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_text_style",
  "设置文本组件样式：颜色、字号、字体、粗细、对齐、行高、字距。",
  {
    componentId: z.string(),
    color: z.string().optional(),
    fontSize: z.string().optional().describe("如 40px"),
    fontFamily: z.string().optional(),
    fontWeight: z.string().optional().describe("如 400 / 700"),
    fontStyle: z.string().optional().describe("normal / italic"),
    textAlign: z.string().optional().describe("left / center / right"),
    lineHeight: z.string().optional().describe("如 1.4em"),
    letterSpacing: z.string().optional().describe("如 0em"),
    textDecoration: z.string().optional().describe("none / underline")
  },
  async ({ componentId, ...rest }) => {
    try {
      const patch = {};
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) patch[k] = v;
      if (!Object.keys(patch).length) throw new Error("至少提供一个样式参数");
      return ok(await applyStylePatch(componentId, patch));
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_section_background",
  "设置区块背景：纯色/透明度，或背景图片。",
  {
    componentId: z.string(),
    color: z.string().optional(),
    alpha: z.number().min(0).max(1).optional().describe("背景透明度，默认 1"),
    imageUri: z.string().optional().describe("媒体 uri，如 218c71_xxx~mv2.png"),
    imageAlt: z.string().optional(),
    imageWidth: z.number().optional(),
    imageHeight: z.number().optional(),
    fitting: z.string().optional().describe("fill / fit / tile"),
    align: z.string().optional().describe("center / top / bottom / left / right")
  },
  async ({ componentId, color, alpha, imageUri, imageAlt, imageWidth, imageHeight, fitting, align }) => {
    try {
      const stylePatch = {};
      if (color !== undefined) {
        stylePatch.bg = color;
        stylePatch["alpha-bg"] = String(alpha !== undefined ? alpha : 1);
      } else if (alpha !== undefined) {
        stylePatch["alpha-bg"] = String(alpha);
      }
      const designPatch = {};
      if (imageUri !== undefined) designPatch.imageUri = imageUri;
      if (imageAlt !== undefined) designPatch.imageAlt = imageAlt;
      if (imageWidth !== undefined) designPatch.imageWidth = imageWidth;
      if (imageHeight !== undefined) designPatch.imageHeight = imageHeight;
      if (fitting !== undefined) designPatch.fitting = fitting;
      if (align !== undefined) designPatch.align = align;
      if (!Object.keys(stylePatch).length && !Object.keys(designPatch).length) {
        throw new Error("至少提供 color/alpha/imageUri 之一");
      }
      const backupFile = await snapshotState([componentId], ["style", "design"], "sectionBg");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const stylePatch = ${JSON.stringify(stylePatch)};
        if (Object.keys(stylePatch).length) {
          const style = JSON.parse(JSON.stringify(ds.components.style.get(ref)));
          style.style = style.style || {};
          style.style.properties = { ...(style.style.properties || {}), ...stylePatch };
          ds.components.style.update(ref, style);
        }
        const dp = ${JSON.stringify(designPatch)};
        let design = null;
        try { design = JSON.parse(JSON.stringify(ds.components.design.get(ref) || {})); } catch (e) { }
        if (design && design.background && (Object.keys(dp).length || Object.keys(stylePatch).length)) {
          // Studio renders the color underlay from BackgroundMedia.
          if (stylePatch.bg !== undefined) design.background.color = stylePatch.bg;
          if (stylePatch["alpha-bg"] !== undefined) design.background.colorOpacity = Number(stylePatch["alpha-bg"]);
          if (dp.imageUri) {
            design.background.mediaRef = {
              ...(design.background.mediaRef || {}),
              uri: dp.imageUri,
              alt: dp.imageAlt || design.background.mediaRef?.alt || '',
              title: dp.imageAlt || design.background.mediaRef?.title || '',
              width: dp.imageWidth || design.background.mediaRef?.width,
              height: dp.imageHeight || design.background.mediaRef?.height
            };
          }
          if (dp.fitting) design.background.fittingType = dp.fitting;
          if (dp.align) design.background.alignType = dp.align;
          ds.components.design.update(ref, design);
        }
        await ds.waitForChangesAppliedAsync();
        return {
          id: ref.id,
          effective:await (${renderedStyle.toString()})(ref.id,stylePatch.bg),
          style: ds.components.style.get(ref).style.properties,
          design: (() => { try { return ds.components.design.get(ref).background; } catch (e) { return null; } })(),
          // 找出覆盖该区块背景的 global.css 规则（这些规则用 !important 压过 Wix 原生背景）
          cssOverride: (() => {
            const out = [];
            try {
              for (const sheet of document.styleSheets) {
                let rules = [];
                try { rules = sheet.cssRules || []; } catch (e) { continue; }
                for (const r of rules) {
                  const t = r.cssText || '';
                  if (!t.includes(${JSON.stringify(componentId)}) || !t.includes('colorUnderlay')) continue;
                  if (!/!important/.test(t)) continue;
                  out.push({ selector: (r.selectorText || '').slice(0, 200), style: t.slice(0, 300) });
                }
              }
            } catch (e) { }
            return out.slice(0, 6);
          })()
        };`);
      const out = { ...res, backupFile };
      // 关键提示：写进数据 ≠ 渲染出来。global.css 的 !important 规则会压住原生背景色。
      const eff = res.effective || {};
      if (color !== undefined && eff.colorMatches === false) {
        out.warning = "背景色已写入组件数据，但实际渲染的颜色不一致——通常是被 global.css 里针对该区块 colorUnderlay 的 !important 规则覆盖了。请用 wix_css_get 查看并用 wix_css_set 删改这些规则，否则页面上看不到你设的颜色。";
        if (res.cssOverride && res.cssOverride.length) {
          out.cssOverrideCount = res.cssOverride.length;
          out.hint = "已定位到 " + res.cssOverride.length + " 条覆盖规则（见 cssOverride），改它们才能真正生效。";
        }
      }
      return ok(out);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_page_background",
  "设置页面背景：颜色（支持 {color_11} 或十六进制），可选背景图片。",
  {
    pageId: z.string(),
    color: z.string().optional(),
    imageUri: z.string().optional(),
    imageAlt: z.string().optional(),
    fitting: z.string().optional(),
    align: z.string().optional(),
    device: z.enum(["desktop", "mobile"]).optional()
  },
  async ({ pageId, color, imageUri, imageAlt, fitting, align, device }) => {
    try {
      if (color === undefined && imageUri === undefined) throw new Error("至少提供 color 或 imageUri");
      const dev = device || "desktop";
      const backupFile = await snapshotState([pageId], "pageBg", "pageBg");
      const res = await dsEval(`
        const id = ${JSON.stringify(pageId)};
        const dev = ${JSON.stringify(dev)};
        const data = ds.pages.data.get(id);
        const pb = JSON.parse(JSON.stringify(data.pageBackgrounds || {}));
        const cur = pb[dev] || {
          custom: true,
          ref: { type: 'BackgroundMedia', alignType: 'top', fittingType: 'fill', scrollType: 'fixed' }
        };
        const ref = { ...(cur.ref || {}) };
        ${color !== undefined ? `ref.color = ${JSON.stringify(color)};` : ""}
        ${imageUri !== undefined ? `ref.mediaRef = { ...(ref.mediaRef || {}), uri: ${JSON.stringify(imageUri)}, alt: ${JSON.stringify(imageAlt || "")}, title: ${JSON.stringify(imageAlt || "")} };` : ""}
        ${fitting !== undefined ? `ref.fittingType = ${JSON.stringify(fitting)};` : ""}
        ${align !== undefined ? `ref.alignType = ${JSON.stringify(align)};` : ""}
        cur.ref = ref;
        pb[dev] = cur;
        ds.pages.data.update(id, { ...data, pageBackgrounds: pb });
        await ds.waitForChangesAppliedAsync();
        return { pageId: id, device: dev, background: ds.pages.background.get(id, dev) };`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_theme_color",
  "修改站点主题色板中的某个颜色（会影响引用该色的所有组件）。",
  {
    colorId: z.string().describe("如 color_11、color_18"),
    color: z.string().describe("十六进制颜色，如 #00F8F8")
  },
  async ({ colorId, color }) => {
    try {
      const backupFile = await snapshotState([colorId], "theme", "theme");
      const res = await dsEval(`
        const all = ds.theme.colors.getAll();
        const id = ${JSON.stringify(colorId)};
        if (!(id in all)) throw new Error('未知颜色 id: ' + id);
        const next = { ...all };
        next[id] = ${JSON.stringify(color)};
        ds.theme.colors.update(next);
        await ds.waitForChangesAppliedAsync();
        return { colorId: ${JSON.stringify(colorId)}, color: ds.theme.colors.get(${JSON.stringify(colorId)}) };`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_button_style",
  "调整 StylableButton 的文字色、背景色、边框色与圆角（改写 $st-css）。",
  {
    componentId: z.string(),
    textColor: z.string().optional(),
    backgroundColor: z.string().optional(),
    borderColor: z.string().optional(),
    borderRadius: z.string().optional().describe("如 50px")
  },
  async ({ componentId, textColor, backgroundColor, borderColor, borderRadius }) => {
    try {
      const backupFile = await snapshotState([componentId], "style", "buttonStyle");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const style = JSON.parse(JSON.stringify(ds.components.style.get(ref)));
        let css = (style.style.properties || {})['$st-css'] || '';
        if (!css) throw new Error('该组件没有 $st-css 样式');
        function patchBlock(source, sel, fn) {
          const at = source.indexOf(sel + '{');
          if (at < 0) return source;
          const open = at + sel.length;
          const close = source.indexOf('}', open);
          if (close < 0) return source;
          return source.slice(0, open + 1) + fn(source.slice(open + 1, close)) + source.slice(close);
        }
        ${textColor !== undefined ? `css = patchBlock(css, '.root::label', b => b.replace(/color:\\s*[^;}]+/, 'color: ${textColor}'));` : ""}
        ${backgroundColor !== undefined ? `css = patchBlock(css, '.root', b => b.replace(/background:\\s*[^;}]+/, 'background: ${backgroundColor}'));` : ""}
        ${borderColor !== undefined ? `css = patchBlock(css, '.root', b => b.replace(/border:\\s*[^;}]+/, 'border: 1px solid ${borderColor}'));` : ""}
        ${borderRadius !== undefined ? `css = patchBlock(css, '.root', b => b.replace(/border-radius:\\s*[^;}]+/, 'border-radius: ${borderRadius}'));` : ""}
        style.style.properties['$st-css'] = css;
        ds.components.style.update(ref, style);
        await ds.waitForChangesAppliedAsync();
        return { id: ref.id, effective:await (${renderedStyle.toString()})(ref.id,${JSON.stringify(backgroundColor??null)}), css: ds.components.style.get(ref).style.properties['$st-css'] };`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_list_sections",
  "列出页面的顶层区块（Section）及其位置、尺寸、背景。",
  { pageId: z.string().optional() },
  async ({ pageId }) => {
    try {
      const res = await dsEval(`
        const pid = ${JSON.stringify(pageId || "")} || __curPage();
        const root = ds.pages.getReference(pid);
        const kids = ds.components.getChildren(root) || [];
        const out = [];
        for (const k of kids) {
          let type = ''; try { type = ds.components.getType(k); } catch (e) { }
          if (!/Section/i.test(type)) continue;
          let layout = null; try { layout = ds.components.layout.get(k); } catch (e) { }
          let background = null;
          try {
            const d = ds.components.design.get(k);
            if (d && d.background) background = {
              uri: d.background.mediaRef && d.background.mediaRef.uri,
              color: d.background.color
            };
          } catch (e) { }
          let style = null;
          try { style = ds.components.style.get(k).style.properties; } catch (e) { }
          out.push({ id: k.id, type, layout, background, style });
        }
        return out;`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_copy_section",
  "把某个区块（含子组件）复制到目标页面，返回新区块 id。",
  {
    sourceComponentId: z.string(),
    targetPageId: z.string()
  },
  async ({ sourceComponentId, targetPageId }) => {
    try {
      const res = await dsEval(`
        const src = await __ref(${JSON.stringify(sourceComponentId)});
        const target = ds.pages.getReference(${JSON.stringify(targetPageId)});
        const r = ds.components.duplicate(src, target);
        await ds.waitForChangesAppliedAsync();
        const kids = ds.components.getChildren(target) || [];
        return { created: r, targetPageId: ${JSON.stringify(targetPageId)}, sectionCount: kids.length };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_add_section",
  "向页面追加一个区块：从来源页面复制指定序号的 Section（默认首页第 1 个区块）。\n注意：复制出来的新区块与源区块 gridArea 相同，会叠在同一位置（页面不增高）。返回后必须立刻用 wix_reorder_sections 把新区块排开，否则所有新区块互相重叠。",
  {
    pageId: z.string().describe("目标页面 id"),
    fromPageId: z.string().optional().describe("来源页面 id，默认首页"),
    index: z.number().int().min(0).optional().describe("来源页面区块序号，默认 0")
  },
  async ({ pageId, fromPageId, index }) => {
    try {
      const res = await dsEval(`
        const targetId = ${JSON.stringify(pageId)};
        const sourceId = ${JSON.stringify(fromPageId || "")} || ds.homePage.get();
        const idx = ${index || 0};
        const raw = ds.components.getChildren(ds.pages.getReference(sourceId)) || [];
        const kids = raw.filter(k => {
          try { return /Section/i.test(ds.components.getType(k)); } catch (e) { return false; }
        });
        if (!kids.length) throw new Error('来源页面没有可复制的区块: ' + sourceId);
        const src = kids[idx];
        if (!src) throw new Error('来源页面区块序号越界: ' + idx + '（共 ' + kids.length + ' 个）');
        const r = ds.components.duplicate(src, ds.pages.getReference(targetId));
        await ds.waitForChangesAppliedAsync();
        // 复制出来的区块 gridArea 与源区块相同 → 会叠在一起，这里回读它的行号以便提示
        let area = null;
        try { const l = ds.responsiveLayout.get(r); area = l && l.itemLayout && l.itemLayout.gridArea || null; } catch (e) { }
        const all = (ds.components.getChildren(ds.pages.getReference(targetId)) || []).map(k => k.id);
        return {
          created: r, sourcePageId: sourceId, targetPageId: targetId,
          targetSectionCount: all.length, gridArea: area, order: all,
          warning: '新区块与源区块 gridArea 相同，当前与它重叠。请立刻用 wix_reorder_sections 重排（把全部区块 id 按期望顺序传入），否则区块会叠在一起。'
        };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_get_responsive_layout",
  "读取 Studio 响应式布局数据（itemLayout 边距/对齐、componentLayout 尺寸）。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const layout = ds.responsiveLayout.get(ref);
        let measured = null;
        try { measured = ds.responsiveLayout.measure(ref); } catch (e) { }
        return { id: ref.id, type: ds.components.getType(ref), layout, measured };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_update_responsive_layout",
  "修改响应式布局：外边距、对齐、宽高。用于修复文字溢出、负边距导致的遮挡。\n写入前会自动把该组件完整布局快照到 .state/layout-backups（responsiveLayout.update 不进编辑器撤销历史，改错只能靠 wix_layout_restore 回滚）。",
  {
    componentId: z.string(),
    marginTop: z.number().optional(),
    marginBottom: z.number().optional(),
    marginLeft: z.number().optional(),
    marginRight: z.number().optional(),
    alignSelf: z.enum(["start", "center", "end", "stretch"]).optional(),
    justifySelf: z.enum(["start", "center", "end", "stretch"]).optional(),
    heightPx: z.number().optional(),
    heightAuto: z.boolean().optional(),
    widthPercent: z.number().optional(),
    minHeightPx: z.number().optional(),
    hidden: z.boolean().optional().describe("隐藏/显示该组件（写入 componentLayout.hidden）")
  },
  async ({ componentId, marginTop, marginBottom, marginLeft, marginRight, alignSelf, justifySelf, heightPx, heightAuto, widthPercent, minHeightPx, hidden }) => {
    try {
      const patch = { marginTop, marginBottom, marginLeft, marginRight, alignSelf, justifySelf, heightPx, heightAuto, widthPercent, minHeightPx, hidden };
      const backupFile = await snapshotLayout([componentId], "layout");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const p = ${JSON.stringify(patch)};
        const layout = ds.responsiveLayout.get(ref);
        layout.itemLayout = layout.itemLayout || {};
        layout.itemLayout.margins = layout.itemLayout.margins || {};
        const setM = (k, v) => { if (v !== null && v !== undefined) layout.itemLayout.margins[k] = { type: 'spx', value: v }; };
        setM('top', p.marginTop); setM('bottom', p.marginBottom); setM('left', p.marginLeft); setM('right', p.marginRight);
        if (p.alignSelf) layout.itemLayout.alignSelf = p.alignSelf;
        if (p.justifySelf) layout.itemLayout.justifySelf = p.justifySelf;
        layout.componentLayout = layout.componentLayout || {};
        if (p.heightAuto) layout.componentLayout.height = { type: 'auto' };
        else if (p.heightPx !== null && p.heightPx !== undefined) layout.componentLayout.height = { type: 'px', value: p.heightPx };
        if (p.widthPercent !== null && p.widthPercent !== undefined) layout.componentLayout.width = { type: 'percentage', value: p.widthPercent };
        if (p.minHeightPx !== null && p.minHeightPx !== undefined) layout.componentLayout.minHeight = { type: 'px', value: p.minHeightPx };
        if (p.hidden !== null && p.hidden !== undefined) layout.componentLayout.hidden = !!p.hidden;
        ds.responsiveLayout.update(ref, layout);
        await ds.waitForChangesAppliedAsync();
        await sleep(600);
        const after = ds.responsiveLayout.get(ref);
        const el = document.getElementById(ref.id);
        const rect = el ? (() => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), left: Math.round(b.left), width: Math.round(b.width), height: Math.round(b.height) }; })() : null;
        return { id: ref.id, layout: after, rect };`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_mobile_section_recipe",
  "手机端区块配方：文字与按钮居中、增加留白、首图在上文字在下。仅作用于指定区块。调用前切到手机画布。",
  {
    sectionId: z.string().regex(/^comp-[\w-]+$/),
    recipe: z.enum(["center", "spacing", "image-above"]),
    paddingTop: z.number().int().min(0).max(200).optional(),
    paddingBottom: z.number().int().min(0).max(200).optional(),
    contentId: z.string().regex(/^comp-[\w-]+$/).optional(),
    zoomPercent: z.number().int().min(100).max(180).default(100),
    focusPercent: z.number().int().min(0).max(100).default(65),
    dryRun: z.boolean().default(false)
  },
  async args => {
    if (args.recipe === "image-above" && !args.contentId) return fail(new Error("image-above 需要区块内的文字容器 contentId"));
    let backupFile, cssBackup;
    try {
      const before = await dsEval(`
        const a=${JSON.stringify(args)}, el=document.getElementById(a.sectionId);
        if(innerWidth>750 || !el?.matches("main > section") || !el.getBoundingClientRect().height) throw Error("请切到手机画布并指定可见区块");
        const w=ds.wixCode.fileSystem, root=w.getRoots().styles;
        const file=root&&Object.values(await w.getChildren(root)).find(x=>x.name==="global.css");
        if(a.recipe!=="spacing"&&!file) throw Error("站点没有 styles/global.css");
        if(a.contentId&&!el.contains(document.getElementById(a.contentId))) throw Error("文字容器不在指定区块");
        return { css:file?String(await w.readFile(file)):null };
      `);
      if (!args.dryRun) backupFile = await snapshotState([args.sectionId, ...(args.contentId ? [args.contentId] : [])], "layout", "mobile-recipe");
      if (!args.dryRun && args.recipe !== "spacing") {
        cssBackup = path.join(STATE_DIR, "mobile-recipe-" + Date.now() + ".css");
        fs.writeFileSync(cssBackup, before.css, { flag: "wx" });
      }
      const result = await dsEval(String.raw`
        const a=${JSON.stringify(args)}, oldCss=${JSON.stringify(before.css)};
        const ranges=ds.breakpoints.get(ds.pages.getReference(__curPage()));
        const variant=ranges?.pointers[ranges.values.findIndex(x=>x.max===750)];
        if(!variant) throw Error("未找到手机断点");
        const base=id=>({id,type:"DESKTOP"});
        const ref=id=>ds.variants.getPointerWithVariants(base(id),variant);
        const section=document.getElementById(a.sectionId);
        if(!section?.matches("main > section") || innerWidth>750) throw Error("区块或画布已变化");
        const px=value=>({type:"px",value});
        const layout=structuredClone(ds.responsiveLayout.get(ref(a.sectionId)));
        if(!layout?.containerLayout) throw Error("区块没有可编辑的手机布局");
        const scope='main > section:has(> [data-motion-part="BG_LAYER '+a.sectionId+'"])';
        let rules="";
        if(a.recipe==="center"){
          rules=scope+' :is(h1,h2,h3,h4,p) {text-align:center !important;}\n'+scope+
            ' div:has(> a [data-testid="stylablebutton-label"], > a[data-testid="linkElement"]) {align-self:center !important;justify-self:center !important;margin-inline:auto !important;}';
        } else {
          layout.containerLayout.padding ||= {};
          layout.containerLayout.padding.top=px(a.paddingTop??36);
          layout.containerLayout.padding.bottom=px(a.paddingBottom??36);
        }
        let group;
        if(a.recipe==="image-above"){
          const image=ds.components.design.get(base(a.sectionId))?.background?.mediaRef;
          if(!image?.uri || !/^[\w~.-]+$/.test(image.uri) || !image.width || !image.height) throw Error("区块需要原生 Wix 横幅图片");
          if(layout.containerLayout.rows?.length!==1) throw Error("上图下文配方需要单行区块");
          group=structuredClone(ds.responsiveLayout.get(ref(a.contentId)));
          if(!group?.itemLayout) throw Error("文字容器需要手机布局");
          layout.componentLayout.minHeight=px(0);
          layout.containerLayout.rows[0]={type:"MinMaxSize",min:{type:"maxContent"},max:{type:"auto"}};
          layout.containerLayout.padding.top={type:"percentage",value:image.height/image.width*a.zoomPercent};
          group.itemLayout.alignSelf="start";
          group.itemLayout.margins ||= {};
          group.itemLayout.margins.top=px(a.paddingTop??28);
          const layer=scope+' > [data-hook="bgLayers"]';
          rules=layer+' {background:#09131c url("https://static.wixstatic.com/media/'+image.uri+'") '+a.focusPercent+'% top / '+a.zoomPercent+'% auto no-repeat !important;}\n'+
            layer+' > [data-motion-part^="BG_MEDIA"] {visibility:hidden !important;}';
        }
        if(a.dryRun) return { dryRun:true,width:innerWidth,sectionId:a.sectionId,recipe:a.recipe,padding:layout.containerLayout.padding,rules };
        if(rules){
          const w=ds.wixCode.fileSystem, f=Object.values(await w.getChildren(w.getRoots().styles)).find(x=>x.name==="global.css");
          if(String(await w.readFile(f))!==oldCss) throw Error("global.css 已被其他操作更新");
          const marker="/* wix-mobile-recipe "+a.sectionId+" "+a.recipe+" */",end="/* end "+a.sectionId+" "+a.recipe+" */";
          const start=oldCss.indexOf(marker), stop=oldCss.indexOf(end,start);
          if(start>=0&&stop<start) throw Error("旧配方缺少结束标记");
          const remaining=start<0?oldCss:oldCss.slice(0,start)+oldCss.slice(stop+end.length);
          await w.writeFile(f,remaining.trimEnd()+"\n\n"+marker+"\n@media (max-width:750px) {\n"+rules+"\n}\n"+end+"\n");
          await w.flush();await ds.customCSS.refresh();
        }
        if(a.recipe!=="center") await ds.responsiveLayout.update(ref(a.sectionId),layout);
        if(group) await ds.responsiveLayout.update(ref(a.contentId),group);
        await ds.waitForChangesAppliedAsync();
        const heading=section.querySelector("h1,h2,h3");
        return { width:innerWidth,height:Math.round(section.getBoundingClientRect().height),
          headingAlign:heading&&getComputedStyle(heading).textAlign,
          backgroundSize:getComputedStyle(section.querySelector('[data-hook="bgLayers"]')||section).backgroundSize,
          padding:ds.responsiveLayout.get(ref(a.sectionId))?.containerLayout?.padding };
      `);
      return ok({ ...result, backupFile: backupFile || null, cssBackup: cssBackup || null });
    } catch (error) {
      return fail(new Error(error.message + (backupFile ? "；布局备份：" + backupFile : "") + (cssBackup ? "；CSS 备份：" + cssBackup : "")));
    }
  }
);


server.tool(
  "wix_resize_buttons",
  "批量调整当前画布断点中的按钮宽度。自动备份，回读配置和画布尺寸，并检查文字留白。saveDraft=true 时仅在全部验证通过后请求保存草稿。",
  {
    buttons: z.array(z.object({
      componentId: z.string().min(1),
      widthPx: z.number().finite().int().min(44).max(600)
    })).min(1).max(20),
    breakpoint: z.enum(["mobile", "tablet", "desktop"]),
    saveDraft: z.boolean().default(false)
  },
  async ({ buttons, breakpoint, saveDraft }) => {
    const ids = buttons.map(button => button.componentId);
    if (new Set(ids).size !== ids.length) return fail(new Error("组件 ID 不可重复"));
    let backupFile;
    try {
      backupFile = await snapshotState(ids, "layout", "resize-buttons");
      const result = await dsEval(`
        const requested = ${JSON.stringify(buttons)};
        const expected = ${JSON.stringify(breakpoint)};
        const width = innerWidth;
        const active = width <= 750 ? "mobile" : width <= 1000 ? "tablet" : "desktop";
        if (active !== expected) throw new Error("画布当前为 " + active + "，请先切换至 " + expected);
        const ranges = ds.breakpoints.get(ds.pages.getReference(__curPage()));
        const variant = ranges?.pointers[ranges.values.findIndex(x => x.max === (active === "mobile" ? 750 : 1000))];
        if (active !== "desktop" && !variant) throw new Error("找不到相应断点");
        function measure(id) {
          const el = document.getElementById(id);
          const anchor = el?.querySelector("a,button");
          if (!anchor || !anchor.getBoundingClientRect().width) return null;
          const box = anchor.getBoundingClientRect();
          const label = anchor.querySelector('[data-testid="stylablebutton-label"]') || anchor;
          const range = document.createRange();
          range.selectNodeContents(label);
          const line = range.getBoundingClientRect();
          return { width: Math.round(box.width), left: Math.round(line.left - box.left),
            right: Math.round(box.right - line.right), href: anchor.getAttribute("href") };
        }
        const plan = [];
        for (const item of requested) {
          const ref = await __ref(item.componentId);
          const ptr = active === "desktop" ? ref : ds.variants.getPointerWithVariants(ref, variant);
          const layout = ds.responsiveLayout.get(ptr);
          const before = measure(item.componentId);
          if (!layout || !before || !/button/i.test(ds.components.getType(ref))) {
            throw new Error("找不到可见按钮或该断点的按钮布局：" + item.componentId);
          }
          plan.push({ ...item, ptr, layout, before });
        }
        const results = [];
        for (const item of plan) {
          try {
            const previous = item.layout.componentLayout?.width;
            const changed = previous?.type !== "px" || previous?.value !== item.widthPx;
            if (changed) {
              const next = structuredClone(item.layout);
              next.componentLayout ||= {};
              next.componentLayout.width = { type: "px", value: item.widthPx };
              await ds.responsiveLayout.update(item.ptr, next);
              await ds.waitForChangesAppliedAsync();
              await sleep(150);
            }
            const stored = ds.responsiveLayout.get(item.ptr)?.componentLayout?.width;
            const after = measure(item.componentId);
            const verified = stored?.type === "px" && stored.value === item.widthPx &&
              !!after && Math.abs(after.width - item.widthPx) <= 2 &&
              after.left >= 0 && after.right >= 0 && after.href === item.before.href;
            results.push({ componentId: item.componentId, changed, verified, before: item.before, after, stored });
          } catch (error) {
            results.push({ componentId: item.componentId, verified: false, error: error.message });
          }
        }
        return { breakpoint: active, canvasWidth: innerWidth, results };
      `);
      const verified = result.results.every(item => item.verified);
      if (saveDraft && verified) await dsEval(`await ds.waitForChangesAppliedAsync(); await ds.save(); return true;`);
      return ok({ ...result, backupFile, verified, saveRequested: saveDraft && verified, persistenceVerified: false });
    } catch (e) {
      return fail(new Error(e.message + (backupFile ? "。布局备份：" + backupFile : "")));
    }
  }
);


// ---- 断点级布局（手机/平板）-----------------------------------------------
// 实测结论（2026-12-11）：
// 1) 断点布局不在 ds.responsiveLayout.get(桌面ref) 里，而在 serialize().scopedLayouts[变体id]。
// 2) 唯一可写入口是 ds.components.layout.update(变体指针, 完整布局)；
//    变体指针必须用 ds.components.variants.getPointer(ref,{id,type:'variants',pageId}) 构造。
// 3) 部分断点被 pin 住时会静默吞掉写入（返回值 null、数据不变），必须先 ds.responsiveLayout.unpin(变体指针)。
// 4) ds.deviceType.get() 恒为 DESKTOP，与画布当前断点无关，不能用来判断上下文。
server.tool(
  "wix_get_breakpoint_layout",
  "读取组件在各断点（手机 ≤750、平板 ≤1000）的真实布局。桌面数据用 wix_get_responsive_layout。用于排查手机端固定行高造成的空白。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const pageId = ref.pageId || __curPage();
        let ser = null;
        try { ser = ds.components.serialize(ref); } catch (e) { }
        const referred = (ser && ser.referredVariants) || {};
        let affecting = {};
        try { affecting = ds.components.variants.getAllAffectingVariantsGroupedByVariantType(ref) || {}; } catch (e) { }
        const groups = [];
        for (const k of Object.keys(affecting)) for (const v of (affecting[k] || [])) groups.push(v);

        const brief = (l) => l ? {
          minHeight: l.componentLayout && l.componentLayout.minHeight,
          height: l.componentLayout && l.componentLayout.height,
          hidden: l.componentLayout && l.componentLayout.hidden,
          rows: l.containerLayout && l.containerLayout.rows,
          columns: l.containerLayout && l.containerLayout.columns,
          padding: l.containerLayout && l.containerLayout.padding,
          alignSelf: l.itemLayout && l.itemLayout.alignSelf
        } : null;

        const out = {};
        const seen = {};
        const addOne = (vref) => {
          if (!vref || !vref.id || seen[vref.id]) return;
          seen[vref.id] = 1;
          const range = (referred[vref.id] && referred[vref.id].data) || null;
          const label = range ? (range.min + '-' + range.max) : vref.id;
          let layout = null, err = null;
          try {
            const ptr = ds.components.variants.getPointer(ref, { id: vref.id, type: 'variants', pageId });
            layout = ds.responsiveLayout.get(ptr);
          } catch (e) { err = String(e && e.message || e); }
          out[label] = { variantId: vref.id, canvasSize: range && range.canvasSize || null, layout: brief(layout), error: err };
        };
        for (const v of groups) addOne(v);
        for (const k of Object.keys(referred)) addOne({ id: k, type: 'variants', pageId });

        const desk = ds.responsiveLayout.get(ref);
        return {
          id: ref.id,
          pageId,
          desktop: brief(desk),
          breakpoints: out,
          storedScopedLayouts: ser && ser.scopedLayouts ? Object.keys(ser.scopedLayouts) : []
        };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_update_breakpoint_layout",
  "dryRun 预检继承来源，createMissing 配合 variantId 创建独立布局。默认跳过继承项。按断点写布局（修复手机端固定行高/多余空白的唯一可行路径）。\nrowsAuto=true 保留行数并恢复内容自适应；rowMinPx 按原行顺序更新最小高度，null 保留该行；minHeightPx=0 清掉固定最小高。\n不传 variantId 则同时写入该组件所有非桌面断点。写入前自动快照。",
  {
    componentId: z.string(),
    variantId: z.string().optional(),
    dryRun: z.boolean().optional(), createMissing: z.boolean().optional(),
    rowsAuto: z.boolean().optional(),
    rowMinPx: z.array(z.number().finite().nonnegative().nullable()).min(1).optional(),
    minHeightPx: z.number().optional(),
    heightAuto: z.boolean().optional(),
    alignSelf: z.enum(["start", "center", "end", "stretch"]).optional()
  },
  async (args) => {
    let backupFile;
    try {
      if(args.rowsAuto&&args.rowMinPx)throw Error("rowsAuto 与 rowMinPx 不能同时使用");
      if(args.createMissing&&!args.variantId)throw Error("createMissing requires variantId");
      if(!args.dryRun&&!args.rowsAuto&&!args.rowMinPx&&!args.heightAuto&&!args.alignSelf&&args.minHeightPx==null)throw Error("No layout changes requested");
      const preview=await runBreakpoint(args);
      const targets=preview.results.filter(x=>!x.error);
      if(args.dryRun||!targets.length||preview.results.some(x=>x.error&&x.before)){
        return ok({...preview,dryRun:!!args.dryRun,written:false});
      }
      ensureState();
      const siteId=identity(editorPage.url())?.siteId;
      if(!siteId)throw Error("Cannot identify site");
      backupFile=path.join(LAYOUT_DIR,Date.now()+"-breakpoint.json");
      const snap={kind:"breakpoint",siteId,savedAt:new Date().toISOString(),pageId:preview.pageId,canvasWidth:preview.canvasWidth,
        items:{[args.componentId]:{found:true,targets}}};
      fs.writeFileSync(backupFile,JSON.stringify(snap,null,2),{flag:"wx"});
      const result=await runBreakpoint(args,snap);
      result.results.push(...preview.results.filter(x=>x.error));
      return ok({...result,backupFile});
    } catch(e){return fail(backupFile?Error(e.message+" | backup: "+backupFile):e)}
  }
);

async function runBreakpoint(args,snap=null,restore=false){
  await ensureFrame();
  if(snap&&snap.siteId!==identity(editorPage.url())?.siteId)throw Error("Snapshot site mismatch");
  const plan=snap?.items[args.componentId]?.targets;
  if(snap&&!plan?.length)throw Error("Invalid breakpoint snapshot");
  return dsEval(`
    const found=await __findRef(${JSON.stringify(args.componentId)});
    if(!found||found.pageId!==__curPage()||found.pageId!==(${JSON.stringify(snap?.pageId??null)}||found.pageId))throw Error("Open the target page first");
    return await (${breakpointEdit.toString()})(ds,found.ref,found.pageId,${JSON.stringify(args)},${JSON.stringify(plan??null)},${restore});
  `);
}

// ---- 断点级样式（手机/平板）-----------------------------------------------
// 实测结论（2026-12-11，同一站点对照验证）：
//   style 通道在断点层级「可写且立即生效」——components.style.update(变体指针, style)
//   改 fontSize / textAlign 后 DOM 立刻变化，且不影响桌面。
//   但 design 通道相反：components.design.update(变体指针, design) 数据写得进去，
//   DOM 完全不响应（连 background.color 都不生效）。背景图相关改动只能走桌面 ref，
//   会同时影响所有断点。这个不对称是本工具存在的原因。
server.tool(
  "wix_update_breakpoint_style",
  "按断点改文字样式（手机/平板独立生效，不影响桌面）。改字号、颜色、对齐、字重、行高。\n注意：背景图/填充方式（design）不支持断点级修改，改了不生效，只能走 wix_set_section_background 全局改。",
  {
    componentId: z.string(),
    variantId: z.string().optional(),
    fontSize: z.string().optional().describe("如 24px"),
    color: z.string().optional(),
    textAlign: z.enum(["left", "center", "right", "justify"]).optional(),
    fontWeight: z.string().optional(),
    lineHeight: z.string().optional().describe("如 1.4em"),
    letterSpacing: z.string().optional()
  },
  async ({ componentId, variantId, fontSize, color, textAlign, fontWeight, lineHeight, letterSpacing }) => {
    try {
      const backupFile = await snapshotState([componentId], ["style"], "breakpointStyle");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const pageId = ref.pageId || __curPage();
        const wantVariant = ${JSON.stringify(variantId || "")};
        const patch = {
          fontSize: ${JSON.stringify(fontSize || "")},
          color: ${JSON.stringify(color || "")},
          textAlign: ${JSON.stringify(textAlign || "")},
          fontWeight: ${JSON.stringify(fontWeight || "")},
          lineHeight: ${JSON.stringify(lineHeight || "")},
          letterSpacing: ${JSON.stringify(letterSpacing || "")}
        };

        let ser = null;
        try { ser = ds.components.serialize(ref); } catch (e) { }
        const referred = (ser && ser.referredVariants) || {};
        let affecting = {};
        try { affecting = ds.components.variants.getAllAffectingVariantsGroupedByVariantType(ref) || {}; } catch (e) { }
        const ids = [];
        const seen = {};
        for (const k of Object.keys(affecting)) for (const v of (affecting[k] || [])) { if (v && v.id && !seen[v.id]) { seen[v.id] = 1; ids.push(v.id); } }
        for (const k of Object.keys(referred)) { if (!seen[k]) { seen[k] = 1; ids.push(k); } }
        const targets = wantVariant ? ids.filter(x => x === wantVariant) : ids;
        if (wantVariant && !targets.length) return { error: '断点不存在: ' + wantVariant, available: ids };

        const results = [];
        for (const vid of targets) {
          const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
          const snap = ds.components.style.get(ptr);
          if (!snap) { results.push({ variantId: vid, error: '读不到该断点样式' }); continue; }
          const next = JSON.parse(JSON.stringify(snap));
          next.style = next.style || {};
          next.style.properties = next.style.properties || {};
          for (const key of Object.keys(patch)) {
            if (patch[key] !== '') next.style.properties[key] = patch[key];
          }
          try { ds.responsiveLayout.unpin(ptr); } catch (e) { }
          try { await ds.components.style.update(ptr, next); } catch (e) { results.push({variantId:vid,error:String(e),applied:false}); continue; }
          const after = ds.components.style.get(ptr);
          results.push({
            variantId: vid,
            before: { fontSize: snap.style.properties.fontSize, textAlign: snap.style.properties.textAlign },
            after: after ? { fontSize: after.style.properties.fontSize, textAlign: after.style.properties.textAlign } : null
          });
        }
        try { await ds.waitForChangesAppliedAsync(); } catch (e) { }
        await sleep(700);
        const el = document.getElementById(ref.id);
        let dom = null;
        if (el) {
          const target = el.querySelector('.wixui-button__label,.wixui-rich-text__text') || el;
          const cs = getComputedStyle(target);
          const b = el.getBoundingClientRect();
          dom = { fontSize: cs.fontSize, textAlign: cs.textAlign, width: Math.round(b.width), height: Math.round(b.height) };
        }
        return { id: ref.id, canvasWidth: window.innerWidth, results, dom, effective:await (${renderedStyle.toString()})(ref.id) };`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_get_breakpoint_style",
  "读取组件在手机/平板断点的独立文字样式，并与桌面值对照。排查「手机端字号不对」时先用它。",
  { componentId: z.string() },
  async ({ componentId }) => {
    try {
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const pageId = ref.pageId || __curPage();
        let ser = null;
        try { ser = ds.components.serialize(ref); } catch (e) { }
        const referred = (ser && ser.referredVariants) || {};
        let affecting = {};
        try { affecting = ds.components.variants.getAllAffectingVariantsGroupedByVariantType(ref) || {}; } catch (e) { }
        const ids = [];
        const seen = {};
        for (const k of Object.keys(affecting)) for (const v of (affecting[k] || [])) { if (v && v.id && !seen[v.id]) { seen[v.id] = 1; ids.push(v.id); } }
        for (const k of Object.keys(referred)) { if (!seen[k]) { seen[k] = 1; ids.push(k); } }

        const pick = (s) => s && s.style ? {
          fontSize: s.style.properties.fontSize,
          color: s.style.properties.color,
          textAlign: s.style.properties.textAlign,
          fontWeight: s.style.properties.fontWeight,
          lineHeight: s.style.properties.lineHeight,
          letterSpacing: s.style.properties.letterSpacing
        } : null;

        const out = {};
        for (const vid of ids) {
          const ptr = ds.components.variants.getPointer(ref, { id: vid, type: 'variants', pageId });
          const range = (referred[vid] && referred[vid].data) || null;
          const label = range ? (range.min + '-' + range.max) : vid;
          let s = null, err = null;
          try { s = ds.components.style.get(ptr); } catch (e) { err = String(e && e.message || e); }
          out[label] = { variantId: vid, canvasSize: range && range.canvasSize || null, style: pick(s), error: err };
        }

        const data = (() => { try { return ds.components.data.get(ref); } catch (e) { return null; } })();
        // data.text 里的内联样式会压过 style 数据，这是「改了字号没反应」的常见原因
        const inlineClamp = data && data.text ? (data.text.match(/font-size\\s*:\\s*clamp\\([^)]+\\)/i) || [])[0] || null : null;

        return {
          id: ref.id,
          desktop: pick(ds.components.style.get(ref)),
          breakpoints: out,
          inlineFontSize: inlineClamp,
          note: inlineClamp ? 'data.text 里有内联 clamp 字号，会覆盖断点样式设置' : null
        };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_diagnose_layout",
  "诊断页面布局：找出真实重叠的文本组件、负外边距和溢出容器。",
  {
    pageId: z.string().optional(),
    maxDepth: z.number().int().min(1).max(8).optional()
  },
  async ({ pageId, maxDepth }) => {
    try {
      const res = await dsEval(`
        const pid = ${JSON.stringify(pageId || "")} || __curPage();
        const maxDepth = ${maxDepth || 6};
        await (${waitForPage.toString()})(ds,pid);
        const comps = [...document.querySelectorAll('[id^="comp-"]')];
        const items = [];
        for (const el of comps) {
          if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
          const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
          if (!t) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
          const b = el.getBoundingClientRect();
          if (b.width < 8 || b.height < 8) continue;
          items.push({ el, id: el.id, b, t: t.slice(0, 60), mb: cs.marginBottom, align: cs.alignSelf });
        }
        const overlaps = [];
        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const A = items[i], B = items[j];
            if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
            const ox = Math.min(A.b.right, B.b.right) - Math.max(A.b.left, B.b.left);
            const oy = Math.min(A.b.bottom, B.b.bottom) - Math.max(A.b.top, B.b.top);
            if (ox > 12 && oy > 12) overlaps.push({ a: A.id, b: B.id, textA: A.t, textB: B.t, overlapX: Math.round(ox), overlapY: Math.round(oy) });
          }
        }
        const negativeMargins = items.filter(x => parseFloat(x.mb) < -1).map(x => ({ id: x.id, text: x.t, marginBottom: x.mb, alignSelf: x.align }));
        return { pageId: pid, overlapCount: overlaps.length, overlaps: overlaps.slice(0, 25), negativeMargins: negativeMargins.slice(0, 25) };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 站点级
// ---------------------------------------------------------------------------
server.tool("wix_get_theme", "读取站点主题色板与字体。", {}, async () => {
  try {
    const res = await dsEval(`
      const colors = ds.theme.colors.getAll ? ds.theme.colors.getAll() : ds.theme.colors;
      let fonts = null;
      try { fonts = ds.theme.fonts.getAll ? ds.theme.fonts.getAll() : ds.theme.fonts; } catch (e) { }
      return { colors, fonts };`);
    return ok(res);
  } catch (e) { return fail(e); }
});

server.tool("wix_get_menu", "读取主导航菜单项。", {}, async () => {
  try {
    const res = await dsEval(`
      const all = ds.menu.getAll();
      return (Array.isArray(all) ? all : Object.values(all || {})).map(m => ({
        id: m.id, name: m.name, connected: (()=>{try{return ds.menu.getConnectedComps(m.id).map(c=>c.pointer.id)}catch{return null}})(),
        items: (m.items || []).map(i => ({ id: i.id, label: i.label, visible: i.isVisible, visibleMobile: i.isVisibleMobile, link: i.link }))
      }));`);
    return ok(res);
  } catch (e) { return fail(e); }
});

server.tool(
  "wix_add_menu_item",
  "向主导航添加菜单项（页面链接）。",
  {
    menuId: z.string().min(1).optional().describe("Use wix_get_menu connected component IDs to select the rendered menu"), label: z.string(),
    pageId: z.string().describe("目标页面 id"),
    visible: z.boolean().optional()
  },
  async ({ menuId, label, pageId, visible }) => {
    try {
      const res = await dsEval(`
        const menuId = ${JSON.stringify(menuId || "CUSTOM_MAIN_MENU")};
        const item = {
          type: 'BasicMenuItem',
          label: ${JSON.stringify(label)},
          isVisible: ${visible === false ? "false" : "true"},
          isVisibleMobile: ${visible === false ? "false" : "true"},
          link: { type: 'PageLink', pageId: '#' + ${JSON.stringify(pageId)}, target: '_self' }
        };
        const id = ds.menu.addItem(menuId, item);
        await ds.waitForChangesAppliedAsync();
        return { added: id, label: ${JSON.stringify(label)} };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_remove_menu_item",
  "从主导航移除菜单项。",
  { itemId: z.string() },
  async ({ itemId }) => {
    try {
      const res = await dsEval(`
        ds.menu.removeItem('CUSTOM_MAIN_MENU', ${JSON.stringify(itemId)});
        await ds.waitForChangesAppliedAsync();
        return { removed: ${JSON.stringify(itemId)} };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 代码文件（Velo / global.css）
// ---------------------------------------------------------------------------
const FS_HELPERS = `
  const __fs = ds.wixCode.fileSystem;
  const __roots = __fs.getRoots();
  const __clean = ${canonical.toString()};
  const __writeChecked = ${checkedWrite.toString()};
  async function __resolve(p) {
    const clean = __clean(p);
    const parts = clean.split('/').filter(Boolean);
    let cur = __roots[parts[0]];
    if (!cur) throw new Error('未知根目录 ' + parts[0] + '，可用: ' + Object.keys(__roots).join(', '));
    for (let i = 1; i < parts.length; i++) {
      const kids = await __fs.getChildren(cur) || {};
      const next = Object.values(kids).find(d => d && d.name === parts[i]);
      if (!next) throw new Error('路径不存在: ' + p);
      cur = next;
    }
    return cur;
  }
`;

server.tool(
  "wix_list_code",
  "列出代码目录（默认根目录），支持 src/ 前缀。",
  { path: z.string().optional().describe("目录路径，如 styles 或 src/public") },
  async ({ path }) => {
    try {
      const res = await dsEval(`
        ${FS_HELPERS}
        const target = ${JSON.stringify(path || "")};
        let desc = null;
        let items = [];
        if (!target) {
          items = Object.values(__roots).map(d => ({ name: d.name, path: d.location, directory: true }));
        } else {
          desc = await __resolve(target);
          if (!desc.directory) return [{ name: desc.name, path: desc.location, directory: false }];
          const kids = await __fs.getChildren(desc) || {};
          items = Object.values(kids).map(d => ({ name: d.name, path: d.location, directory: d.directory }));
        }
        return items;`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_read_code",
  "读取代码文件全文（如 styles/global.css、public/pages/c1dmp.js）。",
  { path: z.string() },
  async ({ path }) => {
    try {
      const res = await dsEval(`
        ${FS_HELPERS}
        const desc = await __resolve(${JSON.stringify(path)});
        if (desc.directory) throw new Error('这是目录，不是文件');
        const content = await __fs.readFile(desc);
        return { path: desc.location, length: String(content).length, content: String(content) };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_write_code",
  "写入代码文件（不存在则创建，存在则整体覆盖）。覆盖已存在的文件时会自动备份旧内容到 .state/code-backups；若新内容比原文短 50% 以上会拒绝，确认无误请传 force=true。局部改动优先用 wix_code_apply。",
  { nativeLimitation,
    path: z.string(),
    content: z.string(),
    force: z.boolean().optional().describe("新内容比原文短 50% 以上时必须显式传 true")
  },
  async ({ path: filePath, content, force, nativeLimitation }) => {
    try {
      filePath=canonical(filePath);
      const before=await dsEval(`
        ${FS_HELPERS}
        let d;
        try{d=await __resolve(${JSON.stringify(filePath)})}catch(e){
          if(String(e.message).startsWith('路径不存在:'))return null;
          throw e;
        }
        if(d.directory)throw Error('目标是目录');
        return String(await __fs.readFile(d));
      `);
      if(before===content)return ok({path:filePath,created:false,unchanged:true,verified:true,written:0});
      checkVisualCode(filePath,before,content,nativeLimitation);
      const beforeLen = before === null ? 0 : before.length;
      const afterLen = content.length;

      // 防呆：覆盖已有文件且体积骤降，必须 force
      if (before !== null && beforeLen > 200 && afterLen < beforeLen * 0.5 && !force) {
        return fail(new Error(
          "疑似误覆盖已拦截：" + filePath + " 新内容 " + afterLen + " 字符，原文 " + beforeLen +
          " 字符（仅 " + Math.round((afterLen / beforeLen) * 100) + "%）。\n" +
          "wix_write_code 是整文件覆盖，不会追加。\n" +
          "· 想局部改 → 用 wix_code_apply\n" +
          "· 确实要精简 → 传 force: true\n" +
          "原文件未被修改。"
        ));
      }

      // 防呆：覆盖前自动备份
      let backupFile = null;
      if (before !== null) {
        try {
          const backupDir = path.join(STATE_DIR, "code-backups");
          fs.mkdirSync(backupDir, { recursive: true });
          backupFile = path.join(backupDir, Date.now() + "-" + filePath.replace(/[\\/]/g, "_") + ".json");
          fs.writeFileSync(backupFile, JSON.stringify({
            path: filePath, savedAt: new Date().toISOString(), content: before
          }, null, 2), "utf8");
          log.info("code.backup", { file: backupFile, length: beforeLen });
        } catch (e) {
          throw Error('备份失败，未写入 '+e.message);
        }
      }
      const res=await dsEval(`
        ${FS_HELPERS}
        return await __writeChecked(__fs,__resolve,${JSON.stringify(filePath)},${JSON.stringify(before)},${JSON.stringify(content)});
      `);
      return ok({...res,path:filePath,written:content.length,created:before===null,backupFile,forced:!!force});
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_delete_code",
  "删除代码文件，必须传 confirm=true。",
  { path: z.string(), confirm: z.boolean() },
  async ({ path, confirm }) => {
    if (!confirm) return fail(new Error("删除文件需要 confirm=true"));
    try {
      const res = await dsEval(`
        ${FS_HELPERS}
        const desc = await __resolve(${JSON.stringify(path)});
        if (desc.directory) throw new Error('这是目录，不能删除');
        let err = null;
        try { await __fs.deleteItem(desc); } catch (e) { err = e.message; }
        await sleep(800);
        const parent = await __resolve(${JSON.stringify(path)}.split('/').slice(0, -1).join('/'));
        const kids = await __fs.getChildren(parent) || {};
        const still = Object.values(kids).some(d => d && d.name === desc.name);
        return { path: desc.location, deleted: !still, internalError: err };`);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 保存 / 发布
// ---------------------------------------------------------------------------
server.tool("wix_save", "保存草稿（不发布）。", {}, async () => {
  try {
    const res = await dsEval(`
      const r = ds.save();
      if (r && typeof r.then === 'function') await r;
      await sleep(2500);
      await ds.waitForChangesAppliedAsync();
      return { saved: true, lastSave: ds.getLastSaveInfo ? await ds.getLastSaveInfo() : null };`);
    return ok(res);
  } catch (e) { return fail(e); }
});

const PREFLIGHT_BODY = `
  const pageRef = ds.pages.getReference(__curPage());
  const kids = ds.components.getChildren(pageRef) || [];
  const sections = [];
  for (const k of kids) {
    let t = '';
    try { t = ds.components.getType(k); } catch (e) { }
    if (/Section/i.test(t)) sections.push(k);
  }
  const out = { canvasWidth: window.innerWidth, sections: [], typography: [], overlaps: 0 };
  for (let i = 0; i < sections.length; i++) {
    const k = sections[i];
    const el = document.getElementById(k.id);
    let hidden = false;
    try {
      const rl = await ds.components.responsiveLayout.get(k);
      hidden = !!(rl.componentLayout && rl.componentLayout.hidden);
    } catch (e) { }
    let box = null;
    if (el) { const b = el.getBoundingClientRect(); box = { w: Math.round(b.width), h: Math.round(b.height) }; }
    out.sections.push({ nth: i + 1, id: k.id, hidden: hidden, w: box ? box.w : null, h: box ? box.h : null });
    if (el) {
      // 采集字号/颜色，供发布前与基线做排版回归比对
      const typo = {};
      for (const tag of ['h1', 'h2', 'h3', 'p']) {
        const t = el.querySelector(tag);
        if (t) { const cs = getComputedStyle(t); typo[tag] = cs.fontSize + '|' + cs.color; }
      }
      out.typography.push({ nth: i + 1, id: k.id, typo: typo });
    }
    if (el) {
      const rects = [...el.querySelectorAll('h1,h2,h3,h4,h5,h6,p')].map(e => e.getBoundingClientRect());
      for (let a = 0; a < rects.length; a++) {
        for (let c = a + 1; c < rects.length; c++) {
          const A = rects[a], C = rects[c];
          const ox = Math.min(A.right, C.right) - Math.max(A.left, C.left);
          const oy = Math.min(A.bottom, C.bottom) - Math.max(A.top, C.top);
          if (ox > 2 && oy > 2) out.overlaps++;
        }
      }
    }
  }
  return out;
`;

server.tool(
  "wix_publish",
  "发布站点到线上（高风险）。必须传 confirm=true。默认执行发布前体检，命中 block 级问题会拒绝发布并给出报告，确认无误后传 force=true 才强制发布。\n体检项：① 隐藏区块 ② 零高区块 ③ 文字重叠 ④ 排版回归（字号/颜色与基线不一致，常是 global.css 误伤其他区块）⑤ 画布宽度是否与基线一致（不一致时跳过高度比对，避免 spx 缩放造成误报）⑥ 高度漂移（仅在画布一致时比对）。",
  { confirm: z.boolean(), force: z.boolean().optional() },
  async ({ confirm, force }) => {
    if (!confirm) return fail(new Error("发布需要 confirm=true"));
    try {
      const pre = await dsEval(PREFLIGHT_BODY);
      const issues = [];
      for (const s of pre.sections) {
        if (s.hidden) issues.push({ level: "block", type: "hidden_section", id: s.id, nth: s.nth, detail: "区块被隐藏，线上将看不到" });
        if (s.h === 0) issues.push({ level: "block", type: "zero_height", id: s.id, nth: s.nth, detail: "区块高度为 0" });
      }
      if (pre.overlaps > 0) issues.push({ level: "block", type: "text_overlap", count: pre.overlaps, detail: "存在文字重叠" });

      const base = readJson(BASELINE_FILE, null);
      let drift = [];
      // 画布宽度不同时，所有区块高度都会随 spx 缩放而变，此时的高度漂移是噪声不是问题。
      // 只在宽度一致（或基线没记录宽度）时才比对高度。
      const canvasComparable = !base || !base.canvasWidth || Math.abs(base.canvasWidth - pre.canvasWidth) <= 2;
      if (base && Array.isArray(base.sections)) {
        if (!canvasComparable) {
          issues.push({
            level: "warn",
            type: "canvas_mismatch",
            before: base.canvasWidth,
            after: pre.canvasWidth,
            detail: "画布宽度与基线不同，已跳过高度的严格比对（高度会随 spx 缩放）。要严格比对请先 wix_set_canvas 到 " + base.canvasWidth
          });
        } else {
          const nowMap = new Map(pre.sections.map((s) => [s.id, s]));
          for (const b of base.sections) {
            const cur = nowMap.get(b.id);
            if (!cur) { drift.push({ id: b.id, detail: "基线里的区块已不存在" }); continue; }
            if (typeof b.h === "number" && typeof cur.h === "number" && Math.abs(b.h - cur.h) > 8) {
              drift.push({ id: b.id, nth: cur.nth, before: b.h, after: cur.h, delta: cur.h - b.h });
            }
          }
          if (drift.length) issues.push({ level: "warn", type: "height_drift", detail: "与基线高度不一致（可能是编译器序号位移或内容变多）", drift });
        }
      }

      // 字号/颜色回归：改 global.css 最容易误伤其他区块的排版。
      // 基线里存了每块 h1/h2/h3/p 的 fontSize|color，这里逐块比对。
      if (base && Array.isArray(base.typography) && Array.isArray(pre.typography)) {
        const baseTypo = new Map();
        for (const t of base.typography) {
          if (!t || !t.id) continue;
          baseTypo.set(t.id, t.typo || {});
        }
        const typoDrift = [];
        // 字号会因 spx 缩放产生小数（如 31.8498px），比对时留 0.6px 容差，颜色必须完全一致
        const sameTypo = (a, b) => {
          if (!a || !b) return true;
          const pa = a.split("|"), pb = b.split("|");
          if (pa[1] !== pb[1]) return false;                    // 颜色不同即算变化
          const fa = parseFloat(pa[0]), fb = parseFloat(pb[0]);
          if (isNaN(fa) || isNaN(fb)) return pa[0] === pb[0];
          return Math.abs(fa - fb) <= 0.6;
        };
        for (const t of pre.typography) {
          if (!t || !t.id) continue;
          const before = baseTypo.get(t.id);
          if (!before) continue;
          for (const tag of ["h1", "h2", "h3", "p"]) {
            const bv = before[tag], cv = (t.typo || {})[tag];
            if (bv && cv && !sameTypo(bv, cv)) {
              typoDrift.push({ id: t.id, nth: t.nth, tag, before: bv, after: cv });
            }
          }
        }
        if (typoDrift.length) {
          issues.push({
            level: "block",
            type: "typography_drift",
            count: typoDrift.length,
            detail: "字号或颜色与基线不一致，可能是 global.css 误伤了其他区块",
            items: typoDrift.slice(0, 12)
          });
        }
      }

      if (issues.length && !force) {
        return fail(
          new Error(
            "发布前体检未通过：\n" +
              JSON.stringify({ canvasWidth: pre.canvasWidth, issues, baselineUsed: !!base }, null, 2) +
              "\n\n确认这些变化是有意的，再调用时传 force=true。"
          )
        );
      }

      const res = await dsEval(`
        const can = ds.canUserPublish ? ds.canUserPublish() : true;
        const r = ds.publish();
        if (r && typeof r.then === 'function') await r;
        await sleep(3000);
        return { published: true, canUserPublish: can };`);
      // 发布后编辑器标签被 Wix 关闭。若浏览器只剩 0 个标签，Edge 会连窗口退出，
      // CDP 端口消失，后续所有调用都要重启浏览器并重新登录。
      // 这里主动补一个守护标签，把「发布」和「浏览器存活」解耦。
      editorPage = null; editorFrame = null; keeperReady = false;
      const keeper = { added: false };
      try {
        const ctx = browser?.contexts?.()[0];
        if (ctx) {
          const alive = ctx.pages().filter(p => !p.isClosed());
          if (alive.length === 0) {
            const p = await newEditorTab(ctx);
            await p.goto("about:blank", { timeout: 10000 }).catch(() => {});
            keeper.added = true;
            log.info("browser.keeper.after_publish", {});
          }
          keeperReady = true;
        }
      } catch (e) { log.warn("browser.keeper.after_publish.failed", { err: String(e?.message || e).slice(0, 120) }); }
      return ok({ ...res, preflightIssues: issues, forced: !!force, keeperTab: keeper.added });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 区块结构 / 自定义 CSS / 画布与编辑器会话
// 这一组工具封装了 2026-12-11 首页改版实战里踩到的坑，规则说明见
// .trae/skills/wix-studio-editor/references/compat-cheatsheet.md
// ---------------------------------------------------------------------------

const REINDEX_ROWS = `
  // 按页面子项顺序重编号 gridArea 行，防止多个区块落在同一行导致重叠
  const __reindex = async () => {
    const pageRef = ds.pages.getReference(__curPage());
    const order = (ds.components.getChildren(pageRef) || []).map(k => k.id);
    const changed = [];
    for (let i = 0; i < order.length; i++) {
      try {
        const ref = { id: order[i], type: 'DESKTOP' };
        const rl = await ds.components.responsiveLayout.get(ref);
        if (!rl.itemLayout || !rl.itemLayout.gridArea) continue;
        if (typeof rl.itemLayout.gridArea.rowStart !== 'number') continue;
        if (rl.itemLayout.gridArea.rowStart === i + 1) continue;
        const next = JSON.parse(JSON.stringify(rl));
        next.itemLayout.gridArea = { rowStart: i + 1, rowEnd: i + 2, columnStart: 1, columnEnd: 2 };
        await ds.components.responsiveLayout.update(ref, next);
        changed.push(order[i] + '->' + (i + 1));
        await sleep(120);
      } catch (e) { }
    }
    await ds.waitForChangesAppliedAsync();
    await sleep(900);
    return { order, changed };
  };
`;

server.tool(
  "wix_sections_audit",
  "全页区块体检：按页面顺序返回每个 Section 的 id、nth-of-type 序号、DOM 尺寸、是否被隐藏、内容包围盒与上下留白，并列出文字重叠。改完布局后用它对账。注意 canvasWidth 不同会导致高度读数不同（区块用 spx 缩放）。",
  {},
  async () => {
    try {
      const res = await dsEval(`
        const pageRef = ds.pages.getReference(__curPage());
        const kids = ds.components.getChildren(pageRef) || [];
        const sections = [];
        for (const k of kids) {
          let t = '';
          try { t = ds.components.getType(k); } catch (e) { }
          if (/Section/i.test(t)) sections.push(k);
        }
        // 用文档绝对坐标（加上 scrollY/scrollX），否则读数会随当前滚动位置漂移，
        // 同一页面滚一下高度就可能变成负数，无法与历史基线对比。
        const sx = window.scrollX || document.documentElement.scrollLeft || 0;
        const sy = window.scrollY || document.documentElement.scrollTop || 0;
        const B = (el) => {
          const b = el.getBoundingClientRect();
          return { x: Math.round(b.x + sx), y: Math.round(b.y + sy), w: Math.round(b.width), h: Math.round(b.height) };
        };
        const out = [];
        const overlaps = [];
        for (let i = 0; i < sections.length; i++) {
          const k = sections[i];
          const el = document.getElementById(k.id);
          let hidden = false, rowCount = null, pad = null;
          try {
            const rl = await ds.components.responsiveLayout.get(k);
            hidden = !!(rl.componentLayout && rl.componentLayout.hidden);
            rowCount = rl.containerLayout && rl.containerLayout.rows ? rl.containerLayout.rows.length : null;
            pad = rl.containerLayout ? rl.containerLayout.padding : null;
          } catch (e) { }
          const box = el ? B(el) : null;
          let content = null;
          if (el && box) {
            let minY = Infinity, maxY = -Infinity;
            const divs = el.querySelectorAll('div[id]');
            for (const d of divs) {
              if (String(d.id).indexOf('bg') === 0) continue;
              const db = B(d);
              if (db.w < 5 || db.h < 5) continue;
              if (db.w >= box.w - 2) continue;
              if (db.y < minY) minY = db.y;
              if (db.y + db.h > maxY) maxY = db.y + db.h;
            }
            if (maxY > minY) content = { contentH: Math.round(maxY - minY), padTop: Math.round(minY - box.y), padBot: Math.round(box.y + box.h - maxY) };
          }
          if (el && box) {
            const texts = [...el.querySelectorAll('h1,h2,h3,h4,h5,h6,p')].map(e => ({ e, b: B(e) }));
            for (let a = 0; a < texts.length; a++) {
              for (let c = a + 1; c < texts.length; c++) {
                const A = texts[a], C = texts[c];
                if (A.e.contains(C.e) || C.e.contains(A.e)) continue;
                const ox = Math.min(A.b.x + A.b.w, C.b.x + C.b.w) - Math.max(A.b.x, C.b.x);
                const oy = Math.min(A.b.y + A.b.h, C.b.y + C.b.h) - Math.max(A.b.y, C.b.y);
                if (ox > 2 && oy > 2) overlaps.push({ section: i + 1, a: A.e.textContent.trim().slice(0, 30), b: C.e.textContent.trim().slice(0, 30), ox: ox, oy: oy });
              }
            }
          }
          out.push({ nthOfType: i + 1, id: k.id, hidden: hidden, box: box, rowCount: rowCount, padding: pad, content: content });
        }
        return { canvasWidth: window.innerWidth, sectionCount: sections.length, sections: out, overlapCount: overlaps.length, overlaps: overlaps.slice(0, 20) };
      `);
      // 画布宽度不一致时明确警告：spx 会随画布缩放，高度读数不可跨会话比较
      if (res && typeof res.canvasWidth === "number" && res.canvasWidth !== 1485) {
        res.canvasBaseline = 1485;
        res.canvasWarning = "当前画布 " + res.canvasWidth + "，与基准 1485 不一致：区块高度用 spx 缩放，" +
          "这次的读数不能和历史基线直接比较。需要可比读数请先 wix_set_canvas({canvasWidth:1485})。";
      }
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_overflow_audit",
  "只读：当前画布断点下的溢出体检。逐区块检查直接子组件是否出屏（left<-tolerance 或 right>canvasWidth+tolerance）或内部横向溢出（scrollWidth>clientWidth+tolerance），并报告页面级横向滚动与每个区块高度。改完内容、页脚、表单或响应式后，在 desktop/tablet/mobile 三档分别跑一次；不依赖截图，编辑器内置浏览器里截图超时也能用。",
  { tolerance: z.number().min(0).max(20).optional().describe("容差像素，默认 2") },
  async ({ tolerance }) => {
    try {
      const tol = typeof tolerance === "number" ? tolerance : 2;
      const res = await dsEval(`
        const tol = ${JSON.stringify(tol)};
        const pageId = __curPage();
        const pageRef = ds.pages.getReference(pageId);
        const kids = ds.components.getChildren(pageRef) || [];
        const sections = [];
        for (const k of kids) {
          let t = '';
          try { t = ds.components.getType(k); } catch (e) { }
          if (/Section/i.test(t)) sections.push(k);
        }
        const iw = window.innerWidth;
        const issues = [];
        const rows = [];
        for (const sec of sections) {
          const secEl = document.getElementById(sec.id);
          if (!secEl) { issues.push({ type: "missing-section-dom", sectionId: sec.id }); continue; }
          const sr = secEl.getBoundingClientRect();
          let childCount = 0;
          const children = [...secEl.querySelectorAll('[id^="comp-"]')].filter(
            e => e.id !== sec.id && e.parentElement && e.parentElement.closest('[id^="comp-"]') === secEl
          );
          for (const el of children) {
            childCount++;
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            const cs = getComputedStyle(el);
            if (cs.display === "none" || cs.visibility === "hidden") continue;
            const text = String(el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 48);
            if (r.left < -tol || r.right > iw + tol) {
              issues.push({ type: "offscreen", sectionId: sec.id, id: el.id, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), canvasWidth: iw, tolerance: tol, text });
            }
            if (el.scrollWidth > el.clientWidth + tol) {
              issues.push({ type: "horizontal-overflow", sectionId: sec.id, id: el.id, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, tolerance: tol, text });
            }
          }
          rows.push({ sectionId: sec.id, height: Math.round(sr.height), childCount });
        }
        const doc = document.documentElement;
        const pageOverflow = doc.scrollWidth > iw + tol;
        return {
          pageId,
          canvasWidth: iw,
          documentHeight: doc.scrollHeight,
          documentScrollWidth: doc.scrollWidth,
          pageOverflow,
          clean: issues.length === 0 && !pageOverflow,
          issueCount: issues.length,
          sectionCount: rows.length,
          sections: rows,
          issues: issues.slice(0, 80)
        };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_reindex_rows",
  "按页面子项当前顺序重编号所有 gridArea 行（1..N）。插入/删除/重排区块后必须调用，否则区块会重叠在同一行。\n重编号前会自动快照整页布局到 .state/layout-backups。",
  {},
  async () => {
    try {
      const backupFile = await snapshotLayout(await pageChildIds(), "reindex");
      const res = await dsEval(REINDEX_ROWS + `
        const r = await __reindex();
        await sleep(600);
        return r;`);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_insert_section_after",
  "在指定区块之后插入一个新区块（默认复制该区块自身）。自动重排位置并重编号行，返回新 id。插入后记得检查 global.css 里的 nth-of-type 序号是否需要整体后移。\n插入前会自动快照整页布局到 .state/layout-backups，改坏可先 wix_set_section_visible 隐藏再重排，或从快照读回原始 gridArea。",
  {
    afterSectionId: z.string().describe("在哪个区块之后插入"),
    fromSectionId: z.string().optional().describe("复制来源区块 id，默认与 afterSectionId 相同")
  },
  async ({ afterSectionId, fromSectionId }) => {
    try {
      const backupFile = await snapshotLayout(await pageChildIds(), "insert");
      const res = await dsEval(`
        const pageRef = ds.pages.getReference(__curPage());
        const kids = ds.components.getChildren(pageRef) || [];
        const ids = kids.map(k => k.id);
        const targetIdx = ids.indexOf(${JSON.stringify(afterSectionId)});
        if (targetIdx < 0) throw new Error('找不到目标区块: ' + ${JSON.stringify(afterSectionId)});
        const srcId = ${JSON.stringify(fromSectionId || "")} || ${JSON.stringify(afterSectionId)};
        const src = kids.find(k => k.id === srcId);
        if (!src) throw new Error('找不到来源区块: ' + srcId);
        const created = ds.components.duplicate(src, pageRef);
        await ds.waitForChangesAppliedAsync();
        await sleep(1400);
        const newId = created && created.id;
        if (newId) {
          try { ds.components.arrangement.moveToIndex({ id: newId, type: 'DESKTOP' }, targetIdx + 1); } catch (e) { }
          await ds.waitForChangesAppliedAsync();
          await sleep(1000);
        }
        ${REINDEX_ROWS}
        const r = await __reindex();
        return { createdId: newId, afterSectionId: ${JSON.stringify(afterSectionId)}, sourceSectionId: srcId, order: r.order, rewritten: r.changed };
      `);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_reorder_sections",
  "按给定 id 顺序重排页面区块（只影响这些 id 所占的槽位），随后自动重编号行。\n重排前会自动快照整页布局到 .state/layout-backups。",
  { ids: z.array(z.string()).min(2) },
  async ({ ids }) => {
    try {
      const backupFile = await snapshotLayout(await pageChildIds(), "reorder");
      const res = await dsEval(`
        const pageRef = ds.pages.getReference(__curPage());
        const wanted = ${JSON.stringify(ids)};
        const cur = (ds.components.getChildren(pageRef) || []).map(k => k.id);
        const slots = [];
        for (let i = 0; i < cur.length; i++) { if (wanted.indexOf(cur[i]) >= 0) slots.push(i); }
        if (slots.length !== wanted.length) throw new Error('有 id 不在当前页面子项中，slots=' + slots.length + ' wanted=' + wanted.length);
        const desired = cur.slice();
        for (let j = 0; j < slots.length; j++) desired[slots[j]] = wanted[j];
        for (let p = 0; p < desired.length; p++) {
          if (cur[p] === desired[p]) continue;
          const from = cur.indexOf(desired[p]);
          if (from < 0) continue;
          try { ds.components.arrangement.moveToIndex({ id: desired[p], type: 'DESKTOP' }, p); } catch (e) { }
          await ds.waitForChangesAppliedAsync();
          await sleep(700);
          const now = (ds.components.getChildren(pageRef) || []).map(k => k.id);
          cur.length = 0;
          for (const x of now) cur.push(x);
        }
        ${REINDEX_ROWS}
        const r = await __reindex();
        return { order: r.order, rewritten: r.changed };
      `);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_section_visible",
  "显示或隐藏一个区块。隐藏优于删除，可随时恢复。发布前请用 wix_sections_audit 确认 hidden 状态，避免把不该隐藏的区块发上线。\n写入前自动快照该区块布局到 .state/layout-backups，可用 wix_layout_restore 还原。",
  { componentId: z.string(), visible: z.boolean() },
  async ({ componentId, visible }) => {
    try {
      const backupFile = await snapshotLayout([componentId], "visible");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const rl = await ds.components.responsiveLayout.get(ref);
        const next = JSON.parse(JSON.stringify(rl));
        next.componentLayout.hidden = ${visible ? "false" : "true"};
        await ds.components.responsiveLayout.update(ref, next);
        await ds.waitForChangesAppliedAsync();
        await sleep(1200);
        const el = document.getElementById(ref.id);
        return { id: ref.id, hidden: next.componentLayout.hidden, display: el ? getComputedStyle(el).display : null };
      `);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_get",
  "读取 styles/global.css 原文，返回长度、nth-of-type 规则行号索引与文件尾部，便于定位冲突片段。",
  {},
  async () => {
    try {
      const res = await dsEval(`
        const fsys = ds.wixCode.fileSystem;
        const roots = fsys.getRoots();
        const kids = await fsys.getChildren(roots.styles);
        const file = Object.values(kids || {}).find(d => d && d.name === 'global.css');
        if (!file) throw new Error('没有找到 styles/global.css');
        const content = String(await fsys.readFile(file));
        const lines = content.split('\\n');
        const nth = [];
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].indexOf('nth-of-type') >= 0) nth.push((i + 1) + ': ' + lines[i].trim());
        }
        return { path: file.location, length: content.length, lineCount: lines.length, nthOfTypeRules: nth, content: content };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_set",
  "【整文件覆盖 · 非追加】用 content 完全替换 styles/global.css。写入前会自动把旧内容备份到 .state/code-backups，可用 wix_code_restore 还原。若新内容比原文短 50% 以上会拒绝写入（防止误覆盖），确认无误请传 force=true。只想看改动请用 wix_css_diff，不要用本工具试写。注意 Wix 编译期会剥离 margin/padding/display/width/height，并给组件 id 选择器加 wixui- 前缀。",
  { nativeLimitation,
    content: z.string(),
    probeSelector: z.string().optional().describe("可选的校验选择器，如 main > section:nth-of-type(3) h2"),
    force: z.boolean().optional().describe("新内容比原文短 50% 以上时必须显式传 true 才允许覆盖")
  },
  async ({ content, probeSelector, force, nativeLimitation }) => {
    try {
      // 先读原文，用于备份与体积比对
      const before = await dsEval(`
        ${CSS_READ_BODY}
        const before = String(await fsys.readFile(file));
        return { content: before, length: before.length };
      `);

      checkVisualCode('styles/global.css',before.content,content,nativeLimitation);
      const beforeLen = before.length;
      const afterLen = content.length;

      // 防呆 1：体积突降拦截。短 50% 以上视为疑似误覆盖，必须 force
      if (beforeLen > 200 && afterLen < beforeLen * 0.5 && !force) {
        return fail(new Error(
          "疑似误覆盖已拦截：新内容 " + afterLen + " 字符，原文 " + beforeLen + " 字符（仅 " +
          Math.round((afterLen / beforeLen) * 100) + "%）。\n" +
          "wix_css_set 是整文件覆盖，不会追加。\n" +
          "· 只是想预览改动 → 用 wix_css_diff\n" +
          "· 确实要精简文件 → 传 force: true\n" +
          "· 想局部改 → 用 wix_code_apply\n" +
          "原文件未被修改。"
        ));
      }

      // 防呆 2：写入前自动备份旧内容，失败也不阻断写入
      let backupFile = null;
      try {
        const backupDir = path.join(STATE_DIR, "code-backups");
        fs.mkdirSync(backupDir, { recursive: true });
        backupFile = path.join(backupDir, Date.now() + "-styles_global.css.json");
        fs.writeFileSync(backupFile, JSON.stringify({
          path: "styles/global.css",
          savedAt: new Date().toISOString(),
          content: before.content
        }, null, 2), "utf8");
        log.info("css.backup", { file: backupFile, length: beforeLen });
      } catch (e) {
        log.warn("css.backupFailed", { err: String(e.message || e).slice(0, 120) });
      }

      const res = await dsEval(`
        ${CSS_READ_BODY}
        const before = String(await fsys.readFile(file));
        await fsys.writeFile(file, ${JSON.stringify(content)});
        try { fsys.flush(); } catch (e) { }
        await sleep(1600);
        try { ds.customCSS.refresh(); } catch (e) { }
        await sleep(2200);
        const sel = ${JSON.stringify(probeSelector || "")};
        let probe = null;
        if (sel) {
          const el = document.querySelector(sel);
          if (el) { const cs = getComputedStyle(el); probe = { selector: sel, fontSize: cs.fontSize, color: cs.color, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing }; }
          else probe = { selector: sel, found: false };
        }
        const styleTag = document.getElementById('CUSTOM_CSS');
        return { beforeLength: before.length, afterLength: ${JSON.stringify(content)}.length, injectedLength: styleTag ? styleTag.textContent.length : 0, probe: probe };
      `);
      return ok({ ...res, backupFile, forced: !!force });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_rich_text_gap",
  "仅供无法拆分的旧富文本兼容。优先改用原生网格 rowGap 或堆栈间距。",
  { nativeLimitation,
    componentId: z.string(),
    beforeParagraph: z.number().int().min(2).describe("在第几段之前插入（1 基，最小 2）")
  },
  async ({ componentId, beforeParagraph, nativeLimitation }) => {
    try {
      requireLimitation(nativeLimitation,'空段会破坏原生编辑，请用网格 rowGap 或堆栈间距');
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const d = await ds.components.data.get(ref);
        const html = String(d.text || '');
        const parts = html.split(/(<p[^>]*>)/);
        let seen = 0, insertAt = -1;
        for (let i = 0; i < parts.length; i++) {
          if (/^<p[^>]*>$/.test(parts[i])) {
            seen++;
            if (seen === ${beforeParagraph}) { insertAt = i; break; }
          }
        }
        if (insertAt < 0) throw new Error('富文本里没有第 ${beforeParagraph} 段');
        const clsMatch = parts[insertAt].match(/class="([^"]*)"/);
        const cls = clsMatch ? ' class="' + clsMatch[1] + '"' : '';
        const empty = '<p' + cls + '><br></p>';
        parts.splice(insertAt, 0, empty);
        const next = parts.join('');
        const nd = JSON.parse(JSON.stringify(d));
        nd.text = next;
        await ds.components.data.update(ref, nd);
        await ds.waitForChangesAppliedAsync();
        await sleep(1500);
        return { id: ref.id, beforeLength: html.length, afterLength: next.length, inserted: empty };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_canvas",
  "把浏览器窗口调整到让编辑器画布等于指定宽度（默认 1485）。区块尺寸用 spx 缩放，画布宽度不同高度读数就不同，量测前先统一。",
  { canvasWidth: z.number().int().min(320).max(2200).optional() },
  async ({ canvasWidth }) => {
    try {
      const want = canvasWidth || 1485;
      const hbCanvas = await inappUiReady();
      if (hbCanvas) {
        // 桥模式：top 世界 DOM 点断点/预览宽度控件 + 桥帧回读 innerWidth（不用 Playwright/CDP）
        const hookC = want <= 750 ? "320-750" : want <= 1000 ? "751-1000" : "1001-up";
        const measureC = async () => Number(await (await ensureFrame()).evaluate("window.innerWidth"));
        await topEval(`
          var hook=${JSON.stringify(hookC)};
          function fire(el){ el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); el.click(); }
          var el=document.querySelector('[data-hook="breakpoint-'+hook+'"]');
          if (!el || el.offsetParent===null) { var tr=document.querySelector('[data-hook="main-bar-item-BREAKPOINTS"]'); if (tr){ fire(tr); await new Promise(function(r){ setTimeout(r,500); }); } el=document.querySelector('[data-hook="breakpoint-'+hook+'"]'); }
          if (!el) return {clicked:false};
          fire(el);
          return {clicked:true};
        `).catch(() => null);
        await new Promise(r => setTimeout(r, 350));
        let widthC = await measureC().catch(() => 0);
        if (widthC !== want) {
          await topEval(`
            function fire(el){ el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); el.click(); }
            var wbtn=document.querySelector('[data-hook="preview-size-width-button"]');
            if (wbtn) fire(wbtn);
            await new Promise(function(r){ setTimeout(r,300); });
            var inp=[].slice.call(document.querySelectorAll('input[data-hook="text-input-tag"]')).find(function(i){ return i.offsetParent!==null; });
            if (!inp) return {filled:false};
            var setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
            setter.call(inp, ${JSON.stringify(String(want))});
            inp.dispatchEvent(new Event('input',{bubbles:true}));
            inp.dispatchEvent(new Event('change',{bubbles:true}));
            await new Promise(function(r){ setTimeout(r,200); });
            var done=document.querySelector('[data-hook="preview-size-done-button"]');
            if (done && !done.disabled) { fire(done); return {filled:true, applied:true}; }
            return {filled:true, applied:false};
          `).catch(() => null);
          for (let attempt = 0; attempt < 12; attempt++) { await new Promise(r => setTimeout(r, 500)); const w2 = await measureC().catch(() => widthC); widthC = w2; if (widthC === want) break; }
        }
        const convergedC = widthC === want;
        return ok({ requested: want, canvasWidth: widthC, converged: convergedC, method: "inapp-bridge", channel: "inapp-bridge", hint: convergedC ? null : "画布宽度没到目标值（输入框/对话框可能没生效或被面板遮挡）；可改用 wix_set_breakpoint，量测一律以返回的 canvasWidth 为准" });
      }
      const frame = await ensureFrame();
      const page = editorPage;
      await page.bringToFront();
      const hook = want <= 750 ? "320-750" : want <= 1000 ? "751-1000" : "1001-up";
      try {
        const measure = async () => (await ensureFrame()).evaluate(() => window.innerWidth);
        const input = page.locator('input[data-hook="text-input-tag"]:not(#wix-code-ide *):not(.nickname-input):visible');
        const backdrop = page.locator('[class*="dialog-backdrop"]:visible').first();
        if (await page.locator('[data-hook="preview-size-done-button"]').isVisible() && await backdrop.count()) await backdrop.click({ position: { x: 8, y: 8 }, timeout: 3000 });
        await page.locator(`[data-hook="breakpoint-${hook}"]`).click({ timeout: 5000 });
        await page.waitForTimeout(350);
        let width = await measure();
        if (width !== want) {
          await page.locator('[data-hook="preview-size-width-button"]').click({ timeout: 5000 });
          await input.fill(String(want), { timeout: 5000 });
          const apply = page.locator('[data-hook="preview-size-done-button"]');
          if (await apply.isEnabled()) await apply.click({ timeout: 5000 });
          else await backdrop.click({ position: { x: 8, y: 8 }, timeout: 3000 });
          for (let attempt = 0; attempt < 12; attempt++) {
            await page.waitForTimeout(500);
            width = await measure();
            if (width === want) break;
          }
        }
        if (width === want) return ok({ requested: want, canvasWidth: width, converged: true, method: "studio-preview-size" });
        if (want <= 1000) return ok({ requested: want, canvasWidth: width, converged: false, method: "studio-preview-size" });
      } catch (error) {
        if (want <= 1000) throw error;
      }
      const cdp = await page.context().newCDPSession(page);
      const info = await cdp.send("Browser.getWindowForTarget");
      const windowId = info.windowId;
      if (info.bounds && info.bounds.windowState === "maximized") {
        await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      }
      let winW = want + 32;
      let cur = 0;
      for (let i = 0; i < 5; i++) {
        await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal", left: 0, top: 0, width: winW, height: 1000 } });
        await page.waitForTimeout(1400);
        cur = await frame.evaluate("window.innerWidth").catch(() => 0);
        if (Math.abs(cur - want) <= 2) break;
        winW = Math.max(420, winW + (want - cur));
      }
      const converged = Math.abs(cur - want) <= 2;
      if (!converged) {
        // 侧边面板占位是最常见原因：按 Esc 收起面板后再量一次
        await page.keyboard.press("Escape").catch(() => { });
        await page.waitForTimeout(1200);
        const retry = await frame.evaluate("window.innerWidth").catch(() => cur);
        if (Math.abs(retry - want) <= 2) {
          return ok({ requested: want, canvasWidth: retry, windowWidth: winW, converged: true, hint: "关闭面板后已收敛" });
        }
        return ok({
          requested: want,
          canvasWidth: retry,
          windowWidth: winW,
          converged: false,
          hint: "画布宽度受窗口上限或编辑器面板占位限制，已尝试 Esc；请以返回的 canvasWidth 为准做量测，不要按 1485 假设"
        });
      }
      return ok({ requested: want, canvasWidth: cur, windowWidth: winW, converged: true, hint: null });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_reopen_editor",
  "重新打开 Studio 编辑器并等待 documentServices 就绪。wix_publish 之后编辑器标签通常会被关闭，下一次操作前必须先调用本工具。",
  { reload: z.boolean().default(false) },
  async ({ reload }) => {
    try {
      const hbRe = await inappUiReady();
      if (hbRe) return fail(new Error("桥模式不支持自动刷新/重开编辑器标签：请手动刷新该编辑器标签 → 再按 references/in-app-browser-runbook.md「零」第 2 步重新注入客户端（桥不用重启）；wix_publish 在桥模式下不会关闭标签。"));
      await connect();
      const ctx = browser.contexts()[0];
      if (!ctx) throw new Error("没有可用的浏览器上下文");
      const existing = await findEditorPage();
      if (!existing && !EDITOR_URL) throw new Error(EDITOR_URL_HINT);
      const page = existing || (await newEditorTab(ctx));
      if (!existing) await page.goto(EDITOR_URL, { waitUntil: "domcontentloaded", timeout: 90000 });
      if (existing && reload) { await page.bringToFront(); await page.reload({ waitUntil: "commit", timeout: 30000 }); }
      editorPage = page;
      editorFrame = null;
      await ensureFrame();
      return ok({ url: page.url() });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 基线 / 回滚（防回归）
// ---------------------------------------------------------------------------

const SNAPSHOT_BODY = `
  const pageRef = ds.pages.getReference(__curPage());
  const kids = ds.components.getChildren(pageRef) || [];
  const sections = [];
  for (const k of kids) {
    let t = '';
    try { t = ds.components.getType(k); } catch (e) { }
    if (/Section/i.test(t)) sections.push(k);
  }
  const out = { savedAt: new Date().toISOString(), canvasWidth: window.innerWidth, sections: [], typography: [], cssLength: 0 };
  for (let i = 0; i < sections.length; i++) {
    const k = sections[i];
    const el = document.getElementById(k.id);
    let hidden = false;
    try {
      const rl = await ds.components.responsiveLayout.get(k);
      hidden = !!(rl.componentLayout && rl.componentLayout.hidden);
    } catch (e) { }
    const b = el ? el.getBoundingClientRect() : null;
    out.sections.push({ nth: i + 1, id: k.id, w: b ? Math.round(b.width) : null, h: b ? Math.round(b.height) : null, hidden: hidden });
    if (el) {
      const typo = {};
      const tags = ['h1', 'h2', 'h3', 'p'];
      for (const tag of tags) {
        const t = el.querySelector(tag);
        if (t) {
          const cs = getComputedStyle(t);
          typo[tag] = cs.fontSize + '|' + cs.color;
        }
      }
      out.typography.push({ nth: i + 1, id: k.id, typo: typo });
    }
  }
  try {
    const fsys = ds.wixCode.fileSystem;
    const roots = fsys.getRoots();
    const kk = await fsys.getChildren(roots.styles);
    const f = Object.values(kk || {}).find(d => d && d.name === 'global.css');
    if (f) out.cssLength = String(await fsys.readFile(f)).length;
  } catch (e) { }
  return out;
`;

server.tool(
  "wix_baseline_save",
  "把当前页面状态存成基线：各区块高度/隐藏/序号、每个区块的 h1/h2/h3/p 字号颜色、global.css 长度。改完布局后用 wix_baseline_diff 回归对比，能立刻发现“改 A 崩 B”。",
  {},
  async () => {
    try {
      const snap = await dsEval(SNAPSHOT_BODY);
      writeJson(BASELINE_FILE, snap);
      return ok({
        file: BASELINE_FILE,
        canvasWidth: snap.canvasWidth,
        sectionCount: snap.sections.length,
        heights: snap.sections.map((s) => s.h),
        cssLength: snap.cssLength
      });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_baseline_diff",
  "与基线对比，只返回差异：区块高度偏移、新增/消失的区块、字号颜色变化、global.css 长度突变。没有差异返回 changed=false。",
  {},
  async () => {
    try {
      const base = readJson(BASELINE_FILE, null);
      if (!base) return fail(new Error("还没有基线，先调用 wix_baseline_save"));
      const cur = await dsEval(SNAPSHOT_BODY);
      const diffs = [];
      const baseMap = new Map(base.sections.map((s) => [s.id, s]));
      const curMap = new Map(cur.sections.map((s) => [s.id, s]));
      for (const b of base.sections) {
        const c = curMap.get(b.id);
        if (!c) { diffs.push({ type: "section_removed", id: b.id, nth: b.nth }); continue; }
        if (b.nth !== c.nth) diffs.push({ type: "nth_shift", id: b.id, before: b.nth, after: c.nth });
        if (typeof b.h === "number" && typeof c.h === "number" && Math.abs(b.h - c.h) > 8) {
          diffs.push({ type: "height", id: b.id, nth: c.nth, before: b.h, after: c.h, delta: c.h - b.h });
        }
        if (b.hidden !== c.hidden) diffs.push({ type: "hidden", id: b.id, nth: c.nth, before: b.hidden, after: c.hidden });
      }
      for (const c of cur.sections) if (!baseMap.has(c.id)) diffs.push({ type: "section_added", id: c.id, nth: c.nth, h: c.h });
      const baseTypo = new Map((base.typography || []).map((t) => [t.id, t.typo]));
      for (const t of cur.typography || []) {
        const b = baseTypo.get(t.id);
        if (!b) continue;
        for (const tag of Object.keys(t.typo)) {
          if (b[tag] && b[tag] !== t.typo[tag]) diffs.push({ type: "typography", id: t.id, nth: t.nth, tag: tag, before: b[tag], after: t.typo[tag] });
        }
      }
      if (typeof base.cssLength === "number" && Math.abs(base.cssLength - cur.cssLength) > 60) {
        diffs.push({ type: "css_length", before: base.cssLength, after: cur.cssLength, delta: cur.cssLength - base.cssLength });
      }
      if (base.canvasWidth !== cur.canvasWidth) {
        diffs.unshift({ type: "canvas_changed", before: base.canvasWidth, after: cur.canvasWidth, note: "画布宽度不同会导致所有高度读数不同，先 wix_set_canvas 对齐再比对" });
      }
      return ok({ changed: diffs.length > 0, baselineAt: base.savedAt, canvasWidth: cur.canvasWidth, diffCount: diffs.length, diffs });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_checkpoint",
  "在编辑器历史里打一个回滚点（大改动之前先调用）。返回快照 id 与是否真的可回滚（canUndo）。注意：若当前画布没有未提交的改动，Wix 不会产生可撤销历史，此时 usable=false，这不代表工具坏了。",
  { label: z.string().optional() },
  async ({ label }) => {
    try {
      const res = await dsEval(`
        const h = ds.history;
        const label = ${JSON.stringify(label || "mcp-checkpoint")};
        let id = null, err = null, retType = null;
        const before = { canUndo: h.canUndo(), snapshot: h.getCurrentSnapshotId ? h.getCurrentSnapshotId() : null };
        try {
          const r = h.captureCheckpoint ? h.captureCheckpoint(label) : null;
          retType = (r && typeof r.then === 'function') ? 'Promise' : typeof r;
          id = (r && typeof r.then === 'function') ? await r : r;
        } catch (e) { err = String(e && e.message); }
        if (!id && h.getCurrentSnapshotId) { try { id = h.getCurrentSnapshotId(); } catch (e) { } }
        const after = { canUndo: h.canUndo(), snapshot: h.getCurrentSnapshotId ? h.getCurrentSnapshotId() : null };
        // usable：真正能回滚的条件——有可撤销历史
        const usable = !!after.canUndo;
        return {
          snapshotId: id, label: label, usable: usable,
          canUndo: after.canUndo, canRedo: h.canRedo ? h.canRedo() : null,
          snapshotBefore: before.snapshot, snapshotAfter: after.snapshot,
          hasChanges: h.hasChangesSinceSnapshot ? h.hasChangesSinceSnapshot() : null,
          captureReturnType: retType, err: err,
          hint: usable ? null : "当前无未提交改动，Wix 未生成可撤销历史；先做改动再打点才有回滚意义"
        };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_rollback",
  "回滚：传 snapshotId 回到指定快照；或传 undoSteps 连续撤销 N 步；都不传则应用最近一次快照。",
  { snapshotId: z.string().optional(), undoSteps: z.number().int().min(1).max(30).optional() },
  async ({ snapshotId, undoSteps }) => {
    try {
      const res = await dsEval(`
        const h = ds.history;
        const snapshotId = ${JSON.stringify(snapshotId || "")};
        const steps = ${undoSteps || 0};
        const log = [];
        if (snapshotId && h.revertToCheckpoint) {
          await h.revertToCheckpoint(snapshotId);
          log.push('revertToCheckpoint');
        } else if (steps > 0 && h.undo) {
          for (let i = 0; i < steps; i++) { await h.undo(); log.push('undo'); }
        } else if (h.applyLatestSnapshot) {
          await h.applyLatestSnapshot();
          log.push('applyLatestSnapshot');
        } else if (h.undo) {
          await h.undo();
          log.push('undo');
        }
        await ds.waitForChangesAppliedAsync();
        await sleep(1500);
        return { actions: log, currentSnapshot: h.getCurrentSnapshotId ? h.getCurrentSnapshotId() : null };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 截图 / 量测 / CSS 差异
// ---------------------------------------------------------------------------

server.tool(
  "wix_shot_section",
  "按区块裁剪截图并落盘到 .state/shots/，返回文件路径。会自动把区块滚到可视区，避开编辑器侧栏遮挡。",
  { componentId: z.string(), padding: z.number().int().min(0).max(200).optional() },
  async ({ componentId, padding }) => {
    try {
      const hbShotS = await inappUiReady();
      if (hbShotS) return fail(new Error("wix_shot_section 需要 Playwright/CDP 截图，内置浏览器桥不提供：请用 omni_device_use 的 tab.screenshot()，数据核对用 wix_measure / wix_sections_audit。"));
      const frame = await ensureFrame();
      const page = editorPage;
      const pad = padding === undefined ? 16 : padding;
      const scrolled = await frame.evaluate(`
        (() => {
          const el = document.getElementById(${JSON.stringify(componentId)});
          if (!el) return null;
          el.scrollIntoView({ block: 'start' });
          return true;
        })()`);
      if (!scrolled) throw new Error("找不到区块: " + componentId);
      // 编辑器可能残留发布成功弹窗 / 面板，先关掉再截
      await page.keyboard.press("Escape").catch(() => {});
      await page.waitForTimeout(600);
      await page.keyboard.press("Escape").catch(() => {});
      const readiness=await frame.evaluate(mediaReady,{componentId});
      const box = await frame.evaluate(`
        (() => {
          const el = document.getElementById(${JSON.stringify(componentId)});
          if (!el) return null;
          const b = el.getBoundingClientRect();
          return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
        })()`);
      if (!box || box.w <= 0 || box.h <= 0) throw new Error("区块尺寸为 0，可能被隐藏: " + componentId);
      const off = await frameOffset(page);
      if (!off) throw new Error("找不到编辑器渲染 iframe");
      const cdp = await page.context().newCDPSession(page);
      const clip = {
        x: Math.max(0, off.x + box.x - pad),
        y: Math.max(0, off.y + box.y - pad),
        width: box.w + pad * 2,
        height: box.h + pad * 2,
        scale: 1
      };
      const shot = await cdp.send("Page.captureScreenshot", { format: "png", fromSurface: true, clip, captureBeyondViewport: true })
        .finally(() => cdp.detach().catch(() => {}));
      ensureState();
      const file = path.join(SHOT_DIR, Date.now() + "-" + componentId + ".png");
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return ok({ file, box, readiness, canvasWidth: await frame.evaluate("window.innerWidth") });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_measure",
  "一次量测多个组件：相对视口的 box、相对父容器的偏移、以及关键计算样式（字号/行高/字距/颜色/背景/圆角/内边距）。比截图更适合精确对账。",
  { componentIds: z.array(z.string()).min(1) },
  async ({ componentIds }) => {
    try {
      const res = await dsEval(`
        const ids = ${JSON.stringify(componentIds)};
        // 文档绝对坐标：getBoundingClientRect 受滚动影响，直接返回会得到负数/漂移值
        const sx = window.scrollX || document.documentElement.scrollLeft || 0;
        const sy = window.scrollY || document.documentElement.scrollTop || 0;
        const out = [];
        for (const id of ids) {
          const el = document.getElementById(id);
          if (!el) { out.push({ id: id, found: false }); continue; }
          const b = el.getBoundingClientRect();
          const parent = el.offsetParent;
          const cs = getComputedStyle(el);
          let offsetInParent = null;
          if (parent) {
            const pb = parent.getBoundingClientRect();
            offsetInParent = { x: Math.round(b.left - pb.left), y: Math.round(b.top - pb.top) };
          }
          out.push({
            id: id,
            found: true,
            box: { x: Math.round(b.x + sx), y: Math.round(b.y + sy), w: Math.round(b.width), h: Math.round(b.height) },
            boxViewport: { x: Math.round(b.x), y: Math.round(b.y) },
            offsetInParent: offsetInParent,
            style: {
              display: cs.display, fontSize: cs.fontSize, lineHeight: cs.lineHeight,
              letterSpacing: cs.letterSpacing, color: cs.color, backgroundColor: cs.backgroundColor,
              borderRadius: cs.borderRadius, padding: cs.padding, textAlign: cs.textAlign
            }
          });
        }
        return { canvasWidth: window.innerWidth, items: out };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_diff",
  "对比给定 CSS 内容与当前 global.css，返回变化块（起始行、增删行数、具体行）。用于写入前预览。",
  { content: z.string() },
  async ({ content }) => {
    try {
      const cur = await dsEval(CSS_READ_BODY + `
        const content = String(await fsys.readFile(file));
        return { length: content.length, content: content };`);
      const d = lineDiff(cur.content, content);
      return ok({ currentLength: cur.length, nextLength: content.length, ...d });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_impact",
  "写入 CSS 前预测影响面：把新 CSS 临时写进 global.css，量测各区块 h1/h2/h3/p 的字号、颜色、行高变化，然后自动还原原文件。会短暂改动文件（约 6 秒）但保证还原；中途出错也会在 finally 里回滚。只想预览文本 diff 请用 wix_css_diff。",
  { nativeLimitation, content: z.string(), restore: z.boolean().optional().describe("是否自动还原，默认 true。设为 false 则保留新 CSS（等同于 wix_css_set）") },
  async ({ content, restore, nativeLimitation }) => {
    const doRestore = restore !== false;
    try {
      // 1) 读原文（用于还原）
      const cur = await dsEval(CSS_READ_BODY + `
        const before = String(await fsys.readFile(file));
        return { content: before, length: before.length };`);

      if(!doRestore)checkVisualCode('styles/global.css',cur.content,content,nativeLimitation);
      const snapScript = `
        const snap = () => {
          const pageRef = ds.pages.getReference(__curPage());
          const kids = ds.components.getChildren(pageRef) || [];
          const rows = [];
          // nth 必须是「第几个 Section」，不是 kids 的索引——kids 里混有非 Section 元素
          let secIdx = 0;
          for (let i = 0; i < kids.length; i++) {
            const k = kids[i];
            let t = '';
            try { t = ds.components.getType(k); } catch (e) { }
            if (!/Section/i.test(t)) continue;
            secIdx++;
            const el = document.getElementById(k.id);
            if (!el) continue;
            const typo = {};
            for (const tag of ['h1', 'h2', 'h3', 'p']) {
              const n = el.querySelector(tag);
              if (n) {
                const cs = getComputedStyle(n);
                typo[tag] = cs.fontSize + '|' + cs.color + '|' + cs.lineHeight + '|' + cs.letterSpacing;
              }
            }
            rows.push({ nth: secIdx, id: k.id, typo });
          }
          return rows;
        };
      `;

      // 2) 采集基线
      const before = await dsEval(snapScript + " return snap();");

      let after = null;
      let error = null;
      try {
        // 3) 临时写入新 CSS 并等待编译生效
        await dsEval(CSS_READ_BODY + `
          await fsys.writeFile(file, ${JSON.stringify(content)});
          try { fsys.flush(); } catch (e) { }
          await sleep(1600);
          try { ds.customCSS.refresh(); } catch (e) { }
          await sleep(2400);
          return true;`);
        // 4) 量测
        after = await dsEval(snapScript + " return snap();");
      } catch (e) {
        error = String(e.message || e).slice(0, 200);
      } finally {
        // 5) 无论如何都还原
        if (doRestore) {
          try {
            await dsEval(CSS_READ_BODY + `
              await fsys.writeFile(file, ${JSON.stringify(cur.content)});
              try { fsys.flush(); } catch (e) { }
              await sleep(1200);
              try { ds.customCSS.refresh(); } catch (e) { }
              await sleep(1800);
              return true;`);
          } catch (e) {
            log.error("css.impactRestoreFailed", { err: String(e.message || e).slice(0, 200) });
          }
        }
      }

      if (error) return fail(new Error("试注入失败：" + error + (doRestore ? "（原文件已还原）" : "")));

      // 6) 比对
      const changed = [];
      for (let i = 0; i < before.length; i++) {
        const b = before[i], a = after && after[i];
        if (!a) continue;
        const diffs = [];
        for (const tag of ["h1", "h2", "h3", "p"]) {
          const bv = b.typo[tag], av = a.typo[tag];
          if (!bv || !av || bv === av) continue;
          const bp = bv.split("|"), ap = av.split("|");
          const field = ["fontSize", "color", "lineHeight", "letterSpacing"];
          const ch = [];
          for (let f = 0; f < 4; f++) if (bp[f] !== ap[f]) ch.push({ field: field[f], before: bp[f], after: ap[f] });
          if (ch.length) diffs.push({ tag, changes: ch });
        }
        if (diffs.length) changed.push({ nth: b.nth, id: b.id, diffs });
      }

      return ok({
        sectionCount: before.length,
        affectedCount: changed.length,
        unaffectedCount: before.length - changed.length,
        affected: changed,
        restored: doRestore,
        originalLength: cur.length,
        testLength: content.length
      });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 站点与会话配置
// ---------------------------------------------------------------------------

server.tool(
  "wix_sites",
  "列出当前浏览器里所有 Wix 编辑器标签页，并解析出 metaSiteId / pageId / 站点名。换站点时先调这个拿新的编辑器 URL。",
  {},
  async () => {
    try {
      if (hostOnly) {
        return ok({
          count: 0, editors: [], channel: 'workbuddy-iab',
          note: 'WorkBuddy 宿主内置浏览器没有 CDP 枚举：标签列表用 mcp__browser__user_open_tabs / tabs_list，站点用 tab_url 的 metaSiteId 或 wix_workbuddy_iab 匹配。',
          next: ['mcp__browser__browsers_list', 'mcp__browser__browser_info', 'mcp__browser__user_open_tabs']
        });
      }
      const hbSites = await inappUiReady();
      if (hbSites) {
        // 桥模式只能看到已注入客户端的编辑器标签（=当前绑定站点），没法像 CDP 那样枚举整个浏览器
        let pageId = null, meta = null;
        try { const u = new URL(EDITOR_URL); meta = u.searchParams.get("metaSiteId"); const m = u.pathname.match(/\/studio\/([^/?]+)/); pageId = m ? m[1] : null; } catch (e) { }
        const eds = (hbSites.clients || []).filter(c => c.site && c.site.length > 20).map(c => ({ url: EDITOR_URL, metaSiteId: c.site, pageId, clientId: c.id, version: c.v, polls: c.polls, source: 'inapp-bridge' }));
        if (!eds.length && meta) eds.push({ url: EDITOR_URL, metaSiteId: meta, pageId, source: 'inapp-bridge-config' });
        return ok({ count: eds.length, editors: eds, currentEditorUrl: EDITOR_URL, channel: 'inapp-bridge', note: '桥模式只枚举已注入客户端的标签（不是 CDP 的全浏览器枚举）' });
      }
      await connect();
      const list = [];
      for (const ctx of browser.contexts()) {
        for (const p of ctx.pages()) {
          const url = p.url();
          if (!/editor\.wix\.com/.test(url)) continue;
          let metaSiteId = null, pageId = null, host = null;
          try {
            const u = new URL(url);
            host = u.hostname;
            metaSiteId = u.searchParams.get("metaSiteId");
            const m = u.pathname.match(/\/studio\/([^/?]+)/);
            pageId = m ? m[1] : null;
          } catch (e) { }
          list.push({ url, host, metaSiteId, pageId, title: await p.title().catch(() => null) });
        }
      }
      return ok({ count: list.length, editors: list, currentEditorUrl: EDITOR_URL });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_set_config",
  "设置并持久化编辑器 URL / CDP 地址（写入 .state/config.json）。用于切换站点，避免改代码。",
  { editorUrl: z.string().optional(), cdpUrl: z.string().optional() },
  async ({ editorUrl, cdpUrl }) => {
    try {
      const next = readJson(CONFIG_FILE, {});
      if(editorUrl&&!identity(editorUrl)) throw Error("无效 Wix Studio URL");
      if (editorUrl) { next.editorUrl = editorUrl; EDITOR_URL = editorUrl; }
      if (cdpUrl) next.cdpUrl = cdpUrl;
      writeJson(CONFIG_FILE, next);
      return ok({ config: next, activeEditorUrl: EDITOR_URL, note: "cdpUrl 需要重启 MCP 才生效；editorUrl 立即生效" });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 抗位移选择器 / 组件跨容器移动 / CSS 托管块
// ---------------------------------------------------------------------------

server.tool(
  "wix_css_plan",
  "扫描页面所有区块，为每个区块生成抗位移的 CSS 选择器（基于区块内独有的 h1/h2/h3/图片特征），并用 querySelectorAll 验证唯一性。插入或删除区块后用它重新取选择器，替代易错位的 nth-of-type。",
  {},
  async () => {
    try {
      const res = await dsEval(`
        const pageRef = ds.pages.getReference(__curPage());
        const kids = ds.components.getChildren(pageRef) || [];
        const sections = [];
        for (const k of kids) {
          let t = '';
          try { t = ds.components.getType(k); } catch (e) { }
          if (/Section/i.test(t)) sections.push(k);
        }
        const feats = [];
        for (let i = 0; i < sections.length; i++) {
          const el = document.getElementById(sections[i].id);
          if (!el) { feats.push({ nth: i + 1, id: sections[i].id, missing: true }); continue; }
          const count = (sel) => el.querySelectorAll(sel).length;
          const first = (sel) => { const t = el.querySelector(sel); return t ? t.textContent.trim().slice(0, 40) : null; };
          feats.push({
            nth: i + 1,
            id: sections[i].id,
            h1: count('h1'), h2: count('h2'), h3: count('h3'),
            p: count('p'), a: count('a'), btn: count('button'),
            img: count('img'), video: count('video'),
            heading: first('h1') || first('h2') || first('h3'),
            textHead: (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60)
          });
        }
        const total = sections.length;
        const plans = [];
        for (const f of feats) {
          if (f.missing) { plans.push({ nth: f.nth, id: f.id, error: 'DOM 里找不到该区块' }); continue; }
          const candidates = [];

          // 生成候选选择器：先用「标签结构」缩小范围，再用「元素计数」精确区分。
          // 全部基于 DOM 结构，与区块顺序无关，插入删除区块也不会失效。
          const parts = [];
          if (f.h1 > 0) parts.push(':has(h1)'); else parts.push(':not(:has(h1))');
          if (f.h2 > 0) parts.push(':has(h2)'); else parts.push(':not(:has(h2))');
          if (f.h3 > 0) parts.push(':has(h3)'); else parts.push(':not(:has(h3))');
          if (f.img > 0) parts.push(':has(img)'); else parts.push(':not(:has(img))');
          const sig = 'main > section' + parts.join('') + ':not(:has(h4)):not(:has(h5)):not(:has(h6))';

          // 用 p 的个数作为第二层区分（同一标签结构的区块往往靠段落数不同）
          const countSel = (n) => n === 1
            ? ':not(:has(p:nth-of-type(2)))'
            : ':has(p:nth-of-type(' + n + '))';
          const sigP = f.p > 0 ? sig + countSel(f.p) : sig;

          candidates.push(sigP);        // 标签结构 + 段落计数（最精确）
          candidates.push(sig);         // 仅标签结构
          if (f.a > 0) candidates.push(sig + ':has(a)');
          if (f.h3 > 0) candidates.push('main > section:has(h3)');
          if (f.h2 > 0) candidates.push('main > section:has(h2)');
          if (f.h1 > 0) candidates.push('main > section:has(h1)');

          // 末位兜底：nth-of-type（位置一变就失效）
          candidates.push('main > section:nth-of-type(' + f.nth + ')');

          const checked = [];
          const seen = new Set();
          for (const sel of candidates) {
            if (seen.has(sel)) continue;
            seen.add(sel);
            let n = -1;
            try { n = document.querySelectorAll(sel).length; } catch (e) { n = -2; }
            checked.push({ selector: sel, matches: n, unique: n === 1 });
          }

          // 精简：在保持唯一的条件下，逐个去掉 :not(:has(h4/h5/h6)) 这类冗余条件，让选择器更好读
          const simplify = (sel) => {
            if (!sel || document.querySelectorAll(sel).length !== 1) return sel;
            let cur = sel;
            const dropParts = [':not(:has(h4))', ':not(:has(h5))', ':not(:has(h6))', ':not(:has(img))', ':has(img)'];
            for (const p of dropParts) {
              if (cur.indexOf(p) < 0) continue;
              const next = cur.replace(p, '');
              try {
                if (document.querySelectorAll(next).length === 1) cur = next;
              } catch (e) { }
            }
            return cur;
          };
          // 稳定 = 唯一，且不依赖「区块自身的位置」。
          // 注意：:has(p:nth-of-type(3)) 里的 nth-of-type 是在数区块内部的段落，属于结构特征，
          // 不会因插入/删除区块而失效；只有 section:nth-of-type(n) 这种才是位置依赖。
          const isPositionDependent = (sel) => /section:nth-of-type\(\d+\)/.test(sel);
          const stableRaw = checked.find(c => c.unique && !isPositionDependent(c.selector)) || null;
          const fallback = checked.find(c => c.unique) || null;
          const pick = stableRaw || fallback;
          // 输出前精简，保持唯一性不变
          const simplified = pick ? simplify(pick.selector) : null;
          const stable = stableRaw ? { selector: simplified } : null;
          plans.push({
            nth: f.nth, id: f.id, heading: f.heading,
            counts: { h1: f.h1, h2: f.h2, h3: f.h3, p: f.p, a: f.a, img: f.img },
            stableSelector: simplified,
            selectorLength: simplified ? simplified.length : 0,
            fragile: !stable && !!fallback,
            candidates: checked,
            warning: stable ? null : (fallback ? '只能用 nth-of-type，插入或删除区块后会失效' : '没有唯一选择器，建议先给该区块加独有文本')
          });
        }
        return { sectionCount: total, canvasWidth: window.innerWidth, plans: plans };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_move_component",
  "把组件移动（重新挂载）到另一个容器里。优先 setContainer，失败则回退 reparentComponentToPage。移动后建议立刻 wix_sections_audit / wix_measure 复核。\n移动前自动快照该组件与目标容器的布局到 .state/layout-backups。",
  { componentId: z.string(), targetContainerId: z.string() },
  async ({ componentId, targetContainerId }) => {
    try {
      const backupFile = await snapshotLayout([componentId, targetContainerId], "move");
      const res = await dsEval(`
        const ref = await __ref(${JSON.stringify(componentId)});
        const target = await __ref(${JSON.stringify(targetContainerId)});
        const errors = [];
        let via = null;
        try { await ds.components.setContainer(ref, target); via = 'setContainer'; }
        catch (e) { errors.push('setContainer: ' + String(e && e.message).slice(0, 160)); }
        if (!via) {
          try { await ds.components.reparentComponentToPage(ref, ds.pages.getReference(__curPage())); via = 'reparentComponentToPage'; }
          catch (e) { errors.push('reparentComponentToPage: ' + String(e && e.message).slice(0, 160)); }
        }
        await ds.waitForChangesAppliedAsync();
        await sleep(1400);
        const el = document.getElementById(ref.id);
        const b = el ? el.getBoundingClientRect() : null;
        const sx2 = window.scrollX || document.documentElement.scrollLeft || 0;
        const sy2 = window.scrollY || document.documentElement.scrollTop || 0;
        return {
          via: via,
          errors: errors,
          parentId: el && el.parentElement ? (el.parentElement.id || String(el.parentElement.className).slice(0, 40)) : null,
          box: b ? { x: Math.round(b.x + sx2), y: Math.round(b.y + sy2), w: Math.round(b.width), h: Math.round(b.height) } : null
        };
      `);
      return ok({ ...res, backupFile });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_block_list",
  "列出 global.css 里由本工具托管的命名样式块（/* >>> wix:name */ ... /* <<< wix:name */）及其行号。",
  {},
  async () => {
    try {
      const res = await dsEval(CSS_READ_BODY + `
        const content = String(await fsys.readFile(file));
        const lines = content.split('\\n');
        const blocks = [];
        let open = null;
        for (let i = 0; i < lines.length; i++) {
          const m = lines[i].match(/\\/\\* >>> wix:([A-Za-z0-9_-]+) \\*\\//);
          if (m) { open = { name: m[1], startLine: i + 1 }; continue; }
          const e = lines[i].match(/\\/\\* <<< wix:([A-Za-z0-9_-]+) \\*\\//);
          if (e && open && e[1] === open.name) {
            blocks.push({ name: open.name, startLine: open.startLine, endLine: i + 1, lines: i + 1 - open.startLine - 1 });
            open = null;
          }
        }
        return { length: content.length, lineCount: lines.length, blocks: blocks, unclosed: open };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_css_block_set",
  "写入或替换 global.css 里的一个命名样式块（幂等）。同一名字多次调用只保留最后一次内容，不会污染其他样式；比整体覆盖更安全。",
  { nativeLimitation, name: z.string().regex(/^[A-Za-z0-9_-]+$/), css: z.string() },
  async ({ name, css, nativeLimitation }) => {
    try {
      checkVisualCode('styles/global.css','',css,nativeLimitation);
      const begin = "/* >>> wix:" + name + " */";
      const end = "/* <<< wix:" + name + " */";
      const res = await dsEval(CSS_READ_BODY + `
        const content = String(await fsys.readFile(file));
        const begin = ${JSON.stringify(begin)};
        const end = ${JSON.stringify(end)};
        const css = ${JSON.stringify(css)};
        const i = content.indexOf(begin);
        const j = content.indexOf(end);
        let next = '';
        let action = '';
        if (i >= 0 && j > i) {
          next = content.slice(0, i) + begin + "\\n" + css + "\\n" + end + content.slice(j + end.length);
          action = 'replaced';
        } else {
          const tail = content.replace(/\\s+$/, '');
          next = tail + "\\n\\n" + begin + "\\n" + css + "\\n" + end + "\\n";
          action = 'created';
        }
        await fsys.writeFile(file, next);
        try { fsys.flush(); } catch (e) { }
        await sleep(1500);
        try { ds.customCSS.refresh(); } catch (e) { }
        await sleep(2000);
        return { action: action, name: ${JSON.stringify(name)}, beforeLength: content.length, afterLength: next.length };
      `);
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 代码层：搜索 / 局部改写 / 备份还原 / 轻量静态检查
// 全部走 ds.wixCode.fileSystem，不依赖 ide.wix-code.com 页面
// ---------------------------------------------------------------------------

const CODE_WALK = `
  const __all = [];
  const __walk = async (desc, base, depth) => {
    if (depth > 6 || __all.length > 500) return;
    let kids = {};
    try { kids = (await __fs.getChildren(desc)) || {}; } catch (e) { return; }
    const list = Object.values(kids);
    for (const d of list) {
      if (!d) continue;
      const p = base ? base + '/' + d.name : d.name;
      if (d.directory) { await __walk(d, p, depth + 1); }
      else { __all.push({ path: p, desc: d }); }
    }
  };
  const __rootKeys = Object.keys(__roots);
  for (const k of __rootKeys) { await __walk(__roots[k], k, 0); }
`;

server.tool(
  "wix_code_search",
  "跨文件搜索 Velo 代码（等价于 IDE 的 Ctrl+Shift+F，但更可控）。支持普通字符串或正则，可限定目录前缀，返回 文件:行号:内容。",
  {
    query: z.string(),
    path: z.string().optional().describe("限定目录前缀，如 pages 或 backend"),
    isRegex: z.boolean().optional(),
    maxResults: z.number().int().min(1).max(300).optional()
  },
  async ({ query, path, isRegex, maxResults }) => {
    try {
      const res = await dsEval(`
        ${FS_HELPERS}
        ${CODE_WALK}
        const prefix = ${JSON.stringify(path || "")};
        const exts = ['.js', '.jsx', '.ts', '.tsx', '.css', '.json', '.md'];
        const files = __all.filter(f => {
          const okExt = exts.some(e => f.path.toLowerCase().endsWith(e));
          const okPre = !prefix || f.path.indexOf(prefix) === 0;
          return okExt && okPre;
        }).slice(0, 220);
        const out = [];
        for (const f of files) {
          let text = '';
          try { text = String(await __fs.readFile(f.desc)); } catch (e) { continue; }
          out.push({ path: f.path, text: text });
        }
        return out;
      `);
      const isRe = !!isRegex;
      let re = null;
      if (isRe) { try { re = new RegExp(query, "g"); } catch (e) { return fail(new Error("正则无效: " + e.message)); } }
      const limit = maxResults || 60;
      const matches = [];
      let hitFiles = 0;
      for (const f of res) {
        let hit = 0;
        const lines = f.text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          let ok = false;
          if (isRe) { re.lastIndex = 0; ok = re.test(lines[i]); }
          else ok = lines[i].indexOf(query) >= 0;
          if (ok) {
            hit++;
            if (matches.length < limit) matches.push({ file: f.path, line: i + 1, text: lines[i].trim().slice(0, 160) });
          }
        }
        if (hit > 0) hitFiles++;
      }
      return ok({ query, searchedFiles: res.length, hitFiles, matchCount: matches.length, truncated: matches.length >= limit, matches });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_code_apply",
  "对单个代码文件做局部替换（不整文件覆盖）：返回替换次数与前后 diff，并自动把改前内容备份到 .state/code-backups。改 Velo 代码优先用这个，而不是 wix_write_code。",
  { nativeLimitation,
    path: z.string().describe("文件路径，如 pages/Home.c1dmp.js"),
    find: z.string().describe("要查找的内容；isRegex=true 时按正则"),
    replace: z.string(),
    isRegex: z.boolean().optional()
  },
  async ({ path: filePath, find, replace, isRegex, nativeLimitation }) => {
    try {
      const cur = await dsEval(`
        ${FS_HELPERS}
        const d = await __resolve(${JSON.stringify(filePath)});
        if (d.directory) throw new Error('这是目录，不是文件: ' + ${JSON.stringify(filePath)});
        return { content: String(await __fs.readFile(d)) };
      `);
      const before = cur.content;
      let next = "";
      let count = 0;
      if (isRegex) {
        let re;
        try { re = new RegExp(find, "g"); } catch (e) { return fail(new Error("正则无效: " + e.message)); }
        const m = before.match(re);
        count = m ? m.length : 0;
        next = before.replace(re, replace);
      } else {
        count = before.split(find).length - 1;
        next = before.split(find).join(replace);
      }
      if (count === 0) return fail(new Error("没有找到要替换的内容，文件未修改"));
      checkVisualCode(filePath,before,next,nativeLimitation);
      const backupDir = path.join(STATE_DIR, "code-backups");
      fs.mkdirSync(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, Date.now() + "-" + filePath.replace(/[\\/]/g, "_") + ".json");
      fs.writeFileSync(backupFile, JSON.stringify({ path: filePath, savedAt: new Date().toISOString(), content: before }, null, 2), "utf8");
      await dsEval(`
        ${FS_HELPERS}
        const d = await __resolve(${JSON.stringify(filePath)});
        return await __writeChecked(__fs,__resolve,__clean(${JSON.stringify(filePath)}),${JSON.stringify(before)},${JSON.stringify(next)});
      `);
      return ok({ path: filePath, replaced: count, beforeLength: before.length, afterLength: next.length, backupFile, diff: lineDiff(before, next) });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_code_backup",
  "备份代码：不传 path 备份全部 .js/.css/.json，传 path 只备份该文件。输出到 .state/code-backups，供 wix_code_restore 还原。",
  { path: z.string().optional() },
  async ({ path: only }) => {
    try {
      const data = await dsEval(`
        ${FS_HELPERS}
        ${CODE_WALK}
        const only = ${JSON.stringify(only || "")};
        const targets = only
          ? [only]
          : __all.filter(f => ['.js', '.jsx', '.ts', '.tsx', '.css', '.json'].some(e => f.path.toLowerCase().endsWith(e))).map(f => f.path);
        const files = [];
        for (const p of targets.slice(0, 400)) {
          try {
            const d = await __resolve(p);
            if (d.directory) continue;
            files.push({ path: p, content: String(await __fs.readFile(d)) });
          } catch (e) { }
        }
        return files;
      `);
      if (!data.length) return fail(new Error("没有可备份的文件"));
      const backupDir = path.join(STATE_DIR, "code-backups");
      fs.mkdirSync(backupDir, { recursive: true });
      const file = path.join(backupDir, Date.now() + "-" + (only ? "single" : "full") + ".json");
      fs.writeFileSync(file, JSON.stringify({ savedAt: new Date().toISOString(), scope: only || "all", files: data }, null, 2), "utf8");
      return ok({ file, fileCount: data.length, paths: data.map((f) => f.path) });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_code_restore",
  "从备份文件还原代码，支持两种格式：① wix_code_backup 生成的多文件快照 {files:[...]}；② wix_css_set / wix_write_code 自动生成的单文件备份 {path,content}。\n安全护栏：还原前会读取每个文件的当前内容，若备份内容比现状短 50% 以上会拒绝（防止还原到坏备份），确认无误请传 force=true。",
  { backup: z.string(), path: z.string().optional(), force: z.boolean().optional() },
  async ({ backup, path: only, force }) => {
    try {
      const backupDir = path.join(STATE_DIR, "code-backups");
      const full = path.isAbsolute(backup) ? backup : path.join(backupDir, backup);
      if (!fs.existsSync(full)) throw new Error("备份文件不存在: " + full);
      const snap = JSON.parse(fs.readFileSync(full, "utf8"));

      // 兼容两种格式：多文件快照 vs 单文件自动备份
      let files = [];
      if (Array.isArray(snap.files)) {
        files = snap.files;
      } else if (typeof snap.content === "string" && typeof snap.path === "string") {
        files = [{ path: snap.path, content: snap.content }];
      } else {
        throw new Error("无法识别的备份格式，期望 {files:[...]} 或 {path,content}。keys=" + Object.keys(snap).join(","));
      }

      if (only) files = files.filter((f) => f.path === only);
      if (!files.length) {
        return fail(new Error("备份里没有匹配的文件" + (only ? "（要求 path=" + only + "）" : "") +
          "。备份内含: " + ((snap.files ? snap.files.map(f => f.path) : [snap.path]).join(", ") || "(空)")));
      }

      // 护栏：逐个文件比对现状，防止把大文件还原成残缺备份
      const map = {};
      const shrink = [];
      for (const f of files) {
        map[f.path] = f.content;
        try {
          const cur = await dsEval(`
            ${FS_HELPERS}
            try {
              const d = await __resolve(${JSON.stringify(f.path)});
              if (d.directory) return { isDir: true };
              const c = await __fs.readFile(d);
              return { length: String(c).length };
            } catch (e) { return { missing: true }; }`);
          if (cur && typeof cur.length === "number" && cur.length > 200 &&
              f.content.length < cur.length * 0.5) {
            shrink.push({ path: f.path, backupLength: f.content.length, currentLength: cur.length });
          }
        } catch (e) { }
      }
      if (shrink.length && !force) {
        return fail(new Error(
          "疑似坏备份已拦截：以下文件的备份内容远小于当前内容，还原会导致内容丢失。\n" +
          JSON.stringify(shrink, null, 2) +
          "\n\n· 换一个完整备份再试（可用 wix_code_backup 查看历史）\n" +
          "· 确认就是要还原到这个版本，传 force=true\n" +
          "所有文件均未被修改。"
        ));
      }

      const res = await dsEval(`
        ${FS_HELPERS}
        const map = ${JSON.stringify(map)};
        const written = [];
        const failed = [];
        for (const p of Object.keys(map)) {
          try {
            const d = await __resolve(p);
            await __writeChecked(__fs,__resolve,__clean(p),String(await __fs.readFile(d)),map[p]);
            written.push(p);
          } catch (e) { failed.push(p + ': ' + String(e && e.message).slice(0, 80)); }
        }
        try { __fs.flush(); } catch (e) { }
        await sleep(900);
        return { written: written, failed: failed };
      `);
      return ok({
        backupFile: full,
        savedAt: snap.savedAt,
        format: Array.isArray(snap.files) ? "multi" : "single",
        forced: !!force,
        ...res
      });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_layout_restore",
  "从快照还原布局或样式。布局与样式写入都不进编辑器撤销历史（实测 canUndo 始终 false），改错只能靠这里回滚。\n支持 kind：breakpoint（断点布局，新增覆盖仅恢复原有效值）、layout（响应式布局）、style（组件样式）、design（背景）、theme（主题色）、pageBg（页面背景）。\n不传 backup 时列出全部快照；传 backup 还原该快照；再传 componentId 只还原其中一个。",
  {
    backup: z.string().optional().describe("快照文件名（.state/layout-backups 下）或绝对路径；省略则列出所有快照"),
    componentId: z.string().optional().describe("只还原这一个组件"),
    dryRun: z.boolean().optional().describe("只比对差异不写入")
  },
  async ({ backup, componentId, dryRun }) => {
    try {
      ensureState();
      if (!backup) {
        const files = fs.readdirSync(LAYOUT_DIR).filter((f) => f.endsWith(".json")).sort().reverse().slice(0, 50);
        return ok({
          dir: LAYOUT_DIR,
          count: files.length,
          snapshots: files.map((f) => {
            const j = readJson(path.join(LAYOUT_DIR, f), {});
            return { file: f, savedAt: j.savedAt, kind: j.kind || "layout", reason: j.reason, pageId: j.pageId, canvasWidth: j.canvasWidth, components: Object.keys(j.items || {}) };
          })
        });
      }

      const full = path.isAbsolute(backup) ? backup : path.join(LAYOUT_DIR, backup);
      if (!fs.existsSync(full)) throw new Error("快照不存在: " + full);
      const snap = JSON.parse(fs.readFileSync(full, "utf8"));
      if(snap.kind==="breakpoint"){
        const id=componentId||Object.keys(snap.items)[0];
        return ok({...await runBreakpoint({componentId:id,dryRun:!!dryRun},snap,true),dryRun:!!dryRun});
      }
      const items = snap.items || {};
      let ids = Object.keys(items).filter((id) => items[id] && items[id].found);
      if (componentId) {
        if (!items[componentId]) throw new Error("快照里没有组件 " + componentId + "，内含: " + Object.keys(items).join(", "));
        ids = [componentId];
      }
      if (!ids.length) throw new Error("快照里没有可还原的组件（全部 found=false）");

      // 按 ids 过滤后再下发，否则 componentId 参数不起作用
      const picked = {};
      for (const id of ids) picked[id] = items[id];

      const res = await dsEval(`
        const items = ${JSON.stringify(picked)};
        const snapKinds = ${JSON.stringify(snap.kinds || [snap.kind || "layout"])};
        const dryRun = ${dryRun ? "true" : "false"};
        const readOne = (ref, kind) => {
          if (kind === 'style') return ds.components.style.get(ref);
          if (kind === 'design') return ds.components.design.get(ref);
          return ds.responsiveLayout.get(ref);
        };
        const writeOne = async (ref, kind, val) => {
          if (kind === 'style') return ds.components.style.update(ref, val);
          if (kind === 'design') return ds.components.design.update(ref, val);
          return ds.responsiveLayout.update(ref, val);
        };
        // 比较用：剔除 Wix 每次写入都会重算的字段，并做键排序后再序列化。
        // 1) metaData.sig 是内容签名，写一次变一次，与内容是否一致无关
        // 2) 快照经磁盘读写后对象键顺序会变，直接 JSON.stringify 会误判为不同
        const normalize = (v) => {
          const sortDeep = (x) => {
            if (x === null || typeof x !== 'object') return x;
            if (Array.isArray(x)) return x.map(sortDeep);
            const o = {};
            for (const k of Object.keys(x).sort()) o[k] = sortDeep(x[k]);
            return o;
          };
          if (v === null || v === undefined) return JSON.stringify(v);
          const c = sortDeep(JSON.parse(JSON.stringify(v)));
          const drop = (o) => {
            if (!o || typeof o !== 'object') return;
            if (o.metaData && typeof o.metaData === 'object') delete o.metaData.sig;
            for (const k of Object.keys(o)) drop(o[k]);
          };
          drop(c);
          return JSON.stringify(c);
        };
        const out = [];
        for (const id of Object.keys(items)) {
          const it = items[id];
          if (!it || !it.found) { out.push({ id, ok: false, error: '快照时就没读到: ' + (it && it.error) }); continue; }
          const vals = it.values || {};
          // 兼容更早的快照格式 {layout} / {value}
          if (it.layout !== undefined && vals.layout === undefined) vals.layout = it.layout;
          if (it.value !== undefined && !Object.keys(vals).length) {
            vals[snapKinds.indexOf('theme') >= 0 ? 'theme' : 'layout'] = it.value;
          }
          const todo = [];
          let ref = null;
          try {
            if (snapKinds.indexOf('pageBg') < 0) ref = await __ref(id);
          } catch (e) {
            out.push({ id, ok: false, error: '组件不存在: ' + String(e && e.message).slice(0, 80) });
            continue;
          }
          for (const k of Object.keys(vals)) {
            if (k === 'theme') { todo.push({ kind: 'theme' }); continue; }
            if (k === 'pageBg') { todo.push({ kind: 'pageBg' }); continue; }
            let cur = null;
            try { cur = normalize(readOne(ref, k)); } catch (e) { }
            if (cur !== normalize(vals[k])) todo.push({ kind: k });
          }
          if (!todo.length) { out.push({ id, ok: true, changed: false }); continue; }
          if (dryRun) { out.push({ id, ok: true, changed: true, dryRun: true, wouldRestore: todo.map(x => x.kind) }); continue; }
          const results = [];
          for (const t of todo) {
            try {
              if (t.kind === 'theme') {
                const all = ds.theme.colors.getAll();
                const upd = { ...all };
                for (const c of Object.keys(vals.theme || {})) upd[c] = vals.theme[c];
                ds.theme.colors.update(upd);
              } else if (t.kind === 'pageBg') {
                const data = ds.pages.data.get(id);
                ds.pages.data.update(id, { ...data, pageBackgrounds: vals.pageBg });
              } else {
                await writeOne(ref, t.kind, vals[t.kind]);
              }
              await ds.waitForChangesAppliedAsync();
              await sleep(400);
              let afterRaw = null;
              try {
                afterRaw = t.kind === 'theme'
                  ? (() => { const o = {}; for (const c of Object.keys(vals.theme || {})) o[c] = ds.theme.colors.get(c); return o; })()
                  : t.kind === 'pageBg' ? (ds.pages.data.get(id) && ds.pages.data.get(id).pageBackgrounds)
                  : readOne(ref, t.kind);
              } catch (e) { }
              const afterStr = normalize(afterRaw);
              const wantStr = normalize(t.kind === 'theme' ? vals.theme : t.kind === 'pageBg' ? vals.pageBg : vals[t.kind]);
              results.push({ kind: t.kind, ok: true, match: afterStr === wantStr });
            } catch (e) {
              results.push({ kind: t.kind, ok: false, error: String(e && e.message).slice(0, 120) });
            }
          }
          out.push({ id, ok: results.every(r => r.ok), changed: true, match: results.every(r => r.match), parts: results });
        }
        await sleep(500);
        return { restored: out.filter(x => x.ok && x.changed).length, unchanged: out.filter(x => x.ok && !x.changed).length, failed: out.filter(x => !x.ok).length, details: out };`);

      return ok({ backupFile: full, savedAt: snap.savedAt, kind: snap.kind || "layout", dryRun: !!dryRun, ...res });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_code_lint",
  "轻量静态检查（不依赖 IDE）：括号配平、未使用的 import、console.log 残留、TODO/FIXME、CSS 重复选择器、空 CSS 规则。返回按文件分组的 findings。",
  { path: z.string().optional().describe("只看某个文件") },
  async ({ path: only }) => {
    try {
      const data = await dsEval(`
        ${FS_HELPERS}
        ${CODE_WALK}
        const only = ${JSON.stringify(only || "")};
        const targets = __all.filter(f => {
          const low = f.path.toLowerCase();
          const okExt = low.endsWith('.js') || low.endsWith('.css');
          return okExt && (!only || f.path === only);
        }).slice(0, 120);
        const out = [];
        for (const f of targets) {
          try { out.push({ path: f.path, content: String(await __fs.readFile(f.desc)) }); } catch (e) { }
        }
        return out;
      `);
      const findings = [];
      const push = (file, level, rule, line, detail) => findings.push({ file, level, rule, line, detail });
      for (const f of data) {
        const isCss = f.path.toLowerCase().endsWith(".css");
        const lines = f.content.split("\n");
        let depth = 0;
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i];
          for (const ch of l) { if (ch === "{") depth++; else if (ch === "}") depth--; }
        }
        if (depth !== 0) push(f.path, "error", "brace_balance", null, "花括号不配平，差值 " + depth);
        if (isCss) {
          const seen = new Map();
          for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(/^\s*([^{}@][^{}]*)\{/);
            if (m) {
              const sel = m[1].trim();
              if (!sel) continue;
              if (seen.has(sel)) push(f.path, "warn", "duplicate_selector", i + 1, "选择器重复，首次出现在第 " + seen.get(sel) + " 行: " + sel.slice(0, 80));
              else seen.set(sel, i + 1);
            }
            if (/^\s*[^{}]+\{\s*\}\s*$/.test(lines[i])) push(f.path, "info", "empty_rule", i + 1, l.trim().slice(0, 80));
          }
          const importants = (f.content.match(/!important/g) || []).length;
          if (importants > 60) push(f.path, "warn", "important_overuse", null, "!important 共 " + importants + " 处，后续维护会很难覆盖");
        } else {
          const importRe = /import\s+([^'"]+)\s+from\s+['"][^'"]+['"]/g;
          let m;
          while ((m = importRe.exec(f.content)) !== null) {
            const clause = m[1].replace(/[{}]/g, " ").replace(/\s+as\s+/g, " ").trim();
            const names = clause.split(/[\s,]+/).filter(Boolean);
            for (const n of names) {
              if (n === "*" || n === "default") continue;
              const rest = f.content.slice(0, m.index) + f.content.slice(m.index + m[0].length);
              const used = new RegExp("\\b" + n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b").test(rest);
              if (!used) push(f.path, "warn", "unused_import", null, "import 了 " + n + " 但未使用");
            }
          }
          for (let i = 0; i < lines.length; i++) {
            if (/console\.log\(/.test(lines[i])) push(f.path, "info", "console_log", i + 1, lines[i].trim().slice(0, 100));
            if (/TODO|FIXME/.test(lines[i])) push(f.path, "info", "todo", i + 1, lines[i].trim().slice(0, 100));
          }
        }
      }
      const summary = { error: 0, warn: 0, info: 0 };
      for (const f of findings) summary[f.level] = (summary[f.level] || 0) + 1;
      return ok({ scannedFiles: data.length, summary, findingCount: findings.length, findings: findings.slice(0, 120) });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// UI 通道：直接驱动编辑器界面（同一个 CDP 连接，避免多 MCP 抢焦点）
// 适用：API 做不到的切断点、关弹窗/面板、点工具栏、媒体管理器上传文件
// ---------------------------------------------------------------------------

async function uiPage() {
  await ensureFrame();
  if (!editorPage || editorPage.isClosed()) throw new Error("编辑器页面不可用，先调用 wix_reopen_editor");
  return editorPage;
}
// 内置浏览器桥就绪判定：CDP 未连、桥在跑且有页面客户端 → 返回 health；否则 null。
// 界面类工具（wix_ui_* / wix_set_canvas）在桥模式下不再依赖 Playwright：改走 top 世界（编辑器外壳主世界）DOM。
async function inappUiReady() {
  if (browser && browser.isConnected()) return null;
  try { const h = await inappHealth(800); return (h && h.hasClient) ? h : null; } catch { return null; }
}

server.tool(
  "wix_ui_list_hooks",
  "列出编辑器界面当前可点击的 data-hook 控件（含文本与坐标），用于动态发现按钮，避免硬编码。可按关键词过滤。API 通道看不见 UI，选不到按钮时先调这个。",
  { filter: z.string().optional().describe("关键词过滤，如 breakpoint / zoom / close / add") },
  async ({ filter }) => {
    try {
      // 同一段枚举逻辑：CDP 下 page.evaluate 在编辑器外壳文档跑；桥模式下走 top 世界（编辑器外壳主世界）DOM。
      const listHooks = (kw) => {
        const out = [];
        const els = document.querySelectorAll("[data-hook]");
        for (const el of els) {
          const h = el.getAttribute("data-hook");
          if (!h) continue;
          if (kw && h.toLowerCase().indexOf(String(kw).toLowerCase()) < 0) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 4 || r.height < 4) continue;
          out.push({
            hook: h,
            tag: el.tagName,
            text: (el.textContent || "").trim().slice(0, 40),
            x: Math.round(r.x),
            y: Math.round(r.y),
            w: Math.round(r.width),
            h: Math.round(r.height)
          });
          if (out.length >= 150) break;
        }
        return out;
      };
      const hb = await inappUiReady();
      if (hb) {
        const hooks = await topEval(`const kw=${JSON.stringify(filter || '')}; const listHooks=${listHooks.toString()}; return listHooks(kw);`);
        return ok({ count: hooks.length, filter: filter || null, hooks, channel: 'inapp-bridge' });
      }
      const page = await uiPage();
      const hooks = await page.evaluate(listHooks, filter || "");
      return ok({ count: hooks.length, filter: filter || null, hooks });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_ui_click",
  "按 data-hook / CSS 选择器 / 可见文本点击编辑器界面元素。三者任选其一。用于 API 无法完成的界面操作（切换断点、打开面板、确认对话框）。",
  {
    hook: z.string().optional(),
    selector: z.string().optional(),
    text: z.string().optional(),
    timeoutMs: z.number().int().min(1000).max(30000).optional()
  },
  async ({ hook, selector, text, timeoutMs }) => {
    try {
      const hb = await inappUiReady();
      if (hb) {
        if (!hook && !selector && !text) return fail(new Error("hook / selector / text 至少传一个"));
        const res = await topEval(`
          const hook=${JSON.stringify(hook || '')}, selector=${JSON.stringify(selector || '')}, text=${JSON.stringify(text || '')};
          function fire(el){ el.dispatchEvent(new MouseEvent('mousedown',{bubbles:true})); el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true})); el.click(); }
          function norm(s){ return String(s||'').replace(/\\s+/g,' ').trim(); }
          let el=null;
          if (hook) el=document.querySelector('[data-hook="'+hook+'"]');
          else if (selector) el=document.querySelector(selector);
          else if (text) {
            const all=[...document.querySelectorAll('body *')].filter(function(e){ const r=e.getBoundingClientRect(); if(r.width<4||r.height<4) return false; const st=getComputedStyle(e); if(st.visibility==='hidden'||st.display==='none') return false; return norm(e.textContent).includes(text); });
            const leaf=all.filter(function(e){ return ![...e.children].some(function(c){ return norm(c.textContent).includes(text); }); });
            el=leaf[leaf.length-1]||all[all.length-1]||null;
          }
          if (!el) return {clicked:false, reason:'not found in editor shell document'};
          const r=el.getBoundingClientRect();
          try{ el.scrollIntoView({block:'center', inline:'center'}); }catch(e){}
          fire(el);
          return {clicked:true, tag:el.tagName, hook:el.getAttribute('data-hook'), text:norm(el.textContent).slice(0,40), x:Math.round(r.x), y:Math.round(r.y)};
        `);
        await new Promise(r => setTimeout(r, 900));
        if (!res || !res.clicked) return fail(new Error("桥模式（编辑器外壳主世界 DOM）没找到要点的元素；画布 iframe 里的元素要用 wix_eval scope:'canvas'，外壳控件先用 wix_ui_list_hooks 查 data-hook"));
        return ok({ clicked: { hook: hook || null, selector: selector || null, text: text || null }, element: res, channel: 'inapp-bridge' });
      }
      const page = await uiPage();
      const to = timeoutMs || 12000;
      let target = null;
      if (hook) target = "[data-hook=\"" + hook + "\"]";
      else if (selector) target = selector;
      if (target) {
        await page.click(target, { timeout: to });
      } else if (text) {
        await page.getByText(text, { exact: false }).first().click({ timeout: to });
      } else {
        return fail(new Error("hook / selector / text 至少传一个"));
      }
      const mode = await waitForStudioMode(page, hook, to);
      if (!mode) await page.waitForTimeout(900);
      return ok({ clicked: { hook: hook || null, selector: selector || null, text: text || null }, ...mode });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_ui_close_overlays",
  "关闭遮住画布的弹窗与浮层（发布成功弹窗、面板、对话框）。先按 Esc，再点可见的关闭按钮，最后报告是否仍有遮罩。截图前建议先调用。",
  { rounds: z.number().int().min(1).max(5).optional() },
  async ({ rounds }) => {
    try {
      const hb = await inappUiReady();
      if (hb) {
        const res = await topEval(`
          const n=${JSON.stringify(rounds || 3)};
          const acted=[];
          const sleep=function(ms){ return new Promise(function(r){ setTimeout(r,ms); }); };
          function escKey(){ try{ document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true})); document.dispatchEvent(new KeyboardEvent('keyup',{key:'Escape',code:'Escape',keyCode:27,which:27,bubbles:true})); }catch(e){} }
          for (let i=0;i<n;i++){
            escKey(); await sleep(400);
            const btns=document.querySelectorAll('[data-hook*="close"], [data-hook*="Close"], [aria-label*="关闭"], [aria-label*="關閉"], [aria-label*="Close"]');
            let closed=null;
            for (const b of btns){ const r=b.getBoundingClientRect(); if(r.width>6&&r.height>6){ try{ b.click(); closed=b.getAttribute('data-hook')||b.getAttribute('aria-label')||'close-button'; }catch(e){} break; } }
            if (closed){ acted.push(closed); await sleep(600); }
          }
          const dialogs=[...document.querySelectorAll('[role="dialog"], [data-hook*="modal"]')].filter(function(d){ const r=d.getBoundingClientRect(); return r.width>100&&r.height>80; });
          return {acted, stillCovered: dialogs.length>0, visibleDialogs: dialogs.length};
        `);
        return ok({ ...res, channel: 'inapp-bridge' });
      }
      const page = await uiPage();
      const n = rounds || 3;
      const acted = [];
      for (let i = 0; i < n; i++) {
        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(400);
        const closed = await page.evaluate(() => {
          const btns = document.querySelectorAll(
            "[data-hook*=\"close\"], [data-hook*=\"Close\"], [aria-label*=\"關閉\"], [aria-label*=\"关闭\"], [aria-label*=\"Close\"]"
          );
          for (const b of btns) {
            const r = b.getBoundingClientRect();
            if (r.width > 6 && r.height > 6) { b.click(); return b.getAttribute("data-hook") || b.getAttribute("aria-label") || "close-button"; }
          }
          return null;
        });
        if (closed) { acted.push(closed); await page.waitForTimeout(600); }
      }
      const state = await page.evaluate(() => {
        const dialogs = [...document.querySelectorAll("[role=\"dialog\"], [data-hook*=\"modal\"]")].filter((d) => {
          const r = d.getBoundingClientRect();
          return r.width > 100 && r.height > 80;
        });
        return { visibleDialogs: dialogs.length };
      });
      return ok({ acted, stillCovered: state.visibleDialogs > 0, visibleDialogs: state.visibleDialogs });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_ui_panel_state",
  "读取编辑器当前界面状态：断点选择、缩放、哪些工具栏按钮可见、右侧面板是否展开、是否有弹窗遮挡。startOp 前用它确认界面处于预期状态。",
  {},
  async () => {
    try {
      const hb = await inappUiReady();
      if (hb) {
        const st = await topEval(`
          const pick=function(sel){ const el=document.querySelector(sel); if(!el) return null; const r=el.getBoundingClientRect(); return {text:(el.textContent||'').trim().slice(0,60), w:Math.round(r.width), h:Math.round(r.height)}; };
          let breakpoint=null;
          for (const el of document.querySelectorAll('[data-hook^="breakpoint-"]')) { if (String(el.className).indexOf('selected')>=0) breakpoint=el.getAttribute('data-hook'); }
          const dialogs=[...document.querySelectorAll('[role="dialog"]')].filter(function(d){ const r=d.getBoundingClientRect(); return r.width>100&&r.height>80; }).length;
          return { breakpoint, zoom: pick('[data-hook="zoom-value"]'), publishButton: pick('[data-hook*="publish"], [data-hook*="Publish"]'), addSectionButton: pick('[data-hook*="add-section"], [data-hook*="addSection"]'), visibleDialogs: dialogs, hookCount: document.querySelectorAll('[data-hook]').length, url: location.href };
        `);
        const canvas = await (await ensureFrame()).evaluate("window.innerWidth").catch(() => null);
        const { url, ...rest } = st || {};
        return ok({ ...rest, canvasWidth: canvas, url, channel: 'inapp-bridge' });
      }
      const page = await uiPage();
      const st = await page.evaluate(() => {
        const pick = (sel) => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { text: (el.textContent || "").trim().slice(0, 60), w: Math.round(r.width), h: Math.round(r.height) };
        };
        let breakpoint = null;
        for (const el of document.querySelectorAll("[data-hook^=\"breakpoint-\"]")) {
          const cls = String(el.className);
          if (cls.indexOf("selected") >= 0) breakpoint = el.getAttribute("data-hook");
        }
        const dialogs = [...document.querySelectorAll("[role=\"dialog\"]")].filter((d) => {
          const r = d.getBoundingClientRect();
          return r.width > 100 && r.height > 80;
        }).length;
        return {
          breakpoint,
          zoom: pick("[data-hook=\"zoom-value\"]"),
          publishButton: pick("[data-hook*=\"publish\"], [data-hook*=\"Publish\"]"),
          addSectionButton: pick("[data-hook*=\"add-section\"], [data-hook*=\"addSection\"]"),
          visibleDialogs: dialogs,
          hookCount: document.querySelectorAll("[data-hook]").length
        };
      });
      const canvas = await (await ensureFrame()).evaluate("window.innerWidth").catch(() => null);
      return ok({ ...st, canvasWidth: canvas, url: page.url() });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_ui_shot_window",
  "整窗截图（含编辑器工具栏与侧栏），落盘到 .state/shots。用于确认界面状态（弹窗、面板、断点）。只要画布内容请用 wix_shot_section。",
  { fullPage: z.boolean().optional() },
  async ({ fullPage }) => {
    try {
      const hbShotW = await inappUiReady();
      if (hbShotW) return fail(new Error("wix_ui_shot_window 需要 CDP 像素截图，内置浏览器桥不提供：请用 omni_device_use 的 tab.screenshot()（整窗/局部均可）。"));
      const page = await uiPage();
      const cdp = await page.context().newCDPSession(page);
      const shot = await cdp.send("Page.captureScreenshot", {
        format: "png",
        fromSurface: true,
        captureBeyondViewport: !!fullPage
      });
      ensureState();
      const file = path.join(SHOT_DIR, Date.now() + "-window.png");
      fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
      return ok({ file, fullPage: !!fullPage, url: page.url() });
    } catch (e) { return fail(e); }
  }
);

server.tool(
  "wix_ui_set_files",
  "给界面里的文件上传控件设置本地文件（会遍历所有 frame 找 input[type=file]）。用于媒体管理器上传图片。返回命中的 frame 与控件数量。",
  {
    files: z.array(z.string()).min(1).describe("本地绝对路径"),
    selector: z.string().optional().describe("默认 input[type=file]")
  },
  async ({ files, selector }) => {
    try {
      const hbFiles = await inappUiReady();
      if (hbFiles) return fail(new Error("桥模式没有 Playwright，无法给 <input type=file> 塞本地文件（浏览器安全限制）：媒体上传用 wix_media_batch / wix_official_call，或在浏览器里手动选文件。"));
      const page = await uiPage();
      const sel = selector || 'input[type="file"]';
      for (const f of files) {
        if (!fs.existsSync(f)) throw new Error("本地文件不存在: " + f);
      }
      const hits = [];
      for (const fr of page.frames()) {
        try {
          const input = await fr.$(sel);
          if (!input) continue;
          const box = await input.boundingBox().catch(() => null);
          await input.setInputFiles(files);
          hits.push({ frame: fr.url().slice(0, 90), hasBox: !!box });
          break;
        } catch (e) { }
      }
      if (!hits.length) return fail(new Error("没有找到文件上传控件（先打开媒体管理器再调用）"));
      await page.waitForTimeout(1500);
      return ok({ files, uploadedTo: hits });
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// Wix 官方 MCP 聚合（实现在 lib/official.mjs）
// 官方端点是 https://mcp.wix.com/mcp（远程 HTTP MCP），支持动态客户端注册。
// 这里只做注册，OAuth 流程、连接复用、重试都在模块内部。
// ---------------------------------------------------------------------------

const official = registerOfficial(server, { z, ok, fail, cfg });
// ---------------------------------------------------------------------------
// 逃生舱
// ---------------------------------------------------------------------------
import {bridgeLayout} from './lib/bridge-layout.mjs';
server.tool('wix_inapp_layout','豆包工作内置浏览器桥一次读取目标站点当前画布，检查文字越界与相交。可传同进程前次 snapshotId 到 compareTo 比较。',{
 siteId:z.string().uuid(),compareTo:z.string().uuid().optional()
},async a=>{if(!bridgeMode)throw Error(offlineHint());return ok(await bridgeLayout(a,inappHealth,inappExec))});
import {routeWorkbuddyIab,analyzeVisibleDom,planIabActions,workbuddyIabStatus,workbuddyIabSchema,workbuddyTabListSchema,iabAccessFields} from './lib/workbuddy-iab.mjs';
import {planNative,nativeBatchSchema} from './lib/native-batch.mjs';
server.tool('wix_native_batch','内置浏览器原生编辑批次。只读比较目标与当前站点、页、标签、断点及宽度，检查纯文本和字体，逐项跳过已完成操作。editor 核对可见文字浮层、选中项和焦点，gallery 按手机原生网格排序，cycles 对照两次编辑前、中、后。返回数据计划，实际操作由授权宿主完成。',nativeBatchSchema(z),async a=>ok(planNative(a)));
server.tool('wix_responsive_review','批量预检原生文字与实测区块。items 行为 [id,tag,x,y,w,h,font,lineHeight,chars,overflow]，区块内坐标。仅在亲眼核实空图后将图片 id 列入 blankMedia。输出窄图注与图文配对、半屏空白、越界、相交和密集文字提示。单独传 changes 可批量检查原生富文本。',reviewSchema(z),async a=>ok(reviewNative(a)));
server.tool('wix_workbuddy_iab','WorkBuddy 内置浏览器（browser-use / mcp__browser__*）宿主路由。只读匹配 browsers_list、browser_info、user_open_tabs / tabs_list 的返回，判断目标站点编辑器标签是否需要 claim、是否为登录页、是否多标签歧义，并归类 browser 错误码（stale_ref、claim_required、origin_not_approved 等）给出下一步。也可传 audit 复用本地几何分析。不访问浏览器、不回显 URL 查询参数或页面文本。',workbuddyIabSchema(z),async a=>{try{return ok(routeWorkbuddyIab(a))}catch(e){return fail(e)}});
server.tool('wix_iab_snapshot','解析 WorkBuddy 内置浏览器 dom_cua_get_visible_dom 的可见 DOM 快照：按 role/tag/文本筛选可操作节点（node_id），标出原生表单控件类型与保存、发布、删除、支付等风险控件，检测快照是否达到 200 元素 / 20000 字符上限。只读离线，不访问浏览器；node_id 仅对本次快照有效。',{
 snapshot:z.string().min(1).max(20000),
 filter:z.object({roles:z.array(z.string().max(24)).max(12).optional(),tags:z.array(z.string().max(24)).max(12).optional(),text:z.string().max(80).optional(),interactiveOnly:z.boolean().optional(),limit:z.number().int().min(1).max(80).optional()}).strict().optional()
},async a=>{try{return ok(analyzeVisibleDom(a))}catch(e){return fail(e)}});
const iabKeys=z.union([z.string().min(1).max(200),z.array(z.string().min(1).max(40)).min(1).max(16)]);
const iabPoint=z.object({x:z.number(),y:z.number()}).strict();
const iabAction=z.object({
 type:z.string().min(1).max(24).describe('click | double_click | move | drag | scroll | keypress | type | screenshot'),
 x:z.number().optional(),y:z.number().optional(),
 button:z.union([z.enum(['left','middle','right','l','m','r']),z.union([z.literal(1),z.literal(2),z.literal(3)])]).optional(),
 keypress:iabKeys.optional(),keys:iabKeys.optional(),
 path:z.array(iabPoint).min(1).max(512).optional(),
 scroll_x:z.number().optional(),scroll_y:z.number().optional(),
 text:z.string().max(1000000).optional(),
 clip:z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict().optional(),
 format:z.enum(['png','jpeg']).optional(),quality:z.number().int().min(1).max(100).optional()
}).strict();
server.tool('wix_iab_actions','校验并生成 WorkBuddy 内置浏览器的 cua_execute 批次（坐标 CUA + 截图，超过 100 步自动分块）。可按截图缩放比例把图上坐标换算回原始捕获尺寸（截图被压缩时），并校验 drag 路径、按键组合、clip、文本长度与视口范围。只返回调用计划，不点击、不访问浏览器。',{
 browserId:z.number().int().min(1).optional(),tabId:z.number().int().min(1).optional(),
 actions:z.array(iabAction).min(1).max(300),
 scale:z.object({image:z.object({width:z.number().positive(),height:z.number().positive()}).strict(),capture:z.object({width:z.number().positive(),height:z.number().positive()}).strict()}).strict().optional(),
 viewport:z.object({width:z.number().positive(),height:z.number().positive()}).strict().optional()
},async a=>{try{return ok(planIabActions(a))}catch(e){return fail(e)}});
server.tool('wix_browser_status','只读核对 MCP 版本和通道。WorkBuddy 会话走宿主内置浏览器（mcp__browser__*），豆包会话走内置浏览器桥，其它会话默认专用 Edge。',{},async()=>{
 if(hostOnly||adapter.agent==='workbuddy')return ok(workbuddyIabStatus(VERSION));
 const h=await inappHealth(800);
 const cdpOn=!!browser?.isConnected();
 const viaBridge=!cdpOn&&!!h&&!!h.hasClient;
 return ok({
  version:VERSION, offlineReview:'wix_responsive_review',nativeBatch:'wix_native_batch',
  preferredChannel:viaBridge?'builtin-bridge':adapter.mode,
  connectionScope:'independent-cdp-or-bridge',
  agent:adapter.agent,mode:viaBridge?'inapp':adapter.mode,source:viaBridge?'inapp-bridge':adapter.source,connected:cdpOn||viaBridge,
  siteId:identity(EDITOR_URL)?.siteId||null,
  embeddedAvailable:!!process.env.WIX_EMBEDDED_CDP_URL,channel:viaBridge?'builtin-bridge':(adapter.mode==='embedded'?'builtin':'cdp'),
  inappBridge:h?{port:inappPort(),version:h.version||1,hasClient:!!h.hasClient,lastSeenAgoMs:h.lastSeenAgoMs,clients:h.clients||[{id:'(v1 脚本)',site:null}],queued:h.queued,active:h.active||0,inFlight:h.inFlight||0,maxActive:h.maxActive||0}:null,
  inappHint:viaBridge?'内置浏览器桥在线（v3 并发模式）：只读工具并发（写工具仍串行 + 跨进程锁，准确度优先）；wix_eval 传 parallel:true 可并发；支持 scope:"top"、wix_set_breakpoint、wix_set_canvas、wix_ui_list_hooks/wix_ui_click/wix_ui_close_overlays/wix_ui_panel_state、wix_sites（桥下走编辑器外壳主世界 DOM）；只有像素截图(wix_screenshot/wix_shot_section/wix_ui_shot_window)和文件选择(wix_ui_set_files)仍需 omni_device_use。每个工具描述末尾的【影响】【风险】【通道】直接说明后果与可用性。':(h&&!h.hasClient?'桥在跑但页面客户端离线（或客户端 token/版本过旧）：在编辑器标签重新注入客户端脚本（references/in-app-browser-runbook.md「零」）。':'桥没起：调用任意 wix_* 工具会自动拉起（也可在 wix_studio/mcp 目录手动 node inapp-bridge.mjs）。'),
  editorAttached:!!editorPage&&!editorPage.isClosed(),idleMinutes:Number(process.env.WIX_CDP_IDLE_MINUTES??15)
 });
});
server.tool('wix_browser_capabilities','只读检查已配置 CDP 的 Wix 标签及渲染帧能力；宿主内置浏览器模式返回宿主能力清单。',{},async()=>{
 if(hostOnly){
  const s=workbuddyIabStatus(VERSION);
  return ok({agent:'workbuddy',mode:'iab',channel:'workbuddy-iab',editors:[],hostBrowser:s.hostBrowser,
   note:'宿主内置浏览器没有 CDP 端点：能力清单见 hostBrowser.capabilities，标签与页面状态用 mcp__browser__* 读取。'});
 }
 await connect(false);
 const editors=[];
 for(const page of browser.contexts().flatMap(c=>c.pages())){
  const siteId=identity(page.url())?.siteId;
  if(!siteId)continue;
  const frame=page.frames().find(f=>f.url().includes('/renderer/render/document'));
  const info=frame?await frame.evaluate(()=>({ready:!!window.documentServices?.components && window.didLoadDocumentServices===true,canvas:innerWidth})).catch(()=>null):null;
  editors.push({siteId,frame:!!frame,ready:info?.ready??false,canvas:info?.canvas});
 }
 return ok({agent:adapter.agent,mode:adapter.mode,editors});
});
server.tool('wix_browser_release','断开本 MCP 的 CDP 并解除站点绑定，保留外部浏览器。',{},async()=>{
 const c=browser;
 EDITOR_URL='';connectedBefore=false;
 if(c){forget(c);await c.close()}
 return ok({released:true});
});
server.tool('wix_start_here','START HERE browser=doubao 仅走内置桥；WorkBuddy 的 iab 模式默认由宿主内置浏览器路由（browser=legacy 使用原连接）。其他客户端首次使用或连接失败先调用。只读列出已打开的 Studio 编辑器及下一步参数，不切页、不绑定、不写入。WorkBuddy 下可传 browserId 与 user_open_tabs/tabs_list 的返回（tabs），由 wix_workbuddy_iab 给出 claim/inspect/openEditor 等下一步。默认连接 Agent 内置浏览器已授权的端点；没有端点时看内置浏览器桥；只有显式传 startEdge:true 才会启动专用 Edge。',{
  startEdge:z.boolean().optional(),browser:z.enum(['iab','legacy','doubao']).optional(),siteId:z.string().uuid().optional(),
 tabs:workbuddyTabListSchema(z).optional(),
 tabId:z.union([z.number().int().min(1),z.string().min(1).max(128)]).optional(),...iabAccessFields(z),
 browserId:z.number().int().min(1).optional(),claimedOnly:z.boolean().optional()
},async({startEdge,browser:requested,siteId,tabs,tabId,hostAccess,accessIssue,browserId,claimedOnly}={})=>{
  try{
    if(hostOnly&&(startEdge||requested&&requested!=='iab'))throw Error('当前进程仅使用 WorkBuddy 内置浏览器。未切换通道。');
    if((tabs||tabId||hostAccess||accessIssue||browserId||claimedOnly)&&!useHostRoute(adapter,{browser:requested,startEdge}))throw Error('宿主标签清单只用于 browser=iab，未切换其它通道');
    if(requested==='doubao'){
      if(startEdge)throw Error('doubao 与 startEdge 不能同时指定');
      if(adapter.agent==='workbuddy')throw Error('WorkBuddy 会话使用宿主内置浏览器，不用豆包桥。请用 wix_workbuddy_iab。');
      if(!bridgeMode)throw Error('当前会话不是豆包（WIX_AGENT=doubao），不使用内置浏览器桥。其它会话默认专用 Edge。');
      const h=await ensureInappBridge(3500);
      const clients=(h?.clients||[]).filter(c=>siteId&&c.site===siteId);
      const connected=clients.length===1&&!browser?.isConnected();
      return ok({channel:'builtin-bridge',connected,clients,siteId,next:!siteId?'needSiteId':browser?.isConnected()?'CDP 已连接，请使用独立豆包 MCP 进程':clients.length>1?'selectTab':connected?'wix_inapp_layout':'检查内置桥客户端，未切换 Edge'});
    }
    if(useHostRoute(adapter,{browser:requested,startEdge})){
      if(startEdge)throw Error('iab 与 startEdge 不能同时指定');
      const route=routeWorkbuddyIab({siteId,browserId,tabId,tabs,hostAccess,accessIssue,claimedOnly});
      return ok({...route,version:VERSION,nativeBatch:'wix_native_batch',review:'wix_responsive_review',
        next:route.next??(route.blocked?route.recovery.next:
          route.action==='listTabs'?'先调用 mcp__browser__browsers_list 与 mcp__browser__browser_info 确认内置浏览器，再用 mcp__browser__user_open_tabs 列出标签，把返回数组原样传给 wix_workbuddy_iab。':
          route.action==='inspectEditor'?'复用匹配的受控标签，先核对可见的站点、页面、断点与画布宽度，再用 dom_cua_get_visible_dom + wix_iab_snapshot。':route.action)});
    }
    // 内置浏览器桥在线（页面客户端已注入）就直接返回桥状态，不去连 CDP。桥没起会自动拉起。
    const bridge=await ensureInappBridge(3500);
    if(bridge&&bridge.hasClient){
      return ok({
        mode:'inapp',channel:'builtin-bridge',connected:true,siteId:identity(EDITOR_URL)?.siteId||null,
        inappBridge:{port:inappPort(),version:bridge.version||3,hasClient:true,lastSeenAgoMs:bridge.lastSeenAgoMs,clients:bridge.clients||[]},
        targets:[],
        next:'已通过内置浏览器桥连上编辑器（v3：只读工具并发、写工具串行防冲突）：直接调用 wix_* 工具即可（走 dsEval 的读写/快照/量测、wix_eval scope:"top"、wix_set_breakpoint、wix_set_canvas、wix_ui_* 界面操作都可用；wix_eval 并发要传 parallel:true）。每个工具描述末尾的【影响】【风险】【通道】写明了后果与可用性；只有像素截图/选文件仍需 omni_device_use。',
        nativeFirst:nativeAdvice+' '+limitationHelp,
        layout:'wix_list_components({pageId}) → wix_page_snapshot({pageId}) → 修改 → wix_set_breakpoint({device}) 复量 → wix_save({confirm:true})。发布需另外授权。'
      });
    }
    await connect(startEdge ?? false);
    const targets=[];
    for(const page of browser.contexts().flatMap(c=>c.pages())){
      const t=identity(page.url());
      if(!t?.siteId || !z.string().uuid().safeParse(t.siteId).success)continue;
      const editorUrl=t.origin+t.editor+'?metaSiteId='+t.siteId;
      const existing=targets.find(x=>x.editorUrl===editorUrl);
      if(existing){existing.tabs++;continue}
      targets.push({editorUrl,tabs:1,title:await page.title().catch(()=>'')});
    }
    return ok({
      targets:targets.map(({title,tabs,editorUrl})=>({title,tabs,editorUrl,...(tabs===1?{bootstrapArgs:{editorUrl,siteId:identity(editorUrl).siteId}}:{issue:'同一编辑器重复打开，请保留一个标签后重试'})})),
      // 配置里的 editorUrl 可能早于当前在做的站点（换过站点后配置不会自动跟着变）。
      // 这里主动比对一次，避免 wix_open_editor / wix_reopen_editor 把用户带回旧站点。
      configMismatch:(()=>{
        const cfgSite=identity(EDITOR_URL)?.siteId;
        if(!cfgSite||!targets.length)return null;
        if(targets.some(t=>identity(t.editorUrl)?.siteId===cfgSite))return null;
        return {
          configuredSiteId:cfgSite,
          configuredEditorUrl:EDITOR_URL,
          openedSiteIds:targets.map(t=>identity(t.editorUrl)?.siteId).filter(Boolean),
          hint:'配置的站点与当前已打开的编辑器不一致。若要继续当前站点，请把对应 bootstrapArgs.editorUrl 传给 wix_bootstrap，或调用 wix_set_config({editorUrl}) 更新配置。'
        };
      })(),
      next:targets.length?'核对项目，目标不明确时先询问。将对应 bootstrapArgs 原样传给 wix_bootstrap，再用 wix_list_pages 确认页面。':'请在专用 Edge 打开目标 Wix Studio 编辑器，或直接调用 wix_bootstrap 并传完整 editorUrl。',
      nativeFirst:nativeAdvice+" "+limitationHelp,
      layout:'wix_list_components({pageId}) → wix_measure({componentIds:[...]}) → wix_page_snapshot({pageId}) → 修改 → wix_set_breakpoint({device}) 后重新量测和截图 → wix_save({confirm:true})。发布需另外授权。'
    });
  }catch(e){return fail(e)}
});
registerStudio({server,z,ok,fail,official,state:STATE_DIR,dsEval,uiPage,ensureFrame,FS_HELPERS,connect,hostMode:hostOnly,setSession:url=>{EDITOR_URL=url;editorFrame=null;editorPage=null},
  site:()=>identity(EDITOR_URL)?.siteId,
  activeSite:async()=>{await ensureFrame();const id=identity(editorPage?editorPage.url():EDITOR_URL)?.siteId;
    if(!id)throw Error('请指定带 metaSiteId 的编辑器');return id}
});

server.tool(
  "wix_eval",
  "在 Studio 编辑器渲染帧内执行任意 async JS，ds 为 documentServices。用于扩展未封装的原生能力。不可借此绕过文字结构检查或直接注入样式。\ncode 传函数体（如 `return ds.pages.getCurrentPageId();`）；也接受箭头函数或 function 形式（如 `() => {...}`、`async () => {...}`），工具会自动改为立即执行，不会出现「定义了但没调用」而静默返回 null 的情况。\nscope:\"top\" 改在编辑器外壳主世界执行（document 是编辑器页面外壳，没有 ds），用于顶栏按钮/外壳 DOM——内置浏览器桥用 mode:top 执行。",
  { code: z.string().describe("函数体代码，可 return 一个可序列化值；也接受 () => {...} 形式"), scope: z.enum(["canvas", "top"]).optional().describe("canvas（默认）= 画布渲染帧（有 ds）；top = 编辑器外壳主世界（顶栏/外壳 DOM，无 ds）"), parallel: z.boolean().optional().describe("仅内置浏览器桥模式有效：true 时本次 wix_eval 可与其它请求并发执行（不走串行锁）；默认 false 串行。只在代码只读或与并发请求互不冲突时传 true。") },
  async ({ code, scope, parallel }) => {
    try {
      // 兼容三种写法：函数体 / 纯函数值 `() => {...}` / 已调用的 IIFE `(() => {...})()`。
      // 关键点：用户自己写了尾随 `()` 时绝不能再包一层调用，否则报 `is not a function`。
      const { body, mode } = normalizeEvalCode(code);
      const usingTop = scope === "top";
      const res = usingTop ? await topEval(body) : await dsEval(body);
      if (res === undefined || res === null) {
        return ok({
          value: res === undefined ? null : res,
          evalMode: mode,
          scope: usingTop ? "top" : "canvas",
          warning: "表达式没有返回值。函数体和箭头函数都需要显式 return。" +
            "（本工具已自动识别 () => {...} 与 (() => {...})() 两种写法）"
        });
      }
      return ok(res);
    } catch (e) { return fail(e); }
  }
);

// ---------------------------------------------------------------------------
// 进程级容错
// ---------------------------------------------------------------------------
// MCP 是长驻进程，任何一个未捕获异常都不该让它静默死掉。
// uncaughtException 之后状态不可信，记录后退出，交由客户端重启；
// unhandledRejection 只记录不退出（多为单个工具调用失败）。
process.on("unhandledRejection", (reason) => {
  log.error("process.unhandledRejection", { err: String((reason && reason.message) || reason).slice(0, 300) });
});

process.on("uncaughtException", (err) => {
  log.error("process.uncaughtException", { err: String((err && err.message) || err).slice(0, 300) });
  // 给日志落盘一点时间，然后干净退出，避免残留 CDP/端口句柄
  setTimeout(() => process.exit(1), 150);
});

let stopping=false;
async function shutdown(signal) {
  if(stopping)return;stopping=true;
  log.info("process.shutdown", { signal });
  // 依次做「只断连接、不关浏览器」的清理。
  // 注意：绝不能在这里调 browser.close() / browser.kill()，
  // 否则 MCP 侧一次重启就会连带杀掉用户已登录的 Edge，下次要重新登录 Wix。
  try { browser?.contexts?.().length; } catch (e) { }
  // 官方通道的连接与 3399 端口都由 lib/official.mjs 管理，统一关闭
  try { await official.closeAll(); } catch (e) { }
  log.info("process.shutdown.browser_kept", {});
  // Process exit releases the socket without commanding the external browser.
  process.exit(0);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const transport = new StdioServerTransport();
await server.connect(transport);
process.stdin.once("end",()=>shutdown("stdin.end"));
log.info("server.ready", { version: VERSION, tools: registered.size, logDir: LOG_DIR });

