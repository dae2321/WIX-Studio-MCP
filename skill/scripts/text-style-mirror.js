// text-style-mirror.js — 在 Wix Studio canvas（wix_eval）里运行：把 WRichText 的内联样式镜像进组件级 style.properties
//
// 背景：Wix 文字编辑器退出时会按白名单重写 html（丢掉 font: 简写 / color / margin）→ 文字回落成组件默认 14px 黑字。
//       组件级 style 里的 fontSize/lineHeight/fontFamily/fontWeight/fontStyle/color/letterSpacing/textAlign/textTransform
//       在编辑器改写后仍然生效（SKILL.md 2.6.0 / compat-cheatsheet 13.3）。margin 兜不住。
//
// 用法（wix_eval 的 code）：在文件内容前面拼两行常量——
//   const __TSM_PAGE='aufjo'; const __TSM_DRY=true;            // 先 dry-run 看报告（不写）
//   const __TSM_PAGE='aufjo'; const __TSM_DRY=false;           // 正式写
//   + 可选 const __TSM_IDS=['comp-xxx'];                        // 只处理指定组件
// 也支持一个组件一个组件来：每次只传 __TSM_IDS。
// 返回 JSON：{page, dry, total, updated, same, skipped:[[id,原因]], fail:[[id,错误]], docH0, docH1}

const PAGE = (typeof __TSM_PAGE !== 'undefined') ? __TSM_PAGE : null;
const DRY = (typeof __TSM_DRY === 'undefined') ? true : !!__TSM_DRY;

function tsmSplitDecls(s) { return String(s || '').split(';').map(x => x.trim()).filter(Boolean); }

// 拆 font 简写：bold clamp(25px,3.3vw,30px)/1.21 Georgia,serif  →  size / lh / fam / weight / style
function tsmParseFontSh(v) {
  let depth = 0, slash = -1;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '/' && depth === 0) { slash = i; break; }
  }
  let left = v, lh = null, fam = null;
  if (slash >= 0) {
    left = v.slice(0, slash).trim();
    const rest = v.slice(slash + 1).trim();
    const m = /^(\S+)\s+([\s\S]+)$/.exec(rest);
    if (m) { lh = m[1]; fam = m[2].trim(); }
  }
  const toks = left.split(/\s+/).filter(Boolean);
  let size = null, weight = null, style = null;
  for (const t of toks) {
    const lt = t.toLowerCase();
    if (lt === 'bold' || /^[6-9]00$/.test(lt)) weight = lt === 'bold' ? '700' : lt;
    else if (lt === 'italic') style = 'italic';
    else if (lt === 'normal') { /* noop */ }
    else if (/px|em|rem|vw|clamp|calc|min|max|%/.test(lt)) size = t;
  }
  return { size, lh, fam, weight, style };
}

function tsmParseStyle(style) {
  const o = {};
  for (const d of tsmSplitDecls(style)) {
    const i = d.indexOf(':'); if (i < 0) continue;
    const k = d.slice(0, i).trim().toLowerCase();
    const v = d.slice(i + 1).trim();
    if (k === 'font') {
      const f = tsmParseFontSh(v);
      if (f.size) o.fontSize = f.size;
      if (f.lh) o.lineHeight = f.lh;
      if (f.fam) o.fontFamily = f.fam;
      if (f.weight) o.fontWeight = f.weight;
      if (f.style) o.fontStyle = f.style;
    }
    else if (k === 'font-size') o.fontSize = v;
    else if (k === 'line-height') o.lineHeight = v;
    else if (k === 'font-family') o.fontFamily = v;
    else if (k === 'font-weight') o.fontWeight = v === 'bold' ? '700' : v;
    else if (k === 'font-style') o.fontStyle = v;
    else if (k === 'color') o.color = v;
    else if (k === 'letter-spacing') o.letterSpacing = v;
    else if (k === 'text-transform') o.textTransform = v;
    else if (k === 'text-align') o.textAlign = v;
  }
  if (o.lineHeight && /^\d*\.?\d+$/.test(o.lineHeight)) o.lineHeight = o.lineHeight + 'em';
  return o;
}

if (!PAGE) return JSON.stringify({ error: 'define __TSM_PAGE first (e.g. const __TSM_PAGE="aufjo"; const __TSM_DRY=true;)' });

const tsmRoot = ds.pages.getReference(PAGE);
const tsmMap = {};
const tsmWalk = (r) => { let ks = []; try { ks = ds.components.getChildren(r); } catch (e) { } for (const k of ks) { tsmMap[k.id] = k; tsmWalk(k); } };
tsmWalk(tsmRoot);
const tsmOnly = (typeof __TSM_IDS !== 'undefined' && __TSM_IDS) ? new Set(__TSM_IDS) : null;

const tsmOut = { page: PAGE, dry: DRY, total: 0, updated: 0, same: 0, skipped: [], fail: [] };
const tsmH0 = Math.round(document.documentElement.scrollHeight);

for (const id of Object.keys(tsmMap)) {
  if (tsmOnly && !tsmOnly.has(id)) continue;
  let d = null; try { d = ds.components.data.get(tsmMap[id]); } catch (e) { }
  const html = (d && typeof d.text === 'string') ? d.text.trim() : '';
  if (!html) continue;
  tsmOut.total++;
  const m = /^<(p|h1|h2|h3|h4|h5|h6)\b([^>]*)>/i.exec(html);
  if (!m) { tsmOut.skipped.push([id, '非单段文字(卡片组/图片/视频块)']); continue; }
  if (/<(img|div|video|table|ul|ol)\b/i.test(html)) { tsmOut.skipped.push([id, '含嵌套块']); continue; }
  const stm = /style="([^"]*)"/.exec(m[2]);
  if (!stm) { tsmOut.skipped.push([id, '首标签无 style']); continue; }
  const props = tsmParseStyle(stm[1]);
  if (!props.fontSize) { tsmOut.skipped.push([id, '无字号: ' + stm[1].slice(0, 50)]); continue; }
  try {
    const st = ds.components.style.get(tsmMap[id]);
    const cur = (st && st.style && st.style.properties) || {};
    let diff = 0;
    for (const k of Object.keys(props)) if (String(cur[k] || '') !== String(props[k])) diff++;
    if (!diff) { tsmOut.same++; continue; }
    if (!DRY) {
      const next = JSON.parse(JSON.stringify(st));
      next.style = next.style || {};
      next.style.properties = Object.assign({}, next.style.properties || {}, props);
      ds.components.style.update(tsmMap[id], next);
    }
    tsmOut.updated++;
  } catch (e) { tsmOut.fail.push([id, String(e.message).slice(0, 80)]); }
}

if (!DRY) { await ds.waitForChangesAppliedAsync(); await new Promise(r => setTimeout(r, 800)); }
tsmOut.docH0 = tsmH0;
tsmOut.docH1 = Math.round(document.documentElement.scrollHeight);
return JSON.stringify(tsmOut).slice(0, 4000);