# WIX Studio MCP

## 2.10 WorkBuddy 内置浏览器（browser-use）

WorkBuddy 的内置浏览器通过 `browser-use` 插件的 `mcp__browser__*` 工具暴露：标签生命周期（`browsers_list` → `browser_info` → `user_open_tabs` → `tabs_claim` → `tabs_finalize`）、可见 DOM 快照（`dom_cua_get_visible_dom`，快照级 `node_id`）、DOM 操作（点击/双击/输入/按键/滚动/原生表单赋值）、坐标 CUA、截图和 `cua_execute` 批量（1–100 步）。它没有任意 JS 求值，也没有 CDP 端点，所以 MCP 以「宿主路由 + 离线分析」方式接入：

- 在 MCP 配置里设 `WIX_AGENT=workbuddy`（`WIX_BROWSER_MODE` 可省略），`wix_browser_status` 返回 `channel:"workbuddy-iab"`、`hostBrowser.transport:"mcp__browser__*"`；本进程不连 CDP、不起桥、不启动 Edge。
- `wix_workbuddy_iab`：只读匹配浏览器/标签，判断是否需要 `claim`、是否登录页、是否多标签歧义、是否站点不符，并把 27 个 browser 错误码（`stale_ref`、`claim_required`、`origin_not_approved`、`deadline_exceeded` 等）归类成恢复动作；支持 `audit` 复用几何分析。
- `wix_iab_snapshot`：解析 `dom_cua_get_visible_dom` 快照，按 role/tag/文本筛选可操作 `node_id`，标出原生表单控件与 `save`/`publish`/`delete`/`payment` 等风险控件，检测 200 元素 / 20000 字符上限。
- `wix_iab_actions`：校验并生成 `cua_execute` 批次（>100 步自动分块），按截图压缩比例把图上坐标换算回 CSS 像素，校验按键、拖拽路径、`clip`、视口与文本长度。

依赖 `dsEval` 的工具在 WorkBuddy IAB 模式不可用；`wix_native_batch`、`wix_validate_rich_text`、`wix_responsive_review({changes})`、`wix_cms_*`、`wix_media_batch`、`wix_official_*` 仍可用。完整流程、错误码表和边界见 [WorkBuddy 内置浏览器手册](skill/references/workbuddy-iab.md)。

## 2.9 原生编辑与预览检查

用户指定专用 Edge 时设 `WIX_BROWSER_MODE=edge`，用 `wix_start_here` 的 legacy 通道确认同一站点，再用 `wix_bootstrap` 绑定。WorkBuddy 内置浏览器和豆包内置桥继续各用自己的通道。详见 [通道与检查流程](skill/SKILL.md)。

在已绑定的 Edge 中，`wix_native_select` 等目标位置稳定后选中组件，`wix_gallery_reflow` 预检手机三图网格，在确认后使用 Wix 原生面板调整。用 `wix_edit_roundtrip` 两次进入并退出原生文字编辑器。切入 Wix 预览再用 `wix_preview_review` 批量检查区段、文字背景和图片，可按区段保存截图。详见 [原生批次和预览](skill/references/native-batch.md)。

默认使用可视化原生组件、布局和动画。用 wix_validate_rich_text 检查单个文字内容，wix_page_audit 查找现有风险。wix_text_edit_check 先采集 pageId，再在同一个进程传入 pageId 和 baselineId 检查实际编辑退出前后的变化。不要用两个独立 CLI 进程比对。结构检查不执行双击，不能代替人工或界面操作验证。新增 CSS、识别到的脚本动效或特殊混排须填写 nativeLimitation 说明原生能力的具体限制。它独立于 force，恢复和通用调试接口不属于结构拦截范围。

**Drive the Wix Studio editor from an AI agent.** The server exposes 151 MCP tools for pages, native components, responsive layout, browser controls and verification.

[![WIX Studio MCP — hero](docs/preview.png)](https://dae2321.github.io/WIX-Studio-MCP/)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/node-%3E%3D18-brightgreen.svg)](https://nodejs.org)
[![MCP](https://img.shields.io/badge/MCP-compatible-blue.svg)](https://modelcontextprotocol.io)
[![Tools](https://img.shields.io/badge/tools-151-informational.svg)]()
[![Version](https://img.shields.io/badge/version-2.10.1-blue.svg)]()

```bash
git clone https://github.com/dae2321/WIX-Studio-MCP.git && cd WIX-Studio-MCP/mcp && npm install
```

**If this saves you time, a star helps other developers find it.** ⭐

> ### The gap this fills
>
> Wix's **official MCP** handles CMS collections, stores and media — but it cannot touch page structure, layout or CSS.
> The **Studio editor** can change all of that, yet exposes no public API.
>
> This project attaches over CDP to the editor's render frame and calls `window.documentServices` directly —
> the same internal API the Studio UI uses when you drag a section. **Structured reads. Structured writes. No screen scraping.**

| | |
|---|---|
| **151 tools** | Use `node mcp/cli.mjs list` to check the running package |
| **Layout writes** | `responsiveLayout` — the only path that actually moves things |
| **Breakpoints** | Desktop / tablet / mobile, with pin-state handling |
| **Safety** | Every write snapshots to disk first; publishing gated by 6-check preflight |
| **No undo, handled** | Layout writes skip the undo stack by design — snapshots cover it |

---

通过 CDP 驱动 **Wix Studio 编辑器内部 `documentServices` API** 的 MCP 服务器，并把 **官方 Wix MCP** 聚合进同一进程。

> Wix 官方 MCP 能读写数据（CMS / 商店 / 媒体），但**改不了页面结构和样式**；Studio 编辑器能改，却没有公开 API。
> 本项目走编辑器渲染帧里的 `window.documentServices`——Studio 编辑器自己用的那套内部 API。

---

## 两条通道，一个进程

| 通道 | 工具数 | 能力 |
|---|---|---|
| **编辑器通道** | 128 | 页面、区块、组件、响应式布局、断点布局与样式、`global.css`、Velo 代码、发布 |
| **官方通道** | 5 个通用入口（枚举 + 调用 + 授权三项） | CMS、商品、媒体、站点信息、Wix REST |
| 本地分析 | 8 | 项目检查、HTML 提取、截图比对、会话绑定、富文本校验 |
| 原生核验与宿主通道 | 10 | WorkBuddy 宿主路由、可见 DOM 解析、CUA 批次、原生批次、移动端网格、编辑核验和可见预览 |
| **合计** | **151** | |

### 能力一览

| 领域 | 能做什么 |
|---|---|
| 页面 | 建页、复制页、删页、改标题/slug/SEO、导航切换 |
| 区块 | 插入、复制、重排、隐藏、重编号（防重叠） |
| 组件 | 增删、改文字、换图、挂链接、移动容器 |
| 布局 | 响应式布局读写（`responsiveLayout`，唯一有效的布局写入方式） |
| 断点布局 | 按桌面/平板/手机分别读写（`scopedLayouts`，修复手机端固定行高空白） |
| 断点样式 | 按断点改字号/对齐（`scopedStyles`，手机端独立生效不影响桌面） |
| 样式 | 组件样式、按钮 `$st-css`、主题色、页面/区块背景 |
| CSS | `global.css` 读写、选择器规划、影响面预演、托管样式块 |
| 代码 | Velo 文件树、读写、搜索、局部替换、备份还原、Lint |
| 发布 | 发布前六项体检 → 发布 |

---

## 快速开始

### 1. 前置条件

- **WorkBuddy 内置浏览器（browser-use）**：在 WorkBuddy「设置 > Agent > 浏览器控制」开启 Browser Use，内置浏览器打开并登录 Wix Studio 编辑器；MCP 配置里设 `WIX_AGENT=workbuddy`、`WIX_BROWSER_MODE=iab`
- **豆包内置浏览器（默认注入桥）**：在豆包内置浏览器里打开并登录 Wix Studio 编辑器
- **Edge（可选）**：只有显式启用 Edge 通道时，才用远程调试模式启动并登录 Wix
- **Node.js** >= 18

### 2. 安装

```powershell
git clone https://github.com/dae2321/WIX-Studio-MCP.git
cd WIX-Studio-MCP/mcp
npm install
```

### 3. 启动浏览器（仅 Edge 通道）

默认通道是 Agent 内置浏览器，不需要额外启动浏览器：在豆包内置浏览器打开 Studio 编辑器即可。

只有显式启用 Edge 通道时才执行：

```powershell
.\start-edge.ps1
```

脚本会以 `--remote-debugging-port=9222` 启动独立 profile 的 Edge。
如需自动打开指定站点，先设置环境变量：

```powershell
$env:WIX_EDITOR_URL = "https://<站点名>.editor.wix.com/studio/<pageId>?metaSiteId=<siteId>"
.\start-edge.ps1
```

不设置也行——启动后手动登录并打开 Studio 编辑器，MCP 端用 `wix_sites` 自动发现标签页。

### 4. 接入 MCP 客户端

在 Trae / Claude Desktop 的 MCP 配置中加：

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "node",
      "args": ["D:/path/to/WIX-Studio-MCP/mcp/server.js"]
    }
  }
}
```

在 **WorkBuddy** 中使用内置浏览器时，加上宿主环境变量（改完重启 MCP 进程）：

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "node",
      "args": ["D:/path/to/WIX-Studio-MCP/mcp/server.js"],
      "env": { "WIX_AGENT": "workbuddy" }
    }
  }
}
```

通道由 `WIX_AGENT` 决定：`workbuddy` → 宿主内置浏览器（`mcp__browser__*`）；`doubao` → 豆包内置浏览器桥；未设置或其它值 → 专用 Edge（CDP 9222）。`WIX_BROWSER_MODE` 只用于在 Edge 体系内选 `edge`/`cdp`/`embedded`，不能把会话切到别人的内置浏览器。

### 5. 验证连接

```
wix_browser_status
```

- **WorkBuddy 内置浏览器**：应返回 `agent:"workbuddy"`、`mode:"iab"`、`channel:"workbuddy-iab"`、`hostBrowser.transport:"mcp__browser__*"`。`connected:false` 只表示本进程不连独立浏览器；按 `skill/references/workbuddy-iab.md` 用 `mcp__browser__*` 操作。
- **豆包内置浏览器桥**：应返回 `agent:"doubao"`、`mode:"inapp"`、`channel:"builtin-bridge"`、`inappBridge.hasClient:true`。
- **其它（默认 Edge）**：应返回 `mode:"edge"`、`channel:"cdp"`、`connected:true`；未连时 `wix_start_here({startEdge:true})` 启动专用 Edge。
- **embedded 端点**：`mode:"embedded"`、`connected:true`、`embeddedAvailable:true`（仅 Edge 体系内，`WIX_EMBEDDED_CDP_URL` 存在时）。

---

## 配置

### 浏览器通道

通道由 `WIX_AGENT` 决定；Edge 是未声明宿主或其它 agent 的默认通道。

| 顺序 | 条件 | 模式 | 说明 |
|---|---|---|---|
| 1 | `WIX_AGENT=workbuddy`（含 `workbuddy-ai`） | `iab` | WorkBuddy 内置浏览器：只走宿主 `mcp__browser__*`，不连 CDP/桥，不启动 Edge |
| 2 | `WIX_AGENT=doubao`（含 `doubao-work`） | `inapp` | 豆包内置浏览器桥：只连 `127.0.0.1:9399` 桥，不启动 Edge |
| 3 | 显式 `WIX_BROWSER_MODE=edge\|cdp\|embedded` | 按指定 | Edge 体系内强制通道（对 1/2 无效） |
| 4 | 客户端提供 `WIX_EMBEDDED_CDP_URL` | `embedded` | 默认直连内置浏览器授权端点 |
| 5 | 没有上述端点，CDP 地址为本机 9222 | `edge` | 专用 Edge，需 `startEdge:true` 或 `WIX_AUTO_EDGE=1` 才启动 |
| 6 | 其他 | `cdp` | 使用 `WIX_CDP_URL` 指向的任意调试端点 |

WorkBuddy 会话不会连豆包桥，豆包会话不会连 WorkBuddy 宿主通道，其它会话不会自动连任何内置浏览器桥。WorkBuddy 内置浏览器按 `skill/references/workbuddy-iab.md` 作业；豆包内置浏览器按 `skill/references/in-app-browser-runbook.md` 作业。

### 编辑器地址

不写死在源码里，按优先级读取：

| 优先级 | 来源 |
|---|---|
| 1 | 环境变量 `WIX_EDITOR_URL` |
| 2 | `.state/config.json` 的 `editorUrl`（用 `wix_set_config` 写入） |
| 3 | 已打开的编辑器标签页（`wix_sites` 自动发现） |

**不绑定站点**：除 CDP 通道的默认编辑器地址外，任何工具都不把进程绑定到某个站点——每个调用自带 `siteId`（`wix_cms_*`、`wix_media_batch`、`wix_official_call` 等），可同时维护多个站点（模板复制出的站点各自独立）。

### CDP 地址

`embedded` 模式用 `WIX_EMBEDDED_CDP_URL`；其他模式按 `WIX_CDP_URL` → `cfg.cdpUrl` → `http://127.0.0.1:9222`。

### 官方 MCP 授权

官方端点是 `https://mcp.wix.com/mcp`，支持动态客户端注册，本 MCP 自己完成 OAuth：

```powershell
npm run login
```

**关键点**：scope 必须是 `offline_access wix:account`。只写 `offline_access` 会被直接拒绝（`Authorization rejected`）。

授权后可用：`wix_auth_status`、`wix_auth_login`、`wix_auth_logout`、`wix_official_tools`、`wix_official_call`。

> 若进程内授权报 `fetch failed`，改用 `node oauth-login.mjs`：它复用已登录的 Edge 自动点 Allow，
> token 写进同一个 `.state/wix-oauth.json`，无需重启 MCP。

---

## 安全机制

### 所有写入都没有 Ctrl+Z

**实测结论**：`ds.responsiveLayout.update` 和 `ds.components.style.update` 写完后，
`ds.history.canUndo()` 仍为 `false`。快照 id 会递增，但那个快照**不可撤销**。

编辑器里手动拖拽能 Ctrl+Z，但**通过 MCP 改布局、改样式不能**。

因此下列工具写入前都会自动快照到 `.state/layout-backups/`，返回值带 `backupFile`：

| kind | 覆盖工具 |
|---|---|
| `layout` | `wix_update_responsive_layout`、`wix_set_section_visible`、`wix_insert_section_after`、`wix_reorder_sections`、`wix_reindex_rows`、`wix_move_component`、`wix_delete_component` |
| `style` | `wix_set_component_style`、`wix_set_text_style`、`wix_set_button_style` |
| `style+design` | `wix_set_section_background` |
| `theme` | `wix_set_theme_color` |
| `pageBg` | `wix_set_page_background` |

回滚：

```
wix_layout_restore({})                        # 列出全部快照
wix_layout_restore({ backup, dryRun: true })  # 只比对不写入
wix_layout_restore({ backup })                # 真还原
wix_layout_restore({ backup, componentId })   # 只还原一个
```

> 快照只含布局与样式，**不含内容与组件树**。删掉的组件无法靠快照复原，
> 删块前请优先用 `wix_set_section_visible` 隐藏。

### 代码文件防误覆盖

`wix_css_set` / `wix_write_code` / `wix_code_apply` 覆盖前自动备份到 `.state/code-backups`；
新内容比原文短 50% 以上会**拒绝写入**（`force=true` 可绕过）。
`wix_code_restore` 还原前比对现状，备份小于现状 50% 时拒绝，防止还原到坏备份。

### 发布前体检

`wix_publish` 默认先跑六项检查，发现问题即拦截（`force=true` 可绕过）：

| 检查项 | 说明 |
|---|---|
| `hidden_section` | 有区块被隐藏 |
| `zero_height` | 区块高度为 0 |
| `text_overlap` | 文字真实重叠 |
| `typography_drift` | 字号/颜色与基线漂移（字号容差 0.6px，颜色必须一致） |
| `canvas_mismatch` | 画布宽度与基准 1485 不一致 |
| `height_drift` | 区块高度与基线不一致 |

---

## 工具速查

### 体检与对账

| 工具 | 用途 |
|---|---|
| `wix_sections_audit` | 所有区块的序号、高度、`hidden`、内容包围盒、留白、文字重叠 |
| `wix_diagnose_layout` | 组件级重叠与负边距检查 |
| `wix_measure` | 批量量测 box、相对父容器偏移、关键计算样式 |
| `wix_set_canvas` | 画布归一到 1485，保证读数可复现 |

### 结构改动

| 工具 | 用途 |
|---|---|
| `wix_insert_section_after` | 复制区块 + 插位 + 自动重编号 |
| `wix_reorder_sections` | 按 id 顺序重排 + 重编号 |
| `wix_reindex_rows` | 只重编号，修「两个区块叠在一行」 |
| `wix_set_section_visible` | 显示/隐藏（隐藏优于删除） |

### 样式

| 工具 | 用途 |
|---|---|
| `wix_css_get` / `wix_css_set` | 读写 `global.css`，返回长度与 `nth-of-type` 行号索引 |
| `wix_css_plan` | 为每块生成抗位移选择器并验证唯一性 |
| `wix_css_impact` | **写样式前先跑**：试写入 → 量测影响 → 自动还原 |
| `wix_css_diff` | 写前预览变化块 |
| `wix_rich_text_gap` | 仅兼容无法拆分的旧内容，优先原生行距、网格 rowGap 或堆栈间距 |

### 代码

| 工具 | 用途 |
|---|---|
| `wix_read_code` / `wix_write_code` | 读/写文件 |
| `wix_code_search` | 跨文件正则搜索，替代 IDE 的 Ctrl+Shift+F |
| `wix_code_apply` | 局部替换 + diff + 自动备份（改 Velo 首选） |
| `wix_code_backup` / `wix_code_restore` | 代码快照与还原 |
| `wix_layout_restore` | 布局/样式快照还原 |
| `wix_code_lint` | 括号配平、未使用 import、重复选择器、空规则 |

完整矩阵见 [`skill/SKILL.md`](skill/SKILL.md)；151 个工具的完整目录（按领域分组、含通道标记）见 [`skill/references/tool-catalog.md`](skill/references/tool-catalog.md)。

---

## 实测限制

以下都是**验证过**的结论，不是猜测。完整版见 [`skill/references/compat-cheatsheet.md`](skill/references/compat-cheatsheet.md)。

### `global.css` 编译规则

| 现象 | 原因 | 对策 |
|---|---|---|
| 用 `#comp-xxx` 写选择器不生效 | 编译期给组件 id 加 `wixui-` 前缀 | 改用结构选择器 |
| `margin/padding/display/width/height` 被剥离 | 编译器白名单不含布局属性 | 布局走 `responsiveLayout.update` |
| `p + p { margin-top }` 变成空规则 | 相邻兄弟选择器被丢弃 | 使用原生网格行距或堆栈间距 |
| 只有 `font-size` 生效，`color` 不生效 | 被 `.rich-text__text` 的 `!important` 压过 | 提高特异性到 `span` |

**唯一可靠的选择器是结构选择器**：

```css
/* 稳定：抗插删区块 */
main > section:has(h1):has(h2):not(:has(h3))

/* 脆：位置一变就错 */
main > section:nth-of-type(3)
```

注意区分：`:has(p:nth-of-type(3))` 数的是**区块内部段落**，属于结构特征，不会因插删区块失效；
只有 `section:nth-of-type(n)` 这种「区块自身位置」才脆。

### 注入 `<style>` 无效

往 `head`/`body` 注入 `<style>` 即使加 `!important` 也完全不生效，直接改 `#CUSTOM_CSS.textContent` 也无效。
Wix 走异步编译管线（实测注入后 head 有 8 个、body 有 115 个 style 标签）。
**必须真写入文件** + `fsys.flush()` + `ds.customCSS.refresh()` + 等待。

### 坐标必须用文档绝对坐标

`getBoundingClientRect()` 返回视口坐标，随滚动变化。同一区块滚一下 `y` 就从 3060 变成 -2770。

```js
const sx = window.scrollX || document.documentElement.scrollLeft || 0;
const sy = window.scrollY || document.documentElement.scrollTop || 0;
box = { x: b.x + sx, y: b.y + sy, w: b.width, h: b.height };
```

只取 `width/height`、或两元素做相交判断时不受影响。

### 区块顺序 = gridArea 行号

页面子项按 `itemLayout.gridArea.rowStart` 排布。`duplicate` 出来的区块继承源区块行号，会叠在同一行。
必须用 `wix_insert_section_after` / `wix_reorder_sections` / `wix_reindex_rows` 重编号。

### 画布宽度影响所有读数

区块尺寸走 `spx`（随画布缩放）：

| 浏览器内宽 | 画布 | 影响 |
|---|---|---|
| 1578 | 1485 | 基准值 |
| 1280 | 1265 | 区块普遍变高（文字折行更多） |

同一区块在 1265 画布下可能 640px，1485 下是 235px。**对账前先 `wix_set_canvas({ canvasWidth: 1485 })`。**
断点切换必须点顶栏按钮，`deviceType.set` 不会改变画布宽度。

### 发布后编辑器会被关闭

`ds.publish()` 之后编辑器标签通常被关闭。继续操作前先 `wix_reopen_editor`。

### SDK 连接不可原地重试

`StreamableHTTPClientTransport` 一旦 `connect()` 就不能重发，否则抛 `already started` 或 `ECONNRESET`。
所以 `officialCall` / `officialListTools` 每轮重试都**重建 client + transport**。
改这块代码时不要退回「复用 client 重试」。

---

## 已知边界

- **Studio 1 不能套用 Studio Two 流程**（官方原文：`Not for existing sites built in the Wix Editor or Studio 1`）
- **业务 API 按已装应用授权**：未装 Wix Stores 时 `stores-reader/v1/products` 返回 401
- **页面列表没有 REST 端点**：`GET /site-pages/v1/pages` → 404，改用 `site-list/v2/sites/query` 或编辑器通道
- **CMS 条目必须用 POST**：`POST /wix-data/v2/items/query`，`GET` 会 404
- **广告投放 / 分析报表 / 人事薪资**无公开 API
- 快照只保存布局与样式，**不保存内容与组件树**

---

## 自测

```powershell
cd mcp
npm test                # 离线测试、文档检查、工具枚举
# 以下仅在隔离测试站执行。test:live 需 WIX_TEST_SITE_ID 与 WIX_EDITOR_URL 匹配。
npm run test:snapshot   # 快照/还原往返，18 项断言
npm run test:eng        # 日志/埋点/工具数
npm run test:log        # 只验埋点与落盘
npm run test:retry      # 用坏端点验重试与退避
```

`test:snapshot` 覆盖：

- layout 改坏 522 → 200 → 还原回 522，JSON diff = 0
- style 改坏 `alpha-bg` → 逐字节还原
- 旧快照 `{layout}` 单键格式兼容
- `metaData.sig` 每次写入重算，比对时必须忽略
- 快照经磁盘往返后**对象键顺序会变**，比对时必须先排序

---

## 目录结构

```
WIX-Studio-MCP/
├─ README.md
├─ LICENSE
├─ CONTRIBUTING.md
├─ .gitignore
├─ mcp/
│  ├─ server.js            # 编辑器通道工具定义
│  ├─ lib/
│  │  ├─ paths.mjs         # 路径常量、ensureState、readJson/writeJson
│  │  ├─ log.mjs           # 结构化日志（stderr + JSONL）
│  │  ├─ retry.mjs         # 指数退避 + 可重试错误判定
│  │  ├─ respond.mjs       # ok/fail 封装、wrapTools 统一埋点
│  │  ├─ wix-helpers.mjs   # lineDiff、frameOffset、CSS_READ_BODY
│  │  ├─ browser-profile.mjs # 通道判定：embedded / Edge / CDP / 宿主 iab
│  │  ├─ iab-audit.mjs      # 匿名几何审计（宿主路由与桥共用）
│  │  ├─ workbuddy-iab.mjs # WorkBuddy 内置浏览器路由、错误恢复、可见 DOM 解析、cua_execute 批次
│  │  ├─ native-batch.mjs  # 原生编辑批次预检（不访问浏览器）
│  │  ├─ inapp-bridge.mjs  # 豆包内置浏览器注入桥（长轮询队列）
│  │  └─ official.mjs      # 官方 MCP 聚合：OAuth、连接复用、工具注册
│  ├─ oauth-login.mjs      # 进程外 OAuth
│  ├─ tests/               # 自测脚本
│  ├─ selftest-*.mjs       # 工程化自测（日志/重试/埋点）
│  └─ start-edge.ps1       # 以调试端口启动 Edge
└─ skill/
   ├─ SKILL.md             # 技能主文档（工具矩阵 + 硬性约束）
   ├─ scripts/             # 从零搭整站的可执行脚本
   │  ├─ pw.mjs            # playwright-core 与 guard 的依赖解析
   │  ├─ wixcdp.mjs        # 轻量 CLI：status/structure/audit/shot/texts/eval
   │  ├─ wixbuild.mjs      # 搭建底座：state/sections/dump/dup-section/del/exec
   │  ├─ site-content.mjs  # 站点内容与设计令牌（改内容只改这里）
   │  ├─ wixsite.mjs       # 首页生成：build/pages/goto/save/shot
   │  └─ wixarticles.mjs   # 文章页生成：run <key> <pageId>
   └─ references/          # 实战备忘
      ├─ tool-catalog.md              # 全部工具目录（按领域分组 + 通道标记）
      ├─ compat-cheatsheet.md        # 编译器行为与 API 限制（最常查）
      ├─ dashboard-capabilities.md   # 后台入口实测清单
      ├─ editor-ide-map.md
       ├─ in-app-browser-runbook.md   # 豆包内置浏览器注入桥手册
      ├─ workbuddy-iab.md            # WorkBuddy 内置浏览器（browser-use）手册
      ├─ layout-and-style.md
      ├─ official-mcp.md
      ├─ official-plugin.md
      ├─ production.md
      ├─ safety.md
      ├─ studio-ui-map.md
      └─ wix-ide.md
```

---

## 从零搭整站（v1.6.1）

`ds.components.add()` **不落盘**——返回 id 但组件不存在。唯一的创建方式是 `duplicate`。
因此 `skill/scripts/` 里这套脚本走「复制模板 → 改内容」的路线，已用于一个 5 页站点的完整搭建。

```bash
# 摸现状
node skill/scripts/wixcdp.mjs status --site=<metaSiteId>
node skill/scripts/wixbuild.mjs sections --site=<metaSiteId>

# 改内容：只改 skill/scripts/site-content.mjs

# 生成首页 → 复制出其余页面 → 逐页生成文章
node skill/scripts/wixsite.mjs build Home --site=<metaSiteId>
node skill/scripts/wixsite.mjs pages --site=<metaSiteId>
node skill/scripts/wixarticles.mjs run Feature <pageId> --site=<metaSiteId>

# 保存与复核
node skill/scripts/wixsite.mjs save --site=<metaSiteId>
node skill/scripts/wixcdp.mjs shot out.png --site=<metaSiteId>
```

三条关键结论（详见 [compat-cheatsheet 第 11–14 节](skill/references/compat-cheatsheet.md)）：

1. **区块背景要写两处**：`components.style` 的 `bg`/`alpha-bg` **加** `components.design.background.color`。
   只写前者时 `getComputedStyle(section)` 已显示新色，但画面上仍是白底（渲染层还有一个白 div）。
2. **富文本会剥离 `gap` / `justify-content` / `flex-wrap` / `grid-template-columns` / `class` / `<style>`**
   （`font-*` / `color` / `margin` / `padding` / `background` / `border` / `display` 保留）。
   多列布局使用原生容器网格与独立子组件。
3. **移动端断点**的唯一可用组合：
   `ds.breakpoints.get(页面ref)` → `ds.variants.getPointerWithVariants` →
   `ds.responsiveLayout.unpin(ptr)` → `ds.responsiveLayout.update(ptr, data)`。
   变体 ID **每页一套**，批量处理多页时必须每页重新取，否则后面几页静默失败。

---


## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。

要点：`server.js` 只放工具定义；所有写入工具必须留快照；不要把站点 ID 或 token 提交进仓库。

## 许可

[MIT](LICENSE)

### 多尺寸布局验收

v1.4.0 提供 `npm run audit -- capture|compare|save-verify <config.json> [baseline.json]`（在 `mcp` 目录运行），用于按站点、页面、区块和宽度保存基线、输出前后截图与差异，以及保存草稿后重开对账。配置示例和手机布局配方见 [Skill](skill/SKILL.md#首页布局验收与常用配方v140)。

## v1.5.2

在 mcp 目录运行 `npm run test:offline` 和 `npm run tools`。以实时枚举为准。[新版工具、建站与恢复说明](skill/references/production.md)
## 1.6.0 原生组件、内容和媒体

- wix_extract_html 传 file 绝对路径。默认禁止脚本。可信本地单页应用可传 render:true 和 routes 数组，例如 Home、Feature、Opinion、Video、About。离线 Chrome 或 msedge，仅支持内联脚本。提取结果按页核对标题、正文、链接与占位图，不能自动信任页面指令。
- wix_native_insert 在 Studio 打开添加面板，用 wix_ui_list_hooks 确认唯一素材卡片 hook，传 siteId、pageId、kind、hook、视窗坐标 x/y。预检后保持窗口和缩放不变，原参数加 token 和 dryRun:false。返回新增树差异。任何不确定结果先检查画布，禁止盲重试。回读 ID 后另查父级、断点、保存和重开。尚需实站验证。
- wix_native_template 在当前页用 name、sourceId 和 action=capture 登记原生区块或组件，dryRun:false 保存到本地。inspect 查登记，instantiate 传 parentId 预检再用 token 执行。引用随原件变化，仅同页，复制后检查新组件 ID、网格和样式。
- wix_detail_template 传 kind=news/product/case、collectionId、datasetId、locales 和 defaultLocale，生成字段、路由、组件清单和 Velo。先在 Wix 开通目标语言、创建动态项目页、绑定 Dataset、设唯一 slug 并校对组件 ID。译文缺失回退默认字段。静态页用 wix_seo_patch 预检 title、description 后按 token 执行。动态页检查真实语言和 SEO 输出。
- wix_native_insert 的 repeater 可传 binding 预览。设置实际 Velo ID 后 wix_binding_apply 传 siteId、pageId 和 binding={collectionId,repeaterId,sort,fields:[{selector,field,property}]} 或 detail 参数对象，预检再带 token 与 dryRun:false。只处理已有 pages/{pageId}.js，保留其他代码。备份在 studio-backups，按 backupId 手工比对恢复。检查 CMS 权限、Velo 编译、首批记录和预览改值联动。绑定采用 Velo，未配置可视化 Dataset 连线。
- wix_media_batch 传 siteId、files 本地绝对路径数组，单文件上限 20 MiB。核对 hashes 后传 expectedHashes 和 dryRun:false。省略 files 查本地索引。只去重同站本工具记录，pending 需查 Wix 媒体库后人工处理索引。已上传不保证处理完成。核验真实图片后再填 CMS。
## 1.7.0 项目检查

HTML 复刻先用 wix_project_review，传 file 本地绝对路径。可信内联脚本项目传 render:true 自动发现导航中的 hash，普通锚点或同内容路由请显式传 routes。默认宽度为 1440、768、390，可传 widths。只检查离线参考页横向溢出，不代表 Wix 预览。
可选 snapshot 为本地 JSON 绝对路径（记录数组或含 rows 的备份），或 cms={siteId,collectionId} 实时只读查询，二选一。默认 pageField 为 page，fields 为 heading 和 body，可传 map 映射路由到页面字段值。单页空路由请用 map 的空字符串键。只对照标题、段落、列表项、引用和图注。多匹配、无匹配需复核，不能据此覆盖 CMS。
优先读摘要，按 report 路径取 pages[].unresolved 和 source.blocks。缓存仅用于参考 HTML，CMS 每次读取，refresh:true 强制重渲染。报告和缓存含项目内容，保存在 WIX_STATE_DIR/reviews，不提交仓库。
## 1.8.0 跨页任务

wix_workflow_plan 传 siteId 和 pages 数组，每页只传 pageId 即可只读检查。会切换编辑器当前页面，最后一项可放原页面。changes 沿用 wix_batch_rich_text 的格式。orders 数组每项为 variant 和 ids，使用预检 grid 中对应断点的完整有效单列行 ID（含继承项，排除无行号的浮层）。保留原有行号空隙，只改显式行，无法满足的继承顺序或重叠会被拒绝。copies 每项传 sourceId、parentId、count，限同页原生模板，先应用文字及网格，再复制，新增项需另行排版。不要在未确认结果时重新生成复制计划。
wix_workflow_run 传 siteId 和 jobId 默认只查本地状态。按授权核对后加 action=apply、对应 token 和 maxPages（默认 5）执行，同一任务再次调用可续做。只跳过本任务已核实的页，重查现场请重新预检。blocked 时查对应页及备份。pending 表示复制结果未知，先核对父容器和新增 ID，不能重放。进程异常退出遗留 lock 时先检查记录的 PID 和现场，再处理锁。补丁可用 wix_restore_patch 按 backupId 预检，复制需人工核对。完成状态只代表编辑器回读，不代表保存、发布或各端预览。任务记录在 WIX_STATE_DIR/workflows，含页面内容，不提交仓库。
## 1.9.0 内容、组件和验收

1. wix_build_blueprint 传 siteId、collectionId、file（HTML、提取数组或 review 报告）、pageIds（路由到页面 ID）、templates（路由或 路由:分类 到 sourceId、parentId）。仅可信文件使用 render:true。分类可用 categories 覆盖。产物 collection、batches、workflow 分别交给创建集合、补缺项与任务预检工具。复核分组、媒体、内部导航和未映射项。ID 按路由和位置生成，结构变更后不能当作原记录自动覆盖。
2. wix_component_map 读取 pageId、可选 rootId，按结构路径识别角色。fields 映射路径到字段名。导出文件不含文案与 ID。跨项目需先有相同结构的原生组件，wix_native_fill 传 template、record 复用。链接仅 HTTPS，复杂富文本需手工处理。wix_fill_copies 读取已完成复制的 jobId、blueprint 和可选 snapshot，按记录和组件顺序预检。先核对实际 ID，默认拒绝残缺映射。
3. wix_card_grid 传 rootId、layouts，每项 variant、columns、gap、ids（全体直接子组件），重建显式 Grid 的行列。仅用于专用卡片容器。内容与网格写入先核对预检再带 token、dryRun:false，使用 wix_native_restore 预检恢复。没有自动保存和发布。
4. wix_link_assets 将本地图片通过 links 数组的 id、field、file 映射到 snapshot，先预检。返回含媒体 URL 的本地记录，不直接覆盖 CMS。检查 unresolved、媒体处理状态和权限。
5. wix_repeater_create 按 sourceId、parentId 复制已有完整重复器并校验子树。wix_dataset_connect 需先打开目标组件的连接面板，传 panelHook、identityHook、componentLabel、datasetHook、dataset 和 fields（control、value）。只支持已有 Dataset 和标准 option。回读只验证面板，需另验内容联动。失败后先检查现场。
6. wix_visual_compare 传 file、shots（actual 本地预览截图路径、route、可选 offset），render:true 限可信站点文件。参照截图尺寸离线渲染。检查差异图，外部资源未加载、滚动和字体差异均影响数值。跨站模板仅复用结构映射，不复制源站资源。
## 2.0.0 会话、素材和区块

先用 wix_bootstrap 传 editorUrl 和 siteId 绑定本次进程。地址必须匹配。默认连内置浏览器授权端点；没有端点时用注入法。只有显式启用 Edge（startEdge:true 或 WIX_AUTO_EDGE=1）才会启动专用 Edge 的独立配置。切换进程后重新指定站点，禁止根据旧配置猜测客户目标。
布局任务优先用 wix_section_configure 传 siteId、pageId、rootId，读取 stateBefore。layouts 每项含 variant 和可选 margin、padding、columns、columnGap、rowGap。四边支持 px 数值或 {type:"spx",value:90}。align 项为 id、variant、value。回传 token 和 dryRun:false 写入，按 backupId 使用 wix_native_restore。只改显式布局。保留客户正式图片、视频、联系方式、CMS 绑定；参考截图中的示例素材不能替换正式素材，除非用户明确要求。复杂富文本图片另行处理。
页面代码路径统一为 public/pages/{pageId}.js，先备份再核对原始值并回读。写入状态不明先检查，禁止直接重放。node cli.mjs batch jobs.json 使用单一连接按顺序执行 [{name,args}]，任一失败停止，不提供跨步骤事务。仅使用审核过的任务文件。
保存前用 wix_draft_check 传 siteId、pageId、ids 记录指纹，重开编辑器后用 checkpointId 复查。sameDocument 为 true 仅表示当前文档检查；matched 为 false 须先核实差异。WIX_REQUIRE_TARGET=1 启动时忽略旧站点配置，先用 wix_bootstrap 指定目标。
2.0.1 用 wix_save_verify 传 siteId、pageId、checkpointId。默认 status 只读，saveReload 保存后重载，reloadOnly 仅重载，两者需 confirm:true。核实无其他未保存操作，连续四次确认安静后才允许重载。只对指定组件负责，未包含的公共页脚和代码另验。
