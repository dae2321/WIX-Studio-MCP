# 权限分级与安全策略

## 权限分级

| 级别 | 允许内容 | 是否需要确认 |
|---|---|---|
| T0 查看 | 截图、DOM 快照、读代码、读状态栏、切页面查看、切设备预览 | 不需要 |
| T1 查询 | 官方 MCP 只读 GET、文档检索 | 不需要 |
| T2 新建 | 新建页面、新建代码文件（停在未保存） | 用户明确要求“新建/制作” |
| T3 写入 | 保存草稿、`Sync site`、提交代码 | 每次单独确认 |
| T4 发布 | `發佈`、上线、域名、升级 | 默认禁止，需明确指令且二次确认 |
| T5 危险 | 删除页面/文件、覆盖全站文件、改站点结构 | 默认禁止 |

用户本次要求：**只允许查看与制作，不要修改站点**。因此 T3 及以上一律不做。

## 红线动作（永不主动执行）

- 点击 `發佈`、`升級`、`連結網域`。
- IDE 内 `Ctrl+S`、`Sync site`、源代码管理提交。
- 删除页面、删除文件、重命名文件、覆盖已有文件。
- 拖拽组件、双击文字编辑、修改颜色/字体/布局。
- 新建浏览器会话代替用户登录；清除用户 Cookie；修改账号设置。

## 连接架构

- **默认通道：Agent 内置浏览器。** 用 `omni_device_use` + 主世界注入读写 `documentServices`，见 `references/in-app-browser-runbook.md`。
- **MCP 通道：** 客户端授权 `WIX_EMBEDDED_CDP_URL` 时直连内置浏览器（默认优先）；显式 `WIX_BROWSER_MODE=edge` 时才走专用 Edge 的 CDP 9222。
- **Edge 脚本通道：** `scripts/wixctl.mjs` 通过本机 `browser-use` 桥（`browser-mcp.exe`）连接用户已登录的 Edge，仅在显式启用 Edge 时使用。
- 校验：`node scripts/wixctl.mjs list` 应返回 `Microsoft Edge family=edge` 与相关标签页（Edge 通道）。
- 桥路径可用 `WIX_BRIDGE_EXE` 覆盖，默认：
  `%USERPROFILE%\.workbuddy\native-runtimes\browser-use\browser-use\bin\browser-mcp.exe`
- 不使用 Playwright 自建浏览器：会进入 Wix 登录页，既打断用户会话，也无法复用登录态。

## 连接故障处理

| 现象 | 原因 | 处理 |
|---|---|---|
| `NO_BROWSER` | Edge 扩展未连接/未启用 | 让用户确认 Edge 已打开、扩展已启用，再重试 `list` |
| 标签页列表缺少 Wix | 标签被关闭或在其他窗口 | `node scripts/wixctl.mjs open ide` 打开只读 IDE 标签；编辑器标签请用户手动重开 |
| `CLAIM_FAIL` / `TAB_LOST` | 标签已关闭或被占用 | 重新 `list`，不要反复重试同一条命令 |
| `browser-mcp` 不存在 | 桥未安装或路径变化 | 设置 `WIX_BRIDGE_EXE`，或改用 Trae「浏览器控制」插件 |

## 剪贴板安全

- `read` / `copyall` 会先把剪贴板写成哨兵值 `__WIX_CLIP_EMPTY__`，再执行复制；这会**短暂覆盖用户剪贴板**。
- 复制完成后内容会落入项目 `.tmp/`；不要读取与站点无关的剪贴板内容。
- 只在必要时使用；不要在高频循环中反复覆盖剪贴板。

## 误触与恢复

- 出现“是否离开网站？”：按 `Esc` 停留，绝不选择“离开”。
- 编辑器标签丢失：让用户从 Wix 后台重新打开，不要自行创建 `editorSessionId`。
- 误选中组件：按 `Escape` 取消选中，不触发任何拖拽或属性修改。
- 误开面板：按 `Escape` 或点相同图标关闭，不要点“应用/保存”。

## 汇报要求

每次任务结束必须说明：

1. 查看了哪些页面/文件；
2. 截图与导出文件路径；
3. 是否发生任何写操作（默认“无”）；
4. 若用户要求过“制作”，列出停留在未保存状态的内容，等待确认。
