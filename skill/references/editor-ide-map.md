# 编辑器 / IDE 通道地图与选路表

一个 MCP、三条通道，同一个 CDP 连接。**不要并行接两个 Browser MCP**（原因见文末「抢焦点风险」）。

| 通道 | 实现 | 能力性质 |
|---|---|---|
| API 通道 | `documentServices`（ds） | 精确、幂等、可批量、返回结构化数据 |
| UI 通道 | Playwright 点 `data-hook` / 文本 | 能做到 API 做不到的界面交互；脆弱、慢 |
| IDE 页面 | `ide.wix-code.com` | 只用于看同步状态、定位文件；代码读写走 fileSystem 更快 |

## 任务 → 通道选路表

| 任务 | 首选 | 备选 |
|---|---|---|
| 查区块高度 / 留白 / 重叠 | `wix_sections_audit` | `wix_measure` |
| 改区块高度 / 宽度 / 间距 | `wix_update_responsive_layout` | UI 拖拽（不推荐） |
| 改文字内容 | `wix_set_text` / `components.data.update` | UI 双击编辑 |
| 改字号 / 颜色 / 行高 | `wix_css_set` 或 `wix_set_text_style` | UI 右侧样式面板 |
| 插入区块 | `wix_insert_section_after` | UI「新增區塊」面板 |
| 删除区块 | `wix_set_section_visible(false)` | `wix_delete_component` |
| 切换断点 | `wix_set_breakpoint`（点 UI 钩子） | — |
| 调画布宽度 | `wix_set_canvas`（改窗口尺寸） | — |
| 上传图片 | 先开媒体管理器，再 `wix_ui_set_files` | `wix_set_image`（已有媒体 URL） |
| 关闭弹窗 / 面板 | `wix_ui_close_overlays` | `wix_ui_click` 指定关闭按钮 |
| 找不到按钮 | `wix_ui_list_hooks`（动态枚举） | 截图肉眼找 |
| 读 / 改代码 | `wix_read_code` / `wix_code_apply` | IDE 页面手改 |
| 看同步状态 | IDE 页面（只读） | — |
| 发布 | `wix_publish`（带体检闸门） | UI 点「發佈」（不推荐） |

## API 做不到、必须走 UI 的

- **切换断点**：`deviceType.set('MOBILE')` 只改内部标记，画布宽度不变，必须点 `breakpoint-320-750` 等按钮
- **调整画布宽度**：只能改浏览器窗口尺寸
- **打开 / 关闭面板、上传媒体**：媒体管理器是独立 iframe
- **拖拽排序、对齐参考线**
- **首次登录授权、验证码**
- **编辑器弹窗交互**（发布成功、升级提示、离开确认）

## UI 做不到、必须走 API 的

- **读画布内组件结构**：画布在跨域 iframe 里，UI 层读不到组件树
- **像素级尺寸 / 间距**：UI 面板只给输入框，拿不到真实计算值
- **批量与幂等操作**：UI 点击无法保证一次成功、无法回滚
- **读写 global.css**：UI 手动改容易漏、无法 diff
- **跨文件代码搜索**

## 实测可用的 UI 钩子

```
断点      breakpoint-1001-up / breakpoint-751-1000 / breakpoint-320-750
断点菜单  main-bar-item-BREAKPOINTS / open-edit-breakpoints-button
缩放      main-bar-item-ZOOM / zoom-bar-button / zoom-value / reset-zoom
发布      data-hook 含 "publish"（按钮文本「發佈」）
```

界面里 `data-hook` 总数约 250 个，用 `wix_ui_list_hooks({filter:"..."})` 现场枚举，不要硬编码。

## 标准自检顺序（每次开始操作前）

1. `wix_ui_panel_state` → 断点是否正确、有无弹窗、画布宽度多少
2. 有弹窗 → `wix_ui_close_overlays`
3. 断点不对 → `wix_set_breakpoint({device})`（会先展开 BREAKPOINTS 面板再点，并回读 deviceType 校验）
4. 画布宽度不是 1485 → `wix_set_canvas`
5. 量测 → `wix_sections_audit` / `wix_measure`
6. 截图 → `wix_shot_section`（只要画布）或 `wix_ui_shot_window`（要界面）

## 抢焦点风险（为什么只用一个 MCP）

多个 MCP 同时连 `9222` 会抢同一个浏览器上下文，实测后果：

- 编辑器标签被关闭（一次会话内发生过 3 次，每次都要 `wix_reopen_editor`）
- 发布成功弹窗挡在画布上，截图截到的是弹窗
- `tabs_claim` 报 “tab does not exist”，因为 tab id 会重排

所以：UI 能力直接做进 `wix_studio` 这一个 MCP，用 `wix_ui_*` 前缀与 API 能力区分。

## 浏览器为什么不能「用完就关」（重要）

`connectOverCDP` 的 `browser.close()` **只断开 Playwright 与浏览器的连接，不会杀掉 Edge 进程**（已实测验证）。但下面三件事会真的让浏览器消失，看起来就像「用完就被关掉」：

1. **`wix_publish` 之后 Wix 会关掉编辑器标签。** 如果它是 Edge 里唯一的标签，Edge 会连窗口一起退出，9222 端口随之消失，下次必须重启浏览器并重新登录。
   → 已修：`connect()` 会补一个空白**守护标签**，发布后也会检查并在标签清零时补回。
2. **MCP 进程自身频繁重启。** 只要客户端换会话或断流，进程就以 `stdin.end` 退出；历史上一天重启过 150+ 次。进程退出点绝不能调 `browser.close()` / `kill()`，否则会连带杀掉用户已登录的浏览器。
   → 已修：`shutdown()` 显式只断连接、保留浏览器，并打日志 `process.shutdown.browser_kept`。
3. **空闲 15 分钟的 `cdp.idle.detached`。** 它只丢弃本进程的连接引用，不关闭页面、不关闭浏览器。
   → 已修：日志与注释明确语义，禁止在此处调用任何 page/context/browser 的 close。

排查「浏览器没了」时按此顺序确认：`curl 127.0.0.1:9222/json/version` 是否有响应 → 日志里最后一条是 `process.shutdown` 还是 `browser.keeper` → 是否有其他 MCP 也在连 9222。

## IDE 页面的定位

`ide.wix-code.com` 里的文件读写**不需要也不建议**通过 UI 驱动——`ds.wixCode.fileSystem` 更稳、可 diff、可备份。
IDE 页面只在两种场景有用：

1. 确认 `Sync site` 同步状态（只读观察）
2. 用户在 IDE 里手动改了东西，需要我核对实际内容

驱动 IDE 页面时会导航离开编辑器标签，**不要点编辑器里的「在 Wix IDE 中編碼」按钮**（会弹「是否离开网站」并可能丢未保存改动）。需要时用 `tabs_new` 另开标签。
