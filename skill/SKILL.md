---
name: wix-studio-editor
description: Inspect and edit a Wix Studio site through the connected Edge browser and the wix-studio MCP — pages, sections, components, responsive layout, custom CSS (global.css), Velo/IDE code, screenshots, and publish. Use for layout fixes, style changes, section add/reorder/visibility, and typography work. 适用于查看与编辑 Wix Studio 编辑器、修布局、调样式、读写 global.css、发布上线。
---

# Wix Studio 编辑器 / Wix IDE 操作（查看 + 编辑）

目标站点固定为 **My Site 129**：`siteId=a54fa542-47fa-4519-8bb0-a31d01b1c0cd`，`editorType=STUDIO`（Studio 1），线上域名 `https://shenzuyan9.wixstudio.com`。

## 硬性约束（先读）

- 编辑能力来自 `tools/wix-studio-mcp`（已注册为 Trae MCP `wix-studio`），它通过 CDP 调用编辑器内部的 `documentServices`。本目录的 `scripts/wixctl.mjs` 只做截图/读 DOM/读代码这类轻量操作。
- **默认按用户明确指令行事**：用户说「改」「调」「优化」即视为授权编辑；未点名的区块不要顺手改。
- **发布必须单独确认**：`wix_publish` 需要 `confirm=true`，且在用户明确说「发布上线」之后才调用。
- 改动顺序固定为：量测 → 改 → 截图/量测复核 → 报告 → 等确认 → `wix_save` → 需要时才 `wix_publish`。
- 不确定是用户自己改的还是异常时，先问，不要直接覆盖（例如区块被置 `hidden: true`）。
- 遇到选择器不生效、区块重叠、高度对不上，先读 `references/compat-cheatsheet.md`，那里是实测结论，不要凭直觉重试。

## MCP 工具矩阵（Trae MCP：`wix-studio`）

先 `ToolSearch` 加载再 `DeferExecuteTool` 调用，工具名前缀 `mcp_wix-studio_`。

**体检与对账**

| 工具 | 用途 |
|---|---|
| `wix_sections_audit` | 一次拿到所有区块：`nthOfType` 序号、高度、`hidden`、内容包围盒、上下留白、文字重叠 |
| `wix_diagnose_layout` | 组件级重叠与负边距检查 |
| `wix_get_responsive_layout` | 单个组件的 SingleLayoutData 原始数据 |
| `wix_set_canvas` | 把画布调到 1485，保证读数可复现（画布变窄所有 spx 尺寸都会变） |

**结构改动**

| 工具 | 用途 |
|---|---|
| `wix_insert_section_after` | 复制区块、插到目标之后、自动重编号行（不会重叠） |
| `wix_reorder_sections` | 按 id 顺序重排 + 重编号 |
| `wix_reindex_rows` | 只重编号，修「两个区块叠在一行」 |
| `wix_set_section_visible` | 显示/隐藏区块（隐藏优于删除） |

**样式与内容**

| 工具 | 用途 |
|---|---|
| `wix_css_get` / `wix_css_set` | 读写 `styles/global.css`，返回长度与 `nth-of-type` 行号索引、抽样计算样式 |
| `wix_css_impact` | **写样式前先跑**：试写入→量测每块字号/颜色变化→自动还原。提前发现误伤，约 7 秒 |
| `wix_rich_text_gap` | 富文本插空段做段间距（CSS 的 margin 会被编译器剥离） |
| `wix_set_text_style` / `wix_set_button_style` / `wix_set_section_background` | 组件级样式 |
| `wix_update_responsive_layout` | 容器/子项的位置尺寸（唯一有效的布局写入方式） |

**会话**

| 工具 | 用途 |
|---|---|
| `wix_reopen_editor` | `wix_publish` 后编辑器标签会被关闭，继续操作前先调用 |
| `wix_save` / `wix_publish`（需 `confirm=true`） | 存草稿 / 发布 |
| `wix_eval` | 兜底，直接在渲染帧里跑 `documentServices` |

**防回归与量测**

| 工具 | 用途 |
|---|---|
| `wix_baseline_save` | 存基线：区块高度/隐藏/序号、每块 h1/h2/h3/p 的字号与颜色、CSS 长度 |
| `wix_baseline_diff` | 与基线对比，只报差异（高度、序号位移、字号、隐藏、CSS 长度、画布变化） |
| `wix_checkpoint` / `wix_rollback` | 大改动前打回滚点；支持按快照回滚或连续 undo。**注意：只对编辑器原生操作有效，MCP 的布局写入不进这个历史** |
| `wix_shot_section` | 按区块裁剪截图落盘（自动滚入视口、自动关弹窗），比全屏截图准 |
| `wix_measure` | 一次量测多个组件的 box、相对父容器偏移与关键计算样式 |
| `wix_css_diff` | 写 CSS 前预览变化块（起始行、增删行数、具体行） |

**选择器与组件移动**

| 工具 | 用途 |
|---|---|
| `wix_css_plan` | 为每块生成抗位移选择器并验证唯一性，返回 `stableSelector` / `fragile` 标记 |
| `wix_css_block_set` / `wix_css_block_list` | 用 `/* >>> wix:name */` 托管块写样式，幂等、不污染其他规则 |
| `wix_move_component` | 把组件挂到另一个容器（`setContainer` → 回退 `reparentComponentToPage`） |

**站点配置**

| 工具 | 用途 |
|---|---|
| `wix_sites` | 列出所有编辑器标签页并解析 `metaSiteId` / `pageId`，换站点时先取 URL |
| `wix_set_config` | 持久化 `editorUrl` / `cdpUrl` 到 `.state/config.json`，无需改代码 |

**代码层（Velo / CSS / JSON）**

全部走 `ds.wixCode.fileSystem`，**不需要打开 ide.wix-code.com**。

| 工具 | 用途 |
|---|---|
| `wix_list_code` / `wix_read_code` | 列目录 / 读文件 |
| `wix_write_code` / `wix_delete_code` | 整文件写 / 删 |
| `wix_code_search` | 跨文件正则搜索，返回 `文件:行号:内容`，替代 IDE 的 Ctrl+Shift+F |
| `wix_code_apply` | 局部替换：返回替换次数 + diff，并自动备份改前内容（改 Velo 首选，胜过整文件覆盖） |
| `wix_code_backup` / `wix_code_restore` | 代码快照到 `.state/code-backups`，改坏了一键还原 |
| `wix_layout_restore` | 布局/样式快照还原（`.state/layout-backups`），按 `kind` 自动分发。**这些改动都没有 Ctrl+Z**，见下方警告 |
| `wix_code_lint` | 括号配平、未使用 import、重复 CSS 选择器、`!important` 滥用、console.log 残留 |

注意：页面代码文件常常是空文件（如 `pages/c1dmp.js` 读到 0 字符），这是正常的，不是读取失败。
IDE 网页本身（Monaco 界面）不支持程序化驱动；`scripts/wixctl.mjs` 的剪贴板方案只在必须看 IDE 界面时用。

**UI 通道（界面交互，API 做不到的部分）**

同一个 MCP、同一个 CDP 连接。**不要再接第二个 Browser MCP**，会抢标签页和焦点（实测导致编辑器被关、截图被弹窗遮挡）。

| 工具 | 用途 |
|---|---|
| `wix_ui_panel_state` | 读界面状态：断点、缩放、弹窗数、画布宽度 |
| `wix_ui_list_hooks` | 动态枚举可点击的 `data-hook`（约 250 个），不要硬编码选择器 |
| `wix_ui_click` | 按 `hook` / `selector` / `text` 点击 |
| `wix_ui_close_overlays` | 关弹窗浮层，截图前先调 |
| `wix_ui_shot_window` | 整窗截图（含工具栏侧栏） |
| `wix_ui_set_files` | 给上传控件塞本地文件（媒体管理器） |

通道选择与「哪些事只能走 UI、哪些只能走 API」见 `references/editor-ide-map.md`。

**官方 Wix MCP（已聚合进本 MCP）**

官方端点是远程 HTTP `https://mcp.wix.com/mcp`，支持动态客户端注册，所以本 MCP 自己就能完成 OAuth。
**已实测授权成功**：scope `offline_access wix:account`，32 个官方工具全部可用，refresh_token 可自动续期。

| 工具 | 用途 |
|---|---|
| `wix_auth_status` | 查授权状态；`probe=true` 实连并返回官方工具数（应为 32） |
| `wix_auth_login` | 一次性授权：注册客户端 → 开浏览器 → 你同意 → token 缓存自动刷新 |
| `wix_auth_logout` | 清除本地授权 |
| `wix_official_tools` | 列官方全部工具（建站、模板、REST、文档、媒体上传…） |
| `wix_official_call` | 按名称调用官方工具 |

授权两个坑（都踩过，详见 `references/official-plugin.md`）：

1. scope 只写 `offline_access` → Wix 直接 `Authorization rejected`，**必须 `offline_access wix:account`**；
2. 授权被中断会残留 `127.0.0.1:3399` 监听，导致下次 `EADDRINUSE`。

若 `wix_auth_login` 在 MCP 进程内报 `fetch failed`（网络策略），改用同目录的 `node oauth-login.mjs`：
它用已登录 Wix 的 Edge 自动点 Allow，把 token 写进同一个 `.state/wix-oauth.json`，MCP 无需重启即可生效。

`ExecuteWixAPI` 必填 `code`（async 函数 + `wix.request()`）、`reason`、`sourceDocUrls`（先用 `SearchWixRESTDocumentation` 取），漏了会 `-32602`。

分工：**官方管「站点与数据」，本 MCP 管「编辑器与像素」**。选路表与官方 skill 对照见 `references/official-plugin.md`。

**发布闸门**：`wix_publish` 默认先体检——隐藏区块、零高区块、文字重叠、与基线高度偏移，命中任一项拒绝发布并返回报告；确认无误再传 `force=true`。

**改区块数量后必做**：`wix_sections_audit` 取新序号 → 更新 global.css 的 `nth-of-type` → `wix_css_set` → 复查高度。
漏掉这一步会让排版规则整体错位（实战中 WHY 的样式曾错跑到商品区）。
更好的做法：`wix_css_plan` 拿 `stableSelector`，从根上不再依赖序号。

## 连接与就绪检查

1. 用户 Edge 已打开并登录 Wix，通常有三个标签页：Studio 编辑器（`editor.wix.com`）、Wix IDE（`ide.wix-code.com`）、线上站点。
2. 运行 `node scripts/wixctl.mjs list`，确认浏览器与标签页。
3. 若 `browsers_list` 为空或没有 Edge：停止操作，按 `references/safety.md` 的“连接故障”处理，不要换浏览器重登。

所有命令在本技能目录执行；输出默认写到项目的 `.tmp/`。

## 一、Studio 编辑器（视觉层）

```bash
node scripts/wixctl.mjs shot editor .tmp/studio.png   # 截图后必须用 Read 看图
node scripts/wixctl.mjs dom  editor .tmp/studio-dom.txt
```

- 读页面结构：截图 + `dom` 可见的 aria-label；Studio 画布在跨域 iframe 内，DOM 快照只含工具栏，不要指望能读到画布组件树。
- 切换页面查看：底部页面栏（左下角 `Home` 等），或左侧栏「页面」图标；切换页面属于查看，不修改内容。
- 设备/断点查看：顶部 `1500px` 旁的下拉，可切桌面/平板/手机；看完切回原设备。
- 组件属性：单击组件只选中、不改值，右侧面板可截图读取；读完按 `Escape` 取消选中。
- 去 IDE 用 `node scripts/wixctl.mjs open ide` 另开只读标签；**不要点**编辑器里的 `在 Wix IDE 中編碼`，它会让编辑器标签跳走并弹“是否离开网站”。
- 编辑器 URL 结构：`https://<站点名>.editor.wix.com/studio/<pageId>?metaSiteId=<siteId>&editorSessionId=...`，页面 id 变化即切换页面。

面板与坐标细节见 `references/studio-ui-map.md`。

## 二、Wix IDE（代码层）

```bash
node scripts/wixctl.mjs dom    ide .tmp/ide-tree.txt      # 文件树快照
node scripts/wixctl.mjs expand ide pages                  # 展开文件夹
node scripts/wixctl.mjs read   ide "global.css" .tmp/global.css   # 读取指定文件全文
node scripts/wixctl.mjs copyall ide .tmp/current-file.txt         # 读取当前打开文件
```

`read` 的固定流程：`Ctrl+P` 快速打开并校验文件名 → 清空剪贴板写入哨兵 → 点击编辑区 → `Ctrl+A` → `Ctrl+C` → PowerShell `Get-Clipboard` 落盘。全程不产生编辑；空文件会明确返回 `EMPTY_FILE`，不会误读上一个文件。已在 `styles/global.css`（9074 字符）、`jsconfig.json`（655 字符）实测通过。

- 文件树（已验证）：`src/pages/*.js`、`src/backend`、`src/public`、`src/styles/global.css`，根目录 `.wix`、`.pnp.cjs`、`jsconfig.json`、`README.md`。
- 页面代码文件可能为空（如 `Home.c1dmp.js` 只有 1 行），读到空内容先看截图确认，不要误判为读取失败。
- 快速打开：`Ctrl+P` 输入文件名回车；全局搜索：`Ctrl+Shift+F` 输入关键词，读结果列表。两者都只读。
- 状态栏底部 `Sync site (last synced …)` 表示同步状态；**不要点它**。
- 详细快捷键与目录说明见 `references/wix-ide.md`。

## 三、官方 Wix MCP（数据层，只读）

先用 `ToolSearch` 加载，再用 `DeferExecuteTool` 调用：

| 工具 | 只读用途 |
|---|---|
| `mcp_wix_ListWixSites` | 列出账号站点，确认 siteId |
| `mcp_wix_GetSiteContext` | 读取当前站点上下文 |
| `mcp_wix_ExecuteWixAPI` | 用 `wix.request` 调 REST，**只允许 GET**，`hasMutations:false` |
| `mcp_wix_SearchWixRESTDocumentation` | 找接口文档 |
| `mcp_wix_ReadFullDocsArticle` | 读文档正文 |

已知限制（本机实测）：

- `site-pages/v1/pages/query` 返回 404，页面列表不在公开 REST API 内。
- `site-properties/v4/properties` 没有配色/主题字段，站点整体配色只能看编辑器。
- Studio 1 不支持 `StartStudioTwoSite` 的远程开发机方案。

调用约束与只读配方见 `references/official-mcp.md`。

## 四、制作模式（默认关闭）

只有用户明确要求时才进入，并逐次确认：

1. **新建代码文件**：IDE 资源管理器 `New File...` → 输入 `src/public/xxx.js` → 输入内容 → 停在未保存状态 → 截图汇报。保存需用户再次确认。
2. **新建页面**：Studio 底部页面栏 `+` → 输入名称 → 截图汇报。不套用模板、不发布。
3. 任何 `保存`、`Sync site`、`发布` 都是独立的高风险动作，必须单独征求同意；用户没说的，一律不做。

## 五、布局诊断与修复（通过 wix-studio MCP）

Studio 响应式布局必须用 `ds.responsiveLayout.get/update`，`components.layout.update` 对响应式容器无效。

标准流程：

0. 移动端先 `wix_set_breakpoint {device:"mobile"}`；`deviceType.set` 不会切换画布，必须点断点按钮。
1. `wix_diagnose_layout {pageId}` 找真实重叠与负边距（排除父子包含）。
2. `wix_get_responsive_layout {componentId}` 看 `itemLayout.margins` 与 `alignSelf`。
3. `wix_update_responsive_layout {componentId, marginBottom:0, alignSelf:"start"}` 修正。
4. `wix_screenshot` 复核，再 `wix_save` 保存草稿。

本站已修复案例：首页 `30 Years` 区块标题 `comp-mx5vsvxp` 的 `margin-bottom` 为 -327.97spx 且 `align-self:end`，导致标题压住段落与按钮；置零并改为 `start` 后重叠数归零，区块高度自动由 458px 增至 637px。

注意：`styles/global.css` 只在线上生效，不会实时影响编辑器画布，不要用它修草稿布局。移动端容器级布局（section 高度、按钮容器位置）用 `responsiveLayout.update` 只改数据、不重建 CSS，需在 Studio UI 手动调整；叶子组件可用。完整 API、断点选择器与移动端实测见 `references/layout-and-style.md`。

## 六、标准汇报格式

1. 站点与页面/文件范围。
2. 截图路径与关键观察。
3. 代码读取结果（文件、字符数、摘要）。
4. 官方 API 查询结果与来源。
5. 结尾声明：本次未保存、未同步、未发布，站点内容零改动。

## 故障排查

| 现象 | 处理 |
|---|---|
| `browsers_list` 为空 | Edge 未连接扩展；让用户确认浏览器控制已开启，见 `references/safety.md` |
| 找不到标签页 | IDE 用 `open ide` 另开只读标签；Studio 编辑器标签请用户从后台重开，不自行登录 |
| 截图黑屏/布局错位 | 等 2–3 秒重截；Studio 画布加载慢属正常 |
| 剪贴板为空或只有换行 | 确认点中了编辑器代码区再 `Ctrl+A/C`；文件本身可能为空 |
| `read` 提示 `OPEN_UNVERIFIED` | 文件名要含扩展名且与 IDE 一致；先 `dom` 查看真实文件名再读 |

## 布局与样式改动都没有 Ctrl+Z（必须知道的限制）

**实测结论（2026-12-11 验证）**：`ds.responsiveLayout.update` 和 `ds.components.style.update`
写完后，`ds.history.canUndo()` 仍然是 `false`，快照 id 虽然递增，但那个快照**不可撤销**。也就是说：

- 编辑器里的拖拽、删块、改文字 → 可以 Ctrl+Z；
- **MCP 改布局（边距/宽高/对齐/隐藏/重排/插行）和改样式（颜色/字号/背景/主题色）→ 不能撤销**。

所以下列工具在写入前都会**自动把完整数据快照到 `.state/layout-backups/`**，返回值带 `backupFile`：

| 快照 kind | 覆盖工具 |
|---|---|
| `layout` | `wix_update_responsive_layout`、`wix_set_section_visible`、`wix_insert_section_after`、`wix_reorder_sections`、`wix_reindex_rows` |
| `layout`（含目标容器） | `wix_move_component` |
| `layout`（整棵子树） | `wix_delete_component` |
| `style` | `wix_set_component_style`、`wix_set_text_style`、`wix_set_button_style` |
| `style+design` | `wix_set_section_background`（同一次改背景色和背景图） |
| `theme` | `wix_set_theme_color` |
| `pageBg` | `wix_set_page_background` |

回滚方式（同一个工具，按快照里的 `kind` 自动分发）：

```js
wix_layout_restore({})                                        // 列出全部快照
wix_layout_restore({ backup: "<文件名>", dryRun: true })       // 只比对不写入
wix_layout_restore({ backup: "<文件名>" })                     // 真还原
wix_layout_restore({ backup: "<文件名>", componentId: "comp-x" }) // 只还原一个
```

还原后 `match: true` 表示写回的数据与快照逐字段一致。

**已实测验证**（`npm run test:snapshot`，14/14 通过）：

| 场景 | 改坏 | 还原 |
|---|---|---|
| layout | 高度 522 → 200 | 回到 522，JSON diff = 0 |
| style | `alpha-bg` 1 → 0.33 | 逐字节一致（314B） |
| 旧快照格式 | `{layout}` 单键 | 兼容识别 |
| `metaData.sig` 误报 | sig 每次写入都重算 | 比对前剔除 sig，不误报 |

**坑**：样式对象的 `metaData.sig` 是 Wix 内容签名，每次写入都会重算
（实测 `o0m-17 → o0m-27`）。直接比 JSON 会把成功的还原误报成 `match:false`，
所以比对前统一 `normalize()` 剔除 `sig`，真实差异仍能检出。

**注意**：快照只保存布局/样式，**不保存内容与组件树**。`wix_delete_component` 删掉的东西
无法靠快照复原（快照只能核对删除前尺寸），删块前请优先用 `wix_set_section_visible` 隐藏。

## 工程化能力（v1.2.1）

**代码结构**：`server.js` 只保留编辑器通道的工具定义；公共逻辑拆到 `lib/`。

| 模块 | 职责 |
|---|---|
| `lib/paths.mjs` | 路径常量（含 `LAYOUT_DIR`）、`ensureState`、`readJson`/`writeJson` |
| `lib/log.mjs` | 结构化日志（stderr + JSONL 落盘） |
| `lib/retry.mjs` | `withRetry` 指数退避、`isRetryableError` 判定 |
| `lib/respond.mjs` | `ok`/`fail` 响应封装、`wrapTools` 统一埋点 |
| `lib/wix-helpers.mjs` | `lineDiff`、`frameOffset`、`CSS_READ_BODY` |
| `lib/official.mjs` | 官方 MCP 聚合：OAuth、连接复用、工具注册 |

**网络重试**：官方网关会对并发请求限流，表现为 `fetch failed` / `ECONNRESET`。
默认 4 次、基数 1.5s（约 1.5/3/6/12 秒），可用 `WIX_RETRY_MAX`、`WIX_RETRY_BASE_MS` 调整。
注意：**一次 `ExecuteWixAPI` 里并行调 10+ 接口仍会触发限流**，改成 1–3 个一批。

**SDK 连接不可原地重试（重要）**：`StreamableHTTPClientTransport` 一旦 connect 就不能重发，
否则抛 `StreamableHTTPClientTransport already started` 或 `ECONNRESET`。
所以 `officialCall` / `officialListTools` 每轮重试都**重建 client + transport**，
不复用旧连接。改这块代码时不要退回到"复用 client 重试"。

**结构化日志**：同时写 stderr 与 `.state/logs/YYYY-MM-DD.jsonl`，每条含 `ts/level/event/pid`，工具调用额外带 `tool` 与 `ms`。
`WIX_LOG_LEVEL=debug` 可看全部。排查失败先看日志，比猜快。

**进程守护**：`unhandledRejection` 记录不退出；`uncaughtException` 记录后退出（交由客户端重启）；`SIGINT`/`SIGTERM` 优雅关闭 CDP 与 3399 端口，不再残留监听。

**自测入口**（`npm run`）：

| 命令 | 作用 |
|---|---|
| `npm test` | 全量 88 工具自测 |
| `npm run test:eng` | 独立实例验日志/埋点/工具数 |
| `npm run test:log` | 只验埋点与落盘 |
| `npm run test:retry` | 用坏端点验重试与退避 |
| `npm run test:snapshot` | 验快照/还原往返（style + layout，8 项断言） |
| `npm run login` | 进程外完成官方 OAuth |

## 参考

- `references/studio-ui-map.md`：Studio 编辑器界面与只读巡检路线
- `references/wix-ide.md`：IDE 文件树、快捷键、取码流程
- `references/official-mcp.md`：官方 MCP 只读工具与调用约束
- `references/official-plugin.md`：官方 MCP 聚合、OAuth 授权与工具清单
- `references/dashboard-capabilities.md`：**后台 73 个入口哪些能管、哪些只能人工**（实测清单）
- `references/layout-and-style.md`：响应式布局模型、重叠诊断与样式写入
- `references/safety.md`：权限分级、红线动作、连接与故障处理
