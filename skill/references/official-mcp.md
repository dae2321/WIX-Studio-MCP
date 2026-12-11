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
| `mcp_wix_ExecuteWixAPI` | 一次函数内调用多个 REST 接口 | **仅 GET**，`hasMutations:false` |
| `mcp_wix_SearchWixRESTDocumentation` | 按自然语言检索 REST 接口 | 只读 |
| `mcp_wix_ReadFullDocsArticle` | 读取接口文档正文 | 只读 |
| `mcp_wix_SearchWixAPISpec` | 查看已获得 `docsUrl` 的请求/响应 schema | 只读 |

以下工具会改站点数据，**默认禁用**：`CallWixSiteAPI`（POST/PATCH/DELETE）、`UploadImageToWixSite`、`UploadHeadlessWebsiteFiles`、`Start*Build/Deploy`、`ManageWixSite`、`CreateSiteFromTemplate`。

## ExecuteWixAPI 只读调用约束

- `code` 必须是函数表达式：`async () => { ... }`，不要自己调用。
- 只用 `wix.request({ scope, method, url })`；站点级要传 `siteId`。
- `method` 只能用 `GET`；`hasMutations: false`；`sourceDocUrls` 传对应文档链接。
- 端点 URL 必须来自文档检索结果，不要凭记忆拼。
- 查询筛选遵循 WQL：字段单操作符，组合用 `$and` / `$or`。

示例（先确认接口文档再替换 URL）：

```js
async () => {
  const res = await wix.request({
    scope: 'site',
    siteId: 'a54fa542-47fa-4519-8bb0-a31d01b1c0cd',
    method: 'GET',
    url: '<从文档检索得到的只读接口>'
  });
  return { status: res.status, data: res.data };
}
```

## 本机已知限制（实测）

- `site-pages/v1/pages/query` 返回 404：页面清单无法通过公开 REST 读取，改用编辑器截图/底部页面栏。
- `site-properties/v4/properties` 不含配色/主题字段：站点整体配色只能看编辑器主题面板。
- 目标站点为 Studio 1（`editorType=STUDIO`），`StartStudioTwoSite` 的远程开发机仅支持 Studio Two，不适用。
- 编辑器画布、页面组件树没有公开 API；不要试图用 REST 修改页面布局。

## 推荐查询顺序

1. `ListWixSites` 或 `GetSiteContext` 确认站点身份。
2. 需要业务数据（CMS、博客、媒体、表单等）时，先 `SearchWixRESTDocumentation` 找到只读接口。
3. 用 `SearchWixAPISpec` 或 `ReadFullDocsArticle` 确认响应字段，再 `ExecuteWixAPI` 取数。
4. 汇报时附上端点文档链接与查询条件，便于复核。
