# Studio 布局与样式修复（MCP 实战）

## 核心结论：响应式站点用 `responsiveLayout`，不是 `components.layout`

Studio 响应式页面的真实几何来自 CSS Grid，数据源是：

```js
ds.responsiveLayout.get(ref)        // 读取 SingleLayoutData
ds.responsiveLayout.update(ref, data) // 写回
```

`ds.components.layout.get/update` 对响应式容器只返回占位值（160×90），改它不会改变 DOM。修复布局必须用 `responsiveLayout`。

### SingleLayoutData 结构

```js
{
  itemLayout: {
    alignSelf: 'start' | 'center' | 'end' | 'stretch',
    justifySelf: 'start' | 'center' | 'end' | 'stretch',
    margins: { top/right/bottom/left: { type:'spx', value: 数字 } },
    gridArea: { rowStart, rowEnd, columnStart, columnEnd }
  },
  componentLayout: {
    width:  { type:'percentage' | 'px' | 'auto', value },
    height: { type:'px' | 'auto', value },
    minHeight: { type:'px', value }
  },
  containerLayout: { type:'GridContainerLayout', rows, columns, padding } // 仅容器有
}
```

## 典型故障：负 margin-bottom + alignSelf end

本站首页 `30 Years` 区块曾出现标题压住段落和按钮：

- 标题 `comp-mx5vsvxp`：`itemLayout.margins.bottom = -327.97spx`，`alignSelf = end`
- 父容器行高 117px，标题实际高 251px → 标题下沉 385px，覆盖下方段落与按钮

诊断数据（修复前）：

```
overlap: comp-mx5vsvxp <> comp-mx5vsvxt  (516x115)
overlap: comp-mx5vsvxp <> comp-mx5vsvxy  (516x136)
negativeMargins: comp-mx5vsvxp margin-bottom=-385.008px align=end
```

修复：

```js
const ref = { id: 'comp-mx5vsvxp', type: 'DESKTOP' };
const layout = ds.responsiveLayout.get(ref);
layout.itemLayout.alignSelf = 'start';
layout.itemLayout.margins.bottom = { type: 'spx', value: 0 };
ds.responsiveLayout.update(ref, layout);
await ds.waitForChangesAppliedAsync();
```

修复后：标题、段落、按钮间距 47px，重叠数为 0，区块由 458px 自动增高到 637px。

## 对应的 MCP 工具（wix-studio）

| 目的 | 工具 |
|---|---|
| 找重叠/负边距 | `wix_diagnose_layout {pageId}` |
| 读某个组件的布局数据 | `wix_get_responsive_layout {componentId}` |
| 改边距/对齐/宽高 | `wix_update_responsive_layout {componentId, marginBottom:0, alignSelf:'start'}` |
| 截图确认 | `wix_screenshot` |

标准流程：`wix_diagnose_layout` → 读 `wix_get_responsive_layout` → `wix_update_responsive_layout` → `wix_screenshot` → `wix_save`。

## CSS 的边界

- `styles/global.css` 在**线上站点**生效，但**不会实时作用于编辑器画布**（写入后编辑器里测量值不变）。
- 因此不要用 global.css 去修编辑器草稿布局；用 `responsiveLayout` 改数据。
- global.css 适合做线上主题增强，且需重新发布后生效。

## 样式写入（已验证）

| 对象 | API | 说明 |
|---|---|---|
| 文本/图片/区块样式 | `ds.components.style.update(ref, fullStyleObj)` | 传完整对象，至少包含 `style.properties` |
| 文本属性 | `props.color / fontSize / fontFamily / fontWeight / textAlign / lineHeight / letterSpacing` | 直接改 `style.properties` |
| 区块背景 | `style.properties.bg` + `alpha-bg`；图片走 `ds.components.design.update(ref, design)` 的 `background.mediaRef` | 两者配合 |
| 页面背景 | `ds.pages.data.update(pageId, {...data, pageBackgrounds})` | `background.update()` 实测不生效 |
| 主题色板 | `ds.theme.colors.update(完整颜色表)` | 参数必须是整个颜色映射，不是单个色 |
| 按钮样式 | `$st-css` 字符串 | 用正则替换 `.root` / `.root::label` 块内的颜色 |

## 页面结构与新增区块

- 顶层区块是 `responsive.components.Section`，页面直接子级还混有 `RefComponent`、`AppController`，遍历时要按类型过滤。
- 空白页建好后用 `wix_add_section`（从首页复制指定序号区块）或 `wix_copy_section` 搭建。
- 复制页面会自动处理导航项；删除页面时导航项一并清理（实测）。

## 移动端断点（320–750）

### 切换断点的正确方式

顶栏三个断点按钮：

| 断点 | 选择器 |
|---|---|
| 桌面 1001+ | `[data-hook="breakpoint-1001-up"]` |
| 平板 751–1000 | `[data-hook="breakpoint-751-1000"]` |
| 手机 320–750 | `[data-hook="breakpoint-320-750"]` |

`ds.deviceType.set('MOBILE')` **不会**切换画布宽度，只改内部标记；必须点断点按钮，或调用 MCP `wix_set_breakpoint {device:"mobile"}`。切换后画布宽度变为 390，`wix_diagnose_layout` 才反映移动端真实渲染。

### 本次移动端实测

- 首屏区块 375×391；段落容器与按钮容器整体垂直居中（wrap 的 `margin-top` 约 145px），两个按钮上下堆叠。
- 首屏大标题是烘焙在 `Banner.png` 里的，不是文本组件；背景由 section 的 `design.background` 控制。
- 原 `alignType: center` 时，移动端只露出标题的残片（“g Gear”）。
- 改为 `alignType: "right"` 后，移动端裁掉左侧文字区，只保留人物照片；桌面图宽高比正好 3:1，右对齐对桌面无可见影响。
- 移动端诊断结果：重叠 0、负边距 0。

### 移动端的已知限制

- 容器级布局更新（section 高度、wrap 外边距）在移动断点下，`responsiveLayout.update` 会改数据但不重新生成 CSS；DOM 高度/边距保持不变。叶子组件（文本、图片）的布局更新可用。
- 因此移动端首屏高度、按钮位置这类容器级调整，目前仍需在 Studio UI 手动拖拽，或改用其他方案。
- 烘焙在图片中的标题无法改文案；要在移动端换标题，需要新图或新增移动端专用文本组件。

## 已知边界

- `gridArea` 目前只读；跨行/跨列调整尚未封装进 MCP。
- 移动端布局（≤1000px）是独立变体，桌面修复不会自动同步，需要单独验证。
- 固定定位（fixedPosition）组件不参与网格重叠诊断。
