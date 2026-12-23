# 工具目录（全部 152 个）

这份目录是 `node mcp/cli.mjs list` 的完整镜像，按领域分组。用 `node cli.mjs schema <工具名>` 看参数。
工具的实际可用性由**通道**决定：`wix_browser_status` 返回 `channel:"workbuddy-iab"` 时，宿主浏览器由 `mcp__browser__*` 操作，MCP 侧只能用标为「离线/官方 HTTP」的工具以及 `wix_workbuddy_iab` / `wix_iab_snapshot` / `wix_iab_actions`；依赖 `ds` 的工具（布局、样式、代码、截图等）需要 Edge/CDP 或豆包桥。

通道标记：**R** 只读·可并发（桥模式）；**W** 写/界面操作·串行排队（跨进程锁，最多等待 20s）；**L** 不依赖浏览器（本地计算或官方 HTTP）；**X** 仅 CDP/Edge，宿主模式用对应宿主工具替代。每个工具描述末尾的【影响】【风险】【通道】是更细的说明。

## 通道、连接与状态

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_status` | 只读：返回 CDP 地址、编辑器/渲染帧 URL、当前页 id、documentServices 是否就绪、最近保存信息；宿主内置浏览器模式返回宿主通道状态 | 只读·可并发 |
| `wix_browser_status` | 只读：返回浏览器模式(embedded/inapp/edge/cdp)、是否已连、inappBridge 客户端与排队、绑定站点 | 只读·可并发 |
| `wix_browser_capabilities` | 只读：检查已配置 CDP 的 Wix 标签和渲染帧能力；宿主内置浏览器模式返回宿主能力清单 | 只读·可并发 |
| `wix_browser_release` | 断开本 MCP 的 CDP 连接并解除站点绑定（保留外部浏览器） | 离线/官方 HTTP |
| `wix_start_here` | 只读：列出已打开的 Studio 编辑器（含 metaSiteId/pageId）并给下一步 bootstrapArgs；不切页、不绑定、不写入 | 只读·可并发 |
| `wix_bootstrap` | 记录目标 Studio（解析 editorUrl 里 metaSiteId）；宿主内置浏览器模式不连 CDP，只记录站点 | 离线/官方 HTTP |
| `wix_environment_probe` | 只读：核对当前站点、页面、代码与组件接口是否可用；宿主模式返回通道能力（无 JS 求值） | 只读·可并发 |
| `wix_sites` | 列出浏览器里的 Wix 编辑器标签（CDP 下扫全部；桥模式只返回已注入客户端的当前标签；宿主模式无枚举，改用 mcp__browser__user_open_tabs） | 只读·可并发 |
| `wix_set_config` | 写 .state/config.json 持久化 editorUrl / cdpUrl（CDP 通道用）；不绑定站点，各工具按参数里的 siteId 独立操作 | 离线/官方 HTTP |
| `wix_open_editor` | 用 Playwright 打开或切换 Studio 编辑器标签页 | 仅 CDP/Edge |
| `wix_reopen_editor` | 重开/刷新 Studio 编辑器并等 documentServices 就绪（wix_publish 后标签常被关，需它） | 仅 CDP/Edge |
| `wix_set_breakpoint` | 只切编辑器画布断点 desktop/tablet/mobile（UI 操作，不改站点数据）；返回 verified + canvasWidth + channel | 写/界面·串行排队 |
| `wix_set_canvas` | 把画布/窗口宽度调到指定值（默认 1485）：先点断点，再用预览宽度输入框；返回 converged + 实际 canvasWidth | 写/界面·串行排队 |
| `wix_navigate_page` | 只切换编辑器当前显示的页面并等渲染（UI 状态，不改数据） | 写/界面·串行排队 |
| `wix_inapp_layout` | 只读，分析指定站点文字框，基线在进程内最多保留15分钟 | 只读·可并发 |
| `wix_workbuddy_iab` | 只读路由：匹配 WorkBuddy 内置浏览器标签、归类 browser 错误码并给出下一步 mcp__browser__* 调用；不访问浏览器 | 离线/官方 HTTP |
| `wix_iab_snapshot` | 只读解析宿主 dom_cua_get_visible_dom 快照，筛出可操作 node_id、表单控件与保存/发布/删除等风险控件 | 离线/官方 HTTP |
| `wix_iab_actions` | 离线校验并生成 cua_execute 批次（≤100 步/批），可按截图缩放比例换算坐标并分块 | 离线/官方 HTTP |

## 页面

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_list_pages` | 只读：列出全部页面 id/标题/slug/隐藏/索引 | 只读·可并发 |
| `wix_get_page` | 只读：读取单页完整设置（标题/slug/SEO/隐藏/索引/背景） | 只读·可并发 |
| `wix_create_page` | 新建空白页（立即出现在草稿画布，需 wix_save 才保存） | 写/界面·串行排队 |
| `wix_duplicate_page` | 复制现有页面（含设计）为新页，返回新 id | 写/界面·串行排队 |
| `wix_update_page` | 改页面标题/slug/SEO 标题描述关键词/隐藏/索引（草稿，未保存） | 写/界面·串行排队 |
| `wix_delete_page` | 删除页面（不可撤销，需 confirm=true） | 写/界面·串行排队 |
| `wix_page_structure` | 只读：读取页面组件树（含文本预览）用于定位组件 | 只读·可并发 |

## 组件与文字

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_list_components` | 只读：按类型筛选组件，返回 id/类型/内容摘要 | 只读·可并发 |
| `wix_get_component` | 只读：读取单个组件的数据与布局 | 只读·可并发 |
| `wix_find_images` | 只读：列出页面图片组件（媒体 uri/alt/name） | 只读·可并发 |
| `wix_set_text` | 改该文字组件的文字/HTML（立即写入画布，未保存；不动样式/布局） | 写/界面·串行排队 |
| `wix_set_texts` | 批量改多个文字组件（逐条校验后写入，部分失败会列出失败项） | 写/界面·串行排队 |
| `wix_set_image` | 替换图片组件的媒体 uri，可同时设 alt/名称/宽高 | 写/界面·串行排队 |
| `wix_set_link` | 设置组件链接（页面/外部 URL/邮箱/电话），适用于图片、按钮等 | 写/界面·串行排队 |
| `wix_set_button` | 设置按钮文字 + 链接（一次改两样） | 写/界面·串行排队 |
| `wix_set_layout` | 直接改组件 x/y/宽/高（绝对定位式） | 写/界面·串行排队 |
| `wix_duplicate_component` | 复制组件（含子组件）返回新 id（新组件叠在原位、未排版） | 写/界面·串行排队 |
| `wix_delete_component` | 删除组件及其子组件（需 confirm=true）；删除前自动存布局快照 | 写/界面·串行排队 |
| `wix_move_component` | 把组件重新挂载到另一个容器（自动快照） | 写/界面·串行排队 |
| `wix_validate_rich_text` | 离线校验富文本：原生稳定性、混排、易过滤样式、空链接、固定宽度（不碰站点） | 离线/官方 HTTP |
| `wix_rich_text_gap` | 仅用于无法拆分的旧富文本框的段间距兼容调整 | 写/界面·串行排队 |

## 区块与结构

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_list_sections` | 只读：列出页面顶层区块及位置/尺寸/背景 | 只读·可并发 |
| `wix_copy_section` | 把区块（含子组件）复制到目标页并返回新 id | 写/界面·串行排队 |
| `wix_add_section` | 向页面追加区块（从来源页复制指定序号 Section） | 写/界面·串行排队 |
| `wix_reindex_rows` | 按当前子项顺序重编号 gridArea 行 1..N + 自动快照 | 写/界面·串行排队 |
| `wix_insert_section_after` | 在指定区块后插入新区块 + 自动重排重编号 + 快照 | 写/界面·串行排队 |
| `wix_reorder_sections` | 按给定 id 顺序重排区块（只影响这些 id 的槽位）+ 自动重编号 + 快照 | 写/界面·串行排队 |
| `wix_set_section_visible` | 显示或隐藏区块（隐藏优于删除，可恢复）+ 自动快照 | 写/界面·串行排队 |

## 布局与断点

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_get_responsive_layout` | 只读：响应式布局原始数据（itemLayout/componentLayout） | 只读·可并发 |
| `wix_update_responsive_layout` | 改外边距/对齐/宽高（响应式布局） | 写/界面·串行排队 |
| `wix_mobile_section_recipe` | 手机端区块配方（文字按钮居中、加留白、首图在上文字在下）仅作用于指定区块 | 写/界面·串行排队 |
| `wix_resize_buttons` | 批量调整当前断点按钮宽度，自动备份+回读校验；saveDraft=true 时全部通过才存草稿 | 写/界面·串行排队 |
| `wix_get_breakpoint_layout` | 只读：组件在手机/平板的真实布局（桌面用 wix_get_responsive_layout） | 只读·可并发 |
| `wix_update_breakpoint_layout` | 按断点写布局（修手机端固定行高/多余空白的唯一路径）；支持 dryRun/createMissing/rowsAuto | 写/界面·串行排队 |
| `wix_update_breakpoint_style` | 按断点改文字样式（只影响该断点） | 写/界面·串行排队 |
| `wix_get_breakpoint_style` | 只读：组件在手机/平板的独立文字样式并与桌面对照 | 只读·可并发 |

## 样式、主题与菜单

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_get_component_style` | 只读：组件样式与设计数据（字体/颜色/背景/圆角/CSS） | 只读·可并发 |
| `wix_set_component_style` | 把 properties 合并进组件样式（背景/圆角/边框/阴影/$st-css 等） | 写/界面·串行排队 |
| `wix_set_text_style` | 改文字组件样式（颜色/字号/字体/粗细/对齐/行高/字距） | 写/界面·串行排队 |
| `wix_set_section_background` | 改区块背景（纯色/透明度/背景图） | 写/界面·串行排队 |
| `wix_set_page_background` | 改页面背景（可按 device 或全局；颜色或背景图） | 写/界面·串行排队 |
| `wix_set_theme_color` | 改主题色板中的某个颜色 → 所有引用该色的组件一起变 | 写/界面·串行排队 |
| `wix_set_button_style` | 改按钮文字色/背景色/边框色/圆角（改写 $st-css） | 写/界面·串行排队 |
| `wix_get_theme` | 只读：站点主题色板与字体 | 只读·可并发 |
| `wix_get_menu` | 只读：主导航菜单项 | 只读·可并发 |
| `wix_add_menu_item` | 向主导航加菜单项（页面链接） | 写/界面·串行排队 |
| `wix_remove_menu_item` | 从主导航移除菜单项 | 写/界面·串行排队 |

## 代码与 global.css

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_list_code` | 只读：列出代码目录 | 只读·可并发 |
| `wix_read_code` | 只读：读取代码文件全文 | 只读·可并发 |
| `wix_write_code` | 整文件覆盖/新建代码文件（旧内容自动备份；短 50% 会拒绝，force 才写） | 写/界面·串行排队 |
| `wix_delete_code` | 删除代码文件（需 confirm=true） | 写/界面·串行排队 |
| `wix_code_search` | 只读：跨文件搜索 Velo 代码（字符串/正则/限定目录） | 只读·可并发 |
| `wix_code_apply` | 单文件局部替换（find→replace），返回替换次数与 diff，自动备份 | 写/界面·串行排队 |
| `wix_code_backup` | 备份代码到 .state/code-backups（不传 path 备份全部 .js/.css/.json） | 只读·可并发 |
| `wix_code_restore` | 从备份还原代码（支持多文件快照与单文件备份；有"短 50%"护栏） | 写/界面·串行排队 |
| `wix_code_lint` | 只读：轻量静态检查（括号配平/未用 import/console.log/TODO/CSS 重复与空规则） | 只读·可并发 |
| `wix_css_get` | 只读：读 styles/global.css 原文 + 行号索引 + 尾部 | 只读·可并发 |
| `wix_css_set` | 整文件覆盖 styles/global.css（旧内容自动备份；短 50% 会拒绝） | 写/界面·串行排队 |
| `wix_css_diff` | 只读：对比给定 CSS 与当前 global.css 的变化块（写入前预览） | 只读·可并发 |
| `wix_css_impact` | 把新 CSS 临时写进 global.css 量测字号/颜色/行高变化后自动还原（约 6 秒） | 写/界面·串行排队 |
| `wix_css_plan` | 只读：为每个区块生成抗位移的 CSS 选择器并验证唯一性 | 只读·可并发 |
| `wix_css_block_list` | 只读：列出 global.css 里托管的命名样式块（wix:name）与行号 | 只读·可并发 |
| `wix_css_block_set` | 写入/替换 global.css 里的一个命名样式块（幂等，不碰其他样式） | 写/界面·串行排队 |

## 审计、量测与基线

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_sections_audit` | 只读：全页区块体检（id/序号/尺寸/hidden/留白/文字重叠）；画布宽度不同读数不同，量前先 wix_set_canvas | 只读·可并发 |
| `wix_page_audit` | 只读检查：溢出、文字重叠、图片、链接、断点重复网格、缺失文案 | 只读·可并发 |
| `wix_overflow_audit` | 只读：当前断点逐区块检查子组件出屏/内部横向溢出与页面横向滚动（不依赖截图，三档断点各跑一次） | 只读·可并发 |
| `wix_diagnose_layout` | 只读：检查真实重叠的文本组件、负外边距、溢出容器 | 只读·可并发 |
| `wix_measure` | 只读：一次量测多组件的视口/父容器坐标与关键计算样式（字号/行高/颜色/背景/圆角/内边距） | 只读·可并发 |
| `wix_page_snapshot` | 备份当前页组件数据与各断点布局到本地（供人工比对） | 只读·可并发 |
| `wix_text_edit_check` | 只读：采集文字/图文位置基线，实际进入并退出原生文字编辑（不输入）后同进程对比 | 只读·可并发 |
| `wix_responsive_review` | 只读批量布局与文字预检，按区块返回问题和图片图注配对 | 离线/官方 HTTP |
| `wix_native_batch` | 只读核对宿主画布、文字样式、图文位置与两次编辑结果。不操作浏览器 | 离线/官方 HTTP |
| `wix_baseline_save` | 把当前页状态存成基线（区块高度/隐藏/序号、字号颜色、css 长度）存本地，供改后对比 | 只读·可并发 |
| `wix_baseline_diff` | 只读：与基线对比，返回差异（高度偏移/新增消失区块/字号颜色/css 突变） | 只读·可并发 |
| `wix_draft_check` | 只读：记录/复核指定组件的布局与内容指纹（区分同文档与重载） | 只读·可并发 |
| `wix_save_verify` | 检查状态；或保存草稿并重载/只重载并验证检查点（mode+confirm） | 写/界面·串行排队 |

## 保存、回滚与发布

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_save` | 保存草稿到 Wix（不发布：线上不变） | 写/界面·串行排队 |
| `wix_publish` | 发布站点到线上（需 confirm=true）；默认先做发布前体检，block 级问题拒绝发布，force=true 才强发 | 写/界面·串行排队 |
| `wix_checkpoint` | 在编辑器历史打一个回滚点（返回 snapshotId 与 canUndo） | 写/界面·串行排队 |
| `wix_rollback` | 回滚：按 snapshotId 回到快照 / undoSteps 连续撤销 N 步 / 都不传用最近快照 | 写/界面·串行排队 |
| `wix_layout_restore` | 从 .state/layout-backups 快照还原（breakpoint/layout/style/design/theme/page 等） | 写/界面·串行排队 |
| `wix_restore_patch` | 按 backupId 恢复新版网格或富文本补丁（拒绝覆盖后续修改） | 写/界面·串行排队 |

## 截图与界面操作

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_screenshot` | 截取 Studio 编辑器当前窗口 PNG（base64） | 仅 CDP/Edge |
| `wix_shot_section` | 按区块裁剪截图并落盘到 .state/shots/ | 仅 CDP/Edge |
| `wix_ui_shot_window` | 整窗截图（含工具栏与侧栏）落盘 .state/shots/ | 仅 CDP/Edge |
| `wix_ui_list_hooks` | 只读：列出编辑器外壳当前可点击的 data-hook 控件（含文本/坐标），可按关键词过滤 | 只读·可并发 |
| `wix_ui_click` | 按 data-hook / CSS 选择器 / 可见文本点击编辑器界面元素（模拟鼠标事件），用于 API 做不到的界面操作 | 写/界面·串行排队 |
| `wix_ui_close_overlays` | 关闭遮住画布的弹窗与浮层（先 Esc 再点关闭按钮），最后报告是否仍被遮罩 | 写/界面·串行排队 |
| `wix_ui_panel_state` | 只读：编辑器界面状态（断点选择/缩放/工具按钮/弹窗遮挡/hook 数）+ 画布宽度 | 只读·可并发 |
| `wix_ui_set_files` | 给界面里的 input[type=file] 设置本地文件（遍历所有 frame） | 仅 CDP/Edge |
| `wix_native_select` | 选中当前可见区段内的原生组件 | 仅 CDP/Edge |
| `wix_gallery_reflow` | 在已核实的手机画布以原生网格整理三图及图注，默认仅预检 | 仅 CDP/Edge |
| `wix_preview_review` | 仅在预览中调整宽度并滚动复核，可选本地截图 | 仅 CDP/Edge |
| `wix_edit_roundtrip` | 实测两次原生文字进入与退出，验证相邻组件和全页文字 | 仅 CDP/Edge |

## 官方通道与授权

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_auth_status` | 只读：官方 Wix MCP 授权状态（是否已授权/token 过期时间/scope） | 离线/官方 HTTP |
| `wix_auth_login` | OAuth 登录官方 Wix MCP（会开浏览器窗口，需用户点同意；token 存 .state/wix-oauth.json 并自动刷新） | 离线/官方 HTTP |
| `wix_auth_logout` | 删除本地官方 MCP 授权（.state/wix-oauth.json） | 离线/官方 HTTP |
| `wix_official_tools` | 只读：列出官方 Wix MCP 暴露的全部工具（名字/说明/参数名） | 离线/官方 HTTP |
| `wix_official_call` | 调用官方 Wix MCP 的任意工具（站点管理/REST/模板/文档/媒体上传等，直接走官方 HTTP） | 离线/官方 HTTP |

## CMS

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_repeater_binding_plan` | 只读：为现有 Repeater 生成 CMS 读取与子组件映射的 Velo 代码（不写站点） | 离线/官方 HTTP |
| `wix_cms_patch_items` | 按旧值条件修改已有标量字段（需预检拿 planHash 后执行） | 离线/官方 HTTP |
| `wix_cms_restore_patch` | 按备份恢复 CMS 局部字段（拒绝覆盖客户后续改动，默认仅预检） | 离线/官方 HTTP |
| `wix_cms_binding_audit` | 只读：核对页面所需记录和字段，报告缺失项与空值 | 离线/官方 HTTP |
| `wix_cms_create_collection` | 新建 CMS 集合（默认仅预检；同名不覆盖） | 离线/官方 HTTP |
| `wix_cms_list_collections` | 只读：列出 CMS 集合与字段概览 | 离线/官方 HTTP |
| `wix_cms_get_collection` | 只读：读取集合字段与权限 | 离线/官方 HTTP |
| `wix_cms_query_items` | 只读：按 ID 排序读一页 CMS 内容（集合不支持 _id 排序时自动改用默认顺序；默认只返回 ID） | 离线/官方 HTTP |
| `wix_cms_backup` | 分页导出集合内容到本地 JSON（返回文件与校验值） | 离线/官方 HTTP |
| `wix_cms_insert_missing` | 按稳定 ID 仅补缺失项（已有差异只报告；默认预检，写前备份+回查） | 离线/官方 HTTP |

## 内容流水线与原生批量

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_build_blueprint` | 只读生成：从 HTML/提取 JSON/review 报告产出分组、字段、CMS 导入批次、模板复制任务（不写站点） | 离线/官方 HTTP |
| `wix_component_map` | 只读：识别当前原生子树并导出不含站点 ID 与文案的结构模板 | 只读·可并发 |
| `wix_native_fill` | 按字段填充原生文字/图片/按钮（可导结构模板；默认仅预检） | 写/界面·串行排队 |
| `wix_fill_copies` | 从已验证工作流读复制结果，按蓝图索引批量填充（可接 CMS 快照） | 写/界面·串行排队 |
| `wix_card_grid` | 按断点把原生网格全部直接子项自动换行（列数/行数/间距） | 写/界面·串行排队 |
| `wix_native_restore` | 按 native 备份恢复内容或多列布局（会检测后续改动） | 写/界面·串行排队 |
| `wix_link_assets` | 按明确记录 ID 批量上传并关联 Wix 媒体，返回可导入记录文件（不直接覆盖 CMS） | 离线/官方 HTTP |
| `wix_visual_compare` | 离线渲染 HTML 并输出差异图与分带像素差（本地计算） | 离线/官方 HTTP |
| `wix_project_review` | 离线渲染参考 HTML + 检查断点 + 比对 CMS 快照/官方记录（不写站点） | 离线/官方 HTTP |
| `wix_extract_html` | 离线解析本地 HTML（可执行内联脚本），生成清单 | 离线/官方 HTTP |
| `wix_media_batch` | 批量上传 JPG/PNG/WebP 到 Wix 媒体（先预检，再传 expectedHashes） | 离线/官方 HTTP |
| `wix_detail_template` | 只读生成：动态详情页字段/组件/多语言 SEO 的 Velo 代码（不写站点） | 离线/官方 HTTP |
| `wix_seo_patch` | 当前页 SEO 条件更新（先预检拿 token，再写入） | 写/界面·串行排队 |
| `wix_section_configure` | 一次预检多个断点的内外边距/行列间距/列比例/子组件对齐（省略 layouts 即查现状） | 写/界面·串行排队 |
| `wix_dataset_connect` | 在 Connect to CMS 面板选择已有 Dataset 和字段（需真实 data-hook） | 写/界面·串行排队 |
| `wix_repeater_create` | 复制当前页已有原生 Repeater 并核对子组件结构，返回 CMS 控件映射 | 写/界面·串行排队 |
| `wix_native_template` | 把当前页原生区块/组件登记为可复用模板，或在原页复制模板 | 写/界面·串行排队 |
| `wix_binding_apply` | 在现有页面文件安装 Repeater/动态详情 Velo（保留其他代码，预检后核对 token） | 写/界面·串行排队 |
| `wix_native_insert` | 从已打开的 Wix 添加面板拖入原生组件（需唯一 data-hook 与落点） | 写/界面·串行排队 |
| `wix_clone_native` | 以已有原生组件为模板复制到指定容器（默认预检） | 写/界面·串行排队 |
| `wix_batch_rich_text` | 批量设置富文本与对应链接（预检→备份→回读，失败尝试恢复） | 写/界面·串行排队 |
| `wix_order_grid_rows` | 按完整顺序排列单列独占行（含页眉页脚，跳过浮层；默认预检，写前备份） | 写/界面·串行排队 |
| `wix_workflow_plan` | 逐页检查组件与网格，生成原生复制/文本/断点任务（只写本地任务，不写站点） | 只读·可并发 |
| `wix_workflow_run` | 按预检 token 分页执行 workflow 任务或续做（遇冲突停止，不发布） | 写/界面·串行排队 |

## 逃生舱

| 工具 | 用途 | 通道 |
|---|---|---|
| `wix_eval` | 在画布渲染帧（默认，有 ds=documentServices）或编辑器外壳主世界（scope:"top"，无 ds）执行任意 JS/async 代码；可读可写 | 写/界面·串行排队 |

## 维护

本文件由 `mcp/tests/check-docs.mjs` 校验：每个真实工具都必须出现在这里，文档里提到的工具名也必须真实存在。新增工具后运行 `node mcp/tests/check-docs.mjs ..`（从 mcp 目录用 `npm test` 亦可）。
