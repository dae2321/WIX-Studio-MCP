# 官方 Wix MCP 只读用法

## 加载方式

Trae 中官方 Wix MCP 以延迟工具提供：

1. `ToolSearch` 精确查找工具名（如 `mcp_wix_ExecuteWixAPI`）；
2. `DeferExecuteTool` 传入 `toolName` 与参数执行。

## 允许的只读工具

| 工具 | 用途 | 备注 |
|---|---|---|
| `mcp_wix_ListWixSites` | 列出账号下站点，确认 siteId | 只读 |
| `mcp_wix_GetSiteContext` | 读取站点上下文（名称、编辑器类型等） | 只读 |
| `mcp_wix_ExecuteWixAPI` | 一次函数内调用多个 REST 接口 | 读写都走这个；查询类接口常用 **POST** |
| `mcp_wix_SearchWixRESTDocumentation` | 按自然语言检索 REST 接口 | 只读 |
| `mcp_wix_ReadFullDocsArticle` | 读取接口文档正文 | 只读 |
| `mcp_wix_SearchWixAPISpec` | 查看已获得 `docsUrl` 的请求/响应 schema | 只读 |

以下工具会改站点数据，**默认禁用**：`CallWixSiteAPI`（POST/PATCH/DELETE）、`UploadImageToWixSite`、`UploadHeadlessWebsiteFiles`、`Start*Build/Deploy`、`ManageWixSite`、`CreateSiteFromTemplate`。

## ExecuteWixAPI 调用约束

- `code` 必须是**函数表达式**：`async () => { ... }`。
  写成脚本体（顶层 `const`/`await`/`return`）会被拒：
  `ExecuteWixAPI code must be a function expression, not a script body`。
- 只用 `wix.request({ scope, method, url, body })`；站点级要传 `siteId`。
- **`method` 不限于 GET**。Wix 的查询接口大量用 POST（例如 CMS 条目查询
  `POST /wix-data/v2/items/query`，CMS 集合列表反而是 `GET /wix-data/v2/collections`）。
  端点用 GET 还是 POST 必须以文档为准，不要按「查询就是 GET」想当然。
- 只读场景仍建议传 `hasMutations: false`，避免误触写操作。
- `sourceDocUrls` 是**必填数组**，漏传直接 `-32602`；先用 `SearchWixRESTDocumentation` 取得。
- 端点 URL 必须来自文档检索结果，不要凭记忆拼。
- 查询筛选遵循 WQL：字段单操作符，组合用 `$and` / `$or`。

示例（先确认接口文档再替换 URL）：

```js
async () => {
  const res = await wix.request({
    scope: 'site',
    siteId: '<siteId>',
    method: 'POST',
    url: 'https://www.wixapis.com/wix-data/v2/items/query',
    body: { dataCollectionId: 'Products', query: { paging: { limit: 5 } } }
  });
  return { status: res.status, data: res.data };
}
```

## 本机已知限制（实测）

- `site-pages/v1/pages/query` 返回 404：页面清单无法通过公开 REST 读取，改用编辑器截图/底部页面栏。
- `site-properties/v4/properties` 不含配色/主题字段：站点整体配色只能看编辑器主题面板。
- 目标站点为 Studio 1（`editorType=STUDIO`），`StartStudioTwoSite` 的远程开发机仅支持 Studio Two，不适用。
- 编辑器画布、页面组件树没有公开 API；不要试图用 REST 修改页面布局。

## 判断「应用到底装没装」的唯一可靠方法

**不要从编辑器里有没有相关页面反推应用已安装。** 这条踩过坑：
首页有 `Products (List)` / `Products (Item)` 两个动态页，就以为装了 Wix Stores，
实际查已装应用后发现 **Stores 根本没装** —— 那些页面只是自建 CMS 集合渲染出来的。

查询已装应用（`GET https://www.wixapis.com/apps-installer-service/v1/app-instances`）：

```js
async () => {
  const r = await wix.request({
    scope: 'site',
    method: 'GET',
    url: 'https://www.wixapis.com/apps-installer-service/v1/app-instances'
  });
  const ids = (r.data.appInstances || []).map(a => a.appDefId);
  return {
    total: ids.length,
    stores: ids.includes('1380b703-ce81-ff05-f115-39571d94dfcd'),  // Wix Stores
    forms:  ids.includes('14ce1214-b278-a7e4-1373-00cebd1bef7c'),  // Wix Forms
    ids
  };
}
```

注意几个反直觉点：

- 响应里**只有 `appDefId` 和 `enabled`，没有 `appName`**。要靠已知 defId 比对，别指望读名字。
- 错误的端点会给出误导性报错：`/apps/v1/instance` → `400 Missing authentication information`，
  `/apps/v1/instances` → `404`。只有 `apps-installer-service/v1/app-instances` 是对的。
- 判断「能不能用某个业务 API」看这个列表，不看编辑器 UI。

## 商品/表单的真实归属（实测对照）

| 用户想做的事 | 实际通道 | 前提 |
|---|---|---|
| 改首页产品卡片的文字/图片/链接 | CMS 集合 `Products` | 已可用，无需装应用 |
| 真电商商品（价格/库存/购物车/订单） | `stores-reader/v1/products/query` | **必须装 Wix Stores**，否则 `401 TPA ... is not installed` |
| 读取联系表单提交 | CMS 集合 `WixForms/*` | 已可用（未提交时记录数为 0） |
| 新增表单字段 / 改提交去向 | 编辑器 UI 手工 | 不建议用脚本改应用结构 |

`401` 响应体里如果明确写了 `TPA <appDefId> is not installed`，
**这就是真实原因**，不要去查 scope 配置——官方提示原文也这么说。

## 推荐查询顺序

1. `ListWixSites` 或 `GetSiteContext` 确认站点身份。
2. 需要业务数据（CMS、博客、媒体、表单等）时，先 `SearchWixRESTDocumentation` 找到只读接口。
3. 用 `SearchWixAPISpec` 或 `ReadFullDocsArticle` 确认响应字段，再 `ExecuteWixAPI` 取数。
4. 汇报时附上端点文档链接与查询条件，便于复核。
