# 宿主内置浏览器标签与批量审查

Codex 的专用进程可设 `WIX_AGENT=codex` 和 `WIX_BROWSER_MODE=iab`，WorkBuddy 的专用进程设 `WIX_AGENT=workbuddy` 和 `WIX_BROWSER_MODE=iab`。这个模式只由宿主访问页面。MCP 不探测独立浏览器、不连接其他客户端的桥、不保活或关闭用户标签。豆包工作保留其独立进程与配置，不套用此设定。先看 `wix_browser_status` 的版本和 preferredChannel。旧会话使用的版本可能落后于磁盘，使用同一版本的本地 CLI 运行离线预检，不为更新工具强关浏览器。

两个宿主的差别：Codex 用 `cua_repl` 的 `cua.*` 操作页面，路由工具是 `wix_codex_iab`；WorkBuddy 用 `mcp__browser__*`（browser-use 插件）操作内置浏览器，路由工具是 `wix_workbuddy_iab`，另有 `wix_iab_snapshot` 解析可见 DOM、`wix_iab_actions` 生成 `cua_execute` 批次。WorkBuddy 通道没有任意 JS 求值，本手册里依赖 `frame.locator(...).evaluateAll` 的画布采集只适用于 Codex；WorkBuddy 按 [WorkBuddy 内置浏览器手册](workbuddy-iab.md) 的流程用可见 DOM、DOM 操作、截图和坐标批次作业。

## 网站放行但仍然无法进入

- 分开记录内置浏览器是否在线、宿主是否允许访问该来源、Wix 是否已登录和画布是否可编辑。网站拒绝发生在读取前时，登录状态为未知。只读获得实际页面后才传 hostAccess 为 allowed。用户回复已经授权时，先传 unknown，再在同一通道只读复核一次。
- 宿主拒绝后，在 `wix_start_here` 或 `wix_codex_iab` 传 hostAccess 为 blocked。accessIssue 只接受原因类别，不传原始异常或登录地址。origin-denied 表示来源被拒绝。prompt-unavailable 表示明确无法发起审批。managed-deny 只在宿主明确指出受管理策略时使用。单站允许依然被拒绝时用 rule-still-denied，保留当前进度，不能反复要求用户修改同一设置。
- 浏览器授权由用户和宿主控制。不要改审批策略、重放写入、注册其他来源、请求全局放行或自动刷新。已确认网站规则且仍被拒绝时，核对是否能弹出交互审批，必要时提供不含会话参数的客户端故障摘要。切勿承诺更改 MCP 就能放行。WorkBuddy 的拒绝以错误码返回：把 `{code:"origin_not_approved"|"url_not_allowed"|"interaction_denied", outcome?, retryable?}` 传给 `wix_workbuddy_iab({error})` 得到恢复动作，不要传 `message`。
- 当用户已确认单站允许，宿主又明确提示无法请求审批时，优先说明两者的区别。若客户端提供「请求审批」，可由用户自行切换后复测。在同一个内置浏览器中先读现有编辑器标签。只剩空标签时用已确认的站点编辑链接打开一次，确认页面、断点、可编辑状态和保存提示后续做。无需反复添加域名。单次成功无法证明某个权限选项适用于所有版本。

仅使用宿主已授权的界面操作和只读可见 DOM。一次列出已有内置标签，去掉会话参数，仅保留 id、HTTPS Wix 编辑器路径和 metaSiteId。调用 wix_start_here({browser:"iab",siteId,tabs}) 选择唯一匹配项，旧版本可用 wix_codex_iab({siteId,tabs})；WorkBuddy 用 wix_workbuddy_iab({siteId,browserId,browserInfo,tabs})，未 claim 的标签会返回 claimTab。只要原标签仍有效就复用它。先核对可见的站点、页面、断点和实际宽度，再做 [批量预检和回读](native-batch.md)。页面有对应 WebMCP 时优先使用。遇到站点 WebMCP 配置限制时，保留原标签并用原生面板，避免反复初始化。

连接有三个不同含义。preferredChannel 提示如何开始，connected 只描述本 MCP 进程能否调用独立 CDP 或桥，hostAccess 表示调用者最近观察到的宿主权限。匹配到标签不代表有读写权限。权限报错时向路由传 hostAccess 为 blocked，保留已完成项并停止浏览器操作，不能改走外部浏览器。请用户在宿主中恢复访问，确认后再用原来的授权入口核对实际状态。不得猜测用户已恢复权限。

## 旧版工具目录

当前长驻进程的工具目录不含 wix_codex_iab、wix_workbuddy_iab 或 wix_responsive_review 时，先确认配置中的 Wix 服务目录。在该目录用 node cli.mjs list 检查版本，用 node cli.mjs batch jobs.json 一次运行多个只读请求。不要为了更新工具列表关闭编辑器。CLI 使用独立进程，不能用来续接另一进程的快照。路由传 browser 为 iab，不能把独立连接或其他站点当成当前标签。

## 画布采集

以下 JS 采集只适用于 Codex 的 preview-frame。WorkBuddy 内置浏览器没有 JS 求值：改用 `mcp__browser__dom_cua_get_visible_dom` 读取可见 DOM，交给 `wix_iab_snapshot` 筛选 `node_id`、表单控件和风险控件；需要看排版时用 `tab_screenshot`（可 `clip` 分区段）逐段目视，坐标操作交给 `wix_iab_actions` 生成 `cua_execute` 批次。不要伪造 `wix_responsive_review` 的 sections 几何行或 cycles 测量值。

先在可见页面核实预览 iframe 和区块结构。切页时顶部菜单可能已更新但旧画布仍显示。等待上一页独有元素消失、新页特征出现，核对实际宽度。编辑与预览互切后重新定位 iframe。不要把一次空读取当作删除或断线。原生控件切宽后等待元素重排，使用画布内容宽度做边界核对，保留工具栏标称宽度用于记录。不要将画布坐标当浏览器全局坐标。

以下函数用于已核实的 preview-frame，传入宿主 frameLocator，结果无正文或媒体地址。只采集一次，使用本地过滤和局部截图复核异常。若组件中存在多段，按实际节点在本次采样中分配稳定后缀，编辑时核对原组件。

~~~js
const sectionMetrics = frame => frame.locator('section').evaluateAll(ss => ss.flatMap(s=>{
 const r=s.getBoundingClientRect()
 if(r.width<2||r.height<2)return []
 const items=[], seen=new Map()
 for(const n of s.querySelectorAll('h1,h2,h3,h4,h5,h6,p,img,video')){
   const b=n.getBoundingClientRect(), st=getComputedStyle([...n.querySelectorAll('span')].at(-1)||n)
   if(b.width<2||b.height<2||n.closest('section')!==s)continue
   const root=n.closest('[id^="comp-"]')?.id||s.id+'-child'
   const index=seen.get(root)||0
   seen.set(root,index+1)
   items.push([index?root+'.'+index:root,n.tagName,...[b.x-r.x,b.y-r.y,b.width,b.height,Number.parseFloat(st.fontSize)||0,Number.parseFloat(st.lineHeight)||0].map(Math.round),n.innerText?.trim().length||0,n.scrollWidth>n.clientWidth+2])
 }
 return [{id:s.id,width:Math.round(r.width),height:Math.round(r.height),items}]
}))
~~~

把同一画布的 sections 和可选的 changes 数组传给 wix_responsive_review。每组 changes 元素是 id 和 html。可只传 changes 完成批量文字预检。不要传授权地址、隐私信息或未公开的技术资料。只有在图片滚入视窗并加载后，用局部截图或明确的媒体名称确认占位图，才手工将其 id 放入该区块的 blankMedia 数组。报告中的 pairs 是按视觉位置得到的图片与图注候选，先核对内容和顺序。窄文案、文字叠图、密集段落或单侧空白是复核提示，不能自动删除内容。透明背景图和有意叠字需目视判断。

## 原生编辑节奏

- 先在原生编辑器确认选中正确的文字框。批量写文字可复用已验证的进入、粘贴、退出、回读流程，每次核对单一目标、原内容和实际焦点。每次更改后根据新坐标定位下一项。先处理最下方元素可减小后续位移。
- 手机宽度下，优先调整原生网格的行列、自动行高与图片比例。图注不宜靠缩小字号挤进三栏。必要时对不同断点单独排版，不破坏桌面原有内容。图像与图注按一对复核。
- 在相同状态用 wix_codex_iab（WorkBuddy 用 wix_workbuddy_iab）的 audit 比较两次进出编辑前后的匿名几何数据。行格式为 [tag,匿名标签,x,y,w,h,overflow]，前后均按同一组件的顺序。另核对 heading 标签、金额、字体、照片和上下节高度，预览不要依赖动画完成才显示核心数据。
- 记录哪些检查由 MCP 完成，哪些修改由宿主原生面板完成。宿主路由直接返回 directMcp=false，不能称已通过 CDP 写入。
