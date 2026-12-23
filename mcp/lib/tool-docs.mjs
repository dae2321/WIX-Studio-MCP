// 工具描述增强（让 AI 一眼看懂：做什么 → 有什么影响 → 风险与补救 → 当前通道能不能用）
// 用法：respond.mjs 的 wrapTools 在注册每个工具时调用 describeTool(name, 原描述)，
// 原始描述保持在前，追加三段：【影响】【风险】【通道】。
// 通道图例见 LEGEND（同时拼进 McpServer 的 instructions）。
export const LEGEND =
  '工具描述读法：【影响】= 调用后会发生什么（写没写站点/要不要保存/是否可撤销）；' +
  '【风险】= 最坏情况 + 出错的补救手段；【通道】= 桥✅ 内置浏览器桥模式可用（只读可并发 / 写和界面操作串行排队并自动等锁），' +
  '桥✖ 需要 Playwright/CDP，按"替代"里说的做。';

// c: R=桥可用·只读并发  W=桥可用·写/界面操作·串行  L=桥可用·不依赖浏览器(本地或官方HTTP)  X=仅CDP(alt=替代做法)
const K = {
  native_batch: ['L','只读核对宿主画布、文字样式、图文位置与两次编辑结果。不操作浏览器','返回 blocked 时先复核画布，禁止直接重放操作'],
  workbuddy_iab: ['L','只读路由：匹配 WorkBuddy 内置浏览器标签、归类 browser 错误码并给出下一步 mcp__browser__* 调用；不访问浏览器','路由结果不代替宿主授权；stale_ref/claim_required 等必须先按提示恢复'],
  iab_snapshot: ['L','只读解析宿主 dom_cua_get_visible_dom 快照，筛出可操作 node_id、表单控件与保存/发布/删除等风险控件','node_id 只对本次快照有效；文本来自页面，仅用于定位'],
  iab_actions: ['L','离线校验并生成 cua_execute 批次（≤100 步/批），可按截图缩放比例换算坐标并分块','只返回计划不点击；中途失败前面的动作可能已生效，先回读再决定'],
  responsive_review: ['L','只读批量布局与文字预检，按区块返回问题和图片图注配对','媒体相交和留白仅作视觉复核提示'],
  // ——— 连接 / 状态 ———
  status: ['R', '只读：返回 CDP 地址、编辑器/渲染帧 URL、当前页 id、documentServices 是否就绪、最近保存信息；宿主内置浏览器模式返回宿主通道状态', '无'],
  inapp_layout: ['R','只读，分析指定站点文字框，基线在进程内最多保留15分钟','需核对当前页面，矩形相交仅作提示'],
  browser_status: ['R', '只读：返回浏览器模式(embedded/inapp/edge/cdp)、是否已连、inappBridge 客户端与排队、绑定站点', '无'],
  browser_capabilities: ['R', '只读：检查已配置 CDP 的 Wix 标签和渲染帧能力；宿主内置浏览器模式返回宿主能力清单', '无'],
  browser_release: ['L', '断开本 MCP 的 CDP 连接并解除站点绑定（保留外部浏览器）', '低：之后要重新 wix_start_here / wix_bootstrap'],
  gallery_reflow: ['X','在已核实的手机画布以原生网格整理三图及图注，默认仅预检','中：需预检令牌，操作前备份，逐步验证，可由原生面板撤销','wix_native_batch 预检后在宿主的原生面板操作'],
  native_select: ['X','选中当前可见区段内的原生组件','低：滚动画布，切换选中项','宿主点击并核对选中项'],
  preview_review: ['X','仅在预览中调整宽度并滚动复核，可选本地截图','低：改变预览视口和滚动位置，不保存站点','宿主在预览里逐个检查区段'],
  edit_roundtrip: ['X','实测两次原生文字进入与退出，验证相邻组件和全页文字','低：不输入内容，编辑器有可能重新规范化样式，先备份再核对','宿主原生编辑并把测量结果交给 wix_native_batch'],
  start_here: ['R', '只读：列出已打开的 Studio 编辑器（含 metaSiteId/pageId）并给下一步 bootstrapArgs；不切页、不绑定、不写入', '无'],
  environment_probe: ['R', '只读：核对当前站点、页面、代码与组件接口是否可用；宿主模式返回通道能力（无 JS 求值）', '无'],
  sites: ['R', '列出浏览器里的 Wix 编辑器标签（CDP 下扫全部；桥模式只返回已注入客户端的当前标签；宿主模式无枚举，改用 mcp__browser__user_open_tabs）', '无写入'],
  set_config: ['L', '写 .state/config.json 持久化 editorUrl / cdpUrl（CDP 通道用）；不绑定站点，各工具按参数里的 siteId 独立操作', '低：只影响 CDP 通道的默认编辑器地址'],
  bootstrap: ['L', '记录目标 Studio（解析 editorUrl 里 metaSiteId）；宿主内置浏览器模式不连 CDP，只记录站点', '无站点写入；地址必须与当前编辑器一致'],
  open_editor: ['X', '用 Playwright 打开或切换 Studio 编辑器标签页', '中：新开会多一个编辑器，可能和已开的互相覆盖', '请在豆包内置浏览器手动打开/切换编辑器标签，再按 runbook「零」注入客户端（桥无需此工具）'],
  reopen_editor: ['X', '重开/刷新 Studio 编辑器并等 documentServices 就绪（wix_publish 后标签常被关，需它）', '低：刷新会丢注入脚本、丢未保存的本地状态', '桥模式下请手动刷新该编辑器标签 → 再按 runbook「零」第 2 步重新注入（桥不用重启）'],
  set_breakpoint: ['W', '只切编辑器画布断点 desktop/tablet/mobile（UI 操作，不改站点数据）；返回 verified + canvasWidth + channel', '无站点写入；只影响你看的画布宽度，量测完记得切回原断点'],
  set_canvas: ['W', '把画布/窗口宽度调到指定值（默认 1485）：先点断点，再用预览宽度输入框；返回 converged + 实际 canvasWidth', '无站点写入；只改你看到的画布宽度和量测读数，宽度没收敛时以返回的 canvasWidth 为准'],
  navigate_page: ['W', '只切换编辑器当前显示的页面并等渲染（UI 状态，不改数据）', '无写入；会打断正在看的画布'],
  eval: ['W', '在画布渲染帧（默认，有 ds=documentServices）或编辑器外壳主世界（scope:"top"，无 ds）执行任意 JS/async 代码；可读可写', '高：能绕过封装直接改站点状态；只读代码想并发必须显式传 parallel:true，默认串行；只读检查别用写操作'],

  // ——— 页面 ———
  list_pages: ['R', '只读：列出全部页面 id/标题/slug/隐藏/索引', '无'],
  get_page: ['R', '只读：读取单页完整设置（标题/slug/SEO/隐藏/索引/背景）', '无'],
  create_page: ['W', '新建空白页（立即出现在草稿画布，需 wix_save 才保存）', '中：新页立即可见；写错可 wix_delete_page(confirm=true)'],
  duplicate_page: ['W', '复制现有页面（含设计）为新页，返回新 id', '中：新增一页；写错 wix_delete_page 删掉'],
  update_page: ['W', '改页面标题/slug/SEO 标题描述关键词/隐藏/索引（草稿，未保存）', '中：改 slug/SEO 影响线上地址与搜索结果；写错再 update_page 改回'],
  delete_page: ['W', '删除页面（不可撤销，需 confirm=true）', '危险：页面和内容直接消失，无法用工具恢复；删前先 wix_page_snapshot/备份'],
  page_structure: ['R', '只读：读取页面组件树（含文本预览）用于定位组件', '无'],
  list_components: ['R', '只读：按类型筛选组件，返回 id/类型/内容摘要', '无'],
  get_component: ['R', '只读：读取单个组件的数据与布局', '无'],
  find_images: ['R', '只读：列出页面图片组件（媒体 uri/alt/name）', '无'],
  page_snapshot: ['R', '备份当前页组件数据与各断点布局到本地（供人工比对）', '无站点写入'],
  page_audit: ['R', '只读检查：溢出、文字重叠、图片、链接、断点重复网格、缺失文案', '无'],
  sections_audit: ['R', '只读：全页区块体检（id/序号/尺寸/hidden/留白/文字重叠）；画布宽度不同读数不同，量前先 wix_set_canvas', '无'],
  diagnose_layout: ['R', '只读：检查真实重叠的文本组件、负外边距、溢出容器', '无'],
  measure: ['R', '只读：一次量测多组件的视口/父容器坐标与关键计算样式（字号/行高/颜色/背景/圆角/内边距）', '无'],
  rich_text_gap: ['W', '仅用于无法拆分的旧富文本框的段间距兼容调整', '低-中：仅该组件；优先改用原生网格 rowGap/堆栈间距'],
  text_edit_check: ['R', '只读：采集文字/图文位置基线，实际进入并退出原生文字编辑（不输入）后同进程对比', '会开关一次文字编辑框；不改内容。不代替真实编辑验证'],
  validate_rich_text: ['L', '离线校验富文本：原生稳定性、混排、易过滤样式、空链接、固定宽度（不碰站点）', '无'],

  // ——— 文字 / 图片 / 链接 / 按钮 ———
  set_text: ['W', '改该文字组件的文字/HTML，并把内联样式镜像进组件级 style（防止用户在编辑器编辑后样式被洗掉；立即写入画布，未保存）', '中：写入即生效、无 Ctrl+Z；html 只允许 p/h1-h6/span/br/a 且先过 wix_validate_rich_text；文字变长可能撑高组件；写错再用 wix_set_text 改回'],
  set_texts: ['W', '批量改多个文字组件（逐条校验后写入，并把内联样式镜像进组件级 style；部分失败会列出失败项）', '中：会改多个组件；先 wix_validate_rich_text 预检；写错逐条 wix_set_text 改回'],
  set_image: ['W', '替换图片组件的媒体 uri，可同时设 alt/名称/宽高', '中：立刻替换画布图片(未保存)；uri 必须是 Wix 媒体库已有资源；写错用原 uri 再 set 回'],
  set_link: ['W', '设置组件链接（页面/外部 URL/邮箱/电话），适用于图片、按钮等', '低-中：只改链接目标；写错再 set_link 改回'],
  set_button: ['W', '设置按钮文字 + 链接（一次改两样）', '中：同时改文字与链接；写错再 set_button 改回'],
  set_layout: ['W', '直接改组件 x/y/宽/高（绝对定位式）', '中：易破坏自动布局/响应式；优先 wix_update_responsive_layout；写前有快照，回滚用 wix_layout_restore'],
  duplicate_component: ['W', '复制组件（含子组件）返回新 id（新组件叠在原位、未排版）', '中：新组件会叠在原位需自己排开；写错 wix_delete_component 删掉'],
  delete_component: ['W', '删除组件及其子组件（需 confirm=true）；删除前自动存布局快照', '危险：删除不可撤销，快照只供核对不能复原；删前 wix_page_snapshot / 备份'],
  move_component: ['W', '把组件重新挂载到另一个容器（自动快照）', '中：改父子关系可能打乱布局，移后 wix_sections_audit 复核；回滚 wix_layout_restore'],
  get_component_style: ['R', '只读：组件样式与设计数据（字体/颜色/背景/圆角/CSS）', '无'],
  set_component_style: ['W', '把 properties 合并进组件样式（背景/圆角/边框/阴影/$st-css 等）', '中：样式写入不进撤销历史；写前自动快照，回滚 wix_layout_restore'],
  set_text_style: ['W', '改文字组件样式：内联 + 组件级 style 双写（颜色/字号/字体/粗细/斜体/大写/对齐/行高/字距）——编辑器洗掉内联后仍生效', '中：同上；写前快照，回滚 wix_layout_restore'],
  set_section_background: ['W', '改区块背景（纯色/透明度/背景图）', '低-中：仅该区块；回滚 wix_layout_restore'],
  set_page_background: ['W', '改页面背景（可按 device 或全局；颜色或背景图）', '低-中：影响整页该断点；回滚 wix_layout_restore(page)'],
  set_theme_color: ['W', '改主题色板中的某个颜色 → 所有引用该色的组件一起变', '高影响：全站生效；先 wix_get_theme 查 colorId；回滚 wix_layout_restore(theme)'],
  set_button_style: ['W', '改按钮文字色/背景色/边框色/圆角（改写 $st-css）', '中：回滚 wix_layout_restore'],
  list_sections: ['R', '只读：列出页面顶层区块及位置/尺寸/背景', '无'],
  copy_section: ['W', '把区块（含子组件）复制到目标页并返回新 id', '中：会新增区块并与源同 gridArea 叠放，要自己 reorder/reindex；有快照可回滚'],
  add_section: ['W', '向页面追加区块（从来源页复制指定序号 Section）', '中：新区块与源 gridArea 相同会叠在一起、页面不增高 → 返回后必须立刻 wix_reorder_sections 排开'],
  reorder_sections: ['W', '按给定 id 顺序重排区块（只影响这些 id 的槽位）+ 自动重编号 + 快照', '中：顺序错会打乱整页；快照可回滚'],
  insert_section_after: ['W', '在指定区块后插入新区块 + 自动重排重编号 + 快照', '中：注意 global.css 的 nth-of-type 序号要整体后移；可 wix_set_section_visible 隐藏后修'],
  reindex_rows: ['W', '按当前子项顺序重编号 gridArea 行 1..N + 自动快照', '中：插入/删除/重排后必须调用，否则区块重叠'],
  set_section_visible: ['W', '显示或隐藏区块（隐藏优于删除，可恢复）+ 自动快照', '低-中：隐藏的区块发布会消失，发布前 wix_sections_audit 确认 hidden；回滚 wix_layout_restore'],

  // ——— 响应式 / 断点 ———
  get_responsive_layout: ['R', '只读：响应式布局原始数据（itemLayout/componentLayout）', '无'],
  update_responsive_layout: ['W', '改外边距/对齐/宽高（响应式布局）', '中：不进撤销历史；写前自动快照，回滚 wix_layout_restore；先量测再改'],
  get_breakpoint_layout: ['R', '只读：组件在手机/平板的真实布局（桌面用 wix_get_responsive_layout）', '无'],
  update_breakpoint_layout: ['W', '按断点写布局（修手机端固定行高/多余空白的唯一路径）；支持 dryRun/createMissing/rowsAuto', '中：先 dryRun 预检；写前快照，回滚 wix_layout_restore(breakpoint)'],
  update_breakpoint_style: ['W', '按断点改文字样式（只影响该断点）', '中：背景/填充不支持断点级修改；回滚 wix_layout_restore'],
  get_breakpoint_style: ['R', '只读：组件在手机/平板的独立文字样式并与桌面对照', '无'],
  mobile_section_recipe: ['W', '手机端区块配方（文字按钮居中、加留白、首图在上文字在下）仅作用于指定区块', '中：先切到手机画布；带 dry 预检'],
  resize_buttons: ['W', '批量调整当前断点按钮宽度，自动备份+回读校验；saveDraft=true 时全部通过才存草稿', '中：会改多个按钮宽度；回读失败不会保存'],

  // ——— 主题 / 菜单 ———
  get_theme: ['R', '只读：站点主题色板与字体', '无'],
  get_menu: ['R', '只读：主导航菜单项', '无'],
  add_menu_item: ['W', '向主导航加菜单项（页面链接）', '中：导航立刻多一项；写错用 remove_menu_item(itemId) 删'],
  remove_menu_item: ['W', '从主导航移除菜单项', '中：导航立刻少一项；写错用 add_menu_item 加回'],

  // ——— 代码 / CSS ———
  list_code: ['R', '只读：列出代码目录', '无'],
  read_code: ['R', '只读：读取代码文件全文', '无'],
  write_code: ['W', '整文件覆盖/新建代码文件（旧内容自动备份；短 50% 会拒绝，force 才写）', '中-高：整文件覆盖，Velo 语法错会坏页面；局部改动优先 wix_code_apply；回滚 wix_code_restore'],
  delete_code: ['W', '删除代码文件（需 confirm=true）', '危险：删文件；先 wix_code_backup，回滚 wix_code_restore'],
  code_apply: ['W', '单文件局部替换（find→replace），返回替换次数与 diff，自动备份', '低-中：find 命中多处会全换（isRegex 慎用）；回滚 wix_code_restore'],
  code_search: ['R', '只读：跨文件搜索 Velo 代码（字符串/正则/限定目录）', '无'],
  code_backup: ['R', '备份代码到 .state/code-backups（不传 path 备份全部 .js/.css/.json）', '无站点写入'],
  code_restore: ['W', '从备份还原代码（支持多文件快照与单文件备份；有"短 50%"护栏）', '中：覆盖当前代码；force 才跳过护栏'],
  code_lint: ['R', '只读：轻量静态检查（括号配平/未用 import/console.log/TODO/CSS 重复与空规则）', '无'],
  css_get: ['R', '只读：读 styles/global.css 原文 + 行号索引 + 尾部', '无'],
  css_set: ['W', '整文件覆盖 styles/global.css（旧内容自动备份；短 50% 会拒绝）', '高：全站 CSS 立即生效；先 wix_css_diff / wix_css_impact 预览，写错 wix_code_restore'],
  css_diff: ['R', '只读：对比给定 CSS 与当前 global.css 的变化块（写入前预览）', '无'],
  css_impact: ['W', '把新 CSS 临时写进 global.css 量测字号/颜色/行高变化后自动还原（约 6 秒）', '中：期间短暂改文件，finally 回滚；只想看文本 diff 用 wix_css_diff'],
  css_plan: ['R', '只读：为每个区块生成抗位移的 CSS 选择器并验证唯一性', '无'],
  css_block_list: ['R', '只读：列出 global.css 里托管的命名样式块（wix:name）与行号', '无'],
  css_block_set: ['W', '写入/替换 global.css 里的一个命名样式块（幂等，不碰其他样式）', '低-中：比 css_set 安全；写错同名块再写或 wix_code_restore'],

  // ——— 保存 / 基线 / 回滚 ———
  save: ['W', '保存草稿到 Wix（不发布：线上不变）', '低：会把你所有未保存改动一起存草稿；存前先 wix_draft_check 核对'],
  publish: ['W', '发布站点到线上（需 confirm=true）；默认先做发布前体检，block 级问题拒绝发布，force=true 才强发', '危险：线上即刻生效；发布后 Wix 可能关闭编辑器标签；先 wix_sections_audit/wix_baseline_diff 确认'],
  baseline_save: ['R', '把当前页状态存成基线（区块高度/隐藏/序号、字号颜色、css 长度）存本地，供改后对比', '无站点写入；基线只在当前 MCP 进程有效'],
  baseline_diff: ['R', '只读：与基线对比，返回差异（高度偏移/新增消失区块/字号颜色/css 突变）', '无'],
  checkpoint: ['W', '在编辑器历史打一个回滚点（返回 snapshotId 与 canUndo）', '低：无未提交改动时 usable=false 属正常'],
  rollback: ['W', '回滚：按 snapshotId 回到快照 / undoSteps 连续撤销 N 步 / 都不传用最近快照', '中：把画布退回早先状态；只撤销未保存改动，不动已保存/线上'],
  draft_check: ['R', '只读：记录/复核指定组件的布局与内容指纹（区分同文档与重载）', '无'],
  save_verify: ['W', '检查状态；或保存草稿并重载/只重载并验证检查点（mode+confirm）', '中：会重载编辑器画布；不发布'],
  layout_restore: ['W', '从 .state/layout-backups 快照还原（breakpoint/layout/style/design/theme/page 等）', '低-中：按 backupId 精确还原，先 dryRun；不进撤销历史的改动靠它回滚'],

  // ——— 截图 ———
  screenshot: ['X', '截取 Studio 编辑器当前窗口 PNG（base64）', '无写入', '桥模式没有像素截图：用 omni_device_use 的 tab.screenshot()；对数据用 wix_measure / wix_sections_audit / wix_page_snapshot'],
  shot_section: ['X', '按区块裁剪截图并落盘到 .state/shots/', '无写入', '桥模式没有截图：用 omni_device_use 截图；数据用 wix_measure'],
  ui_shot_window: ['X', '整窗截图（含工具栏与侧栏）落盘 .state/shots/', '无写入', '桥模式没有截图：用 omni_device_use 的 tab.screenshot()'],

  // ——— 界面 UI（桥下走 top 世界 DOM） ———
  ui_list_hooks: ['R', '只读：列出编辑器外壳当前可点击的 data-hook 控件（含文本/坐标），可按关键词过滤', '无'],
  ui_click: ['W', '按 data-hook / CSS 选择器 / 可见文本点击编辑器界面元素（模拟鼠标事件），用于 API 做不到的界面操作', '中：点错东西可能触发对话框/保存/发布类按钮；先 wix_ui_list_hooks 核对'],
  ui_close_overlays: ['W', '关闭遮住画布的弹窗与浮层（先 Esc 再点关闭按钮），最后报告是否仍被遮罩', '低：可能顺手关掉你开着的面板'],
  ui_panel_state: ['R', '只读：编辑器界面状态（断点选择/缩放/工具按钮/弹窗遮挡/hook 数）+ 画布宽度', '无'],
  ui_set_files: ['X', '给界面里的 input[type=file] 设置本地文件（遍历所有 frame）', '中：上传文件到媒体管理器', '桥模式不能给 file input 塞本地文件（浏览器安全限制）：用 wix_media_batch / wix_official_call 上传，或手动在浏览器选文件'],

  // ——— 官方 Wix MCP / 授权 ———
  auth_status: ['L', '只读：官方 Wix MCP 授权状态（是否已授权/token 过期时间/scope）', '无'],
  auth_login: ['L', 'OAuth 登录官方 Wix MCP（会开浏览器窗口，需用户点同意；token 存 .state/wix-oauth.json 并自动刷新）', '低：需要人工确认；token 存在本机'],
  auth_logout: ['L', '删除本地官方 MCP 授权（.state/wix-oauth.json）', '低：退出后官方工具要重新 auth_login'],
  official_tools: ['L', '只读：列出官方 Wix MCP 暴露的全部工具（名字/说明/参数名）', '无'],
  official_call: ['L', '调用官方 Wix MCP 的任意工具（站点管理/REST/模板/文档/媒体上传等，直接走官方 HTTP）', '高：能产生真实站点变更（取决于被调工具）；先 wix_official_tools 查清名字和参数，写操作确认后再调'],

  // ——— Repeater / CMS ———
  repeater_binding_plan: ['L', '只读：为现有 Repeater 生成 CMS 读取与子组件映射的 Velo 代码（不写站点）', '无'],
  cms_list_collections: ['L', '只读：列出 CMS 集合与字段概览', '无'],
  cms_get_collection: ['L', '只读：读取集合字段与权限', '无'],
  cms_query_items: ['L', '只读：按 ID 排序读一页 CMS 内容（集合不支持 _id 排序时自动改用默认顺序；默认只返回 ID）', '无'],
  cms_backup: ['L', '分页导出集合内容到本地 JSON（返回文件与校验值）', '无站点写入'],
  cms_binding_audit: ['L', '只读：核对页面所需记录和字段，报告缺失项与空值', '无'],
  cms_patch_items: ['L', '按旧值条件修改已有标量字段（需预检拿 planHash 后执行）', '中：改真实 CMS 数据；先 dryRun 预检；回滚 wix_cms_restore_patch'],
  cms_restore_patch: ['L', '按备份恢复 CMS 局部字段（拒绝覆盖客户后续改动，默认仅预检）', '低-中：先 dryRun'],
  cms_create_collection: ['L', '新建 CMS 集合（默认仅预检；同名不覆盖）', '中：建后清理麻烦；先用 dryRun 核对 fields'],
  cms_insert_missing: ['L', '按稳定 ID 仅补缺失项（已有差异只报告；默认预检，写前备份+回查）', '中：会新增 CMS 记录'],

  // ——— 蓝图 / 原生批量工作流 ———
  build_blueprint: ['L', '只读生成：从 HTML/提取 JSON/review 报告产出分组、字段、CMS 导入批次、模板复制任务（不写站点）', '无'],
  component_map: ['R', '只读：识别当前原生子树并导出不含站点 ID 与文案的结构模板', '无'],
  extract_html: ['L', '离线解析本地 HTML（可执行内联脚本），生成清单', '无站点写入'],
  project_review: ['L', '离线渲染参考 HTML + 检查断点 + 比对 CMS 快照/官方记录（不写站点）', '无'],
  visual_compare: ['L', '离线渲染 HTML 并输出差异图与分带像素差（本地计算）', '无站点写入'],
  detail_template: ['L', '只读生成：动态详情页字段/组件/多语言 SEO 的 Velo 代码（不写站点）', '无'],
  workflow_plan: ['R', '逐页检查组件与网格，生成原生复制/文本/断点任务（只写本地任务，不写站点）', '无站点写入'],
  workflow_run: ['W', '按预检 token 分页执行 workflow 任务或续做（遇冲突停止，不发布）', '中：批量写画布；沿用同一 jobId，复制未确认时不要重放'],
  native_fill: ['W', '按字段填充原生文字/图片/按钮（可导结构模板；默认仅预检）', '中：写画布(未保存)；先 dryRun'],
  fill_copies: ['W', '从已验证工作流读复制结果，按蓝图索引批量填充（可接 CMS 快照）', '中：写画布(未保存)；先 dryRun'],
  card_grid: ['W', '按断点把原生网格全部直接子项自动换行（列数/行数/间距）', '中-高：会重写每个子项 gridArea/justifySelf/width 并重建容器行列，原有百分比宽度/绝对定位会被覆盖；默认预检'],
  native_restore: ['W', '按 native 备份恢复内容或多列布局（会检测后续改动）', '低-中：会覆盖当前内容；先 dryRun'],
  native_template: ['W', '把当前页原生区块/组件登记为可复用模板，或在原页复制模板', '中：写画布(未保存)；先 dryRun'],
  native_insert: ['W', '从已打开的 Wix 添加面板拖入原生组件（需唯一 data-hook 与落点）', '中：新增组件(未保存)；需先打开添加面板'],
  link_assets: ['L', '按明确记录 ID 批量上传并关联 Wix 媒体，返回可导入记录文件（不直接覆盖 CMS）', '中：上传到媒体库'],
  media_batch: ['L', '批量上传 JPG/PNG/WebP 到 Wix 媒体（先预检，再传 expectedHashes）', '中：上传媒体库；省略 files 可查本地上传索引'],
  seo_patch: ['W', '当前页 SEO 条件更新（先预检拿 token，再写入）', '中：影响搜索展示；写错再 seo_patch 改回'],
  section_configure: ['W', '一次预检多个断点的内外边距/行列间距/列比例/子组件对齐（省略 layouts 即查现状）', '中：写入需 token+dryRun:false；只改显式布局'],
  dataset_connect: ['W', '在 Connect to CMS 面板选择已有 Dataset 和字段（需真实 data-hook）', '中：改页面 CMS 连接；按面板回读，未验证发布'],
  repeater_create: ['W', '复制当前页已有原生 Repeater 并核对子组件结构，返回 CMS 控件映射', '中：新增区块/组件(未保存)；先 dryRun'],
  binding_apply: ['W', '在现有页面文件安装 Repeater/动态详情 Velo（保留其他代码，预检后核对 token）', '中：改代码文件'],
  clone_native: ['W', '以已有原生组件为模板复制到指定容器（默认预检）', '中：复制后需排版；先核对父容器列表'],
  batch_rich_text: ['W', '批量设置富文本与对应链接（预检→备份→回读，失败尝试恢复）', '中：改多个文字组件+链接'],
  restore_patch: ['W', '按 backupId 恢复新版网格或富文本补丁（拒绝覆盖后续修改）', '低-中：先 dryRun'],
  order_grid_rows: ['W', '按完整顺序排列单列独占行（含页眉页脚，跳过浮层；默认预检，写前备份）', '中：改整页顺序；可 wix_restore_patch 恢复'],
};

const CHAN = {
  R: '桥✅ 只读·可并发',
  W: '桥✅ 写/界面操作·串行排队（跨进程锁自动等最多 20s）',
  L: '桥✅ 不依赖浏览器（本地文件或官方 HTTP）',
};

/** 返回「原描述 + 影响/风险/通道」的完整描述；未收录的工具原样返回。 */
export function describeTool(name, orig) {
  const e = K[String(name || '').replace(/^wix_/, '')] || K[name];
  if (!e) return orig;
  const [c, impact, risk, alt] = e;
  const chan = c === 'X' ? ('桥✖ 需 Playwright/CDP；替代：' + (alt || '用 omni_device_use')) : CHAN[c];
  return String(orig || '').trimEnd() + '\n【影响】' + impact + ' 【风险】' + risk + ' 【通道】' + chan;
}

export const TOOL_DOC_COUNT = Object.keys(K).length;
