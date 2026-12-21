# 内置浏览器（omni_device_use）作业手册

用户在**豆包内置浏览器**里开着 Studio 编辑器时，这本手册就是**默认作业方式**。MCP 的 `wix_*` 工具只在客户端授权了 `WIX_EMBEDDED_CDP_URL` 时才能直连内置浏览器，没有端点就走注入法。全程实测于 2026-12-18 的整站文案补齐任务（6 页、CMS + 画布 + Velo 三层同改）。

## 何时用

- 默认场景：用户在内置浏览器里编辑，而 MCP 没拿到可用的 `WIX_EMBEDDED_CDP_URL`。
- 症状一：`wix_eval` 报 `MCP 没有连上浏览器…默认通道是 Agent 内置浏览器…`
- 症状二：`tab.sendCdpCommand(...)` 返回 `UNSUPPORTED_CAPABILITY`
- 症状三：`tab.evaluate` 里 `typeof documentServices === 'undefined'`

**不要**为此启动专用 Edge：用户当前就在内置浏览器里编辑同一个站点，两个编辑器同时开会互相覆盖。改用下面的主世界注入。

## 先判断：MCP 到底连的是哪个浏览器

豆包会话设 `WIX_AGENT=doubao` 后走内置浏览器桥（`wix_browser_status` 返回 `agent:"doubao"`、`mode:"inapp"`、`channel:"builtin-bridge"`）；其它会话默认专用 Edge，不会自动连豆包桥。判断只需一步：

```
wix_browser_status  →  {"mode":"embedded","embeddedAvailable":true,"connected":true,...}
```

- `mode: "embedded"` + `connected: true` → 走客户端授权的内置浏览器端点，可以直接用 `wix_*` 工具。
- `mode: "edge"` / `"cdp"` → MCP 指向专用 Edge 或 `WIX_CDP_URL`，跟内置浏览器**无关**；`embeddedAvailable:false` 说明客户端没给端点，用本手册的注入法。
- 端点要由**客户端**在 MCP 配置里给 `WIX_EMBEDDED_CDP_URL`（必要时再加 `WIX_BROWSER_MODE=embedded` 强制），然后重启 MCP 进程；进程内的 env 改不了。
- **禁止**自己去扫端口或猜 `127.0.0.1:<port>` 当调试地址。`Get-NetTCPConnection` 看到豆包进程占着某端口，也不代表那是 CDP 端点（实测 22101/49853 都不响应 `/json/version`）。
- 拿不到 `embedded` 就用本手册的注入法，功能上等价（能读写 `documentServices`、能改 Monaco 模型），只是不走 MCP 工具名。

## 一、拿到 documentServices

`tab.evaluate` 跑在隔离世界，看不到页面自己的 JS 全局；但同源的 **预览帧** 里挂着 `documentServices`：

```js
document.querySelector('iframe[name="preview-frame"]').contentWindow.documentServices
```

从隔离世界注入一段 `<script>` 到主世界执行，用 `postMessage` 把结果带回来：

```js
dsCall = async (code, timeoutMs = 90000) => {
  const want = '__mw' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
  const payload = `(function(){
    var id = ${JSON.stringify(want)};
    function reply(o){ o.__mwId = id; window.postMessage(o, "*"); }
    try {
      var w = document.querySelector('iframe[name="preview-frame"]').contentWindow;
      var doc = w.document;
      var sz = function(ms){ return new Promise(function(r){ setTimeout(r, ms); }); };
      var ds = w.documentServices;
      var p = (async function(document, window, sleep, ds){ ${code} })(doc, w, sz, ds);
      Promise.resolve(p).then(function(v){
        var s; try { s = JSON.stringify(v === undefined ? null : v); } catch(e){ s = JSON.stringify(String(v)); }
        reply({ ok: s });
      }, function(e){ reply({ err: String(e && (e.stack || e.message) || e) }); });
    } catch(e) { reply({ err: String(e && (e.stack || e.message) || e) }); }
  })();`;
  const res = await tab.evaluate(`return await new Promise((resolve) => {
    const want = ${JSON.stringify(want)};
    let timer = null;
    const onMsg = (ev) => { const d = ev.data; if (d && d.__mwId === want) { clearTimeout(timer); window.removeEventListener('message', onMsg); resolve(d); } };
    window.addEventListener('message', onMsg);
    timer = setTimeout(() => resolve({ err: 'TIMEOUT' }), ${timeoutMs});
    const s = document.createElement('script');
    s.textContent = ${JSON.stringify(payload)};
    document.documentElement.appendChild(s); s.remove();
  });`);
  if (res && res.err) return { __error: res.err };
  try { return JSON.parse(res.ok); } catch (e) { return { __raw: res.ok }; }
};
```

要点：

- 注入的 code 里 `document` / `window` 已被换成**预览帧**的，所以 `document.getElementById('comp-xxx')`、`scrollY` 都是画布坐标。
- 消息 id 必须在**外层**生成再注入。若在注入脚本里自己 `Math.random()`，外层监听永远匹配不上，表现为 `DEADLINE_EXCEEDED`。
- 同一份骨架换成 `topEval`（不取预览帧、直接传顶层 `window/document`）就能操作编辑器外壳，例如读 `window.monaco`。
- REPL 断开重连后 `dsCall` 会丢，重新贴一遍即可；不要以为浏览器坏了。

## 二、改画布内容

```js
const d = ds.components.data.get({ id: 'comp-xxxx', type: 'DESKTOP' });
ds.components.data.update({ id: 'comp-xxxx', type: 'DESKTOP' }, { ...d, text: html });
await ds.waitForChangesAppliedAsync();
await sleep(1500);
await ds.save();          // 存草稿
```

- 页面正文组件几乎都是 `StyledText`，`text` 就是一段 HTML。`<p>`、`<img>`、`<table>`、`<video controls src>` 都能被保留（已在 Wix 实测可播放）。
- 多段正文直接写多个 `<p>`，比 CMS 的 `\n`→`<br/>` 版本好看；这是允许的（见第六节）。
- 文本框会自动撑高并把后面的块推下去。改完量一遍「上一块底 == 下一块顶」。
- **别用「top 相同就判重叠」**：并排卡片本来就同 top，会误报成一堆 overlap。逐个块比较 `top[i] >= top[i-1]+height[i-1]` 只对纵向单列有意义。
- 测图片高度前先等加载：`await sleep(1500)` 再读 `naturalWidth`，否则会看到 49px / 95px 这种假高度。
- 编辑器整页重载后默认停在 Home；批量改之前先 `await ds.pages.getCurrentPageId()` 确认，别对着错误的页面写。

## 三、写 Velo 代码（内嵌面板的 Monaco）

编辑器底部代码面板是 Monaco，**模型在主世界**：

```js
// topEval
const m = window.monaco;
m.editor.getModels().map(x => x.uri.toString())
// → file:///public/pages/up1cr.js、file:///styles/global.css …
const model = m.editor.getModels().find(x => x.uri.toString().endsWith('/public/pages/up1cr.js'));
model.setValue(code);
```

- 面板开着「自動儲存已啟用」，`setValue` 后几百毫秒自动落盘。
- **验证方式**：`tab.goto` 编辑器 URL 整页重载（不是 back），再读模型 `length` 和一个特征字符串（新标题之类）。长度对、含特征串 = 真的存进去了。
- 只回读模型不算验证（可能只是内存里的值）。

### 绝对不要点「在 Wix IDE 中編碼」

实测后果：当前标签被导航到 `ide.wix-code.com/<siteId>`，Studio 编辑器整页丢失，未保存的画布改动一起没；IDE 里 `window.monaco` 也取不到（编辑器在别的容器里）。要写代码就用内嵌面板。

已经跳走了怎么回：`tab.goto` 原始 Studio URL → 等 8–10 秒 → `ds.pages.navigateTo(pid)` → 用 `ds.components.data.get` 抽查几个组件，确认改动还在（`ds.save` 过的在，没存的没了）。

### 写完做语法检查

```powershell
node -e "const s=require('fs').readFileSync('x.js','utf8').replace(/^\s*import[^\n]*\n/gm,''); new Function(s); console.log('ok')"
```

## 四、CMS 写入

- 纯文字字段：用 field-aware 补丁（`dryRun` 拿 `planHash` → 带 hash `apply`），返回 `verified: true` 才算成。
- 记录里**不存在**的字段（最常见 `image`）这条路走不通，改走 REST bulk：

```js
api('bulk/items/patch', 'data-items/bulk-patch-data-items', {
  dataCollectionId: 'BeyondEditorial',
  patches: [{ dataItemId: id,
    fieldModifications: [{ fieldPath: 'image', action: 'SET_FIELD', setFieldOptions: { value: wixImage } }] }],
  condition: { filter: { _id: { $eq: id } } },
  returnEntity: false,
});
```

- 新增记录：`bulk/items/insert` + `dataItems: [{ id, data }]`。
- 图片值：`wix:image://v1/<mediaId>/<file>#originWidth=W&originHeight=H`；W/H 用 ffprobe 读静态图拿真实尺寸，别猜。
- 网络抖动很常见（`UND_ERR_CONNECT_TIMEOUT` / `TIMEOUT`）。**超时不要重放**：先按 id 只读回查，确认没写进去再重试；写完后统一 `items/query` 回读比对，报 mismatch 数。

## 五、媒体上传

- 单文件 base64 接口对图片基本可用（个别超时重试能成），大文件必挂。
- 稳的做法：本地文件先 `FileBatchUpload` 换公网链接（`https://aka.doubaocdn.com/s/xxx`），再 `UploadImageToWixSite { siteId, imageUrls:[...], mimeType }` 让 Wix 去抓。
- 视频返回 `PENDING` 只是排队，**必须验真**：

```
HEAD https://video.wixstatic.com/video/<mediaId>/file
200 → 可用；403 持续十几分钟 → 处理失败，原样重传也没用
```

- 实测：1080p / 12.8MB 的采访片两次都卡在 403；`ffmpeg -vf scale=-2:540 -crf 28` 转成 9.5MB 后 2 分钟 READY。所以**大视频先降规格再传**，别指望重试。
- 页面里验证播放：写 `<video controls src="...">` 后读 `readyState / videoWidth / duration / error.code`，`readyState 4 + error null` 才算通。

## 六、CMS 驱动页面的「三层同步」铁律

页面 Velo 的常规写法：

```js
const before = render(page, initial);          // 本地常量
const after  = render(page, values);           // CMS 记录覆盖 initial
after.forEach((html, i) => { if (html !== before[i] || (i === 0 && result.items.length)) $w(widgets[i]).html = html; });
```

推论：

1. **画布静态文本 + CMS 记录 + Velo `initial` 三者相等** → `before === after` → 不重渲染 → 你在画布上精心排的 HTML（多段 `<p>`、图片、两栏表格）就是最终显示。
2. 只改 CMS 不改 `initial` → 运行时整块被 `render()` 的朴素输出顶掉，排版白做。
3. 反过来，画布 HTML 可以比 `render()` 富，代价是**一旦有人动 CMS 就会退回朴素版**。
4. `index === 0` 的块（通常是栏目小标签）每次都会重渲染，必须与 `render()` 输出严格一致。
5. `render()` 里 `img(id)` 只认 `wix:image://` 或 `https://`；记录没有 `image` 字段时它输出空，所以给图库补图的同时要在 `initial` 里同步补 `image`。

## 七、收尾检查清单

- [ ] `ds.save()` 返回后再整页重载，抽查 2–3 个组件文本是否还在
- [ ] 纵向各块首尾相接，`docH` 与改动前对比合理
- [ ] 图片 `naturalWidth > 0`、视频 `readyState === 4`
- [ ] CMS `items/query` 回读，mismatch = 0
- [ ] Velo 语法检查通过，`initial` 与 CMS 逐字段一致
- [ ] 没发布（发布要单独授权）