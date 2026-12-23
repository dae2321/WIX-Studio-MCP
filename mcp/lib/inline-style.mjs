// 富文本组件（WRichText）的可见样式写在 HTML 内联 style 上，
// 组件级 style（ds.components.style.update）会被内联样式覆盖，
// 所以 wix_set_text_style 必须同步改写内联样式，否则"调用成功但界面没变化"。
const PROP_MAP = {
  color: "color",
  fontSize: "font-size",
  fontFamily: "font-family",
  fontWeight: "font-weight",
  fontStyle: "font-style",
  textAlign: "text-align",
  lineHeight: "line-height",
  letterSpacing: "letter-spacing",
  textDecoration: "text-decoration"
};

// 只改块级元素（h1-h6/p）的属性：text-align 对 inline span 无效
const BLOCK_ONLY = new Set(["text-align"]);

const TAG_RE = /<([a-z][\w-]*)([^>]*?)style\s*=\s*"([^"]*)"([^>]*)>/gi;

function upsert(style, prop, value) {
  const re = new RegExp("(" + prop.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&") + "\\s*:\\s*)[^;\"']+", "i");
  if (re.test(style)) return { style: style.replace(re, "$1" + value), hit: true };
  return { style: style.trim().replace(/;\s*$/, "") + (style.trim() ? ";" : "") + prop + ":" + value, hit: false };
}

/**
 * 把样式补丁同步到富文本 HTML 的内联样式。
 * 已存在该属性的元素就地改值；整篇都没有的，补到最内层（span）或块级元素上。
 * @returns {html, changed:boolean, props:string[]}
 */
export function patchInlineTextStyle(html, patch) {
  const entries = Object.entries(patch || {})
    .map(([k, v]) => [PROP_MAP[k], v])
    .filter(([k, v]) => k && v !== undefined && v !== null);
  if (!entries.length || typeof html !== "string" || !html.trim()) {
    return { html, changed: false, props: [] };
  }

  const hits = new Set();
  const changedProps = new Set();
  let out = html.replace(TAG_RE, (m, tag, pre, style, post) => {
    let next = style;
    for (const [prop, val] of entries) {
      if (BLOCK_ONLY.has(prop) && !/^(?:h[1-6]|p|div)$/i.test(tag)) continue;
      const r = upsert(next, prop, val);
      if (r.hit) { next = r.style; hits.add(prop); changedProps.add(prop); }
    }
    return `<${tag}${pre}style="${next}"${post}>`;
  });

  // 整篇都没写过的属性：text-align 补到第一个块级元素，其余补到最后一个带 style 的元素
  for (const [prop, val] of entries) {
    if (hits.has(prop)) continue;
    const all = [...out.matchAll(TAG_RE)];
    if (!all.length) {
      // 完全没有 style 属性：给最内层元素加一个
      out = out.replace(/<([a-z][\w-]*)([^>]*)>/i, (m, tag, rest) =>
        `<${tag}${rest} style="${prop}:${val}">`);
      changedProps.add(prop);
      continue;
    }
    const pick = BLOCK_ONLY.has(prop)
      ? all.find(x => /^(?:h[1-6]|p|div)$/i.test(x[1]))
      : all[all.length - 1];
    if (!pick) continue;
    const r = upsert(pick[3], prop, val);
    const replacement = `<${pick[1]}${pick[2]}style="${r.style}"${pick[4]}>`;
    const idx = out.lastIndexOf(pick[0]);
    if (idx < 0) continue;
    out = out.slice(0, idx) + replacement + out.slice(idx + pick[0].length);
    changedProps.add(prop);
  }

  return { html: out, changed: out !== html, props: [...changedProps] };
}

/** 从 HTML 内联样式里读回某属性的当前值（用于回读核对） */
export function readInlineTextStyle(html, prop) {
  const css = PROP_MAP[prop];
  if (!css || typeof html !== "string") return null;
  const re = new RegExp(css.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&") + "\\s*:\\s*([^;\"']+)", "i");
  const m = html.match(re);
  return m ? m[1].trim() : null;
}

// ---------------------------------------------------------------------------
// 2026-12-23：组件级 style 镜像（防止「用户一编辑文字，样式被编辑器洗掉」）
// Wix 文字编辑器退出时按白名单重写 html：font: 简写 / color / margin 被清，只剩 text-align / font-size / line-height。
// 把首块级标签的内联样式解析成组件级 style.properties 字段（fontSize/lineHeight/fontFamily/fontWeight/
// fontStyle/color/letterSpacing/textTransform/textAlign），编辑器改写后仍生效。margin 兜不住。
// ---------------------------------------------------------------------------
const MIRROR_CSS_MAP = {
  "font-size": "fontSize",
  "line-height": "lineHeight",
  "font-family": "fontFamily",
  "font-weight": "fontWeight",
  "font-style": "fontStyle",
  "color": "color",
  "letter-spacing": "letterSpacing",
  "text-transform": "textTransform",
  "text-align": "textAlign"
};

function parseFontShorthand(v) {
  let depth = 0, slash = -1;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "/" && depth === 0) { slash = i; break; }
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
    if (lt === "bold" || /^[6-9]00$/.test(lt)) weight = lt === "bold" ? "700" : lt;
    else if (lt === "italic") style = "italic";
    else if (lt === "normal") { /* noop */ }
    else if (/px|em|rem|vw|clamp|calc|min|max|%/.test(lt)) size = t;
  }
  return { size, lh, fam, weight, style };
}

/**
 * 从 WRichText 的 html 解析首块级标签（p/h1-h6）的内联样式 → 组件级 style.properties 可用的 props。
 * 只处理单段文字（不含 img/div/video/table/ul/ol 嵌套块）；拿不到字号返回 {}（不镜像）。
 */
export function textStylePropsFromHtml(html) {
  const h = (typeof html === "string" ? html : "").trim();
  if (!h) return {};
  const m = /^<(p|h1|h2|h3|h4|h5|h6)\b([^>]*)>/i.exec(h);
  if (!m) return {};
  if (/<(img|div|video|table|ul|ol)\b/i.test(h)) return {};
  const stm = /style="([^"]*)"/.exec(m[2]);
  if (!stm) return {};
  const o = {};
  for (const d of stm[1].split(";").map((x) => x.trim()).filter(Boolean)) {
    const i = d.indexOf(":");
    if (i < 0) continue;
    const k = d.slice(0, i).trim().toLowerCase();
    const v = d.slice(i + 1).trim();
    if (k === "font") {
      const f = parseFontShorthand(v);
      if (f.size) o.fontSize = f.size;
      if (f.lh) o.lineHeight = f.lh;
      if (f.fam) o.fontFamily = f.fam;
      if (f.weight) o.fontWeight = f.weight;
      if (f.style) o.fontStyle = f.style;
    } else {
      const key = MIRROR_CSS_MAP[k];
      if (key) o[key] = (key === "fontWeight" && v === "bold") ? "700" : v;
    }
  }
  if (o.lineHeight && /^\d*\.?\d+$/.test(o.lineHeight)) o.lineHeight = o.lineHeight + "em";
  if (!o.fontSize) return {};
  const out = {};
  for (const k of Object.values(MIRROR_CSS_MAP)) if (o[k] !== undefined) out[k] = o[k];
  return out;
}
