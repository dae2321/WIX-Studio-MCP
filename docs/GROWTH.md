# 如何为 WIX-Studio-MCP 获得更多流量

面向一个「开发者工具」类开源项目的实际打法。按**投入产出比**排序，不是按难度排序。

---

## 已经做完的（本次交付）

| 产物 | 路径 | 作用 |
|---|---|---|
| 落地页 | `docs/index.html` | 搜索引擎可收录的门面，含完整 SEO / OG / JSON-LD |
| 社交卡片图 | `docs/og.png` | 1200×630，链接分享时的预览图 |
| README 封面 | `docs/preview.png` | 点开仓库第一眼看到的东西 |
| 自动部署 | `.github/workflows/pages.yml` | push 到 main 自动发布到 GitHub Pages |
| SEO 文件 | `docs/robots.txt`、`docs/sitemap.xml` | 让爬虫能找到并索引 |

落地页走「技术手册」路线：白底、等宽字体、编号章节、表格化数据，首屏放真实终端输出
（`cli.mjs list` 与 `wix_status` 的实际返回）。没有装饰图形，可信度来自内容本身。

Pages 已通过 API 启用（`build_type=workflow`），push 到 main 会自动部署，无需手动设置。
注意：`configure-pages` 的 `enablement: true` 需要 admin 权限，GITHUB_TOKEN 没有，
用它反而会让 workflow 失败，所以不要加。

---

## 第一梯队：决定 80% 流量的三件事

### 1. 仓库元数据（15 分钟，影响最大）

GitHub 站内搜索和 Google 都依赖这几个字段，很多人完全忽略。

- **Description**（仓库右上 Settings 顶部）：
  ```
  132 MCP tools that read and write Wix Studio pages, layout, breakpoints and CSS — through the editor's internal API over CDP.
  ```
  必须包含 `MCP`、`Wix Studio`、`layout` —— 这是开发者真实会搜的词。

- **Topics**（Settings 里可加 20 个，这是 GitHub 站内搜索的主要权重来源）：
  ```
  mcp  model-context-protocol  wix  wix-studio  ai-agents  claude
  cursor  claude-code  cdp  chrome-devtools-protocol  web-automation
  no-code  developer-tools  playwright  nodejs  llm-tools
  ```

- **Website 字段**填落地页地址，GitHub 会把它显示在仓库侧边栏。

> 这一项之所以排第一：`mcp` 这个 topic 下的仓库每天被大量浏览，而你的项目确实属于这个类目。

### 2. 进入 MCP 生态的聚合列表（1 小时，长尾最稳）

MCP 目前没有中心化应用商店，流量分散在几个高权重列表里。**提交 PR 是免费的**：

| 列表 | 说明 |
|---|---|
| `punkpeye/awesome-mcp-servers` | 最知名的 MCP 列表，分类提交 |
| `modelcontextprotocol/servers` | 官方仓库的社区列表区 |
| `wong2/awesome-mcp-servers` | 另一个高流量镜像 |
| `chatmcp/mcp-server-directory` | 目录站 |
| Smithery / Glama / mcp.so | 三个主流的 MCP 目录站，支持提交 |

提交时的**一句话描述**模板：

> Wix Studio MCP — 132 tools to read and write Wix Studio page layout, responsive breakpoints and CSS through the editor's internal `documentServices` API over CDP. Unlike Wix's official MCP, it can change structure and styling.

关键：**明确写出「与官方 MCP 的差异」**。搜 MCP + Wix 的人，最想知道的就是这一点。

### 3. 回答真实问题（持续，转化率最高）

比推广更有效的是**出现在别人已经提问的地方**。这些地方的人带着明确需求而来：

- GitHub 上给 `wix` / `wix-studio` 相关仓库提 issue 的人
- Reddit `r/mcp`、`r/ClaudeAI`、`r/webdev`
- Wix 官方社区论坛的「API / 开发者」板块
- Stack Overflow 的 `wix` 标签

**注意**：只回答「如何用代码改 Wix Studio 布局」这类**确实能用上本项目**的问题，
并在回答里说明自己的项目。硬广会被删，也会损害可信度。

---

## 第二梯队：内容杠杆

### 4. 一篇讲「怎么做到的」技术文

开发者的信任来自**技术细节**，不是功能介绍。你仓库里现成的硬结论就是最好的素材：

- `ds.components.add()` 返回 id 却不落盘，只有 `duplicate` 真正创建
- 区块背景要同时改 `style` 和 `design`，否则 `getComputedStyle` 显示已改、画面仍是白底
- 富文本会剥离 `gap` / `grid-template-columns`，只能用 `<table>` 或原生网格
- 移动端断点必须走 `breakpoints.get(页面ref)` → `getPointerWithVariants` → `unpin` → `update`

这些是**别人搜不到、只有踩过才知道**的东西。标题示例：

> *Driving the Wix Studio editor's internal API: what actually works and what silently fails*

发布到：dev.to、Hashnode、掘金、V2EX，并在文中链接仓库。技术文的转化率远高于任何广告。

### 5. 一段 60 秒的录屏

「让 AI 改 Wix 页面布局」这件事，**看 10 秒比读 1000 字有效**。
录一个：打开编辑器 → 在 Claude 里输入需求 → 区块真的变了。
发到 X / B 站 / YouTube Shorts，配文字说明。

### 6. 中文社区（你的天然优势）

这个项目的开发过程是中文的，中文技术社区反而更好切入：

- 掘金 / V2EX / 少数派：写「我用 AI 操作 Wix 编辑器」的实践记录
- 微信公众号技术号投稿
- 小红书：#独立开发 #AI工具 这类标签有真实流量

中文内容可以比英文更个人化、更讲故事，不需要写成文档腔。

---

## 第三梯队：锦上添花

### 7. 示例仓库 + 模板
单独开一个 `wix-studio-mcp-examples` 仓库，放几个能直接跑的真实场景
（比如「把静态 HTML 稿转成 Wix 页面」）。示例仓库本身也会被搜索到，并反链主仓库。

### 8. 版本发布页
用 GitHub Releases 打 tag 写 changelog。Release 页面会被搜索引擎单独收录，
且订阅了仓库的人会收到通知 —— 这是**唯一能主动触达存量关注者**的渠道。

### 9. 对比型内容
`Wix 官方 MCP vs 本项目` 这类对比页，搜索意图极强。落地页第 02 节已经是这个结构，
可以单独扩成一篇文档。

---

## 不该做的

- **不要买 star**。GitHub 有检测，一旦被标记，开发者社区会立刻不信任。
- **不要在无关仓库刷 issue / PR 引流**。会被举报，且伤害账号权重。
- **不要过度承诺**。文档里已经写清了「Studio 1 only」「需要已登录浏览器」「布局写入无撤销」，
  这些限制反而是可信度的来源 —— 藏着才可疑。

---

## 度量：怎么知道有没有用

登录后看 `Insights → Traffic`：

| 指标 | 说明 |
|---|---|
| Views / Unique visitors | 总访问量，看趋势不看绝对值 |
| **Referrers** | **最重要** —— 知道流量从哪个列表/文章来，就加大那个渠道 |
| Popular content | 访客是只看 README，还是会点进 `skill/` 文档 |

有两条信号值得关注：
1. **clone 数 > star 数**：说明真的有人在用，比 star 有价值
2. **issue 出现真实使用问题**：说明工具被真正接入了

---

## 建议的执行顺序

1. 填好仓库 Description + Topics + Website（15 分钟，立刻生效）
2. 开启 GitHub Pages（1 分钟，之后 push 自动更新）
3. 向 3 个主要 MCP 列表提交 PR（1 小时，长尾持续）
4. 打第一个 Release 写清 changelog（30 分钟，触达关注者）
5. 写那篇「内部 API 踩坑」技术文（半天，最高质量外链）
6. 录 60 秒演示视频（1 小时，社交传播）
7. 持续回答真实问题（长期）

前四项一次性投入不到 3 小时，覆盖了绝大部分可获得的结构性流量。
