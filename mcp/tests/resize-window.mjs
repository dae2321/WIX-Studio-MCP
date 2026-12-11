// 调整 Edge 窗口尺寸，让编辑器能显示窄画布（如手机 390）
import { chromium } from "playwright-core";

const CDP = process.env.WIX_CDP_URL || "http://127.0.0.1:9222";
const W = Number(process.env.WIN_W || 1600);
const H = Number(process.env.WIN_H || 1000);

const browser = await chromium.connectOverCDP(CDP, { timeout: 15000 });
const ctx = browser.contexts()[0];
if (!ctx) throw new Error("没有浏览器上下文");
let page = null;
for (const p of ctx.pages()) {
  if (/editor\.wix\.com/.test(p.url()) && /\/studio\//.test(p.url())) page = p;
}
if (!page) throw new Error("没找到 Studio 编辑器标签页");

const cdp = await ctx.newCDPSession(page);
const { windowId } = await cdp.send("Browser.getWindowForTarget");
const { bounds } = await cdp.send("Browser.getWindowBounds", { windowId });
console.log("before: " + JSON.stringify(bounds));
await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width: W, height: H, windowState: "normal" } });
const after = await cdp.send("Browser.getWindowBounds", { windowId });
console.log("after:  " + JSON.stringify(after.bounds));
await cdp.detach().catch(() => {});
await page.waitForTimeout(1500);
await browser.close().catch(() => {});
