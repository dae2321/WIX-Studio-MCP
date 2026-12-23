---
name: wix-studio-editor
description: Use for Wix Studio editing, responsive layouts, native text and gallery fixes, interactions, CMS and draft verification with the Wix Studio MCP. 支持 WorkBuddy 内置浏览器（browser-use）、豆包工作和已授权的浏览器端点。用于修改 Wix 网站、排查手机排版和进入文字编辑时错位。
---

# Wix Studio 可视化编辑

先确认任务范围、目标站点和页面。保留现有文案事实、图片、链接、隐藏区、代码及用户改动。用 Wix 原生组件、响应式网格、堆栈和动画面板。只在原生能力确实不满足要求时，记录具体限制、替代范围和回退方法。缺少封装、操作较慢均不构成限制。不要主动发布。

## 通道选择

通道由 `WIX_AGENT` 决定：WorkBuddy 会话设 `WIX_AGENT=workbuddy`，只通过宿主 `mcp__browser__*` 操作内置浏览器（browser-use 插件）；豆包会话设 `WIX_AGENT=doubao`，走豆包内置浏览器桥；未设置或其它 agent 默认专用 Edge。`WIX_BROWSER_MODE` 只在 Edge 体系内选 edge/cdp/embedded，不会把会话切到别人的内置浏览器。先 `wix_browser_status` 核对 `channel:"workbuddy-iab"`，再按 `mcp__browser__browsers_list` → `browser_info` → `user_open_tabs` → `tabs_claim` 顺序取得受控标签，把返回交给 `wix_start_here({browser:"iab",siteId,browserId,tabs})` 或 `wix_workbuddy_iab`。可见 DOM 交给 `wix_iab_snapshot` 解析，坐标批次用 `wix_iab_actions` 生成后交给 `cua_execute`。这个通道没有任意 JS 求值，不能调用依赖 `ds` 的工具（`wix_eval`、`wix_measure`、`wix_list_components`、`wix_set_text` 等）；`wix_native_batch`、`wix_validate_rich_text`、`wix_responsive_review({changes})`、`wix_cms_*`、`wix_official_*` 仍可用。错误码只传 `code`/`outcome`/`retryable` 给 `wix_workbuddy_iab`，不传 `message`。遇到拒绝时先区分站点权限、无法发起审批、客户端版本不一致和登录状态，按 [宿主权限与拒绝诊断](references/workbuddy-iab.md#宿主权限与拒绝诊断) 分类，不重复要求改同一条规则。完整流程与恢复表见 [WorkBuddy 内置浏览器手册](references/workbuddy-iab.md)。

用户指定 MCP + Edge 时，用 `WIX_BROWSER_MODE=edge` 和 `wix_browser_status` 核对通道。调用 `wix_start_here({browser:"legacy",siteId,startEdge:true})`，复用同一站点的专用 Edge 标签。用返回的 bootstrapArgs 绑定，若列表为空且已有用户提供的同站 Studio 地址，用该地址和 siteId 执行 `wix_bootstrap`。确认 `wix_environment_probe` 的站点、页和实际宽度。恢复空闲断开的会话时只重绑，先核对现场，避免重复写入。不要改动用户的浏览器权限。

- 先检查实际工具和 `wix_browser_status`。已连接的独立浏览器不一定是用户指定的内置标签。不要跨通道并写、猜端口、复制登录信息或记录带会话的地址。
- WorkBuddy 内置浏览器只用 `mcp__browser__*`，不用 CLI 浏览器、CDP、注入脚本或专用 Edge。标签未 `tabs_claim` 前不操作；`node_id` 只对最近一次 `dom_cua_get_visible_dom` 快照有效；`stale_ref` 后重读快照，不重试旧 id；`origin_not_approved` / `interaction_denied` 时停止该站操作并请用户处理；收尾用 `tabs_finalize` 保留有用标签。详见 [WorkBuddy 内置浏览器手册](references/workbuddy-iab.md)。
- 豆包工作用 `wix_start_here({browser:"doubao",siteId})` 检查目标桥客户端。只有唯一命中、已连接、channel 为 builtin-bridge 时向该标签发起操作。通过 `wix_inapp_layout` 获取基线和 compareTo，切页或宽度变化后重新采集。详见 [豆包工作手册](references/in-app-browser-runbook.md)。不要在 WorkBuddy 内置浏览器中套用豆包的注入步骤。
- 已授权的 embedded 端点、外部 Edge 或其他 CDP 用 [原生组件与直连接口](references/studio-tools.md)。仅按指定通道启动独立浏览器。按站点绑定后核对页面、可见元素、断点，执行 `wix_page_snapshot` 和 `wix_page_audit`。下游文档里的其他浏览器入口仅用于对应通道。

## 原生修改和复查

1. 在当前画布上采集元素、布局、文案基线，先确认断点继承与覆盖。可用 `wix_responsive_review` 一次检查多个区块和一批文字。单段用 `wix_validate_rich_text`。将独立标题、段落、参数和图注分别放在原生文字组件里。不要把整栏 HTML、模拟表格、序号选择器或绝对定位塞进富文本。
2. 图片和图注配对后移动，先试一组并复核手机和平板，避免把桌面三栏压在窄屏。移动端用可变高度和按内容换行。保留原生图片焦点和可替换性。首屏内容立即可读，下方按可见区域触发，避免动画叠加或布局跳动。
3. 只读可批量，写入按顺序。重复改文案或三栏图集时使用 `wix_native_batch`，见 [可恢复的原生编辑批次](references/native-batch.md)。中断后重读现场，跳过已完成项，保留用户的新改动。直接写入须使用相应工具的备份和确认标记，不能假定有撤销记录。
4. 内置浏览器模式下按通道选择宿主工具。Edge 上使用 `wix_native_select` 定位元素，三图手机网格优先用 `wix_gallery_reflow` 预检与操作。每类修改过的文字都用 `wix_edit_roundtrip` 实际进入和退出原生编辑两次。选中、打开编辑器和退出三种状态核对正文、相邻图片和上级尺寸。没有直连时使用宿主矩形和文字对照。详见 [原生面板操作与回读](references/native-batch.md)。
5. 分开查编辑器和预览。先测窄屏、断点两侧和桌面，进入 Wix 预览后用 `wix_preview_review` 滚动检查，抽看真实截图中的对比度、主体、图片边缘和留白。核对预览窗口实际大小。退出预览后以 `wix_draft_check` 建立布局与内容检查点，再用 `wix_save_verify` 核实云端状态和重开结果。三档断点还可用 `wix_overflow_audit` 逐区块检查子组件出屏与内部横向溢出（不依赖截图）。交付时区分草稿、预览、已发布和未验证项。
6. 豆包内置浏览器桥批量搭建时，组件 add 后要 `await ds.waitForChangesAppliedAsync()` 再 `sleep(160)`；站内按钮用 `PageLink`，邮箱用 `ExternalLink` + `mailto:`（`EmailLink` 会渲染成 `mailto:undefined`）；断点变体每页独立且写入前先 `unpin`。完整配方与踩坑表见 [豆包桥搭建与验收配方](references/bridge-recipes.md)。

## 按需参考

- **完整工具目录**（152 个工具按领域分组、含通道标记）见 [工具目录](references/tool-catalog.md)；`node cli.mjs schema <工具名>` 看参数。CLI 支持 `call wix_eval script.js --out result.json`（脚本文件自动包成 `{code}`，长输出落盘）与 stdin 传参。
- **豆包桥模式配方**（组件挂载等待、文字样式双写、按钮链接、断点写入、溢出验收与全站内容审计）见 [桥模式配方](references/bridge-recipes.md)。
- 布局、样式冲突及旧站兼容见 [布局和样式](references/layout-and-style.md) 和 [兼容备忘](references/compat-cheatsheet.md)。
- 组件复制、数据集、工作流、媒体和回退见 [生产操作](references/production.md)。
- 后台、官方 MCP、Velo 和权限见 [接口目录](references/studio-tools.md)、[官方 MCP](references/official-mcp.md)、[IDE](references/wix-ide.md) 和 [操作边界](references/safety.md)。
