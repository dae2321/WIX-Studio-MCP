// Wix 官方 MCP 聚合：OAuth 登录 + 远程工具代理 + 连接复用
// 官方端点是 https://mcp.wix.com/mcp（远程 Streamable HTTP MCP），支持动态客户端注册。
//
// 用法：registerOfficial(server, { z, ok, fail, cfg })
import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { readJson, writeJson, OAUTH_FILE, CONFIG_FILE, VERSION } from "./paths.mjs";
import { log } from "./log.mjs";
import { withRetry, isRetryableError } from "./retry.mjs";

export function createOfficial({ cfg, z, ok, fail }) {
  const OFFICIAL_MCP_URL = process.env.WIX_OFFICIAL_MCP_URL || cfg.officialMcpUrl || "https://mcp.wix.com/mcp";
  const AUTH_BASE = process.env.WIX_OAUTH_BASE || cfg.oauthBase || "https://mcp.wix.com";
  const OAUTH_PORT = Number(process.env.WIX_OAUTH_PORT || cfg.oauthPort || 3399);

  // 上一次授权被中断（工具调用被取消）时回调服务器仍在监听，
  // 再次 login 会 EADDRINUSE；这里持有句柄并在每次登录前强制释放。
  let authServer = null;

  function closeAuthServer() {
    const srv = authServer;
    authServer = null;
    if (!srv) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try { srv.close(finish); } catch (e) { finish(); }
      try { if (typeof srv.closeAllConnections === "function") srv.closeAllConnections(); } catch (e) { }
      setTimeout(finish, 1000);
    });
  }

  function loadTokens() { return readJson(OAUTH_FILE, null); }
  function saveTokens(t) { writeJson(OAUTH_FILE, t); }

  async function postForm(url, params) {
    const res = await withRetry("oauth.postForm", () =>
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString()
      })
    );
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (e) { }
    if (!res.ok) throw new Error(url + " 返回 " + res.status + ": " + text.slice(0, 300));
    return json;
  }

  async function ensureAccessToken() {
    const t = loadTokens();
    if (!t || !t.access_token) throw new Error("还没有授权官方 MCP，先调用 wix_auth_login");
    if (t.expires_at && Date.now() < t.expires_at - 60000) return t.access_token;
    if (!t.refresh_token) throw new Error("access token 已过期且没有 refresh_token，请重新 wix_auth_login");
    const r = await postForm(AUTH_BASE + "/token", {
      grant_type: "refresh_token",
      refresh_token: t.refresh_token,
      client_id: t.client_id
    });
    const next = Object.assign({}, t, r);
    next.refresh_token = r.refresh_token || t.refresh_token;
    next.expires_at = Date.now() + (r.expires_in ? r.expires_in * 1000 : 3600000);
    saveTokens(next);
    return next.access_token;
  }

  let officialClient = null;
  async function getOfficialClient(forceNew) {
    if (officialClient && !forceNew) return officialClient;
    const token = await ensureAccessToken();
    // transport 不可复用：connect 内部会自动 start，重试必须整体重建 client + transport，
    // 否则 SDK 抛 "StreamableHTTPClientTransport already started"。
    const client = await withRetry("official.connect", async () => {
      const c = new Client({ name: "wix-studio-gateway", version: VERSION }, { capabilities: {} });
      const transport = new StreamableHTTPClientTransport(new URL(OFFICIAL_MCP_URL), {
        requestInit: { headers: { Authorization: "Bearer " + token } }
      });
      try {
        await c.connect(transport);
        return c;
      } catch (e) {
        try { await c.close(); } catch (err) { }
        throw e; // 交给 withRetry 重建
      }
    });
    officialClient = client;
    log.info("official.connected", { endpoint: OFFICIAL_MCP_URL });
    return client;
  }

  // 官方调用统一入口。
  // 关键：SDK 的 transport 一旦连上就不能原地重试（重发会 ECONNRESET / already started），
  // 所以每次尝试都必须走 getOfficialClient(forceNew) 重新建连。
  async function officialCall(name, args) {
    let lastErr = null;
    const maxAttempts = Number(process.env.WIX_RETRY_MAX || 4);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const client = await getOfficialClient(attempt > 1);
        const res = await client.callTool({ name, arguments: args || {} });
        if (attempt > 1) log.info("official.recovered", { name, attempt });
        return res;
      } catch (e) {
        lastErr = e;
        if (!isRetryableError(e) || attempt === maxAttempts) {
          log.warn("official.gaveup", { name, attempt, err: String((e && e.message) || e).slice(0, 140) });
          throw e;
        }
        // 断开旧连接，下一轮强制重建
        try { if (officialClient) await officialClient.close(); } catch (err) { }
        officialClient = null;
        const wait = Math.round(1500 * Math.pow(2, attempt - 1) * (0.75 + Math.random() * 0.5));
        log.warn("official.retry", { name, attempt, waitMs: wait, err: String((e && e.message) || e).slice(0, 120) });
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw lastErr;
  }

  // 工具清单缓存：授权后官方工具集合几乎不变，而拉一次要建 TLS 连接（10~20s）。
  // 缓存到 .state/official-tools.json，默认 24 小时或强制刷新时重拉。
  const TOOLS_CACHE_FILE = process.env.WIX_TOOLS_CACHE || (OAUTH_FILE.replace(/wix-oauth\.json$/, "official-tools.json"));
  const TOOLS_CACHE_TTL = Number(process.env.WIX_TOOLS_TTL_MS || 24 * 3600 * 1000);

  function readToolsCache(allowStale) {
    try {
      const c = readJson(TOOLS_CACHE_FILE, null);
      if (!c || !Array.isArray(c.tools) || !c.tools.length) return null;
      const age = Date.now() - (c.cachedAt || 0);
      if (!allowStale && age > TOOLS_CACHE_TTL) return null;
      return c;
    } catch (e) { return null; }
  }

  function writeToolsCache(list) {
    try {
      writeJson(TOOLS_CACHE_FILE, {
        cachedAt: Date.now(),
        count: (list.tools || []).length,
        tools: list.tools || []
      });
    } catch (e) { log.warn("official.toolsCacheFailed", { err: String(e.message || e).slice(0, 100) }); }
  }

  // 只读列表也要能容忍断连重建，逻辑同上但不带 args
  async function officialListTools(opts) {
    const refresh = !!(opts && opts.refresh);
    if (!refresh) {
      const hit = readToolsCache(false);
      if (hit) return { tools: hit.tools, cached: true, cachedAt: new Date(hit.cachedAt).toISOString() };
    }
    let lastErr = null;
    const maxAttempts = Number(process.env.WIX_RETRY_MAX || 4);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const client = await getOfficialClient(attempt > 1);
        const list = await client.listTools();
        writeToolsCache(list);
        return list;
      } catch (e) {
        lastErr = e;
        if (!isRetryableError(e) || attempt === maxAttempts) {
          // 拉取失败时回退到过期缓存，总比直接失败好
          const stale = readToolsCache(true);
          if (stale) {
            log.warn("official.toolsCacheStale", { age: Date.now() - stale.cachedAt });
            return { tools: stale.tools, cached: true, stale: true, cachedAt: new Date(stale.cachedAt).toISOString() };
          }
          throw e;
        }
        try { if (officialClient) await officialClient.close(); } catch (err) { }
        officialClient = null;
        const wait = Math.round(1500 * Math.pow(2, attempt - 1) * (0.75 + Math.random() * 0.5));
        log.warn("official.retry", { name: "listTools", attempt, waitMs: wait, err: String((e && e.message) || e).slice(0, 120) });
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    throw lastErr;
  }

  function openBrowser(url) {
    try {
      spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
      return true;
    } catch (e) { return false; }
  }

  async function closeAll() {
    await closeAuthServer();
    try { if (officialClient) await officialClient.close(); } catch (e) { }
    officialClient = null;
  }

  return {
    OFFICIAL_MCP_URL, AUTH_BASE, OAUTH_PORT,
    closeAuthServer, loadTokens, saveTokens, ensureAccessToken, postForm,
    getOfficialClient, officialCall, officialListTools, openBrowser, closeAll,
    get client() { return officialClient; }
  };
}

// ---------------------------------------------------------------------------
// 注册工具
// ---------------------------------------------------------------------------
export function registerOfficial(server, { z, ok, fail, cfg }) {
  const O = createOfficial({ cfg, z, ok, fail });
  globalThis.__officialClose = () => O.closeAll();

  server.tool(
    "wix_auth_status",
    "查看官方 Wix MCP 的授权状态：是否已授权、token 过期时间、scope。传 probe=true 会实际连一次官方端点并返回工具数量。",
    { probe: z.boolean().optional() },
    async ({ probe }) => {
      try {
        const t = O.loadTokens();
        if (!t || !t.access_token) {
          return ok({ authorized: false, hint: "调用 wix_auth_login 完成一次浏览器授权即可" });
        }
        const out = {
          authorized: true,
          expiresAt: t.expires_at ? new Date(t.expires_at).toISOString() : null,
          scope: t.scope || null,
          clientId: t.client_id || null,
          refreshable: !!t.refresh_token,
          endpoint: O.OFFICIAL_MCP_URL
        };
        if (probe) {
          const list = await O.officialListTools();
          out.officialToolCount = (list.tools || []).length;
        }
        return ok(out);
      } catch (e) { return fail(e); }
    }
  );

  server.tool(
    "wix_auth_login",
    "登录官方 Wix MCP（OAuth 2.1 + PKCE + 动态客户端注册）。会打开浏览器，你登录并点同意即可；token 缓存在 .state/wix-oauth.json 并自动刷新，只需做一次。",
    { timeoutSec: z.number().int().min(30).max(300).optional(), clientId: z.string().optional() },
    async ({ timeoutSec, clientId }) => {
      try {
        const redirectUri = "http://127.0.0.1:" + O.OAUTH_PORT + "/callback";
        let cid = clientId || readJson(CONFIG_FILE, {}).oauthClientId || cfg.oauthClientId || null;

        if (!cid) {
          const regRes = await withRetry("oauth.register", () => fetch(O.AUTH_BASE + "/register", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              client_name: "wix-studio-mcp-gateway",
              redirect_uris: [redirectUri],
              grant_types: ["authorization_code", "refresh_token"],
              response_types: ["code"],
              token_endpoint_auth_method: "none",
              scope: "offline_access wix:account"
            })
          }));
          const regText = await regRes.text();
          if (!regRes.ok) throw new Error("动态注册失败 " + regRes.status + ": " + regText.slice(0, 200) + "（可传 clientId 或写入 config.oauthClientId 跳过注册）");
          const reg = JSON.parse(regText);
          cid = reg.client_id;
          if (!cid) throw new Error("注册响应里没有 client_id: " + regText.slice(0, 200));
        }

        const verifier = crypto.randomBytes(48).toString("base64url");
        const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
        const state = crypto.randomBytes(16).toString("base64url");
        const authUrl =
          O.AUTH_BASE + "/authorize?" +
          new URLSearchParams({
            response_type: "code",
            client_id: cid,
            redirect_uri: redirectUri,
            code_challenge: challenge,
            code_challenge_method: "S256",
            state: state,
            scope: "offline_access wix:account",
            resource: O.OFFICIAL_MCP_URL
          }).toString();

        const waitMs = (timeoutSec || 180) * 1000;
        await O.closeAuthServer(); // 清掉上次中断残留的监听
        const code = await new Promise((resolve, reject) => {
          let timer = null;
          let srvRef = null;
          const done = (fn, val) => { clearTimeout(timer); try { srvRef && srvRef.close(); } catch (e) { } fn(val); };
          const srv = http.createServer((req, res) => {
            const u = new URL(req.url, "http://127.0.0.1:" + O.OAUTH_PORT);
            if (u.pathname !== "/callback") { res.writeHead(404); res.end("not found"); return; }
            const err = u.searchParams.get("error");
            const c = u.searchParams.get("code");
            res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
            res.end("<html><body style=\"font-family:system-ui;padding:40px\"><h2>" + (err ? "授权失败" : "授权完成") + "</h2><p>" + (err || "可以关闭此页面，回到对话继续。") + "</p></body></html>");
            if (err) done(reject, new Error("授权失败: " + err));
            else done(resolve, c);
          });
          srvRef = srv;
          srv.on("error", (e) => {
            if (e && e.code === "EADDRINUSE") {
              done(reject, new Error("端口 " + O.OAUTH_PORT + " 被占用，无法接收授权回调。先执行 wix_auth_logout，或用 config.oauthPort 换一个端口。"));
            } else done(reject, e);
          });
          srv.listen(O.OAUTH_PORT, "127.0.0.1", () => {
            const opened = O.openBrowser(authUrl);
            if (!opened) log.warn("oauth.manual", { url: authUrl });
          });
          timer = setTimeout(() => {
            done(reject, new Error("等待授权超时。授权链接：" + authUrl));
          }, waitMs);
        });

        const tok = await O.postForm(O.AUTH_BASE + "/token", {
          grant_type: "authorization_code",
          code: code,
          redirect_uri: redirectUri,
          client_id: cid,
          code_verifier: verifier
        });

        const saved = {
          client_id: cid,
          access_token: tok.access_token,
          refresh_token: tok.refresh_token || null,
          scope: tok.scope || null,
          token_type: tok.token_type || "Bearer",
          expires_at: Date.now() + (tok.expires_in ? tok.expires_in * 1000 : 3600000),
          savedAt: new Date().toISOString()
        };
        O.saveTokens(saved);
        return ok({ authorized: true, clientId: cid, scope: saved.scope, expiresAt: new Date(saved.expires_at).toISOString(), refreshable: !!saved.refresh_token, file: OAUTH_FILE });
      } catch (e) { return fail(e); }
    }
  );

  server.tool(
    "wix_auth_logout",
    "清除官方 Wix MCP 的本地授权（删除 .state/wix-oauth.json）。",
    {},
    async () => {
      try {
        await O.closeAll();
        try { const fsx = await import("node:fs"); if (fsx.existsSync(OAUTH_FILE)) fsx.unlinkSync(OAUTH_FILE); } catch (e) { }
        return ok({ authorized: false, removed: true });
      } catch (e) { return fail(e); }
    }
  );

  server.tool(
    "wix_official_tools",
    "列出官方 Wix MCP 暴露的全部工具（名称、说明、参数名），用于查该用哪个官方能力（建站、模板、REST 调用、文档搜索、媒体上传等）。工具清单默认缓存 24 小时（拉一次要 10~20 秒），传 refresh=true 强制重拉。",
    { filter: z.string().optional(), refresh: z.boolean().optional() },
    async ({ filter, refresh }) => {
      try {
        const list = await O.officialListTools({ refresh });
        const kw = (filter || "").toLowerCase();
        const tools = (list.tools || [])
          .filter((t) => !kw || t.name.toLowerCase().indexOf(kw) >= 0 || (t.description || "").toLowerCase().indexOf(kw) >= 0)
          .map((t) => ({
            name: t.name,
            description: (t.description || "").slice(0, 160),
            params: t.inputSchema && t.inputSchema.properties ? Object.keys(t.inputSchema.properties) : []
          }));
        return ok({
          total: (list.tools || []).length,
          matched: tools.length,
          cached: !!list.cached,
          stale: !!list.stale,
          cachedAt: list.cachedAt || null,
          tools
        });
      } catch (e) { return fail(e); }
    }
  );

  server.tool(
    "wix_official_call",
    "调用官方 Wix MCP 的任意工具（先用 wix_official_tools 查名字和参数）。用于站点管理、REST API、模板与文档搜索、媒体上传等官方能力。",
    { name: z.string(), args: z.record(z.any()).optional() },
    async ({ name, args }) => {
      try {
        const res = await O.officialCall(name, args);
        const parts = (res.content || []).filter((c) => c.type === "text").map((c) => c.text);
        return ok({ tool: name, isError: !!res.isError, text: parts.join("\n").slice(0, 12000) });
      } catch (e) { return fail(e); }
    }
  );

  return O;
}
