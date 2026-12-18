---
name: wix-studio-editor
description: Inspect and edit a Wix Studio site through the Agent built-in browser (default) or a dedicated Edge via the wix-studio MCP — pages, sections, components, responsive layout, custom CSS (global.css), Velo/IDE code, screenshots, and publish. Use for layout fixes, style changes, section add/reorder/visibility, and typography work. 默认走内置浏览器，优先保留 Wix 原生可视化编辑能力，适用于排查编辑文字后错位、查看与编辑 Wix Studio 编辑器、修布局、调样式、读写 global.css、从零搭整站骨架、发布上线。
---

## 原生可编辑性优先（2.3）

- 先用 Wix 原生文字、图片、按钮、视频、Repeater、主题样式、网格和堆栈。布局、间距、响应式断点、进场、悬停和浮动都要让用户能在编辑器里调整。MCP 没有专用工具时，先用同一编辑器的原生面板。省时间、视觉近似或缺少封装都不算原生能力不足。
- 先核对页面和组件，执行 `wix_page_snapshot` 和 `wix_page_audit`，检查 textEditRisks。只改授权范围，保留原文、链接、媒体、隐藏状态、CMS 绑定和用户的改动。不要批量重建无关区块。
- 每个独立标题、段落、姓名说明、参数或表格单元格使用独立的原生文字组件。一框一个 h1–h6 或 p，同一语义内允许 span、链接和 br。检查单段内用 br 交替排布的多组数值和说明，避免 CSS 分栏或按 span 序号排版。先调用 `wix_validate_rich_text`。禁止靠多段混排、空行、HTML 表格、绝对定位或 CSS 伪元素承载版式和正文。遇到旧的混排框，先核对内容并预检 `wix_clone_native`，将拆分结果放入不同自动行，核对文案与链接后再处理原框。
- 用原生行列、堆栈间距和自动高度让新增文字把下方内容推开，分别检查桌面、平板、手机。避免固定高度截字和跨区块叠放。首屏标题、主图和进入页面时已可见的内容直接展示，检查页面刚出现的状态。下方进场按可见区域触发，避免同一组件叠加 CSS、Velo 和原生动画。
- 只有核实原生组件、组合布局及面板确实无法满足需求，才采用最小范围的替代方案。记录已尝试的原生方法、具体限制、影响和回退方式。受保护的工具用 `nativeLimitation` 填写真实原因。不要通过 `force`、`wix_eval`、旧脚本或恢复接口绕过。跨页任务不接受全局例外，单独处理有确切限制的项目。保留无关的既有代码。
- 验收时先保存安全基线，同一 MCP 会话执行 `wix_text_edit_check({pageId})`。对每种改动过的文字结构实际点击「编辑文字」，不输入内容，退出并等动效结束，再传同一 pageId 和 baselineId 复查，重复一次。变化时查明原因，特别检查标题层级、位置、行高、字号和相邻图片。需要验证长文时用可恢复的测试副本。检查各断点的编辑和预览、保存重开后的结果。基线仅在当前进程有效，重启后重新采集。只读检查不代表已经操作过编辑器。未验证项须明确报告。

## 浏览器选择：默认内置浏览器（2.4）

- **默认通道是 Agent 内置浏览器。** 用户在豆包内置浏览器里打开 Studio 编辑器时，直接用 `omni_device_use` + 主世界注入（`references/in-app-browser-runbook.md`）。不要为了"连 MCP"去启动专用 Edge——两个编辑器同改一个站会互相覆盖。
- MCP 的 `wix_*` 工具只在客户端授权了本机 `WIX_EMBEDDED_CDP_URL`（`http://127.0.0.1:<端口>`）时直连内置浏览器。代码已把 embedded 设为默认模式：有该端点就直接用，不需要再设 `WIX_BROWSER_MODE`。
- 先调用 `wix_browser_status`，看 `mode`、`connected`、`embeddedAvailable`，再决定通道。`mode:"edge"` 或 `"cdp"` 说明 MCP 指向外部浏览器，和内置浏览器无关，不能据此声称已连上。
- **Edge 只在显式启用时使用**：`WIX_BROWSER_MODE=edge`，或 `wix_start_here({"startEdge":true})`。默认不自动拉起 Edge，`WIX_AUTO_EDGE=1` 才允许普通连接自动启动。
- 禁止扫描端口、复制登录数据或猜调试地址。`Get-NetTCPConnection` 看到豆包进程占着端口也不代表那是 CDP 端点（实测 22101/49853 都不响应 `/json/version`）。
- 需要 Wix 原生写入而 MCP 连不上内置浏览器时，先说明当前实际通道，再用注入法完成，不能暗中切换浏览器。写操作结果不明先回读，禁止重放。Windows 同端点工具执行互斥，遇忙先等待再核对页面和组件；结束可用 `wix_browser_release` 解除绑定。

# Wix Studio 编辑器 / Wix IDE 操作（查看 + 编辑）

## 空闲和恢复

- 默认通道是内置浏览器；MCP 在最后一个工具结束 15 分钟后只释放自己的连接。启用专用 Edge 时同样保留 Edge、页面和登录环境。WIX_CDP_IDLE_MINUTES=0 禁用空闲释放，操作执行期间不计时。关闭客户端不会主动关闭 Edge。
- 浏览器不能被「用完就关」，三个真实原因与防护（详见 references/editor-ide-map.md「浏览器为什么不能用完就关」）：① `wix_publish` 后 Wix 关闭编辑器标签，若为唯一标签会连窗口退出——连接时会补空白守护标签，发布后也自动补回；② MCP 进程以 `stdin.end` 退出时不得调 `browser.close()`/`kill()`，否则连带杀掉已登录的 Edge；③ `cdp.idle.detached` 只丢弃连接引用，不动页面。`connectOverCDP` 的 `browser.close()` 本身**不会**杀 Edge（已实测）。
- 发现站点先用 wix_start_here {}。默认只连内置浏览器已授权的端点；本机 9222 未监听时不要直接启动 Edge，改用注入法。确实需要 Edge 才显式传 {"startEdge":true}，然后核对 bootstrapArgs。无目标标签时使用本任务已核实的完整 Studio 地址绑定，不猜旧项目。
- 已连通过的进程按需重连；只有显式启用 Edge 时，后续普通工具遇本机端口拒绝才会尝试恢复专用 Edge。WIX_AUTO_EDGE=0 禁用自动启动，1 允许首次普通连接启动。进程重启后重新绑定。无需定时发送空操作。
- 空闲、断线或重启后先用 wix_environment_probe 核对站点、页面、画布宽度。遇到预览模式先查 back-to-editor-button，返回编辑后再次确认页面。对结果不明的写入、复制、删除、保存或发布只做回读比对，禁止盲重放。

## 首次使用，按顺序操作

0. **先判定通道**：`wix_browser_status` 返回 `mode:"embedded"` 且 `connected:true` 才用 `wix_*` 工具。否则默认在内置浏览器里用注入法（`references/in-app-browser-runbook.md`），不要先启动 Edge；确实要用 Edge 再显式切换。
1. 同一 MCP 会话调用 `wix_start_here {}`，按项目核对标题和地址。多个候选无法判断时询问用户。将选中项 bootstrapArgs 直接传给 wix_bootstrap。已有完整 editorUrl 可直接传给 wix_bootstrap，siteId 自动取查询参数 metaSiteId。旧版需同时传两项。
2. wix_list_pages {} 核对标题与 pageId。先确认当前页面，再调用 wix_list_components {"pageId":"实际页面ID"}。不要照抄示例 ID。
3. 布局任务用 wix_measure {"componentIds":["实际组件ID"]} 同时测父容器、图片和按钮。先 wix_page_snapshot {"pageId":"实际页面ID"} 留存比对数据。仅修改目标区域。普通响应式宽度用 wix_update_responsive_layout，widthPercent 填 90 表示 90%。先改一个再量测。断点专属修改先查 wix_get_breakpoint_layout，明确 variantId。
4. 逐个调用 wix_set_breakpoint {"device":"mobile"}、tablet、desktop，每次核对 canvasWidth，重新量测、截图。检查左右边界、相邻卡片间距和按钮对齐。恢复原断点。wix_save {"confirm":true} 后重新打开核对，分别报告保存、复查和发布状态。
5. CLI 每次 call 会新建进程。参数既可以是文件路径，也可以是**内联 JSON**（以 `{`/`[` 开头即按内联解析），省去反复写临时文件：`node cli.mjs call wix_page_structure '{"pageId":"c1dmp"}'`。多步操作用 `node cli.mjs batch jobs.json` 在同一进程串行执行，文件为 [{"name":"wix_bootstrap","args":{"editorUrl":"完整地址"}},{"name":"wix_list_pages","args":{}}]，也支持内联传数组。参数不确定先 node cli.mjs schema 工具名。
6. **pageId 不再需要先手动切页**：`wix_page_structure` / `wix_page_snapshot` / `wix_sections_audit` 等带 pageId 的读取工具会在入口自动导航到目标页并等渲染稳定。写操作仍严格校验当前页，不会静默切页。注意 `wix_sections_audit` **本身不接受 pageId**（schema 为空），它只审计当前页；要看别的页先调 `wix_navigate_page`。

## 硬性约束（先读）

- 编辑能力来自本项目的 `mcp/server.js`（标准 MCP Stdio），它通过 CDP 调用编辑器内部的 `documentServices`。本目录的 `scripts/wixctl.mjs` 只做截图/读 DOM/读代码这类轻量操作。
- **默认按用户明确指令行事**：用户说「改」「调」「优化」即视为授权编辑；未点名的区块不要顺手改。
- **发布必须单独确认**：`wix_publish` 需要 `confirm=true`，且在用户明确说「发布上线」之后才调用。
- 改动顺序：量测、修改、截图复核、保存草稿和重新打开验证。收到明确发布授权后才调用 `wix_publish`。
- 不确定是用户自己改的还是异常时，先问，不要直接覆盖（例如区块被置 `hidden: true`）。
- 遇到选择器不生效、区块重叠、高度对不上，先读 `references/compat-cheatsheet.md`，那里是实测结论，不要凭直觉重试。

## MCP 工具矩阵（MCP：`wix-studio`）

先通过客户端列出实际工具。未注册时在 mcp 目录执行 npm run tools 或 node cli.mjs call wix_environment_probe。首次建站和排错先读 references/production.md。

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
| `wix_css_impact` | **已证实原生能力不足时才考虑**：试写入→量测每块字号/颜色变化→自动还原。提前发现误伤，约 7 秒 |
| `wix_rich_text_gap` | 仅兼容无法拆分的旧内容，优先原生行距、网格 rowGap 或堆栈间距 |
| `wix_set_text_style` / `wix_set_button_style` / `wix_set_section_background` | 组件级样式。**字体类属性已自动同步到富文本内联样式**（见下）；`wix_set_section_background` 在 `effective.colorMatches===false` 时返回 `warning` 与已定位的 `cssOverride` |
| `wix_update_responsive_layout` | 容器/子项的位置尺寸（唯一有效的布局写入方式）。支持 `hidden` 显隐组件 |

**样式写入的两个"写了却看不见"陷阱（务必先读）**

1. **字体**：`wix_set_text_style` 现已自动改写富文本 HTML 内联 `font-family` 等属性（`lib/inline-style.mjs`），返回 `inlineApplied` 为回读值。若自己写 HTML，改字体必须改内联样式，改组件级 style 会被覆盖。
2. **区块背景**：Studio 的真实背景渲染层是 `[data-testid="colorUnderlay"]`。站点 `global.css` 里针对它的 `!important` 规则会压过原生写入——数据写对了、`computedStyle` 也是新色，但画面上还是旧色。必须用 `wix_css_get` / `wix_css_set` 删改这些规则。验收看 `effective.colorMatches` 或对截图采样像素，不要只看 `style.properties.bg`。

| 工具 | 用途 |
|---|---|
| `wix_eval` | 兜底，直接在渲染帧里跑 `documentServices`。三种写法都支持：函数体（`return ...`）、纯函数值 `() => {...}`（自动补调用）、已调用的 IIFE `(() => {...})()`（**不再二次包裹**，历史版本会报 `is not a function`）。无返回值时返回 `warning` 而不是静默 null |

**会话**

| 工具 | 用途 |
|---|---|
| `wix_reopen_editor` | `wix_publish` 后编辑器标签会被关闭（返回里 `keeperTab:true` 表示已自动补了守护标签），继续操作前先调用 |
| `wix_save` / `wix_publish`（需 `confirm=true`） | 存草稿 / 发布 |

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
   回调服务器句柄必须登记到模块级（`setAuthServer`），否则调用被取消后 `closeAuthServer()` 关不掉它。

若 `wix_auth_login` 在 MCP 进程内报 `fetch failed`（网络策略），改用同目录的 `node oauth-login.mjs`：
它用已登录 Wix 的 Edge 自动点 Allow，把 token 写进同一个 `.state/wix-oauth.json`，MCP 无需重启即可生效。

`ExecuteWixAPI` 必填 `code`（async 函数 + `wix.request()`）、`reason`、`sourceDocUrls`（先用 `SearchWixRESTDocumentation` 取），漏了会 `-32602`。

分工：**官方管「站点与数据」，本 MCP 管「编辑器与像素」**。选路表与官方 skill 对照见 `references/official-plugin.md`。

**发布闸门**：`wix_publish` 默认先体检——隐藏区块、零高区块、文字重叠、与基线高度偏移，命中任一项拒绝发布并返回报告；确认无误再传 `force=true`。

改动区块顺序后，用 wix_sections_audit 核对顺序并检查遗留 CSS 选择器是否误命中。优先用原生设置消除依赖。

## 连接与就绪检查

1. **默认：内置浏览器。** 用户已在 Agent 内置浏览器打开 Studio 编辑器时，先 `wix_browser_status` 确认 `mode:"embedded"` 且 `connected:true`；能用 MCP 就直接用，不能用就按 `references/in-app-browser-runbook.md` 注入 `documentServices`。
2. **可选：专用 Edge。** 只有显式启用 Edge 时才检查 CDP：Edge 已登录 Wix，通常有三个标签页（Studio 编辑器、Wix IDE、线上站点），`node scripts/wixctl.mjs list` 应能看到它们。
3. 端口拒绝时先确认是否真的启用了 Edge；内置浏览器没有 CDP 是正常现象，不要扫端口或猜地址。CDP 超时先核实沙箱本机网络权限。

所有命令在本技能目录执行；输出默认写到项目的 `.tmp/`。

### 内置浏览器通道（默认）

用户在豆包内置浏览器里开着编辑器时，这是默认作业方式。`wix_eval` 报「CDP 端口未监听」、`tab.sendCdpCommand` 返回 `UNSUPPORTED_CAPABILITY` 都属正常，**不要启动专用 Edge**（两个编辑器同改一个站会互相覆盖）。改用 `omni_device_use` + 主世界脚本注入：

- `documentServices` 在预览帧里：`iframe[name="preview-frame"].contentWindow.documentServices`；
- 注入 `<script>` 到主世界执行，用 `postMessage` 回传（消息 id 必须外层生成后注入）；
- Velo 代码用内嵌面板的 `window.monaco` 模型改，自动保存后**整页重载**再验长度和特征串；
- 大视频先转 540p 再传，传完 `HEAD video.wixstatic.com/video/<id>/file` 确认 200。

完整可复制代码、CMS bulk 补丁、三层同步规则与收尾清单见 `references/in-app-browser-runbook.md`。

## 一、Studio 编辑器（视觉层）

```bash
node scripts/wixctl.mjs shot editor .tmp/studio.png   # 截图后必须用 Read 看图
node scripts/wixctl.mjs dom  editor .tmp/studio-dom.txt
```

- 读页面结构：截图 + `dom` 可见的 aria-label；Studio 画布在跨域 iframe 内，DOM 快照只含工具栏，不要指望能读到画布组件树。
- 切换页面查看：底部页面栏（左下角 `Home` 等），或左侧栏「页面」图标；切换页面属于查看，不修改内容。
- 设备/断点查看：顶部 `1500px` 旁的下拉，可切桌面/平板/手机；看完切回原设备。
- 组件属性：单击组件只选中、不改值，右侧面板可截图读取；读完按 `Escape` 取消选中。
- 去 IDE 用 `node scripts/wixctl.mjs open ide` 另开只读标签；**不要点**编辑器里的 `在 Wix IDE 中編碼`，它会让编辑器标签跳走并弹“是否离开网站”。2026-12-18 复现：点了之后当前标签直接变成 `ide.wix-code.com/<siteId>`，未 `ds.save` 的画布改动一起丢失，且 IDE 里取不到 `window.monaco`。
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

## 三、官方 Wix MCP（数据层）

以下为历史名称。在当前客户端使用 wix_official_tools 枚举，再由 wix_official_call 调用相应方法。

| 工具 | 用途 |
|---|---|
| `mcp_wix_ListWixSites` | 列出账号站点，确认 siteId |
| `mcp_wix_GetSiteContext` | 读取当前站点上下文 |
| `mcp_wix_ExecuteWixAPI` | 用 `wix.request` 调 REST；**GET/POST 都有**，查询类接口多为 POST |
| `mcp_wix_SearchWixRESTDocumentation` | 找接口文档 |
| `mcp_wix_ReadFullDocsArticle` | 读文档正文 |

已知限制（本机实测）：

- `site-pages/v1/pages/query` 返回 404，页面列表不在公开 REST API 内。
- `site-properties/v4/properties` 没有配色/主题字段，站点整体配色只能看编辑器。
- Studio 1 不支持 `StartStudioTwoSite` 的远程开发机方案。

**`ExecuteWixAPI` 的 `code` 必须是函数表达式** `async () => {...}`；写成脚本体（顶层 `const`/`await`/`return`）会被拒。
`sourceDocUrls` 是必填数组，漏了报 `-32602`。

**判断应用是否安装，不要靠编辑器里有没有相关页面推断**：首页存在 `Products (List)/(Item)`
动态页并不等于装了 Wix Stores（实测该站 Stores 未安装，页面数据来自自建 CMS 集合）。
唯一可靠方法是查 `GET /apps-installer-service/v1/app-instances` 的 `appDefId` 列表，
详见 `references/official-mcp.md`。

调用约束与配方见 `references/official-mcp.md`。

## 四、制作和保存

按用户授权范围创建、编辑并验证草稿。站点发布需要明确授权，独立于保存。测试脚本不得在客户站点试写。优先使用 MCP 原生工具，缺少能力时才使用同一个 CDP 会话的界面操作。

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
| `browsers_list` 为空 | Edge 未连接扩展；仅当显式启用 Edge 时检查，默认通道是内置浏览器，见 `references/safety.md` |
| 找不到标签页 | IDE 用 `open ide` 另开只读标签；Studio 编辑器标签请用户从后台重开，不自行登录 |
| 截图黑屏/布局错位 | 等 2–3 秒重截；Studio 画布加载慢属正常 |
| 剪贴板为空或只有换行 | 确认点中了编辑器代码区再 `Ctrl+A/C`；文件本身可能为空 |
| `read` 提示 `OPEN_UNVERIFIED` | 文件名要含扩展名且与 IDE 一致；先 `dom` 查看真实文件名再读 |
| `wix_eval` 报 CDP 端口未监听 | 默认在内置浏览器里编辑，不是专用 Edge。别启 Edge 抢站点，转 `references/in-app-browser-runbook.md` 的注入法 |
| `mode:"edge"` 但只想用内置浏览器 | MCP 没拿到 `WIX_EMBEDDED_CDP_URL`。先在内置浏览器打开编辑器；仍无端点就用注入法，不要扫端口 |
| `tab.sendCdpCommand` 返回 `UNSUPPORTED_CAPABILITY` | 该环境不给 CDP；用主世界 `postMessage` 通道 |
| 注入脚本一直 `DEADLINE_EXCEEDED` | 消息 id 在注入脚本内自己生成，外层监听匹配不上；id 必须外层生成再注入 |
| 视频 `PENDING` 后一直 403 | Wix 处理失败，原样重传无效；降规格（540p / crf 28）重传，`HEAD` 见 200 再用 |
| 图片测得高度只有几十 px | 图片还没 load，`naturalWidth` 为 0；等 1.5s 再量 |
| 画布改完上线变朴素版 | 只改了 CMS 没同步 Velo `initial`，运行时被 `render()` 覆盖；三层要一起改 |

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
| `npm test` | 离线回归、文档和工具注册自检，旧版联机测试改为 npm run test:live |
| `npm run test:eng` | 独立实例验日志/埋点/工具数 |
| `npm run test:log` | 只验埋点与落盘 |
| `npm run test:retry` | 用坏端点验重试与退避 |
| `npm run test:snapshot` | 验快照/还原往返（style + layout，8 项断言） |
| `npm run login` | 进程外完成官方 OAuth |

## 参考

- `references/studio-ui-map.md`：Studio 编辑器界面与只读巡检路线
- `references/wix-ide.md`：IDE 文件树、快捷键、取码流程
- `references/official-mcp.md`：官方 MCP 调用约束、**如何判断应用是否真的安装**
- `references/official-plugin.md`：官方 MCP 聚合、OAuth 授权、同意页结构与工具清单
- `references/dashboard-capabilities.md`：**后台 73 个入口哪些能管、哪些只能人工**（实测清单）
- `references/layout-and-style.md`：响应式布局模型、重叠诊断与样式写入
- `references/safety.md`：权限分级、红线动作、连接与故障处理
- `references/in-app-browser-runbook.md`：**内置浏览器（默认通道）作业手册**——documentServices 注入、Monaco 写 Velo、CMS bulk 补丁、大视频 403 处置、三层同步铁律


## 手机端布局回归检查

- 先确认当前通道：默认内置浏览器，`wix_set_breakpoint` / `wix_set_canvas` 需要 MCP 已连上；连不上就在内置浏览器里用 `ds.breakpoints` + `ds.responsiveLayout` 的注入脚本完成（见 `references/in-app-browser-runbook.md`）。只有显式启用 Edge 时才检查 CDP 端口，连接拒绝时先运行包内的 `mcp/start-edge.ps1`。
- 从 `wix_get_breakpoint_layout` 确认页面断点 ID。只修手机端时把该 ID 显式传给 `wix_update_breakpoint_layout`，避免同时更改平板。
- 用 `rowMinPx` 更新个别过高的网格行。数组长度必须与现有行数一致，`null` 保留该行。用 `rowsAuto` 时仍保留原行数。
- 检查 `results[].applied` 和画布实测高度。保存后重新打开编辑器复核断点与区块高度，公开页面另行验证。

### 批量调整按钮宽度

先用 `wix_set_canvas` 切到目标尺寸并确认 `converged`，再调用：

```json
{"breakpoint":"mobile","buttons":[{"componentId":"<button-id>","widthPx":176}],"saveDraft":false}
```

`wix_resize_buttons` 先备份并检查当前断点和所有目标，随后回读每个按钮的实际宽度、文字留白和链接。若 `verified=false`，检查各项结果，必要时依据 `backupFile` 恢复。需要保存时设置 `saveDraft:true`，仅在整批验证通过后请求保存。`saveRequested` 表示请求已执行，保存持久性仍需重开编辑器核验。

同时打开多个站点时先用 `wix_sites` 查看标签，再用 `wix_open_editor` 指定目标站点，或在 MCP 配置中设置 `WIX_EDITOR_URL`。站点选择按编辑器主机与 metaSiteId 匹配。


## 首页布局验收与常用配方（v1.4.0）

在 `mcp` 目录执行命令，配置文件应含目标站点的完整 `editorUrl`（含 `metaSiteId`）、`pageId`、本次修改的 `sectionIds`。默认检查 390、750、768、1440 px，可通过 `widths` 覆盖。若仅量测，可设置 `screenshots: false`。

```sh
npm run audit -- capture audit.json
npm run audit -- compare audit.json "/path/to/baseline.json"
npm run audit -- save-verify audit.json
npm run audit -- verify-reload audit.json
```

- `capture` 记录实际画布宽度、区块高度、主标题位置和对齐、背景取景参数、可见文字交叠，以及按钮宽度、留白和链接。每个指定区块有独立截图。
- `compare` 要求站点、页面、区块和宽度与基线完全一致，输出每个区块的前后数据、差异字段和截图路径。
- `save-verify` 会保存当前草稿并实际重新加载编辑器。它比较区块断点布局、CSS 内容指纹和画布测量；失败时保留前后报告。已手动保存时可用 `verify-reload`，它跳过保存调用直接重开。截图供人工检查裁图等视觉细节，差异报告不做像素判定。
- 每次报告保存在 `mcp/.state/audits/`，截图保存在 `mcp/.state/shots/`。涉及发布时另外等待用户明确授权。

在手机画布调用 `wix_mobile_section_recipe`。先用 `dryRun: true` 查看命中区块、CSS 和留白计划，再按用户授权应用。配方作用域是指定区块的手机断点。

| 需求 | 参数示例 |
|---|---|
| 标题、说明和按钮居中 | `{"sectionId":"comp-example","recipe":"center","dryRun":true}` |
| 增加区块留白 | `{"sectionId":"comp-example","recipe":"spacing","paddingTop":36,"paddingBottom":44,"dryRun":true}` |
| 上图下文并裁剪图片 | `{"sectionId":"comp-example","contentId":"comp-copy","recipe":"image-above","zoomPercent":138,"focusPercent":76,"dryRun":true}`。需要单行区块、原生 Wix 背景图和带手机布局的文字容器。 |
| 增加按钮文字两侧空间 | 使用 `wix_resize_buttons`，指定断点和各按钮宽度。 |

应用后查看完整区块截图，重点检查照片主体、文字下方按钮、卡片内对齐，再用 `compare` 或 `save-verify` 确认。

`audit.json` 示例：

```json
{
  "editorUrl": "https://example.editor.wix.com/studio/EDITOR_PAGE_ID?metaSiteId=SITE_ID",
  "pageId": "c1dmp",
  "sectionIds": ["comp-example"],
  "widths": [390, 750, 768, 1440],
  "screenshots": true
}
```

## 多断点网格、CMS 与媒体验收

- 读取页面直接子项及各断点的 gridArea。页面的公共页眉和页脚引用也占行。若手机端区块重叠，先用 wix_order_grid_rows({pageId,ids,dryRun:true}) 检查。ids 按展示顺序给出全部单列单行网格项，含公共区块引用，跳过无网格的浮层。确认后 dryRun:false，检查 verified 和 backupId。1.5 版本返回 backupId，使用 wix_restore_patch 恢复。旧版文件仅手工比对。多列、跨行页面请单独配置。
- Wix 官方 CMS 返回 WDE0110 时先检查编辑器的 content-manager 面板。用户已要求 CMS 时可按页面提示开通免费 CMS。通过官方接口查询集合及记录，先比对已有 ID，再仅新增缺项。编辑器页面生成后仍需验证 CMS 在预览中的实际读取。
- wix_official_call 调用 CallWixSiteAPI 时，解析成功的 JSON 在 data 中，文本预览用 text，truncated 标识预览超过 12000 字符。超过 512000 字符请分页。WIX_OFFICIAL_TIMEOUT_MS 控制内部单次请求，默认 45 秒，外部调用超时需留出连接、重试时间。写操作超时先按 ID 查询，禁止直接重放。
- 富文本内链使用独立 linkList、PageLink 和对应 dataquery。验证链接目标和预览点击。Wix 会移除部分内联布局样式，例如 grid-template-columns、gap、justify-content。多栏卡片优先使用原生网格及独立子组件，手机端单独设置 gridArea 和 px 留白，复核实际宽度和页面底部。
CMS 已有内容的修改优先走 wix_cms_patch_items 的预检、条件写入与回读。回退使用 wix_cms_restore_patch。内容完整性用 wix_cms_binding_audit。参数和范围见 references/production.md。

## 1.5.2 官方通道

调用 wix_auth_status({probe:true}) 强制联网，不以缓存充当实时结果。WIX_GATEWAY_BUDGET_MS 默认 150000，覆盖同一工具的全部官方网络步骤。客户端时限应留出排队时间。详见 references/production.md。
## 1.6.0 内容生产
使用 wix_extract_html、wix_native_insert、wix_native_template、wix_detail_template、wix_binding_apply、wix_seo_patch、wix_media_batch 前阅读 references/production.md 的 1.6.0 节。区分生成方案、编辑器回读、保存和预览。

## 原生搭站

从添加面板插入原生组件，或预检后复制合适的原生模板，核对插入结果与各断点布局。旧版 site-content.mjs、wixsite.mjs 和 wixarticles.mjs 示例含复合富文本或表格布局，不作为新页面搭建路径。

三条必须记住的结论：

1. **背景色要写两处**：`components.style` 的 `bg`/`alpha-bg` + `components.design.background.color`，
   漏掉后者永远是白底（`getComputedStyle` 却显示已生效，容易误判）。
2. **富文本会剥离 `gap`/`justify-content`/`flex-wrap`/`grid-template-columns`**，
   多列布局使用原生容器网格与独立子组件。
3. **移动端断点**用 `ds.breakpoints.get(页面ref)` → `ds.variants.getPointerWithVariants`
   → `ds.responsiveLayout.unpin(ptr)` → `ds.responsiveLayout.update(ptr, data)`；
   变体 ID 每页一套，批量处理时不能复用首页的。

## 1.7.0 HTML 项目提速
先用 wix_project_review 一次获取页面、宽度和 CMS 比对摘要，仅按需读取报告中异常的页面。参数与限制见 references/production.md 的 1.7.0 节。
## 1.8.0 跨页操作
多页先用 wix_workflow_plan，核对后用 wix_workflow_run 分批执行。只读检查仅传页面 ID。续做沿用同一 jobId，复制未确认时停止重放。见 references/production.md 第 1.8.0 节。
## 1.9.0 原生开发流程
HTML 到原生组件先读 references/production.md 第 1.9.0 节，按 wix_build_blueprint、wix_component_map、工作流预检、复制填充、布局、面板连接和截图比对顺序处理。模板与面板验证不能替代真实预览验收。
## 2.0.0 会话、素材和区块

先用 wix_bootstrap 传 editorUrl 和 siteId 绑定本次进程。地址必须匹配。默认连内置浏览器授权端点，没有端点时用注入法。只有显式启用 Edge 时才传 startEdge:true 或设 WIX_AUTO_EDGE=1。切换进程后重新指定站点，禁止根据旧配置猜测客户目标。
布局任务优先用 wix_section_configure 传 siteId、pageId、rootId，读取 stateBefore。layouts 每项含 variant 和可选 margin、padding、columns、columnGap、rowGap。四边支持 px 数值或 {type:"spx",value:90}。align 项为 id、variant、value。回传 token 和 dryRun:false 写入，按 backupId 使用 wix_native_restore。只改显式布局。保留客户正式图片、视频、联系方式、CMS 绑定；参考截图中的示例素材不能替换正式素材，除非用户明确要求。复杂富文本图片另行处理。
页面代码路径统一为 public/pages/{pageId}.js，先备份再核对原始值并回读。写入状态不明先检查，禁止直接重放。node cli.mjs batch jobs.json 使用单一连接按顺序执行 [{name,args}]，任一失败停止，不提供跨步骤事务。仅使用审核过的任务文件。
保存前用 wix_draft_check 传 siteId、pageId、ids 记录指纹，重开编辑器后用 checkpointId 复查。sameDocument 为 true 仅表示当前文档检查；matched 为 false 须先核实差异。WIX_REQUIRE_TARGET=1 启动时忽略旧站点配置，先用 wix_bootstrap 指定目标。
2.0.1 用 wix_save_verify 传 siteId、pageId、checkpointId。默认 status 只读，saveReload 保存后重载，reloadOnly 仅重载，两者需 confirm:true。核实无其他未保存操作，连续四次确认安静后才允许重载。只对指定组件负责，未包含的公共页脚和代码另验。

## 2.4.0 默认内置浏览器

- 客户端给了 `WIX_EMBEDDED_CDP_URL` 时，`embedded` 就是默认模式，不必再设 `WIX_BROWSER_MODE`；显式 `WIX_BROWSER_MODE=edge|cdp` 仍然优先。
- 默认不自动拉起 Edge，只有 `startEdge:true` 或 `WIX_AUTO_EDGE=1` 才启动。`wix_browser_status` 新增 `source`、`embeddedAvailable`、`channel`，先看状态再决定通道。
- 连不上内置浏览器时，报错会直接指向 `references/in-app-browser-runbook.md` 的注入法，不再默认建议启动 Edge。
- 内置浏览器通道（`omni_device_use` + 主世界注入）是默认作业方式；Edge/CDP 为显式选项，适合需要大批量 CDP 工具或用户明确要求的场景。
