# wix-studio-mcp

通过 CDP 驱动 **Wix Studio 编辑器内部 `documentServices` API** 的 MCP 服务器，并把 **官方 Wix MCP** 聚合进同一进程。

一个进程同时提供两条通道：

- **编辑器通道**（83 个工具）— 直接改页面、区块、组件、响应式布局、`global.css`、Velo 代码
- **官方通道**（官方 32 个工具，本 MCP 暴露 5 个入口）— CMS、商品、媒体、站点信息、Wix REST

合计 **88 个工具**，版本 `1.2.1`。

---

## 为什么需要它

Wix 官方 MCP 能读写数据（CMS / 商店 / 媒体），但**改不了页面结构和样式**；Studio 编辑器能改，但没有公开 API。

本项目走的是编辑器渲染帧里的 `window.documentServices`——Studio 编辑器自己用的那套内部 API。因此能做到：

| 能力 | 说明 |
|---|---|
| 页面 | 建页、复制页、删页、改标题/slug/SEO、导航 |
| 区块 | 插入、复制、重排、隐藏、重编号（防重叠） |
| 组件 | 增删、改文字、换图、挂链接、移动容器 |
| 布局 | 响应式布局读写（`responsiveLayout`，唯一有效的布局写入方式） |
| 样式 | 组件样式、按钮 `$st-css`、主题色、页面/区块背景 |
| CSS | `global.css` 读写、选择器规划、影响面预演、托管样式块 |
| 代码 | Velo 文件树、读写、搜索、局部替换、备份还原、Lint |
| 发布 | 发布前体检（隐藏区块/零高度/文字重叠/排版漂移）、发布 |

---

## 前置条件

1. **Edge 以远程调试模式启动**，并已登录 Wix、打开 Studio 编辑器标签页

   ```powershell
   .\mcp\start-edge.ps1
   ```

2. Node.js >= 18

3. 安装依赖

   ```powershell
   cd mcp
   npm install
   ```

---

## 接入 Trae / Claude Desktop

在 MCP 配置中加：

```json
{
  "mcpServers": {
    "wix-studio": {
      "command": "node",
      "args": ["D:/path/to/wix_studio/mcp/server.js"]
    }
  }
}
```

官方通道需要额外授权（见下）。

---

## 官方 MCP 授权

官方端点是远程 HTTP `https://mcp.wix.com/mcp`，支持动态客户端注册，本 MCP 自己完成 OAuth。

```powershell
npm run login
```

关键点：**scope 必须是 `offline_access wix:account`**。只写 `offline_access` 会被直接拒绝（`Authorization rejected`）。

授权后可用工具：`wix_auth_status`、`wix_auth_login`、`wix_auth_logout`、`wix_official_tools`、`wix_official_call`。

> 若在 MCP 进程内报 `fetch failed`，改用进程外的 `node oauth-login.mjs`，它复用已登录的 Edge 自动点 Allow，token 写进同一个 `.state/wix-oauth.json`，无需重启。

---

## 目录结构

```
wix_studio/
├─ mcp/
│  ├─ server.js            # 编辑器通道工具定义（约 3000 行）
│  ├─ lib/
│  │  ├─ paths.mjs         # 路径常量、ensureState、readJson/writeJson
│  │  ├─ log.mjs           # 结构化日志（stderr + JSONL）
│  │  ├─ retry.mjs         # 指数退避 + 可重试错误判定
│  │  ├─ respond.mjs       # ok/fail 封装、wrapTools 统一埋点
│  │  ├─ wix-helpers.mjs   # lineDiff、frameOffset、CSS_READ_BODY
│  │  └─ official.mjs      # 官方 MCP 聚合：OAuth、连接复用、工具注册
│  ├─ oauth-login.mjs      # 进程外 OAuth
│  ├─ tests/               # 自测脚本
│  ├─ selftest-*.mjs       # 工程化自测（日志/重试/埋点）
│  └─ start-edge.ps1       # 以调试端口启动 Edge
└─ skill/
   ├─ SKILL.md             # 技能主文档（工具矩阵 + 硬性约束）
   └─ references/          # 实战备忘
      ├─ compat-cheatsheet.md        # 编译器行为与 API 限制（最常查）
      ├─ dashboard-capabilities.md   # 后台 73 入口实测清单
      ├─ editor-ide-map.md
      ├─ layout-and-style.md
      ├─ official-mcp.md
      ├─ official-plugin.md
      ├─ safety.md
      ├─ studio-ui-map.md
      └─ wix-ide.md
```

---

## 安全机制

### 所有写入都没有 Ctrl+Z

**实测结论**：`ds.responsiveLayout.update` 和 `ds.components.style.update` 写完后，
`ds.history.canUndo()` 仍为 `false`。快照 id 会递增，但那个快照**不可撤销**。

也就是说：编辑器里手动拖拽能 Ctrl+Z，但**通过 MCP 改布局/改样式不能**。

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
wix_layout_restore({})                                    # 列出全部快照
wix_layout_restore({ backup, dryRun: true })              # 只比对不写入
wix_layout_restore({ backup })                            # 真还原
wix_layout_restore({ backup, componentId })               # 只还原一个
```

> 快照只含布局/样式，**不含内容与组件树**。删掉的组件无法靠快照复原，删块前优先用 `wix_set_section_visible` 隐藏。

### 代码文件防误覆盖

`wix_css_set` / `wix_write_code` / `wix_code_apply` 覆盖前自动备份到 `.state/code-backups`；
新内容比原文短 50% 以上会**拒绝写入**（`force=true` 可绕过）。
`wix_code_restore` 还原前会比对现状，备份小于现状 50% 时拒绝，防止还原到坏备份。

### 发布前体检

`wix_publish` 默认先跑六项检查，发现问题就拦截（`force=true` 可绕过）：

1. `hidden_section` — 有区块被隐藏
2. `zero_height` — 区块高度为 0
3. `text_overlap` — 文字真实重叠
4. `typography_drift` — 字号/颜色与基线漂移（字号容差 0.6px，颜色必须一致）
5. `canvas_mismatch` — 画布宽度与基准 1485 不一致
6. `height_drift` — 区块高度与基线不一致

---

## 自测

```powershell
npm test              # 全量工具自测
npm run test:snapshot # 快照/还原往返（18 项断言）
npm run test:eng      # 日志/埋点/工具数
npm run test:log      # 只验埋点与落盘
npm run test:retry    # 用坏端点验重试与退避
```

`test:snapshot` 覆盖：

- layout 改坏 522 → 200 → 还原回 522，JSON diff = 0
- style 改坏 `alpha-bg` → 逐字节还原
- 旧快照 `{layout}` 单键格式兼容
- `metaData.sig` 每次写入重算，比对时必须忽略
- 快照经磁盘往返后**对象键顺序会变**，比对时必须先排序

---

## 实测限制（踩过的坑）

写在这里的是**验证过**的结论，不是猜测。完整版在 `skill/references/compat-cheatsheet.md`。

### `global.css` 编译规则

| 现象 | 原因 | 对策 |
|---|---|---|
| 用 `#comp-xxx` 写选择器不生效 | 编译期给组件 id 加 `wixui-` 前缀 | 改用结构选择器 |
| `margin/padding/display/width/height` 被剥离 | 编译器白名单不含布局属性 | 布局走 `responsiveLayout.update` |
| `p + p { margin-top }` 变成空规则 | 相邻兄弟选择器被丢弃 | 用 `wix_rich_text_gap` 插空段 |
| 只有 `font-size` 生效，`color` 不生效 | 被 `.rich-text__text` 的 `!important` 压过 | 提高特异性到 `span` |

**唯一可靠的选择器是结构选择器**：

```
main > section:has(h1):has(h2):not(:has(h3))             稳定，抗插删
main > section:nth-of-type(3)                            脆，位置一变就错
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

同一区块在 1265 画布下可能 640px，1485 下是 235px。**对账前先 `wix_set_canvas({canvasWidth:1485})`。**
断点切换必须点顶栏按钮，`deviceType.set` 不会改变画布宽度。

### 发布后编辑器会被关闭

`ds.publish()` 之后编辑器标签通常被关闭。继续操作前先 `wix_reopen_editor`。

### SDK 连接不可原地重试

`StreamableHTTPClientTransport` 一旦 `connect()` 就不能重发，否则抛
`already started` 或 `ECONNRESET`。所以 `officialCall` / `officialListTools`
每轮重试都**重建 client + transport**，不复用旧连接。改这块代码时不要退回「复用 client 重试」。

---

## 已知边界

- **Studio 1 不能套用 Studio Two 流程**（官方原文：`Not for existing sites built in the Wix Editor or Studio 1`）
- **业务 API 按已装应用授权**：未装 Wix Stores 时 `stores-reader/v1/products` 返回 401
- **页面列表没有 REST 端点**：`GET /site-pages/v1/pages` → 404，改用 `site-list/v2/sites/query` 或编辑器通道
- **CMS 条目必须用 POST**：`POST /wix-data/v2/items/query`，`GET` 会 404
- **广告投放 / 分析报表 / 人事薪资**无公开 API
- 快照只保存布局与样式，**不保存内容与组件树**

---

## 版本

`1.2.1` — 泛化快照机制到样式/主题/页面背景，新增 `wix_layout_restore`，
修复 `metaData.sig` 与对象键顺序导致的还原误报。
