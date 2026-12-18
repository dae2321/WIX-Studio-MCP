# Wix Studio 兼容性备忘（2026-12-11 实战验证）

本文件记录在 <your-site> 首页改版中实测确认的**编译器行为、API 限制与数值基线**。
遇到「样式写了不生效」「区块重叠」「高度对不上」时先查这里。

## 1. global.css 的编译改写规则

| 现象 | 原因 | 对策 |
|---|---|---|
| 写了 `#comp-xxx` 但颜色/字号不生效 | 编译期把选择器里的组件 id 加 `wixui-` 前缀，与真实 DOM 不匹配 | 不要用组件 id 写选择器 |
| `[id$="comp-xxx"]`、`[id*="mx5vsvxp"]` 同样失效 | 同上，属性值里的 id 也会被改写 | 同上 |
| 写了 `.wixui-button { ... }` 但 hover 完全不生效 | 编译期把自定义 class 也加 `wixui-` 前缀：`.wixui-button` → **`.wixui-wixui-button`**，与真实 DOM 不匹配（2026-12-18 实测） | 绝不在 global.css 里写 class 选择器；改用标签 / 属性 / `:has()` 结构选择器，例如 `main a[href]:has(> span)` |
| `p + p { margin-top }` 变成空规则 | 相邻兄弟选择器被丢弃 | 改用原生网格或堆栈间距 |
| `margin / padding / display / width / height` 被剥离 | 编译器白名单不含布局属性 | 布局改动走 `responsiveLayout.update` |
| 只有 `font-size` 生效、`color` 没生效 | 被 `.rich-text__text` 的 `!important` 压过 | 选择器提高特异性并加括号到 `span` |

**保留可用的属性**：`font-*`、`line-height`、`letter-spacing`、`color`、`background`、
`background-image`、`box-shadow`、`outline`、`border-radius`、`text-shadow`、`filter`、
`transition`、`content`、`::before`、`:has()`、`@media`。

**唯一可靠的选择器**：结构选择器。分两档，优先用前者。

| 档位 | 写法 | 抗位移 | 说明 |
|---|---|---|---|
| **稳定**（推荐） | `main > section:has(h2):has(h3)`、`main > section:not(:has(h1)):has(h2):not(:has(h3))` | ✅ | 基于 DOM 结构签名，插删区块不受影响 |
| **脆**（兜底） | `main > section:nth-of-type(3)` | ❌ | 位置一变就错位 |

用 `wix_css_plan` 可直接拿到每块的稳定选择器。实测本站 6 个区块全部拿到了稳定选择器（`fragile: false`），
平均长度 61 字符。

**关键区分**：`:has(p:nth-of-type(3))` 里的 `nth-of-type` 是在**数区块内部的段落**，属于结构特征，
**不会**因插删区块失效；只有 `section:nth-of-type(n)` 这种「区块自身位置」才脆。

### 同一结构的区块怎么区分

多个区块都可能是 `:has(h2)`，靠**元素计数**区分：

```
main > section:not(:has(h1)):has(h2):not(:has(h3)):has(p:nth-of-type(3))   ← 3 段以上
main > section:not(:has(h1)):has(h2):not(:has(h3)):has(p:nth-of-type(2))   ← 2 段
main > section:has(h1):has(h2):not(:has(h3))                               ← 带 h1 的
```

## 2. 坐标必须用文档绝对坐标

`getBoundingClientRect()` 返回的是**视口坐标**，随滚动变化。直接返回会导致：

- 同一区块滚一下 `y` 就从 3060 变成 -2770
- 与历史基线无法比较
- 误判为「布局崩了」

**正确写法**：加上滚动偏移

```js
const sx = window.scrollX || document.documentElement.scrollLeft || 0;
const sy = window.scrollY || document.documentElement.scrollTop || 0;
box = { x: b.x + sx, y: b.y + sy, w: b.width, h: b.height };
```

已在 `wix_sections_audit`、`wix_measure`、`wix_move_component` 修正，实测滚到顶/底读数一致。

**例外不需要改**：只取 `width/height` 的地方（不受滚动影响），以及两个元素做相交判断的地方
（滚动对两者影响相同，相对关系不变）。


## 2. nth-of-type 会随区块增删整体位移

插入一个区块后，后面所有区块的序号 +1，靠 `nth-of-type` 定位的排版规则会整体错位
（本次实际发生：WHY 的青色序号样式错跑到 PRODUCT CATEGORIES，区块高度 613 → 676）。

处理流程：

1. `wix_sections_audit` 拿到新的 `nthOfType` 序号
2. 更新 global.css 里所有 `nth-of-type(n)`
3. `wix_css_set` 写入
4. `wix_sections_audit` 复查高度与字号

更稳的写法：让选择器绑定该区块独有特征（例如它内部才有 `h3`），而不是纯序号。

## 3. 区块顺序 = gridArea 行号

页面子项按 `itemLayout.gridArea.rowStart` 排布。`duplicate` 出来的区块会继承源区块的行号，
直接导致两个区块叠在同一行。必须重编号：

- `wix_insert_section_after` — 复制 + 插位 + 自动重编号
- `wix_reorder_sections` — 按给定顺序重排 + 重编号
- `wix_reindex_rows` — 只做重编号

## 4. 发布与编辑器会话

- `ds.publish()` 之后**编辑器标签通常会被关闭**，后续改不动。先调 `wix_reopen_editor`。
- 编辑器默认开启「自動儲存」，改动多数会落盘；但发布前仍应显式 `wix_save`。
- 发布前必须用 `wix_sections_audit` 检查 `hidden` 字段，避免把误隐藏的区块发上线。

## 5. 画布宽度影响所有读数

区块尺寸走 `spx`（随画布缩放）。实测：

| 浏览器窗口内宽 | 编辑器画布 | 影响的读数 |
|---|---|---|
| 1578 | 1485 | 基准值 |
| 1280 | 1265 | 区块普遍变高（文字折行更多） |

同一区块在 1265 画布下可能是 640，在 1485 下是 235。**对账前先 `wix_set_canvas` 到 1485。**

断点切换必须点顶栏按钮（`deviceType.set` 不会改变画布宽度）：

```
[data-hook="breakpoint-1001-up"]   桌面
[data-hook="breakpoint-751-1000"]  平板
[data-hook="breakpoint-320-750"]   手机（画布 390）
```

## 6. 隐藏优于删除

`ds.components.responsiveLayout.update(ref, { componentLayout: { hidden: true } })`
即隐藏区块，可随时恢复。删除后无法从编辑器恢复（只能用 `ds.history.undo`，
而实测 **MCP 的布局/样式写入都不进撤销历史**，见第 6.1 节）。

## 6.1 布局和样式都不可撤销，只能靠快照回滚

实测（2026-12-11）：走完一次 `ds.responsiveLayout.update` 或 `ds.components.style.update`
之后，`ds.history.canUndo()` 仍然是 `false`。快照 id 会递增（如 `...-47` → `-48`），
但那个快照不可撤销。

结论：**MCP 改布局、改样式都没有 Ctrl+Z**。所有写入工具因此都会在写前自动把数据
落到 `.state/layout-backups/`，并返回 `backupFile`。

快照的 `kind` 决定还原路径：

| kind | 数据来源 | 覆盖工具 |
|---|---|---|
| `layout` | `responsiveLayout.get` | 改边距/宽高、隐藏、插块、重排、重编号、移动、删除 |
| `style` | `components.style.get` | `wix_set_component_style`、`wix_set_text_style`、`wix_set_button_style` |
| `style+design` | style + design | `wix_set_section_background`（色 + 背景图同时改） |
| `theme` | `theme.colors` | `wix_set_theme_color` |
| `pageBg` | `pages.data.pageBackgrounds` | `wix_set_page_background` |

回滚：`wix_layout_restore({ backup })`，先 `dryRun:true` 可只比对不写入。

实测（`npm run test:snapshot`，8/8）：

- layout：高度 522 → 200 → 还原回 522，JSON diff = 0
- style：`alpha-bg` 1 → 0.33 → 逐字节还原（314B）
- 旧快照 `{layout}` 单键格式仍能识别

**坑：`metaData.sig` 每次写入都会重算**。样式对象的 `metaData.sig` 是内容签名，
还原成功后 Wix 会重新算一个新值（实测 `o0m-17 → o0m-27`），
直接比 JSON 会误报 `match:false`。所以 `wix_layout_restore` 比对前会先剔除
`sig` 再比较（`normalize()`），真实内容差异仍然能检出。

注意：快照只含布局/样式，**不含内容与组件树**，删掉的组件不能靠它复原。

## 7. 截图

- `page.screenshot()` 常因字体/元素不稳定而超时，改用 CDP：

```js
const cdp = await page.context().newCDPSession(page);
await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true, clip: { x, y, width, height, scale: 1 } });
```

- 编辑器侧栏会遮挡画布（画布 1485 但窗口可见区更窄）。**位置与尺寸以 DOM
  `getBoundingClientRect()` 为准**，截图只用来确认观感。

## 8. 响应式布局数据结构（SingleLayoutData）

```js
{
  itemLayout: { alignSelf, justifySelf, margins: { top,right,bottom,left: {type:'spx'|'px', value} }, gridArea: { rowStart,rowEnd,columnStart,columnEnd } },
  componentLayout: { width: {type:'percentage'|'px'|'auto'|'maxContent', value}, height: {type:'px'|'auto'}, hidden },
  containerLayout: { type:'GridContainerLayout', rows, columns, padding, rowGap, columnGap, contentMaxWidth }
}
```

- 堆叠容器用 `type: 'StackContainerLayout'` + `direction: 'column'|'row'`，
  子项用 `StackItemLayout` 的 `order` 控制顺序，`margins` 控制间距。

### 8.1 手机/平板断点数据在 `scopedLayouts`，不在 `responsiveLayout.get(桌面ref)`

这是踩过最久的一个坑，务必读完。

```
桌面布局  →  serialize().layouts
断点布局  →  serialize().scopedLayouts['variants-xxxx']   ← 每个断点一份
```

- `ds.responsiveLayout.get(桌面ref)` **永远只返回桌面数据**，传 `variantId`、
  `breakpoint`、`device`、`type:'MOBILE'` 任何参数都会被忽略——所以「在手机断点下
  改布局却没反应」不是写失败，而是读写根本不在同一份数据上。
- `ds.deviceType.get()` 恒为 `'DESKTOP'`，与画布当前断点无关，**不能用来判断上下文**。
  切换断点请用 `wix_set_breakpoint`（点 UI 上的 `[data-hook="breakpoint-320-750"]`）。
- `ds.breakpoints.get()` 不可用（对任何参数抛 `Cannot read properties of null`）。

**正确读写姿势**：

```js
// 1. 拿到该组件受哪些断点影响
const affecting = ds.components.variants.getAllAffectingVariantsGroupedByVariantType(ref);
// → { BreakpointRange: [{id:'variants-xxx',type:'variants',pageId}] }

// 2. 用「桌面 ref + 变体引用」构造变体指针，这一步不能省
const ptr = ds.components.variants.getPointer(ref, {
  id: 'variants-xxx', type: 'variants', pageId
});

// 3. 用变体指针读（此时读到的是手机端真实数据）
const layout = ds.responsiveLayout.get(ptr);

// 4. 改完整份再写回
layout.componentLayout.minHeight = { type: 'px', value: 0 };
layout.containerLayout.rows = [{ type: 'MinMaxSize', min: { type: 'maxContent' }, max: { type: 'auto' } }];
ds.components.layout.update(ptr, layout);
```

- 写入入口是 `ds.components.layout.update(变体指针, 完整布局)`；
  `ds.responsiveLayout.update(变体指针, ...)` 对断点无效（返回 null 且数据不变）。
- **断点被 pin 住时写入会被静默吞掉**：不抛错、返回 null、数据不变。
  先 `ds.responsiveLayout.unpin(ptr)` 再写。桌面数据同样会被 pin，症状一样。
- 部分断点（实测 ≤1000 的平板断点）需要 `unpin` 才写得进去，手机断点则直接可写。
  写完后**必须回读 `serialize().scopedLayouts` 确认落盘**，只看 DOM 会被渲染缓存骗。
- 包装工具：`wix_get_breakpoint_layout` 读全部断点，`wix_update_breakpoint_layout`
  按断点写（`rowsAuto` / `minHeightPx` / `heightAuto` / `alignSelf`）。

### 8.3 断点级 style 能写，断点级 design 不能写（不对称）

这是同一站点上的对照实验结论，两类数据行为完全相反：

| 通道 | 断点级写入 | DOM 是否响应 | 结论 |
|---|---|---|---|
| `components.layout` | 可写 | 是 | 手机端行高/尺寸靠它修 |
| `components.style` | 可写 | **是** | 手机端字号/对齐靠它修 |
| `components.design` | 写得进去 | **否** | 背景图裁切无法按断点改 |

`components.design.update(变体指针, design)` 写完后回读是生效的，但
`object-fit`、`background-color`、`colorOverlay` 全部不动 DOM。已用 `background.color`
设成纯红做探针验证，`getComputedStyle` 依旧是原值。

**因此手机端首图/背景图的裁切方式只能全局改**（改桌面 ref），会同时影响桌面。

### 8.4 背景图在手机上「只露中间一截」的原因

Wix 按**容器宽高比**向图片服务请求裁切图，URL 形如：

```
/v1/fill/w_608,h_632,al_c,q_90/xxx.png     ← 1:1，横图被裁掉两侧
```

- 原图 2172×724（3:1 横图）放进 405×421（竖容器），`fill` 只能取中间一段，
  于是「只看到躯干」，左侧放文字用的空白墙面也没了。
- 页面高位区块的容器高度是 `maxContent`（内容撑开），**改不动**，
  所以无法把容器压扁来迁就横图。
- `fittingType: 'fit'` 会让请求变成 `w_608,h_203`（完整横图），
  但 421px 高的容器里只占中间 203px，上下各约 110px 黑边，观感更差。
- 实测最优解：`fill` + `alignType: 'right'`（把裁切焦点移到人物/产品一侧）+ 提升
  `mediaRef.opacity`（0.45 → 0.78）。文字可读性靠 `global.css` 加 `text-shadow` 补。

### 8.5 改字号没反应的元凶：data.text 里的内联 clamp

富文本组件的字号常常写在 `data.text` 的 HTML 内联样式里：

```
<span style="font-size:clamp(27px,3.55vw,48px) !important">
```

- `clamp(min, Nvw, max)` 在**手机画布（405px）**下，`Nvw` 算出来只有十几 px，
  被 `min` 抬起，于是手机端实际等于 `min` 值——看起来「手机字号特别大」。
- 这个内联样式带 `!important`，会压过 `components.style` 里的断点字号设置。
  必须先改 `data.text`，只改 style 是无效的。
- 推荐把 clamp 写成「桌面大、手机小」：`clamp(24px, 4.2vw, 48px)`
  （1440 → 48px，405 → 24px）。改完要回桌面断点确认原值没变。

用 `wix_get_breakpoint_style` 可以直接看出有没有这个内联 clamp 挡着。

**clamp 的 max 必须是实测的桌面渲染字号，不能靠猜。** 曾把 `PRODUCT CATEGORIES`
的桌面字号当成 30px 写进 clamp 上限，结果桌面区块从 796 掉到 782（-14px）；
真实值是 `44.4375px`（`font_2` 主题 + spx 缩放算出来的，肉眼看不出 44.4）。
正确流程：

```js
// 1. 先把 data.text 还原成没有 style 的原文，量出桌面真实字号
ds.components.data.update(ref, { ...d, text: '<h1 class="font_2"><span>PRODUCT CATEGORIES</span></h1>' });
const fs = parseFloat(getComputedStyle(document.querySelector('#comp-xxx h1')).fontSize); // 44.4375
// 2. vw = desk / 1265 * 100（基准是桌面画布 1265，不是 1440）
// 3. 再写回 clamp(26px, 3.5127vw, 44.4375px)
```

另外两个细节：

- `<hX>` 和 `<span>` **都要加同样的内联 style**，只给一个加不生效。
- 反复 replace 容易叠出两个 `style="..."` 属性（`<h1 style="..." style="...">`），
  写入前先确认当前 `data.text` 是干净原文，或直接拼接完整 HTML 覆盖。

### 8.6 手机端「大片空白」的根因模式

区块比内容高出一大截、且空白总在底部：**容器行的 min 被写成了固定 px**，
例如 `rows: [{min:{type:'px',value:889}}]` + `componentLayout.minHeight: 985px`。

- 这种固定行高通常来自「某次在桌面把区块手动拉高」被编辑器镜像到各断点，
  或者容器里有一个 `alignSelf: stretch` 的装饰性空容器把它撑起来。
- 判据：`区块高度 - 最高子元素高度` 远大于 0。用这个差量找人，比看截图快。
- 修法：把该断点的 `rows` 改回 `minmax(max-content, auto)`，`minHeight` 归 0；
  桌面端如果原本就有正常的最小高（如 Banner 的 640px），**不要一起改成 0**，
  否则会掉高度。三个断点要分别核对，别用一个值套所有断点。

### 8.7 组件尺寸（宽/高）的真实入口是 `responsiveLayout`，不是 `components.layout`

统一按钮宽高时，下面两条路都**会被静默吞掉**（返回值正常、DOM 不变）：

- `ds.components.layout.update(ref, {width, height})` —— `get` 返回的 `width` 就是旧的，
  `update` 后 `style[data-comp-id]` 里的 `width:180px` 一点没变。
- `ds.components.style.update(ref, {...properties, width:'142px'})` —— 属性写进去了，
  `get` 也能读回 `142px`，但组件级 CSS 规则里的字面量不刷新，DOM 仍是 `180px`。

真正生效的是：

```js
const ref = { id: 'comp-xxx', type: 'DESKTOP' };
const cur = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ref)));
cur.componentLayout.width  = { type: 'px', value: 142 };
cur.componentLayout.height = { type: 'px', value: 42 };
try { ds.responsiveLayout.unpin(ref); } catch (e) {}
ds.responsiveLayout.update(ref, cur);   // → style[data-comp-id] 立即变成 width:142px
```

同一套结构里还有三个可用字段，改手机端内边距就靠最后一个：

| 字段 | 作用 |
|---|---|
| `componentLayout.width/height/minHeight` | 组件自身尺寸 |
| `itemLayout.margins.{top,bottom,left,right}` | 组件在父容器里的外边距（写死的大间距就藏在这） |
| `containerLayout.padding.{top,bottom,left,right}` | 容器内边距（区块上下留白） |
| `containerLayout.rows/columns` | 网格轨道 |

要点：

- **`containerLayout.padding` 与 CSS 里的 `padding-top` 一一对应**，改区块上下留白用它，
  不要去找 `components.style`（容器的 style 快照里根本没有 padding 键）。
- 手机端要写**断点指针**（`ds.components.variants.getPointer(桌面ref, {id:'variants-xxx',...})`），
  写桌面 ref 只会改桌面。
- `itemLayout.margins.top` 常被写成几百 px 的硬值（例如按钮 152px），
  这是「标题和按钮之间一大片空白」的真正原因。改成按内容算的小值（如 55px）即可，
  别再去改 `rowGap` —— 那属于另一层。
- 手机端按钮若两个并排，先量父容器宽度再统一：父容器 258px 放两个 142px 会溢出，
  这种成对按钮要一起按父容器宽度均分，不要强行拉成全局统一值。

### 8.8 手机端「整体观感统一」的标准动作（2026-12-15 实战）

用户说「手机端整体观感不好」时，**不要凭感觉逐个试**，按下面顺序做一遍就能收敛。
这套流程在首页 5 个区块上实测，最终手机端审计 `hOverflow:0`、`issueCount:0`。

**第 1 步：先定规范，再动手**

| 层级 | 手机字号 | 说明 |
|---|---|---|
| 页面大标题 | 26px | 首屏 H1、区块主标题 |
| 次级标题 | 22px | 副标题、编号 01-04 |
| 卡片标题 | 20px | 卡片内的产品名/服务名 |

按钮：高度统一 42px；宽度统一 142px（成对并排的按其父容器均分）。
区块上下留白：统一 44px。

**第 2 步：字号用内联 clamp，max 必须实测**

先量桌面真实字号再写 clamp（见 8.5）。用桌面画布 **1265** 作基准算 vw：

```js
const vw = deskPx / 1265 * 100;   // 例：44.4375 / 1265 * 100 = 3.5127
const st = `font-size:clamp(${mob}px,${vw}vw,${deskPx}px) !important;line-height:normal !important;`;
// <hX> 与 <span> 都要加，只加一个不生效
```

**第 3 步：按钮尺寸走 responsiveLayout（见 8.7）**

`components.layout` 和 `components.style` 都会被静默吞掉，别浪费时间。

**第 4 步：区块留白改 `containerLayout.padding`**

```js
const ptr = ds.components.variants.getPointer(ref, { id: 'variants-xxxx', type: 'variants', pageId });
const cur = JSON.parse(JSON.stringify(ds.responsiveLayout.get(ptr)));
cur.containerLayout.padding = { ...cur.containerLayout.padding, top:{type:'px',value:44}, bottom:{type:'px',value:44} };
try { ds.responsiveLayout.unpin(ptr); } catch (e) {}
ds.responsiveLayout.update(ptr, cur);
```

**第 5 步：扫描「硬编码大间距」—— 这是观感差的头号元凶**

按 DOM 顺序取所有组件矩形，找相邻元素间距 > 70px 的：

```js
const all = [...sec.querySelectorAll('[id^="comp-"]')]
  .map(k => ({ id: k.id, r: k.getBoundingClientRect() }))
  .filter(o => o.r.height > 8 && o.r.width > 20)
  .sort((a, b) => a.r.top - b.r.top);
for (let i = 1; i < all.length; i++) {
  const gap = all[i].r.top - all[i-1].r.bottom;
  if (gap > 70) console.log(all[i-1].id, '→', all[i].id, Math.round(gap));
}
```

命中后去查**后一个元素**的 `itemLayout.margins.top`，几乎都是硬值（实测按钮 152px）。
改小即可，改完区块高度会自然收紧（实测 1086 → 989）。

**第 6 步：双向回归，桌面必须零漂移**

```js
// 桌面真基线（不要用自己中途存过的基线当基准）
comp-mxiape63 640 / comp-mx5vsvx4 522 / comp-mx5vz0al 1012
comp-mx5vhbgg 796 / comp-mx5w4cyy 756
```

`wix_baseline_diff` 若显示差异，先判断是「回到真基线」还是「真的改坏了」。
中途存的基线可能是错的 —— 曾因为把标题从 44.4375px 压到 30px 存了错基线，
后来恢复正确值反而被报成「有差异」。

**验收口径（数值，不靠肉眼）**

```js
{ overflowX: docW > canvas + 2,      // 必须 false
  clipped: hs.filter(h => h.scrollWidth > h.clientWidth + 1),  // 必须 []
  fontSizeDistribution: { '26px': n, '22px': n, '20px': n } }  // 应只有 3 档
```

## 9. 数值基线的量取方法（示例值）

下面是一组**示意值**，用来说明怎么记录基线，不是你站点上的真实数据。第一次体检时用自己的读数替换。

画布 1485 下的记录格式：

```
内容左边界      x = <N>            （由 containerLayout.contentMaxWidth 决定）
各区块高度      <区块名> <N> / <区块名> <N> / ...
Banner 容器     <宽>×<高>          （背景图按容器比例裁切，加高会切掉烘焙在图里的文字）
卡片内边距      padding = <N>
```

要点：

- 高度会随画布宽度变化（spx 缩放），跨会话对账前先把画布归一到同一宽度
- `contentMaxWidth` 相同的区块左边界应当一致，不一致说明容器嵌套层级不同
- 背景图与容器比例不匹配时会横向裁切，调整容器高度前先确认图内是否有烘焙文字

## 10. 工具选择速查

| 需求 | 工具 |
|---|---|
| 布局体检（高度/留白/重叠/隐藏） | `wix_sections_audit` |
| 插入区块 | `wix_insert_section_after` |
| 调整区块顺序 | `wix_reorder_sections` / `wix_reindex_rows` |
| 显示或隐藏区块 | `wix_set_section_visible` |
| 读写自定义 CSS | `wix_css_get` / `wix_css_set` |
| 段间距 | 原生网格 rowGap 或堆栈间距 |
| 统一画布宽度 | `wix_set_canvas` |
| 切换断点 | `wix_set_breakpoint` |
| 读手机/平板断点布局 | `wix_get_breakpoint_layout` |
| 修手机端固定行高/空白 | `wix_update_breakpoint_layout`（`rowsAuto:true` + `minHeightPx:0`） |
| 读手机/平板断点字号 | `wix_get_breakpoint_style` |
| 改手机端字号/对齐 | `wix_update_breakpoint_style`（`fontSize` / `textAlign`） |
| 布局或样式改错要回滚 | `wix_layout_restore`（先 `{}` 列快照，再 `dryRun` 试算） |
| 发布后继续操作 | `wix_reopen_editor` |
| 兜底 | `wix_eval`（直接跑 documentServices） |

## 11. 从零搭站点骨架：add 不可用，只能 duplicate（2026-12-12 实测）

这是搭整站时最先撞上的坑，读一遍能省掉一小时。

| API | 行为 | 结论 |
|---|---|---|
| `ds.components.add(type, parent)` | 返回 `{id}` 看起来成功，但 `getAllComponents()` 数量不变、DOM 里也没有 | **无效**，不要用 |
| `ds.components.addAndAdjustLayout(...)` | 同上，返回 id 但不落盘 | 无效 |
| `ds.importExport.components.wml.add(...)` | 同上 | 无效 |
| `ds.importExport.pages.wml.add(...)` | 返回新 pageId，但页面不出现在 `getPagesData()` | 无效 |
| `ds.transactions.run/tx` 包住 add | 依然不落盘 | 无效 |
| **`ds.components.duplicate(ref, parent)`** | 真实创建，`getAllComponents()` +1，DOM 立即可见 | **唯一可用的创建方式** |
| **`ds.components.remove(ref)`** | 真实删除 | 可用 |
| **`ds.pages.add(title)` / `ds.pages.duplicate(pageId, title)`** | 真实建页 | 可用 |

因此搭骨架的正确姿势是：**先找模板组件 → duplicate 到目标容器 → 改 data/style/layout**。
页脚版权文本（`comp-kd5pdf7t` 这类）是最稳定的富文本模板，因为每站必有。

### duplicate 出来的组件必须改两处，否则尺寸不对

```js
const nx = JSON.parse(JSON.stringify(await ds.components.responsiveLayout.get(ref)));
nx.componentLayout.width = { type: 'percentage', value: 100 };  // 模板常带 62.5%，会让子项只有列宽的 62.5%
nx.componentLayout.maxWidth = { type: 'px', value: 99999 };
nx.itemLayout.gridArea = area;                                   // 放到指定行列
nx.itemLayout.alignSelf = 'start';
nx.itemLayout.justifySelf = 'stretch';
await ds.components.responsiveLayout.update(ref, nx);
```

### 富文本模板自带 textAlign:center

不清掉会让整页文字居中：

```js
const st = ds.components.style.get(ref);
const sn = JSON.parse(JSON.stringify(st)); delete sn.id;
sn.style.properties = { ...sn.style.properties, textAlign: 'left' };
sn.style.propertiesSource = { ...sn.style.propertiesSource, textAlign: 'value' };
ds.components.style.update(ref, sn);
```

### 重命名页面不能用 duplicate 的第二个参数

`ds.pages.duplicate(pageId, 'Feature')` 的标题不生效（仍叫 Home）。正确做法：

```js
const d = ds.pages.data.get(newPageId);
ds.pages.data.update(newPageId, { ...d, title: 'Feature', pageTitleSEO: 'Feature' });
```

复制页面会**自动往主导航加菜单项**，五个页面复制完导航就是五栏，不用手工建。

## 12. 区块背景必须同时改 style 和 design

只写 `components.style.update` 的 `bg` / `alpha-bg`，`getComputedStyle(section).backgroundColor`
已经是新颜色了，但画面上仍是白的——因为渲染层还有一个白底 div：

```
section#comp-xxx          ← backgroundColor 是新色
└ div#bgLayers_comp-xxx   ← 透明
  └ div                    ← 白色！颜色来自 components.design.background.color
```

两处都要写：

```js
// 1) style
const s = ds.components.style.get(secRef);
const n = JSON.parse(JSON.stringify(s)); delete n.id;
n.style.properties = { ...n.style.properties, bg: color, 'alpha-bg': '1' };
n.style.propertiesSource = { ...n.style.propertiesSource, bg: 'value', 'alpha-bg': 'value' };
ds.components.style.update(secRef, n);

// 2) design（关键，漏了就一直是白底）
const d = ds.components.design.get(secRef);
const dn = JSON.parse(JSON.stringify(d));
dn.background.color = color;
dn.background.colorOpacity = 1;
dn.background.colorOverlay = '';
dn.background.colorOverlayOpacity = 0;
ds.components.design.update(secRef, dn);
```

注意：`delete n.id` 后再回写，否则会污染样式对象。

## 13. 富文本内联样式的白名单（决定还原精度）

往 `data.text` 写 HTML 后，编译器会清洗掉一部分属性。实测：

| 属性 | 结果 |
|---|---|
| `font-size` / `color` / `font-family` / `font-weight` / `line-height` / `letter-spacing` | ✅ 精确生效 |
| `text-align` / `text-transform` / `margin` / `padding` | ✅ 生效 |
| `background` / `border` / `border-radius` / `box-sizing` | ✅ 生效 |
| `display:flex` / `display:block` / `display:grid` | ✅ 保留 |
| **`gap`** | ❌ 被剥离 |
| **`justify-content` / `align-items`** | ❌ 被剥离 |
| **`flex-wrap` / `flex: 1 1 auto` 简写** | ❌ 被剥离 |
| **`grid-template-columns`** | ❌ 被剥离 |
| **`class` 属性 / `<style>` 标签** | ❌ 整个移除 |

多列内容用原生网格与独立文字组件，移动端单独排版。富文本表格即便显示正常，进入原生编辑也可能改变结构。

### 13.1 改字体「调用成功但界面没变化」的根因（2026-12 实战）

`wix_set_text_style` 只写组件级 style（`ds.components.style.update`）。但 **WRichText 的可见字体来自 HTML 内联样式**，与组件级 style 无关。若 `data.text` 里已有 `<span style="font-family:arial">`，改组件级样式会被完全覆盖——返回值正常，画布一点不动。

排查方法（一行就能确认）：

```js
getComputedStyle(document.getElementById(id).querySelector('span')).fontFamily
```

修复：已在 `wix_set_text_style` 内自动同步内联样式（`lib/inline-style.mjs`）。它会把 `color/fontSize/fontFamily/fontWeight/fontStyle/textAlign/lineHeight/letterSpacing/textDecoration` 写进 HTML 内联样式并回读核对，返回 `inlinePatched` 与 `inlineApplied`。所以现在：

- 传给 `wix_set_text_style` 的字体类属性**会真正生效**
- 返回里 `inlineApplied` 是回读值，应当与传入值一致
- 客户日后在编辑器里改这些文字时，字体可能回落成组件默认值——这是富文本内联写法的固有代价，需要在交付说明里提示

## 13.2 改区块背景「写了却看不见」——global.css 的 !important

这是比字体更隐蔽的坑。`wix_set_section_background` 把颜色写进 `style.properties.bg` 与 `design.background.color`，**数据完全正确**，`section` 的 `computedStyle.backgroundColor` 也是新颜色，但画面上仍是旧色。

原因：Studio 区块背景的真实渲染层是 `[data-testid="colorUnderlay"]`，而站点 `global.css` 里常有这种规则：

```css
section:has(> [data-motion-part~="comp-xxxx"]) > [data-hook="bgLayers"] [data-testid="colorUnderlay"]{
  background: linear-gradient(90deg,#eaf2f7 0 47%,#fff 47%) !important;
}
```

`!important` 压过一切原生写入。识别与处理：

1. `wix_set_section_background` 现在会在 `effective.colorMatches === false` 时返回 `warning` + `cssOverride`（已定位的覆盖规则）
2. `wix_css_get` 读全量 CSS，搜 `colorUnderlay` + 组件 id
3. 用 `wix_css_set` 整文件覆盖删改这些规则，**背景才真正变色**
4. 判断"背景到底生效没有"，不要看 `style.properties.bg`，要看 `effective.colorMatches` 或对截图采样像素

同理：截图工具的 `wix_shot_section` 走 CDP `clip`，采到的是**合成后画面**，所以它能正确反映 CSS 覆盖后的真实颜色——用它验收背景改动的结果最可靠。

### 13.2.1 页面上的「装饰图形」藏在 bgMedia 的 data-URI 背景里（2026-12-18 实战）

客户报「这里重叠了」，截图是一个声波图形被一条横线穿过。按常规思路查 `<img>` / `<svg>` / 元素级横线，**全部查不到**：

- `document.querySelectorAll('img')` 里没有声波（它不是图片组件）
- `document.querySelectorAll('svg')` 返回 0（它不是 SVG 元素）
- 找 `height <= 6 && width > 300` 的细线元素也返回空（分隔线不是独立元素）

真实结构：

| 视觉 | 真实载体 |
|---|---|
| 声波图形 | 区块 `[data-motion-part~="BG_MEDIA"]` 上 CSS 注入的 `background: url("data:image/svg+xml,...")` |
| 分隔线 | 段落 `<p>` 自身的 `background:linear-gradient(...) 0 0 / 100% 2px no-repeat` |

**排查顺序（照这个做能一次定位）**：

```js
// 1. 谁有 SVG data-URI 背景
document.querySelectorAll('*').forEach(el => {
  const bi = getComputedStyle(el).backgroundImage;
  if (bi && bi.includes('data:image/svg')) { /* 记 rect + id + 归属 section */ }
});
// 2. 归属区块：从 bgMedia_<id> 反查，或用 closest('section')
// 3. 线条：读子元素 computed backgroundImage 是否含 linear-gradient，不要找 border / 细元素
```

**算重叠**：把 `background-size` 换成像素（`192px auto` 时高度 = 192 × 60/252 ≈ 46px），`background-position` 的 y + 高度 vs 分隔线的 `rect.y - section.rect.y`。差值为正才是安全间隙。

**改法**：只改 `background-position` / `background-size`，三档断点一起改。手机端注意标题会换行，声波要贴住标题**最后一行**的右侧，`top` 反而要更大。

## 14. 移动端断点写入的正确入口（之前一直写不进去的根因）

失败过的写法（全部静默失败，不抛错）：

- `ds.components.variants.getPointer(ref, {id, type:'variants'})`
- `ds.components.variants.getPointer(ref, {id, type:'BreakpointRange'})`
- `ds.components.layout.update(ptr, data)`
- `ds.responsiveLayout.update(ptr, data)`（ptr 来路不对时同样无效）

**唯一可用组合**：

```js
const bp = ds.breakpoints.get(ds.pages.getReference(pageId));   // 必须传页面 ref
const idx = bp.values.findIndex(v => Number.isFinite(v.max) && v.max < 800); // 找手机断点
const ptr = ds.variants.getPointerWithVariants(compRef, bp.pointers[idx]);   // 注意 API 名不同
try { ds.responsiveLayout.unpin(ptr); } catch (e) {}
const base = JSON.parse(JSON.stringify(ds.responsiveLayout.get(compRef))); // 桌面数据做基底
delete base.id;
base.containerLayout.padding = { top:{type:'spx',value:48}, bottom:{type:'spx',value:48},
                                 left:{type:'spx',value:24}, right:{type:'spx',value:24} };
base.containerLayout.rows = base.containerLayout.rows.map(() => ({ type:'MinMaxSize', min:{type:'auto'}, max:{type:'auto'} }));
ds.responsiveLayout.update(ptr, base);
```

要点：

- `ds.breakpoints.get()` **必须传页面 ref**，不传会报 `Cannot read properties of undefined (reading 'id')`。
- 断点变体 ID 是**每个页面各自一套**。批量处理多页时不能复用首页的 variantId，
  必须每页重新 `ds.breakpoints.get(该页ref)`，否则后面几页全部写不进去（踩过）。
- 写入后 `ds.responsiveLayout.get(ptr)` 能读回新值，DOM 也会响应（区块高度立即变化）。
  但 `update()` 的返回值可能是 `null`/`false`，**不要用它判断成败**，要看回读值和 DOM。
- 页面切换后要 `await sleep(3500~4500)` 再取断点，否则拿到的是上一页的数据。

## 15. 历史案例（含旧式富文本拼版，请勿直接复用）（Beyond the Classroom，5 页）

用 `skill/scripts/` 下这套脚本一次成型，可作为同类模板：

| 脚本 | 作用 |
|---|---|
| `wixcdp.mjs` | 轻量 CLI：`status` / `structure` / `audit` / `shot` / `texts` / `eval`，支持 `--site=<metaSiteId>` 多开选站点 |
| `wixbuild.mjs` | 搭建底座：`state` / `sections` / `dump` / `dup-section` / `del` / `exec` |
| `site-content.mjs` | 站点内容与设计令牌（配色 / 字号 / 卡片 / 占位块），改内容只改这个文件 |
| `wixsite.mjs` | 首页生成：`build <pageKey>` / `pages` / `goto` / `save` / `shot` |
| `wixarticles.mjs` | 文章页生成：`run <key> <pageId>` |

关键实现约定：

- 区块模板复用页面上第一个 Section；`newSection()` = duplicate + 清空子项 + 配网格 + 重排行号。
- `addText()` 内部封装了 duplicate 富文本 → 等 `responsiveLayout` 就绪（轮询 20×300ms）
  → 改 gridArea/宽度 → 强制左对齐 → 写 HTML。
- 新组件创建后 `responsiveLayout.get` 可能短暂返回 `null`，`addText` 里已做轮询等待。
- 三卡片用 `cardRow()` 的 `<table>` 方案，桌面 332px×3 等宽，手机自动纵向压缩。

