# 后台（Dashboard）可管理范围 · 实测清单

> 实测日期 2026-12-11，站点 `<your-site>`（`<siteId>`，Studio 1）。
> 后台指 https://manage.wix.com/dashboard/<siteId>/setup，侧边栏实测 **73 个入口**。
> 结论口径：**能读写 = ✅**；**只能读 = 📖**；**需人工 = 👤**；**不可用 = ❌**。

## 一、后台 73 个入口的真实归属

后台侧边栏按功能分组，不是每个入口都有对应 API。按「谁管」分三类：

| 归属 | 说明 | 数量级 |
|---|---|---|
| **编辑器通道**（本 MCP 的 documentServices） | 页面设置、区块、样式、代码 | 页面级配置全量 |
| **官方 REST API**（`ExecuteWixAPI`） | CMS、媒体、站点属性、站点列表、业务应用数据 | 取决于已装应用 |
| **只能人工**（👤） | 广告投放、分析报表、薪资、品牌设计、第三方账号绑定 | 大部分营销/财务模块 |

## 二、已验证可用（✅ 可读写）

| 能力 | 对应后台入口 | 通道 / 方法 | 实测结果 |
|---|---|---|---|
| CMS 集合列表 | CMS (`wix-cms`) | `GET /wix-data/v2/collections` | ✅ 200，8 个集合 |
| CMS 条目查询 | CMS | `POST /wix-data/v2/items/query` | ✅ 200，需 `dataCollectionId`（`GET` 会 404） |
| CMS 条目增删改 | CMS | `POST/PATCH/DELETE /wix-data/v2/items*` | ✅ 接口可用（按同一集合权限） |
| 站点属性 | 设置 (`settings`) | `GET /site-properties/v4/properties` | ✅ 200，7 字段：`locale`/`language`/`paymentCurrency`/`timeZone`/`siteDisplayName`/`businessConfig`/`trackClicksAnalytics` |
| 媒体库列表 | 媒体 | `GET /site-media/v1/files` | ✅ 200 |
| 媒体上传 | 媒体 | `UploadImageToWixSite` | ✅ 官方工具 |
| 账号站点列表 | 后台首页 | `POST /site-list/v2/sites/query` | ✅ 200，含 `editorType` |
| 站点上下文 | 后台首页 | `GetSiteContext` | ✅ 计划、编辑器类型、Velo、已装应用、语言/时区/币种 |
| 页面设置（标题/slug/SEO/隐藏/索引/背景/弹窗） | 页面设置 | 编辑器通道 `wix_get_page` / `wix_update_page` | ✅ 全字段，含 `advancedSeoData` 原始 JSON |
| 区块结构 | 编辑器 | `wix_sections_audit` / `wix_insert_section_after` / `wix_reorder_sections` / `wix_set_section_visible` | ✅ 6 区块实测 |
| 样式（CSS/字号/颜色/背景/按钮） | 编辑器 | `wix_css_*` / `wix_set_*_style` | ✅ |
| 代码（Velo/CSS/JSON） | 开发模式 | `wix_list_code` / `wix_code_apply` / `wix_code_backup` | ✅ 11 文件 |
| 域名查询 | 域名 | `GetSuggestedDomains` / `CheckDomainAvailability` | ✅ 官方工具 |
| 模板搜索/建站 | 模板 | `SearchSiteTemplates` / `CreateSiteFromTemplate` | ✅ 官方工具 |

## 三、受限或不可用（实测结论）

| 能力 | 现象 | 原因 | 替代方案 |
|---|---|---|---|
| **页面列表 REST** | `GET /site-pages/v1/pages` → **404** | 页面列表不在公开 REST API | 用编辑器通道 `wix_list_pages`（字段更全） |
| **站点信息 REST** | `GET /sites/v1/sites` → **404** | 老端点已废 | 用 `site-list/v2/sites/query` |
| **商店商品**（`stores-reader/v1`） | → **401** `TPA 1380b703-... is not installed` | 站点**未安装 Wix Stores** | 装应用后可用；当前商品数据在 CMS `Products` 集合（**4 条**，字段 `title`/`shortDescription`/`longDescription`/`image`/`imagesAltText`/`link-products-*`） |
| **联系人**（`contacts/v4`） | → **fetch failed** | 该接口在官方网关侧不稳定 | 用后台 UI 或 `Members/*` CMS 集合 |
| **表单提交**（`form-builder/v4`） | → **404** | 路径版本不对 | 表单数据在 CMS `WixForms/*` 集合，已验证存在（当前 2 个集合，均为 0 条） |
| **已安装应用** | 错误端点会误导：`/apps/v1/instance`→400、`/apps/v1/instances`→404 | 正确端点是 `apps-installer-service/v1/app-instances` | 用它取 `appDefId` 列表；响应**无 appName**，需按 defId 比对 |
| **广告投放**（Google/Facebook Ads） | 👤 | 第三方账户授权，无公开写 API | 后台手工 |
| **分析报表**（流量/行为/实时/Session Recordings） | 👤 | Analytics 独立体系 | 后台看板 |
| **薪资/工时卡/员工** | 👤 | Staff Hub 独立模块 | 后台手工 |
| **支付对账/发票财务** | 📖 部分 | Invoices V2 有 API，Payments 财务走 UI | 后台手工 |
| **Logo/品牌设计** | 👤 | 设计类，无 API | 人工 |

## 四、「从 0 建站」的三条路

| 路径 | 工具 | 说明 | 本账号状态 |
|---|---|---|---|
| **Studio Two** | `StartStudioTwoSite` | 建站 → 导出远程 Dev Machine → 改页面/区块/文字/图片/颜色/布局 → 存回 Wix | ✅ 指南可用，**账号内 0 个 Studio Two 站点** |
| **Headless** | `StartHeadlessBuild` | `@wix/sdk` React 站点，接商店/预约/CMS/会员 | ✅ 指南可用 |
| **部署 HTML** | `StartDeployWebsite` | 真建站并上线，可后续改文件 | ✅ 可用（**会真的建站，需用户确认**） |
| **Studio 1 新建** | — | 官方明确不支持 | ❌ 只能编辑器 UI 手动 |

关键限制（官方原文）：`Not for existing sites built in the Wix Editor or Studio 1`。
当前站点是 `STUDIO`（Studio 1），所以**不能**用 Studio Two 流程改它，但能用编辑器通道改。

## 五、稳定性经验

1. **一次 `ExecuteWixAPI` 里并行探测 10+ 个接口会 `fetch failed`**（网关限流/超时）。
   改成每次 1–3 个，稳定通过。
2. **`ExecuteWixAPI` 必填**：`code`（async 函数 + `wix.request()`）、`reason`、`sourceDocUrls`。漏 `reason`/`sourceDocUrls` → `-32602`。
3. **CMS 条目必须 `POST /wix-data/v2/items/query`**，`GET /wix-data/v2/items` 会 404。
4. 业务应用 API **按已装应用授权**：商店未装就 401，不是权限配置错。

## 六、给用户的判断口径

- **编辑器内的一切**（页面设置、区块、样式、代码）→ 完全可管，走本 MCP 的编辑器通道。
- **站点数据**（CMS、媒体、商品、表单提交）→ 走官方 REST，看已装应用。
- **后台营销/财务/人事/分析** → 大部分只能人工，这是 Wix 平台的 API 边界。
