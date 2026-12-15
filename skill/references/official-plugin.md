# 官方 Wix MCP 与官方 Skill 的接入方式

本 MCP 已把官方 Wix MCP **聚合进同一个进程**，不需要再单独连一个 server。

## 官方端点的真实形态（实测 2026-12-11）

```
MCP 端点        https://mcp.wix.com/mcp        （远程 Streamable HTTP）
授权服务器      https://mcp.wix.com
authorize       https://mcp.wix.com/authorize
token           https://mcp.wix.com/token
register        https://mcp.wix.com/register   ← 支持动态客户端注册（DCR）
scopes          offline_access wix:account   ← 只传 offline_access 会被直接拒绝
```

因为支持 DCR，本 MCP 可以自己走完 OAuth，不需要你手动申请 client_id。

## 登录与授权

| 工具 | 作用 |
|---|---|
| `wix_auth_status` | 看是否已授权、过期时间、scope；`probe=true` 会实连一次并返回官方工具数（实测 32） |
| `wix_auth_login` | 注册客户端 → 开浏览器 → 你登录并同意 → token 存 `.state/wix-oauth.json` |
| `wix_auth_logout` | 清本地授权 |

**只需做一次**。token 带 `offline_access`，过期前会自动用 refresh_token 续期。

### 授权失败的两个真实原因（都踩过）

1. **scope 只写 `offline_access` → Wix 直接返回 `Authorization rejected`**
   `/.well-known/oauth-authorization-server` 声明 `scopes_supported = ["offline_access","wix:account"]`。
   只申请 `offline_access` 等于没申请任何资源权限，consent 会被服务端自动拒绝，页面根本没有 Allow 按钮。
   **必须写 `offline_access wix:account`**，同时 `/register` 与 `/authorize` 两处都要带。
2. **回调端口残留 → `EADDRINUSE`**
   授权中途被取消时，本地 `127.0.0.1:3399` 监听没释放，下次必然端口冲突。
   根因是回调服务器句柄只赋给了局部变量 `srvRef`，没登记到模块级 `authServer`，
   导致 `closeAuthServer()` 拿到 `null` 关不掉。现已改为 `O.setAuthServer(srv)` 登记。
   若仍冲突，先杀掉占用进程或用 `WIX_OAUTH_PORT` 换端口。

### 同意页长什么样（实测 2026-12-15）

登录后停在 `https://mcp.wix.com/authorize/consent?state=...`，页面文案：

```
Connect wix-studio-mcp-gateway to your Wix account
<shenzuyan@163.com>   Switch accounts
By authorizing access, you'll allow this application to:
  · Access your Wix account information
  · Manage and edit your Wix sites
  · Perform actions on your behalf through the Wix platform
                [ Allow ]   [ Cancel ]
```

**关键**：底部是 `Allow` 和 `Cancel` 两个并排按钮。
点 `Cancel`（或误关页面）就会看到 **`Authorization rejected.`** 页面 ——
这不是服务端拒绝，是**人点了拒绝**。遇到这个提示先回想是不是点错了按钮，
不要去改 scope 或查账号权限，那些方向都是错的。

已经登录的浏览器能自动点 `Allow`：用 CDP 连上现有会话，
`page.getByText('Allow', { exact: true }).click()`，回调立刻收到 code。

### 三条无法绕过的限制

1. **不能复用 Trae 已有的授权**：Trae 里 `wix` 那个连接的 token 存在 Trae 自己的加密存储里，本 MCP 读不到，必须独立授权一次。
2. **不能自动输入账号密码 / 2FA / 验证码**：必须由人完成一次浏览器操作。能做的是打开页面、等回调、存 token。
3. **回调端口固定**：默认 `127.0.0.1:3399`，被占用时用 `WIX_OAUTH_PORT` 换。

## 调用官方能力

| 工具 | 作用 |
|---|---|
| `wix_official_tools` | 列出官方全部工具（名称、说明、参数名），支持关键词过滤 |
| `wix_official_call` | 按名称调用官方工具，参数透传 |

官方工具实测 **32 个**，覆盖：

| 类别 | 工具 |
|---|---|
| 入门/上下文 | `WixREADME`（先读，含全部流程与 skill 索引）、`GetSiteContext` |
| 建站 | `StartDeployWebsite`、`StartHeadlessBuild`、`StartStudioTwoSite`、`ClaimAnonymousSite`、`WixHarmonyEditorBuild`、`pullSiteCreationJob` |
| 站点/账号管理 | `ListWixSites`、`ManageWixSite`（账号级） |
| 数据读写 | `ExecuteWixAPI`（首选：一个 async 函数 + `wix.request()`）、`CallWixSiteAPI`（站点级，需 `whyNotExecuteWixAPI`） |
| 媒体 | `UploadImageToWixSite`、`UploadHeadlessWebsiteFiles` |
| 模板/域名 | `SearchSiteTemplates`、`CreateSiteFromTemplate`、`GetSuggestedDomains`、`CheckDomainAvailability` |
| 文档 | `SearchWixRESTDocumentation`、`ReadFullDocsMethodSchema`、`ReadFullDocsArticle`、`BrowseWixRESTDocsMenu`、`SearchWixAPISpec`、六个专项 doc 搜索 |
| 其它 | `ReportIssueToWix`、`import-claude-design-from-url` |

### `ExecuteWixAPI` 的必填参数（踩过）

```js
name: "ExecuteWixAPI"
args: {
  siteId: "<siteId>",
  code: "async () => { const r = await wix.request({ method:'GET', url:'...' }); return r.data; }",
  reason: "为什么要调（必填）",
  hasMutations: false,
  sourceDocUrls: ["https://dev.wix.com/docs/..."]   // 必填数组，先用 SearchWixRESTDocumentation 拿到
}
```

漏 `reason` / `sourceDocUrls` 会直接 `-32602 Input validation error`。

本站 CMS 实测可读（8 个集合）：`Products`、`Members/*`、`Locations/Locations`、`WixForms/*`。

## 通道选路：我们的 MCP vs 官方 MCP

| 需求 | 用哪个 |
|---|---|
| 改编辑器里的页面、区块、样式、代码 | **我们的**（`wix_sections_audit` / `wix_css_set` / `wix_code_apply`） |
| 建站、选模板、域名 | **官方**（`wix_official_call` + `CreateSiteFromTemplate` / `GetSuggestedDomains`） |
| 调 Wix REST API（CMS、订单、会员数据） | **官方**（`ExecuteWixAPI`） |
| 上传图片到站点媒体库 | **官方**（`UploadImageToWixSite`）或 `wix_ui_set_files` |
| 查 Wix API 文档 | **官方**（`SearchWixRESTDocumentation` + `ReadFullDocsMethodSchema`） |
| 读画布真实尺寸、防重叠、基线回归 | **我们的**（官方 MCP 看不到编辑器内部） |
| 发布 | 我们的 `wix_publish`（带体检闸门），或官方面板发布 |

原则：**官方管"站点与数据"，我们管"编辑器与像素"**。

## 官方 Skill 的定位

Trae 里已装的 Wix 插件带一整套 skill，不要重复造：

| 官方 skill | 什么时候用 |
|---|---|
| `wix-docs` | 查 API/字段/枚举，**绝不凭记忆写 Wix API** |
| `wix-manage` | REST 配方：商店、预约、捐赠、支付、CMS |
| `wix-headless-kit` / `wix-headless-templates` | 想做代码驱动的无头站点 |
| `wix-app` | 开发 Wix CLI 应用扩展（仪表盘页、自定义组件） |
| `wix-design-system` | 用 `@wix/design-system` 做后台 UI |
| `wix-studio-two` | 新建 Studio Two 站点 |
| `wix-readme` | 不清楚插件有什么能力时先读 |
| `wix-studio-editor`（本 skill） | 编辑器内的布局、样式、区块、代码、发布 |

分工建议：**先问官方 skill 拿正确 API 与配方，再用本 MCP 落到编辑器里**。
两者不冲突，官方 skill 是知识，本 MCP 是执行手段。
