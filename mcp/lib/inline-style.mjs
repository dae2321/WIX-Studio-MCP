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
