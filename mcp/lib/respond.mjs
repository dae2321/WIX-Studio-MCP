// MCP 响应与工具埋点
import { log } from "./log.mjs";

// 当前正在执行的工具名与开始时间，由 wrapTools() 设置，供 ok/fail 记录日志
export let currentTool = null;
export let toolStartedAt = null;

export function ok(data) {
  if (currentTool) log.info("tool.ok", { tool: currentTool, ms: Date.now() - (toolStartedAt || Date.now()) });
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

export function fail(error) {
  const msg = error instanceof Error ? error.message : String(error);
  if (currentTool) log.warn("tool.fail", { tool: currentTool, ms: Date.now() - (toolStartedAt || Date.now()), err: msg.slice(0, 200) });
  return {
    isError: true,
    content: [{ type: "text", text: "ERROR: " + msg }]
  };
}

// 包一层统一埋点：每个工具调用都记录开始/结束/耗时/错误。
// 用实例级遮蔽 server.tool，不改各工具的处理函数，避免人为疏漏。
export function wrapTools(server) {
  const origTool = server.tool.bind(server);
  server.tool = function (name, ...rest) {
    const handler = rest[rest.length - 1];
    if (typeof handler !== "function") return origTool(name, ...rest);
    rest[rest.length - 1] = async (...args) => {
      currentTool = name;
      toolStartedAt = Date.now();
      try {
        return await handler(...args);
      } finally {
        currentTool = null;
        toolStartedAt = null;
      }
    };
    return origTool(name, ...rest);
  };
}
