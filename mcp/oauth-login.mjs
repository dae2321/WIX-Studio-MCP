// 一键完成官方 Wix MCP OAuth：用已登录 Wix 的 Edge 打开同意页 → 自动点 Allow → 换 token → 写入 .state/wix-oauth.json
// 服务端每次调用都会重新读 token 文件，因此无需重启 MCP。
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// 状态目录跟随脚本自身位置，MCP 与工具 或 归档目录里都能直接用
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.WIX_STATE_DIR || path.join(HERE, ".state");
const SHOT_DIR = path.join(STATE_DIR, "shots");
fs.mkdirSync(SHOT_DIR, { recursive: true });
const CONFIG_FILE = path.join(STATE_DIR, "config.json");
const OAUTH_FILE = path.join(STATE_DIR, "wix-oauth.json");
const PORT = Number(process.env.WIX_OAUTH_PORT || 3399);
const AUTH_BASE = "https://mcp.wix.com";
const RESOURCE = "https://mcp.wix.com/mcp";
const REDIRECT = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = "offline_access wix:account";

const cfg = fs.existsSync(CONFIG_FILE) ? JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")) : {};

async function postForm(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString()
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { }
  if (!res.ok) throw new Error(`${url} -> ${res.status}: ${text.slice(0, 500)}`);
  return json;
}

let cid = cfg.oauthClientId || null;
if (!cid) {
  const r = await fetch(AUTH_BASE + "/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "wix-studio-mcp-gateway",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE
    })
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`register ${r.status}: ${t.slice(0, 300)}`);
  cid = JSON.parse(t).client_id;
  cfg.oauthClientId = cid;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), "utf8");
}

const verifier = crypto.randomBytes(48).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const state = crypto.randomBytes(16).toString("base64url");
const authUrl = AUTH_BASE + "/authorize?" + new URLSearchParams({
  response_type: "code",
  client_id: cid,
  redirect_uri: REDIRECT,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state,
  scope: SCOPE,
  resource: RESOURCE
}).toString();

let resolveCode, rejectCode;
const codePromise = new Promise((res, rej) => { resolveCode = res; rejectCode = rej; });

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://127.0.0.1:" + PORT);
  if (u.pathname !== "/callback") { res.writeHead(404); res.end("not found"); return; }
  const err = u.searchParams.get("error");
  const c = u.searchParams.get("code");
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<html><body style="font-family:system-ui;padding:40px"><h2>${err ? "授权失败" : "授权完成"}</h2><p>${err || "可以关闭此页面，回到对话继续。"}</p></body></html>`);
  if (err) rejectCode(new Error("授权失败: " + err + " " + (u.searchParams.get("error_description") || "")));
  else resolveCode(c);
});
await new Promise((r, j) => { srv.once("error", j); srv.listen(PORT, "127.0.0.1", r); });

const browser = await chromium.connectOverCDP("http://127.0.0.1:9222", { timeout: 15000 });
const ctx = browser.contexts()[0];
const page = await ctx.newPage();
await page.goto(authUrl, { waitUntil: "domcontentloaded", timeout: 60000 });

let clicked = false;
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(1000);
  if (/\/callback/.test(page.url())) break;
  const has = await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /^allow$/i.test((x.innerText || "").trim()));
    if (b) { b.click(); return true; }
    return false;
  }).catch(() => false);
  if (has && !clicked) {
    clicked = true;
    console.log("已点击 Allow");
  }
  if (/rejected|拒绝/i.test(await page.evaluate(() => document.body ? document.body.innerText : "").catch(() => ""))) {
    await page.screenshot({ path: path.join(SHOT_DIR, "oauth-rejected.png") }).catch(() => { });
    break;
  }
}
await page.close().catch(() => { });

const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("等待回调超时")), 60000));
const code = await Promise.race([codePromise, timeout]);
srv.close();

const tok = await postForm(AUTH_BASE + "/token", {
  grant_type: "authorization_code",
  code,
  redirect_uri: REDIRECT,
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
fs.writeFileSync(OAUTH_FILE, JSON.stringify(saved, null, 2), "utf8");
console.log("OK scope =", saved.scope);
console.log("refreshable =", !!saved.refresh_token);
console.log("expiresAt =", new Date(saved.expires_at).toISOString());
console.log("token 已写入", OAUTH_FILE);
