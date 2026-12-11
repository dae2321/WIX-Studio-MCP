# 贡献指南

## 环境准备

```powershell
git clone https://github.com/dae2321/WIX-Studio-MCP.git
cd WIX-Studio-MCP/mcp
npm install
```

启动带调试端口的 Edge，并登录 Wix、打开 Studio 编辑器：

```powershell
.\start-edge.ps1
```

如需自动打开指定站点，先设置环境变量：

```powershell
$env:WIX_EDITOR_URL = "https://<站点名>.editor.wix.com/studio/<pageId>?metaSiteId=<siteId>"
.\start-edge.ps1
```

或者启动后手动打开编辑器，再用 `wix_sites` 自动发现已打开的标签页。

## 配置

编辑器地址不写死在源码里，按优先级依次读取：

1. 环境变量 `WIX_EDITOR_URL`
2. `.state/config.json` 的 `editorUrl`（用 `wix_set_config` 工具写入）
3. 已打开的编辑器标签页（`wix_sites` 自动发现）

CDP 地址同理：`WIX_CDP_URL` → `cfg.cdpUrl` → `http://127.0.0.1:9222`。

**不要**把站点 ID、编辑器 URL、OAuth token 提交进仓库。`.state/` 已在 `.gitignore` 中。

## 自测

改动后至少跑通：

```powershell
cd mcp
node --check server.js
npm run test:snapshot   # 快照/还原往返，18 项断言
npm run test:eng        # 日志/埋点/工具数
```

涉及布局或样式的改动，`test:snapshot` 必须全绿；它覆盖了 `metaData.sig` 重算和对象键顺序变化这两个已知误报来源。

## 代码约定

- `server.js` 只放工具定义；公共逻辑放 `lib/`
- 所有写入工具必须先在 `.state/layout-backups`（布局/样式）或 `.state/code-backups`（代码）留快照
- 校验逻辑的注释写清「为什么」，不要只写「做了什么」
- 不要把站点相关的具体 id 写进源码或文档

## 新增工具的检查清单

1. 用 `zod` 定义参数，并写清每个参数的用途
2. 描述里说明该工具的副作用与回滚方式
3. 写入前留快照，返回值带上 `backupFile`
4. 只读工具不要修改任何状态（尤其不要用写入工具去「探测」属性）
5. 在 `skill/SKILL.md` 的工具矩阵里补一行
6. 若发现了新的编译器/API 限制，写进 `skill/references/compat-cheatsheet.md`

## 提交

```
feat: 一句话说明新增能力
fix: 一句话说明修了什么
docs: 文档变更
test: 只改测试
```

提交前确认 `git status` 里没有 `.state/`、`node_modules/`、任何 token。

## 报告问题

请附上：

- 报错原文（完整堆栈）
- `wix_status` 的输出
- 画布宽度（`wix_sections_audit` 返回的 `canvasWidth`）
- 复现步骤

多数「样式不生效」「区块重叠」「高度对不上」都能在
`skill/references/compat-cheatsheet.md` 找到实测原因，提问前先查一遍。
