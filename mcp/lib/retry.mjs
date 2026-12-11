// 网络重试：官方网关（mcp.wix.com）会对并发请求限流并断开连接，表现为 fetch failed。
// 只对连接级错误 / 429 / 5xx 重试；明确的 4xx 业务错误与编程错误不重试。
import { log } from "./log.mjs";

const RETRY_MAX = Number(process.env.WIX_RETRY_MAX || 4);
// 官方网关对短时间内重复 TLS 建连会直接 ECONNRESET，
// 所以基础间隔要比普通 API 重试大：默认 1.5s，4 次退避约 1.5/3/6/12 秒。
const RETRY_BASE_MS = Number(process.env.WIX_RETRY_BASE_MS || 1500);

export function isRetryableError(e) {
  const msg = String((e && e.message) || e);
  // 这些是编程错误，重试无用，立即失败
  if (/already started|Invalid arguments|validation error|-32602/i.test(msg)) return false;
  if (/fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|network/i.test(msg)) return true;
  const code = (e && e.status) || (e && e.statusCode);
  if (code === 429) return true;
  if (typeof code === "number" && code >= 500 && code <= 599) return true;
  return false;
}

export async function withRetry(label, fn) {
  let lastErr = null;
  for (let attempt = 1; attempt <= RETRY_MAX; attempt++) {
    try {
      const r = await fn();
      if (attempt > 1) log.info("retry.recovered", { label, attempt });
      return r;
    } catch (e) {
      lastErr = e;
      if (attempt === RETRY_MAX || !isRetryableError(e)) {
        if (attempt > 1) log.warn("retry.gaveup", { label, attempt, err: String((e && e.message) || e).slice(0, 160) });
        throw e;
      }
      // 指数退避 + 抖动，避免多个调用同时重试打爆网关
      const wait = Math.round(RETRY_BASE_MS * Math.pow(2, attempt - 1) * (0.75 + Math.random() * 0.5));
      log.warn("retry.attempt", { label, attempt, waitMs: wait, err: String((e && e.message) || e).slice(0, 120) });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}
