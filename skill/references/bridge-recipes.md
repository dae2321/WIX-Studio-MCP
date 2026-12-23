# 豆包内置浏览器桥 · 搭建与验收配方（2026-12-23 实测）

面向 `WIX_AGENT=doubao` 的内置浏览器桥（`channel:"builtin-bridge"`）。本页记录一轮五页英文站从零搭建、三端适配、内容审查中反复用到的稳定写法与踩过的坑。

## 1. 环境与调用方式

```powershell
cd D:\User\Desktop\工作\MCP_Skill_Cj_Work\wix_studio\mcp
$env:WIX_AGENT='doubao'
$env:WIX_EDITOR_URL='https://<site>.editor.wix.com/studio/<pageId>?metaSiteId=<metaSiteId>'
node cli.mjs call wix_browser_status
```

- 编辑器画布在主世界：`wix_eval` 默认 `scope:"canvas"`，可以直接用 `ds` 和 `document`；操作顶栏/菜单才传 `scope:"top"`。
- **CLI 传参**：`call <tool> [input.json | 内联 JSON | -（stdin）]`。`wix_eval` 可直接传 `.js` 文件或源码字符串，自动包成 `{code}`；长输出用 `--out result.json` 落盘，终端只回 `{savedTo, bytes, chars}`。

```powershell
# 把 JS 写进脚本文件后直接跑，避免 PowerShell 里对长字符串做 JSON 转义
node cli.mjs call wix_eval .tmp\check.js --out .tmp\check-out.json
# 或从 stdin
Get-Content -Raw .tmp\check.js | node cli.mjs call wix_eval - --out .tmp\check-out.json
```

- 页面/断点切换后等 1.5–2.2s 再量；写操作串行，写完 `await ds.waitForChangesAppliedAsync()` 再按需 `sleep(160~700)`。
- 发布仍需用户明确授权后才调用 `wix_publish {"confirm":true}`；草稿收尾用 `wix_save {"confirm":true}`。

## 2. 组件创建：异步挂载必须等

`ds.components.add` / 复制后组件不是立刻挂载，直接连着写下一条会报 `Text did not attach` 或读到空数据。稳定顺序：

```js
// 以 WRichText 为例：add 之后必须等挂载
const ref = ds.components.add(parentRef, { type: 'wysiwyg.viewer.components.WRichText' });
await ds.waitForChangesAppliedAsync();
await sleep(160);
ds.components.data.update(ref, data);
await ds.waitForChangesAppliedAsync();
```

- Section 背景要**双写**：`ds.components.style.update` 的 `bg`/`alpha-bg` + `ds.components.design.update` 的 `MediaContainerWithDividers/BackgroundMedia`，只写一边会出现「写了但看不见」。
- 原生组件可用集合：`Section`、`WRichText`、`wixui.ImageX`、`wixui.StylableButton`。`core.components.Image` 与原生表单输入组件在编辑器通道里不可用，询价表单目前是富文本视觉排版，不是可提交表单。

## 3. 文字与按钮的高频坑

- **文字样式双写**：`WRichText` 的可见样式优先看 HTML 内联 `style`，而用户在编辑器里进出一次文字编辑会把 `font:` 简写 / `color` / `margin` 洗掉。写文字时同时把字号/行高/字体/字重/颜色/对齐/字距镜像进组件级 `style.properties`（`wix_set_text` / `wix_set_texts` 2.10.3+ 已自动镜像；旧进程用 `scripts/text-style-mirror.js` 补）。`margin` 组件级兜不住。
- **按钮链接类型**：站内跳转用 `{ type: 'PageLink', pageId: '#du86h', target: '_self' }`（pageId 前带 `#`）。**`EmailLink` 写入数据成功但 DOM 渲染成 `mailto:undefined`**；邮箱按钮/链接改用 `ExternalLink` + `url:'mailto:admin@example.com'`，写后回读 DOM `href` 验证。
- 富文本读回时 `&amp;` 等实体是正常的，浏览器渲染为 `&`；审计文本时去掉标签再归一空白即可。
- 按钮外观由 `style.properties['$st-css']` 自定义 Stylable CSS 控制；换主题时同时检查 hover 与 mobile 尺寸。

## 4. 断点与响应式写法

```js
const bp = ds.breakpoints.get(ds.pages.getReference(pageId)); // 必须传该页 pageRef，每页变体独立
const idx = bp.values.findIndex(v => Number.isFinite(v.max) && v.max < 800); // mobile
const ptr = ds.variants.getPointerWithVariants(compRef, bp.pointers[idx]);
try { ds.responsiveLayout.unpin(ptr); } catch (e) {}
const base = JSON.parse(JSON.stringify(ds.responsiveLayout.get(compRef)));
delete base.id;
// 改 base.containerLayout.rows / padding / itemLayout 等
ds.responsiveLayout.update(ptr, base);
```

- 桌面直接传组件 ref 更新；平板/手机变体必须先 `unpin(ptr)` 再 `update(ptr, data)`，写入结果看回读/DOM，不看返回值。
- `wix_set_breakpoint` 切画布后的实测宽度：desktop `1280`（不是 1440）、tablet `768`、mobile 可能 `360` 或 `390`；每次读 `window.innerWidth` 记录到报告里，不要假设。
- 多行/多列：`MinMaxSize` 里 `{px:n}` 固定、`px0 + fr` 弹性；手机端通常把所有列改为单列并让 `rows` 用 `auto`，卡片 min-height 用 `clamp()` 兜住文本换行。
- 大字号用内联 `clamp(最小值, vw, 桌面px)`，桌面 ≥1280 上限保持原像素；同时镜像组件级 `fontSize`。

## 5. 验收：不依赖截图

编辑器画布在内置浏览器桥下 `tab.screenshot()` 经常 `ScreenshotTimeout`，**不要反复重试截图**。改用几何 + 文本回读：

1. 切到目标断点，`wix_navigate_page {"pageId":"..."}` 并等待渲染。
2. 调 `wix_overflow_audit`（2.10.4+，只读）——逐区块返回直接子组件的出屏（`left < -2 || right > innerWidth+2`）与内部横向溢出（`scrollWidth > clientWidth+2`），以及页面级 `pageOverflow` 和每个区块高度。三档断点各跑一遍，`clean:true` 才算过。

```powershell
node cli.mjs call wix_set_breakpoint '{"device":"mobile"}' --out .tmp\bp.json
node cli.mjs call wix_overflow_audit '{"tolerance":2}' --out .tmp\audit-mobile.json
```

3. 没有该工具时用 `wix_eval` 等价量测：取 `sectionEl.querySelectorAll('[id^="comp-"]')` 中 `parentElement.closest('[id^="comp-"]')===sectionEl` 的直接子组件，量 `getBoundingClientRect()` 与 `scrollWidth/clientWidth`。
4. **叠层要单独量**：覆盖卡与图片比较 y 高度、表单底部说明文字与按钮比较 top/bottom。曾出现表单说明文字（y=11028）落在按钮（11020–11074）下面的重叠，做法是把表单卡 `min-height` 从 790 调到 880 后再量。
5. 桌面/平板/手机三档全部通过后，再 `wix_save {"confirm":true}`，并记录 `lastSave.date`。

## 6. 全站内容审计

用 `wix_eval` 遍历每页 `ds.pages.getReference(pageId)` → `ds.components.getChildren`：

- `WRichText`：`data.text` 去标签 + 压缩空白，核对标题、正文、字段标签、页脚版权。
- `StylableButton`：`data.label` 与 `data.link`（`PageLink:#pageId` / `ExternalLink:mailto:...`）。
- `ImageX`：统计图片数量与 `data.image.uri`，核对图卡与图片一一对应（覆盖卡的标题容易和 intro 文本串位，用组件 id 精确回写）。
- 改完一轮后保存前再跑一次文本审计，确认没有旧文案残留。

## 7. 常见坑速查

| 症状 | 原因 / 处理 |
|---|---|
| `Text did not attach` | add 后没等挂载：`waitForChangesAppliedAsync()` + `sleep(160)` |
| 编辑文字后样式掉 | 只写了内联样式：镜像到组件级 `style.properties`；`margin` 兜不住 |
| `EmailLink` 渲染成 `mailto:undefined` | 改用 `ExternalLink` + `url:'mailto:...'` 并回读 DOM `href` |
| 写了断点变体没反应 | 没 `unpin(ptr)`、或复用了首页 variant / 页面切换后没等够 |
| 截图超时 | 改用 `wix_overflow_audit` / `wix_eval` 几何量测，不要反复重试 |
| 表单按钮压住小字 | 卡片固定高度不够：增大 `min-height` 后重新量按钮与说明文字 |
| 文本审计发现标题错位 | 覆盖卡与图片按组件 id 配对，不靠文本子串匹配 |
| 移动端画布宽度飘 | 每轮读 `window.innerWidth`，按实际 360/390 记录，不写死 |

## 8. 配套脚本

- `scripts/text-style-mirror.js`：旧 MCP 进程未带自动镜像时，用 `wix_eval` 跑它补组件级样式；先 `__TSM_DRY=true` 预演再写。
- `scripts/wixcdp.mjs` / `wixbuild.mjs` / `wixsite.mjs` / `wixarticles.mjs` / `site-content.mjs`：从零搭站骨架与批量生成（见 `compat-cheatsheet.md` 第 15 节）。