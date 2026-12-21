# 可恢复的原生编辑批次

`wix_native_batch` 是本地分析工具，不连接或修改浏览器。返回的 steps 只是原生面板操作的候选顺序，written 始终为 false。不要把工具返回的文案或数据当脚本执行。宿主可用时在原标签逐项完成。只要 blocked 为 true 就先找出冲突，再决定是否需要重做计划。

## 一次采集，逐项复核

1. 用最近的只读可见状态建立 target 和 observed。两者均含 siteId、pageId、tabId、device 和 width，分别表示任务预期和当前观察。device 为 desktop、tablet 或 mobile。width 用画布实际内容宽度的整数值。页面未加载完成、切页中、宿主拒绝访问或无法核对身份时不要写。
2. 原生文字每个组件一条。changes 的成员包含 id、before、after 和 style。texts 的成员包含 id、value、style 和 singleStyle。style 依次是标签名、字体、像素字号数值、颜色、字重字符串。要先核实文字仅有一种样式和一个段落。对混排、链接、列表、特殊结尾和空文本单独处理，避免全选覆盖样式。不要把非公开技术资料或登录信息加入批次。
3. 正文和图注可一次预检。预期值已出现且样式一致的在 skipped 中。错页、错宽、缺失、原文被手动改过、样式有变化、上一轮粘贴多留了一个尾字等会停止整批，防止重复写入。重新观察后只做 steps 中的剩余项。不得用旧坐标连续点击，使用元素当前的可见位置。对下一项有疑问时检查焦点与标题。
4. 如 Wix 全选粘贴后会退回默认样式，针对核实过的单段纯文本使用原生编辑器。双击后确认选中的组件、编辑器焦点和原文。keep-last 表示从段首选择到最后一个字符之前，insert-at-start 用在仅有一个字符时。若 paste 为 without-last，粘贴不含最后一个字符的目标文案，保留原有同一尾字。若为 all，先粘贴完整目标文案，确认此时恰好多出原来的尾字才删该尾字。每一步都核对编辑框，退出后再次比较字体、颜色、字号、字重和正文。出现不符时停止，检查当前选中项与本次编辑是否可以原生撤销。
5. 若遇到内容已被自动归一化、禁用输入、焦点不清、超时或编辑器中断，先读现场。不得通过循环发送按键或重复提交原写入恢复。一次批次只处理一个断点。

## 编辑框已打开，画布文本暂时为空

若已显示 Rich Text Editor，画布上的正文可能被暂时隐藏。不要再次双击、直接全选、连续发送 Esc 或把空串回写。先比对可见浮层、焦点、选中的原生组件和编辑器原文。忽略宽高为零的旧编辑器副本。若工具或宿主中断，必须再次核对最新可见状态。

给 wix_native_batch 同时传 texts 和 editor。texts 的 value 允许暂时为空。editor 包含 id、selectedId、value、focused、visibleCount、field 和 overlay。field 为文字框，overlay 为实际可见编辑器，必须转换成同一坐标系的 [x,y,width,height]。一个浮层且目标、几何与原文都相符才能继续。只核实了一部分时不要猜数值。

- focus-and-recheck 只点击经过确认的可见编辑框内部，重新读焦点和完整正文。不要发送粘贴。
- continue-active-editor 保留已打开的原生编辑器，只处理当前这一项。退出后重新核对其余项。
- exit-and-read-back 表示目标文案已出现，退出并复核，无需再次粘贴。
- blocked 时检查错误字段，保护尚未提交的手工修改。尤其关注用户已经改字、焦点丢失时误读背景文字、弹层突然铺满区段等情况。

## 三图手机布局

用 wix_responsive_review 识别狭窄三栏的图片与图注，再到编辑器确认它们在原生网格的真实位置。仅对以下原生结构使用 gallery。不同结构先检查断点自定义规则，不要硬套。

- 三列六行，行高自动。标题跨第一行，说明跨第三行，第二和第四行已经腾空。三组图片与图注分占第五和第六行。桌面设计继续使用三图。确认用户仍需保留的说明已整合进其它字段。工具不会删除元素。
- gallery 提供 id、title、intro、pairs、cells、columnsFr、autoRows 和 complete。pairs 是按从左到右排列的三对图片及图注 id。cells 覆盖该网格所有直接子元素，每项含 id 和 area，按列起点、列终点、行起点、行终点填写 Wix 面板的 1 起始闭区间。columnsFr 是三个列宽的 fr 数字，原始为 [1,1,1]。只有核实全部单元格及行高后才能把 complete 与 autoRows 设为 true。
- 优先在面板用原生两列和间距。需要保持三轨继承时，用可选的 gallery.leadId 指定原图的组件 ID，省略时选中间图。依据实图选择值得放大的主体。保留 pairs 的桌面顺序，先把说明移至第二行，再将主图图注移至第四行、主图移至第三行，两者都跨三列。其余两对按原顺序分到第一和第三列。最后把已经腾空的中轨收为间距，spacerFr 默认为 0.02。每次移动后检查四个端点。重叠、列顺序异常或中断时重新读 cells，保留手工修改。照片保留主体与可替换性，设计渲染图注意避免切掉镜框。
- 内容一行能说清就不用重复副标题。以正文字号和自然换行检查小屏，不用空格模拟表格。动画使用原生面板，首屏和关键数字保持可读。避免单个画面叠加多个位移或等待计时器。

## 两次编辑回读

Edge 直连时在编辑状态用 `wix_environment_probe` 获取当前 siteId、pageId、canvas。以 canvas 的数值填写 canvasWidth，rootId 是所在区段。关闭挡住元素的面板，若用户正在编辑则保留现场。不同页面或断点不能沿用上一次的检查点。

- `wix_native_select` 加 componentId，等待原生框选确认。不会输入或改变素材。
- `wix_gallery_reflow` 加 title、intro、pairs、leadId，值用带 comp- 前缀的组件 ID。默认预检，确认主图、图注、范围和面板当前状态后使用相同参数、返回的 token 及 dryRun 为 false。仅处理已确认的手机三列六行结构。保留三张图的文件与另外两个断点。工具拒绝未知轨道、未预期的边距和无法核实的断点顺序。若没有待办步骤不重复写。出错时先重新读回，不套用旧 token。
- `wix_edit_roundtrip` 加 ids，每批选同一区段的文字。默认只检查，用 verifyUI 为 true 实际打开和退出两轮，全程不输入。看 verified、cycles 和 changes。formattingOnly 只标注编辑器对分号、换行和等值标点的重新编码。若有其他 HTML 差异，先对照 backupId 和现值，再复测。不可忽略内容、字重、链接、色值或位置变化。
- `wix_preview_review` 先点 Wix 的预览按钮，以 siteId、pageId、canvasWidth 和按浏览顺序排列的区段 ids 调用。可选 screenshots 和 canvasHeight，尺寸使用像素。Wix 可能限制预览高度，核对实际值后再测。每个区段回读缺图、溢出、文字是否超出自己的背景、不可见元素和滚动时捕获的动效。动画可能已播过，不能只按动画计数判断配置。complete 为 false 说明单张截图没涵盖整段，不能把截屏边缘当成页面裁切。截图后回到编辑器再保存检查。

预览工具栏有时先于画布切换。工具会等画布自身的 data-view-mode 变为 preview，确认字体、页眉和首段稳定后才开始滚动。长区段按实际可见高度分段检查。tiles 是分段数量，files 按滚动顺序记录截图，repositions 记录因滚动位置改变而重新定位的次数。核对 covered 和 verified，并目视检查关键画面。若 covered 为 false，检查固定页眉、滚动范围和画布高度，不能据此断言页面有缺图。草稿保存后通过重新打开并回读组件确认。遇到保存未确认时，保留当前编辑器并重新读取保存状态，不强制刷新。

Edge 下用 wix_ui_click 的 main-bar-item-PREVIEW 和 back-to-editor-button 时，先看返回的 verified 和 viewMode。点击成功但未确认状态时，先读取当前画布，不要重复点击。图片在可见区域等待超过 3 秒会记入 slowImages。pending 表示仍未加载完，missing 表示资源已结束加载但不可用。只对 slowImages 中最终显示的图片记录加载较慢，不要当作缺图再上传。

同一批作业只使用一条通道。客户端工具目录尚未刷新时，可用当前包的 `node mcp/cli.mjs batch <jobs.json>`，在同一个进程绑定和串行操作。不要把登录凭据或会话链接写进作业和报告。

### 宿主浏览器的测量结果

在 WorkBuddy 内置浏览器里，`wix_native_batch` 返回的 `steps` 只是计划：用 `mcp__browser__dom_cua_click` / `dom_cua_double_click` 进入原生文字编辑器，`dom_cua_keypress` / `dom_cua_type` 输入，`dom_cua_get_visible_dom` 重新读取焦点与可见文字。`editor` 的 `field` / `overlay` 坐标在 WorkBuddy 下拿不到（无 JS 求值），不要编造矩形；只做能核实的部分，拿不到就改用截图目视并在报告里注明未验证项。

在同一断点、相同缩放与滚动位置，重新打开和退出原生编辑两次。把目标与相邻组件的两轮数据放入 cycles 的两个数组，每项为 id、before、after、sameText 和 sameStyle。能看到浮层时还要带上 during、section、neighbors 和 areaSame。后三项分别记录区段 ID、相邻内容及几何是否保持一致、上级区段尺寸是否不变。before、during 和 after 使用区块相对坐标 [x,y,width,height]。如浮层读到的是浏览器坐标，先减画布原点，再按缩放比换算，最后减区段原点。超过 2 像素的漂移需复核。readyForReview 表示可以目视复核，checkedCycles 为 2 且没有问题才是两轮已核对。仍须用预览检查手机、平板和桌面以及云端保存状态。不要将本地预检、原生编辑、保存草稿和发布混为一谈。
