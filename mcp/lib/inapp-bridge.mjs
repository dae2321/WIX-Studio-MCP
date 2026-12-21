// 内置浏览器桥（in-app bridge）v3 —— 并发 / 多客户端 / 站点路由 / top-world eval / 令牌鉴权
//
// 背景：豆包内置浏览器不暴露 CDP 端点，MCP 原来的 Playwright connectOverCDP 走不通，
// wix_* 工具全部报「MCP 没有连上浏览器」。桥的做法：
//
//   1) 本机 127.0.0.1:<port>（默认 9399，可用 WIX_INAPP_PORT 改）起一个 HTTP 长轮询队列；
//   2) 在编辑器页面（内置浏览器标签）里注入一段客户端脚本（见 inappClientSource / runbook），
//      它开 WORKERS 个并发 worker 循环 GET /poll 拿指令，在 preview-frame 上 w.eval(code)
//      （mode:'ds'）或页面主世界 window.eval(code)（mode:'top'）执行，把结果 POST /result；
//   3) MCP 的 ensureFrame() 在 CDP 不可用、桥在线且有客户端时返回「桥帧」，
//      frame.evaluate(code) 等价于 POST /exec —— 于是所有走 dsEval 的 wix_* 工具都可用。
//
// v2 升级点（多线程 / 深度）：
//   - 多客户端：每个注入的编辑器标签有 clientId + site（metaSiteId）；/health 列出所有 clients。
//   - 站点路由：/exec 可带 site，只派给同 site 的客户端（多开两个站点编辑器时不会串）。
//   - 并发：/exec 可同时挂多个 pending，页面端 WORKERS 个 worker 并发执行；不再排队串行。
//   - top 模式：mode:'top' 在编辑器主世界 eval，用于点顶栏按钮、读 DOM（wix_set_breakpoint 等）。
//   - 无客户端时短等待：刚刷新页面/刚注入时 /exec 会等 hasClient 出现（默认 3s）再决定。
//
// v3 升级点（准确度 / 安全 / 效率）：
//   - 令牌鉴权：/poll /result /exec 必须带 x-wix-bridge-token（.state/inapp-token，随机生成，
//     客户端脚本里内嵌同一份）；浏览器里任意网页无法再借桥在编辑器里执行代码。/health 保持开放（只读状态）。
//   - 客户端单任务超时：worker 用 Promise.race 给每次 eval 设超时（job.timeoutMs 减 3s 余量），
//     某个 eval 卡死只会废掉这一条指令，worker 立刻释放继续接单。
//   - 死客户端快速失败：指令入队后若 6s 内无人来取（waiters=0 且 inFlight=0，典型于编辑器刚刷新），
//     立即返回「请重新注入」而不是干等 90~120s 超时。
//   - 客户端 TTL 25s→45s（减少后台标签节流导致的假离线）；worker 数保持 3（Chrome 同 host 并发连接上限 6，
//     见 INAPP_WORKERS 注释）；/poll 支持 wait 参数、单任务超时与 /health 的 pendingJobs 观测。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {STATE_DIR} from './paths.mjs';

export const INAPP_DEFAULT_PORT = 9399;
export const INAPP_CLIENT_TTL_MS = 45000;   // 客户端超过这么久没来轮询就算离线
// 页面端并发 worker 数（inappClientSource 用）。
// ⚠ 不能调大：Chrome 对同一 host 的并发 HTTP 连接上限是 6（每个 profile），长轮询会一直占着连接。
// 实测 WORKERS=4 时，顶层文档 + 画布子帧各注入了一个客户端（4+4=8 个长轮询）> 6 → 多出来的 worker
// 的 /poll 在浏览器网络栈里排队，指令要等十几秒才被取走（v3 初版踩过）。3+3=6 正好打满且稳定（v2 实测 12ms）。
export const INAPP_WORKERS = 3;
// 全桥同时挂起的长轮询上限（= Chrome 同 host 并发连接上限 6）。超过就立刻回 204（客户端见「秒回 204」会歇 250ms 再来），
// 防止另一个会话/画布子帧注入的客户端（比如 4 个 worker）把浏览器连接池占满导致所有指令拖到 4~6 秒。
export const INAPP_MAX_WAITERS = 6;
export const INAPP_VERSION = 3;              // 桥协议 / 客户端脚本版本
export const BRIDGE_INFO_FILE = path.join(STATE_DIR, 'inapp-bridge.json');
export const INAPP_TOKEN_FILE = path.join(STATE_DIR, 'inapp-token');

export function inappPort() {
  const v = Number(process.env.WIX_INAPP_PORT || INAPP_DEFAULT_PORT);
  return Number.isFinite(v) && v > 0 ? v : INAPP_DEFAULT_PORT;
}

/** 桥令牌：env WIX_INAPP_TOKEN > .state/inapp-token（没有就生成一份，原子写，避免并发进程读到空文件）。 */
export function inappToken() {
  if (process.env.WIX_INAPP_TOKEN) return String(process.env.WIX_INAPP_TOKEN);
  try {
    const t = fs.readFileSync(INAPP_TOKEN_FILE, 'utf8').trim();
    if (t) return t;
  } catch { /* not created yet */ }
  const t = crypto.randomBytes(16).toString('hex');
  try {
    fs.mkdirSync(STATE_DIR, {recursive: true});
    const tmp = INAPP_TOKEN_FILE + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, t, 'utf8');
    try { fs.renameSync(tmp, INAPP_TOKEN_FILE); return t; }
    catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      try { const cur = fs.readFileSync(INAPP_TOKEN_FILE, 'utf8').trim(); if (cur) return cur; } catch { /* ignore */ }
      return t;
    }
  } catch { return t; }
}

const baseUrl = (port) => `http://127.0.0.1:${port || inappPort()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// MCP 侧客户端
// ---------------------------------------------------------------------------

/** 读桥的健康状态；桥没起/超时返回 null。/health 不需要令牌（只读状态，无敏感内容）。 */
export async function inappHealth(timeoutMs = 1200, port) {
  try {
    const r = await fetch(baseUrl(port) + '/health', {signal: AbortSignal.timeout(timeoutMs)});
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.ok ? j : null;
  } catch { return null; }
}

/**
 * 把一段 JS 交给内置浏览器页面执行。返回 {ok: <JSON 字符串>} 或 {err}。
 * opts: {port, timeoutMs, mode:'ds'|'top', site}
 */
export async function inappExec(code, timeoutMs = 90000, opts = {}) {
  const port = opts.port || inappPort();
  const payload = {code, timeoutMs};
  if (opts.mode && opts.mode !== 'ds') payload.mode = opts.mode;
  if (opts.site) payload.site = opts.site;
  if (opts.clientId) payload.clientId = opts.clientId;
  const r = await fetch(baseUrl(port) + '/exec', {
    method: 'POST',
    headers: {'content-type': 'application/json', 'x-wix-bridge-token': inappToken()},
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(Math.max(5000, timeoutMs + 8000))
  });
  let j = null;
  try { j = await r.json(); } catch { /* ignore */ }
  if (!j) throw Error('内置浏览器桥返回了空响应（127.0.0.1:' + port + '）');
  if (j.err) throw Error(j.err);
  return j;
}

// ---------------------------------------------------------------------------
// 桥服务
// ---------------------------------------------------------------------------

function readBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,x-wix-bridge-token',
  'access-control-max-age': '600'
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj === undefined ? null : obj);
  res.writeHead(status, {...CORS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store'});
  res.end(body);
}

/**
 * 启动桥服务（仅监听 127.0.0.1）。
 * 返回 {server, port, state, close()}。
 */
export function startInappBridge({port = inappPort(), host = '127.0.0.1', quiet = true, token} = {}) {
  const bridgeToken = token || inappToken();
  const state = {
    startedAt: Date.now(),
    seq: 0,
    token: bridgeToken,
    queue: [],             // [{id, code, mode, site, clientId, timeoutMs, queuedAt}] 待页面 worker 来取
    waiters: new Set(),    // 正在长轮询的 /poll：{site, clientId, fire(job), done}
    pending: new Map(),    // id -> resolve(result)
    dispatched: new Set(), // 已派给客户端、还没回 /result 的 job id
    jobs: new Map(),       // id -> {id, mode, site, createdAt, dispatchedAt, clientId} 仅用于 /health 观测
    inFlight: 0,           // 已派给客户端、还在执行的 job 数
    clients: new Map(),    // clientId -> {id, site, v, lastSeen, polls}
    lastSeen: 0,           // 任意客户端最近一次 /poll 的时间
    polls: 0, execs: 0, results: 0, timeouts: 0, maxActive: 0
  };

  const clientAlive = (c) => c && (Date.now() - c.lastSeen) < INAPP_CLIENT_TTL_MS;
  const activeClients = () => [...state.clients.values()].filter(clientAlive);
  const hasRecentClient = () => activeClients().length > 0;
  const tokenOk = (req) => {
    const t = req.headers['x-wix-bridge-token'];
    return typeof t === 'string' && t.length > 0 && t === state.token;
  };

  // job 能否派给这个 waiter：site 相同（或任一方未声明 site）；clientId 指定时必须一致。
  function compatible(job, w) {
    if (job.clientId && w.clientId && job.clientId !== w.clientId) return false;
    if (job.site && w.site && job.site !== w.site) return false;
    return true;
  }

  function flush() {
    if (!state.queue.length || !state.waiters.size) return;
    for (const w of [...state.waiters]) {
      if (!state.queue.length) break;
      const i = state.queue.findIndex((j) => compatible(j, w));
      if (i >= 0) {
        const [job] = state.queue.splice(i, 1);
        w.fire(job);
      }
    }
  }

  function takeOrWait(w, waitMs) {
    const i = state.queue.findIndex((j) => compatible(j, w));
    if (i >= 0) return Promise.resolve(state.queue.splice(i, 1)[0]);
    // 长轮询连接池保护：已经挂满 INAPP_MAX_WAITERS 个就不再收新的，立刻让客户端重试（它那边会歇 250ms）。
    if (state.waiters.size >= INAPP_MAX_WAITERS) return Promise.resolve(null);
    return new Promise((resolve) => {
      w.done = false;
      w.fire = (job) => {
        if (w.done) return;
        w.done = true;
        clearTimeout(timer);
        state.waiters.delete(w);
        resolve(job);
      };
      const timer = setTimeout(() => {
        if (w.done) return;
        w.done = true;
        state.waiters.delete(w);
        resolve(null);
      }, waitMs);
      state.waiters.add(w);
    });
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }

      if (u.pathname === '/health' && req.method === 'GET') {
        // 顺手清理长时间失联的客户端记录，避免 clients 只增不减
        for (const [id, c] of state.clients) {
          if (Date.now() - c.lastSeen > INAPP_CLIENT_TTL_MS * 10) state.clients.delete(id);
        }
        const clients = activeClients().map((c) => ({id: c.id, site: c.site || null, v: c.v || 1, lastSeenAgoMs: Date.now() - c.lastSeen, polls: c.polls}));
        return sendJson(res, 200, {
          ok: true, name: 'wix-inapp-bridge', version: INAPP_VERSION, port,
          hasClient: clients.length > 0,
          lastSeenAgoMs: state.lastSeen ? Date.now() - state.lastSeen : null,
          clients,
          queued: state.queue.length, pending: state.pending.size, waiters: state.waiters.size,
          pendingJobs: [...state.jobs.values()].map((m) => ({id: m.id, mode: m.mode, site: m.site ? String(m.site).slice(0, 8) : null, clientId: m.clientId, ageMs: Date.now() - m.createdAt, runningMs: m.dispatchedAt ? Date.now() - m.dispatchedAt : 0})),
          active: state.pending.size, inFlight: state.inFlight, maxActive: state.maxActive,
          polls: state.polls, execs: state.execs, results: state.results, timeouts: state.timeouts,
          startedAt: new Date(state.startedAt).toISOString(), pid: process.pid
        });
      }

      if (u.pathname === '/poll' && req.method === 'GET') {
        if (!tokenOk(req)) return sendJson(res, 403, {err: 'forbidden: bridge token 不匹配（桥升级后 token 变了，请重新注入客户端脚本）'});
        const clientId = String(u.searchParams.get('client') || 'anon').slice(0, 40);
        const site = String(u.searchParams.get('site') || '').slice(0, 80) || null;
        const ver = Number(u.searchParams.get('v') || 1) || 1;
        const now = Date.now();
        state.lastSeen = now;
        state.polls++;
        let c = state.clients.get(clientId);
        if (!c) { c = {id: clientId, site, v: ver, lastSeen: now, polls: 0}; state.clients.set(clientId, c); }
        c.lastSeen = now; c.polls++; c.v = ver;
        if (site) c.site = site;
        const wait = Math.min(30000, Math.max(0, Number(u.searchParams.get('wait') || 20000)));
        const w = {clientId, site: site || (c && c.site) || null};
        const job = await takeOrWait(w, wait);
        if (!job) { res.writeHead(204, CORS); res.end(); return; }
        state.inFlight++;
        state.dispatched.add(job.id);
        { const m = state.jobs.get(job.id); if (m) { m.dispatchedAt = Date.now(); m.clientId = clientId; } }
        return sendJson(res, 200, {id: job.id, code: job.code, mode: job.mode || 'ds', timeoutMs: job.timeoutMs || 90000});
      }

      if (u.pathname === '/result' && req.method === 'POST') {
        if (!tokenOk(req)) return sendJson(res, 403, {ok: false, err: 'forbidden: bridge token 不匹配'});
        const raw = await readBody(req);
        let body = null;
        try { body = JSON.parse(raw); } catch { return sendJson(res, 400, {ok: false, err: 'bad json'}); }
        if (!body || !body.id) return sendJson(res, 400, {ok: false, err: 'missing id'});
        const waiter = state.pending.get(body.id);
        if (state.dispatched.delete(body.id)) state.inFlight = Math.max(0, state.inFlight - 1);
        if (waiter) { state.pending.delete(body.id); state.results++; waiter(body); }
        return sendJson(res, 200, {ok: true});
      }

      if (u.pathname === '/exec' && req.method === 'POST') {
        if (!tokenOk(req)) return sendJson(res, 403, {ok: false, err: 'forbidden: bridge token 不匹配（桥重启后 token 变了：重新注入客户端脚本；MCP 会自动读取 .state/inapp-token）'});
        const raw = await readBody(req);
        let body = null;
        try { body = JSON.parse(raw); } catch { return sendJson(res, 400, {ok: false, err: 'bad json'}); }
        if (!body || typeof body.code !== 'string') return sendJson(res, 400, {ok: false, err: 'missing code'});
        const timeoutMs = Number(body.timeoutMs) > 0 ? Number(body.timeoutMs) : 90000;
        const site = body.site || null;

        // 没客户端时先短等一会儿（刚刷新页面、刚注入脚本的窗口期），别一上来就报错。
        if (!hasRecentClient()) {
          const end = Date.now() + Math.min(Number(body.waitClientMs) || 3000, timeoutMs);
          while (Date.now() < end && !hasRecentClient()) await sleep(100);
        }
        if (!hasRecentClient()) {
          return sendJson(res, 200, {err: '内置浏览器桥在跑（127.0.0.1:' + port + '），但当前没有在线的页面客户端：请在编辑器标签里注入 in-app client 脚本（见 references/in-app-browser-runbook.md「零」）；编辑器刷新/重开标签后需要重新注入。'});
        }
        if (site) {
          const sites = activeClients().map((c) => c.site).filter(Boolean);
          if (sites.length && !sites.includes(site)) {
            return sendJson(res, 200, {err: '内置浏览器桥在线，但页面客户端的站点（' + sites.join(', ') + '）与目标站点（' + site + '）不一致：请在内置浏览器打开目标站点的编辑器标签并注入客户端，或核对 EDITOR_URL / wix_bootstrap 的站点。'});
          }
        }

        const id = 'j' + (++state.seq);
        const job = {id, code: body.code, mode: body.mode === 'top' ? 'top' : 'ds', site, clientId: body.clientId || null, timeoutMs, queuedAt: Date.now()};
        state.execs++;
        state.queue.push(job);
        state.jobs.set(id, {id, mode: job.mode, site: job.site || null, createdAt: job.queuedAt, dispatchedAt: 0, clientId: null});
        flush();
        state.maxActive = Math.max(state.maxActive, state.pending.size + 1);
        const result = await new Promise((resolve) => {
          let done = false;
          const finish = (r) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearTimeout(stallTimer);
            state.pending.delete(id);
            state.jobs.delete(id);
            resolve(r);
          };
          const dropQueued = () => { const i = state.queue.findIndex((x) => x.id === id); if (i >= 0) state.queue.splice(i, 1); };
          const timer = setTimeout(() => {
            state.timeouts++;
            dropQueued();
            if (state.dispatched.delete(id)) state.inFlight = Math.max(0, state.inFlight - 1);
            finish({err: `内置浏览器页面在 ${timeoutMs}ms 内没有应答（指令 ${id}）。检查：① 编辑器标签还开在内置浏览器里吗；② 页面是否刚刷新过（刷新会丢注入脚本，请重新注入）；③ /health 里 hasClient 是否为 true。`});
          }, Math.max(1000, timeoutMs));
          // 快速失败：指令还在队列里、没有等待中的 worker、也没有在执行的 —— 说明客户端已失联（常见于刚刷新）
          const stallTimer = setTimeout(() => {
            if (state.queue.some((x) => x.id === id) && state.waiters.size === 0 && state.inFlight === 0) {
              dropQueued();
              const waited = ((Date.now() - job.queuedAt) / 1000).toFixed(0);
              finish({err: `内置浏览器页面 ${waited}s 没有来取任务（客户端可能刚刷新/被关闭/被冻结）。请在编辑器标签重新注入客户端脚本（runbook「零」第 2 步；桥不用重启），再重试本操作。`});
            }
          }, 6000);
          state.pending.set(id, (r) => finish(r));
        });
        return sendJson(res, 200, result);
      }

      sendJson(res, 404, {ok: false, err: 'not found: ' + u.pathname});
    } catch (e) {
      try { sendJson(res, 500, {ok: false, err: String(e && (e.stack || e.message) || e)}); } catch { /* ignore */ }
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      const info = {port, host, pid: process.pid, startedAt: new Date().toISOString(), version: INAPP_VERSION};
      try {
        fs.mkdirSync(STATE_DIR, {recursive: true});
        fs.writeFileSync(BRIDGE_INFO_FILE, JSON.stringify(info, null, 2), 'utf8');
      } catch { /* ignore */ }
      if (!quiet) console.log('wix in-app bridge listening on http://' + host + ':' + port);
      resolve({server, port, state, close: () => new Promise((r) => server.close(() => r()))});
    });
  });
}

// ---------------------------------------------------------------------------
// 注入到编辑器页面的客户端脚本（runbook / wix_browser_status 共用）
// ---------------------------------------------------------------------------

/** 返回可注入编辑器主世界的客户端脚本源码（纯 IIFE）。workers=页面端并发 worker 数；token 默认取本机令牌。 */
export function inappClientSource(port = inappPort(), {workers = INAPP_WORKERS, token = inappToken()} = {}) {
  return `(function () {
  // 只在顶层文档启动 worker：Chrome 对同一 host 的并发连接上限是 6；gcu 的 evaluate 会在多个 frame 的隔离世界执行，
  // 若画布子帧（metaSiteId 不同）也起一套 worker，两套长轮询加起来把 6 条连接占满，/result 回传要排队等好几秒
  // （实测：双客户端 4~6s/次；停掉子帧客户端后 20~30ms/次）。子帧直接跳过。
  if (window !== window.top) return 'inapp-client-skip-subframe';
  var BASE = 'http://127.0.0.1:${port}';
  var TOKEN = ${JSON.stringify(String(token))};
  var VERSION = ${INAPP_VERSION};
  var WORKERS = ${workers};
  var SITE = '';
  try { SITE = new URL(location.href).searchParams.get('metaSiteId') || ''; } catch (e) {}
  var CID = 'c' + Math.random().toString(36).slice(2, 10);
  if (window.__wixInappBridgeClient) { try { window.__wixInappBridgeClient.stop = true; } catch (e) {} }
  var ctl = {stop: false, id: CID, site: SITE, v: VERSION, errors: 0, done: 0, timeouts: 0, lastError: '', startedAt: Date.now()};
  window.__wixInappBridgeClient = ctl;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function frameWin() {
    var f = document.querySelector('iframe[name="preview-frame"]');
    return f && f.contentWindow;
  }
  async function run(job) {
    if (job.mode === 'top') return window.eval(job.code);
    var w = frameWin();
    if (!w) throw Error('preview-frame not found');
    var p = w.eval(job.code);
    // 画布帧被跳转/刷新/卸载时，w.eval 的 Promise 永远不会 settle（典型：ds.pages.navigateTo）：
    // 监听旧 frame window 的 pagehide/unload，提前 reject，不白等超时。
    return await new Promise(function (resolve, reject) {
      var done = false;
      function onHide() { if (done) return; done = true; reject(Error('frame-unloaded: 画布预览帧在指令执行中被跳转或重载（例如 ds.pages.navigateTo / 刷新），本次指令作废；页面稳定后重试')); }
      try { w.addEventListener('pagehide', onHide, {once: true}); w.addEventListener('unload', onHide, {once: true}); } catch (e) {}
      Promise.resolve(p).then(function (v) {
        if (done) return; done = true;
        try { w.removeEventListener('pagehide', onHide); w.removeEventListener('unload', onHide); } catch (e) {}
        resolve(v);
      }, function (e) {
        if (done) return; done = true;
        try { w.removeEventListener('pagehide', onHide); w.removeEventListener('unload', onHide); } catch (e) {}
        reject(e);
      });
    });
  }
  async function worker(idx) {
    while (!ctl.stop) {
      try {
        var pollT0 = Date.now();
        var r = await fetch(BASE + '/poll?client=' + CID + '&v=' + VERSION + '&site=' + encodeURIComponent(SITE) + '&wait=20000&w=' + idx, {cache: 'no-store', headers: {'x-wix-bridge-token': TOKEN}});
        // 桥端连接池满了会「秒回 204」：歇 250ms 再来，别把 CPU/连接打爆
        if (r.status === 204) { if (ctl.stop) break; if (Date.now() - pollT0 < 800) await sleep(250); continue; }
        if (r.status === 403) { ctl.lastError = 'token-mismatch'; await sleep(3000); continue; }
        if (!r.ok) { await sleep(1500); continue; }
        var job = await r.json();
        if (!job || !job.id) continue;
        if (ctl.stop) {
          // 旧客户端被新注入替换后，手里可能还挂着一条刚取到的指令：必须回一个失败结果，
          // 否则桥会一直等到超时（绝对不能静默 break 把指令吞掉）。
          try { await fetch(BASE + '/result', {method: 'POST', headers: {'content-type': 'text/plain', 'x-wix-bridge-token': TOKEN}, body: JSON.stringify({id: job.id, err: 'client-restarted: 旧客户端已被新注入替换，本指令未执行，请重试'})}); } catch (e) {}
          break;
        }
        var out;
        try {
          var tmo = Math.max(3000, (job.timeoutMs || 90000) - 5000);
          var v = await Promise.race([
            Promise.resolve().then(function () { return run(job); }),
            new Promise(function (_, rej) { setTimeout(function () { rej(Error('client-timeout: 页面执行超过 ' + tmo + 'ms 未返回（worker 已释放，指令 ' + job.id + ' 作废）')); }, tmo); })
          ]);
          var s;
          try { s = JSON.stringify(v === undefined ? null : v); } catch (e) { s = JSON.stringify(String(v)); }
          out = {id: job.id, ok: s};
        } catch (e) {
          var em = String((e && (e.message || e.stack)) || e);
          if (em.indexOf('client-timeout') === 0) ctl.timeouts++;
          ctl.lastError = em.slice(0, 240);
          out = {id: job.id, err: em};
        }
        await fetch(BASE + '/result', {method: 'POST', headers: {'content-type': 'text/plain', 'x-wix-bridge-token': TOKEN}, body: JSON.stringify(out)});
        ctl.done++;
      } catch (e) {
        ctl.errors++;
        ctl.lastError = String((e && (e.message || e)) || e).slice(0, 240);
        await sleep(1500);
      }
    }
  }
  for (var i = 0; i < WORKERS; i++) worker(i);
  return 'inapp-client-v' + VERSION + ':' + CID + ':' + SITE;
})();`;
}