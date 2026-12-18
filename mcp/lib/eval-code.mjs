/**
 * wix_eval 入参归一化
 *
 * 历史问题（2026-12-18 实测）：用户把「已调用」的 IIFE 传进来，例如
 *   (() => { ... })()
 * 旧逻辑只看开头是不是箭头/function，于是又包了一层调用，变成 `((() => {...})())()`
 * —— 第一次调用的返回值被当函数再次调用，报 `TypeError: ... is not a function`。
 *
 * 归一化输出：
 *   fn     —— 纯函数值，自动补 `()`
 *   called —— 用户已自行调用，直接当表达式求值（绝不再包 `()`）
 *   body   —— 普通函数体，原样执行
 *
 * 判定思路（从外往内剥壳，而不是用正则猜）：
 *   1. 剥开未闭合的 `(` / 空白 / `async` 前缀
 *   2. 若此位置是 `function` 关键字 → 扫参数表 + 函数体
 *   3. 若此位置是 `(` → 可能是箭头参数表，也可能是 IIFE 的包裹括号，看括号后是 `=>` 还是别的
 *   4. 若此位置是标识符 → 单参数箭头函数
 *   5. 函数值扫完后，看剩余是空（fn）/ `(`（called）/ `.`（called）/ 其他（body）
 */

function skipString(s, i) {
  const q = s[i];
  i++;
  const n = s.length;
  while (i < n) {
    if (s[i] === '\\') { i += 2; continue; }
    if (s[i] === q) return i + 1;
    i++;
  }
  return n;
}

function skipLineComment(s, i) {
  while (i < s.length && s[i] !== '\n') i++;
  return i;
}

function skipBlockComment(s, i) {
  const end = s.indexOf('*/', i + 2);
  return end < 0 ? s.length : end + 2;
}

function skipSpace(s, i) {
  for (;;) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (s[i] === '/' && s[i + 1] === '/') { i = skipLineComment(s, i); continue; }
    if (s[i] === '/' && s[i + 1] === '*') { i = skipBlockComment(s, i); continue; }
    return i;
  }
}

/** 从 `(` 扫到匹配的 `)`，返回其后下标；不配对返回 -1 */
function scanParens(s, i) {
  let depth = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    if (c === '/' && s[i + 1] === '/') { i = skipLineComment(s, i); continue; }
    if (c === '/' && s[i + 1] === '*') { i = skipBlockComment(s, i); continue; }
    if (c === '(') depth++;
    else if (c === ')') { depth--; if (depth === 0) return i + 1; }
    i++;
  }
  return -1;
}

/** 从 `{` 扫到匹配的 `}`，返回其后下标 */
function scanBlock(s, i) {
  let depth = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    if (c === '/' && s[i + 1] === '/') { i = skipLineComment(s, i); continue; }
    if (c === '/' && s[i + 1] === '*') { i = skipBlockComment(s, i); continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i + 1; }
    i++;
  }
  return -1;
}

/** 箭头函数表达式体：扫到顶层 `;`、或回到包裹层的 `)` */
function scanExprBody(s, i) {
  const n = s.length;
  let depth = 0;
  while (i < n) {
    const c = s[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(s, i); continue; }
    if (c === '/' && s[i + 1] === '/') { i = skipLineComment(s, i); continue; }
    if (c === '/' && s[i + 1] === '*') { i = skipBlockComment(s, i); continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) return i;
      depth--;
    } else if (c === ';' && depth === 0) return i;
    i++;
  }
  return n;
}

/** `function` 关键字之后：参数表 + 函数体 */
function scanFunctionTail(s, i) {
  i = skipSpace(s, i + 'function'.length);
  if (s[i] !== '(') return -1;
  i = scanParens(s, i);
  if (i < 0) return -1;
  i = skipSpace(s, i);
  if (s[i] !== '{') return -1;
  return scanBlock(s, i);
}

/**
 * 尝试把 s[i..] 解析为一个函数值表达式，返回结束下标或 -1。
 * 会穿透任意层包裹括号。
 */
function scanFunctionValue(s, i) {
  i = skipSpace(s, i);

  // 剥 async
  if (/^async\b/.test(s.slice(i))) i = skipSpace(s, i + 5);

  if (/^function\b/.test(s.slice(i))) return scanFunctionTail(s, i);

  // `(` 开头：可能是箭头参数表，也可能是 IIFE 包裹
  if (s[i] === '(') {
    const afterParens = scanParens(s, i);
    if (afterParens < 0) return -1;
    const nxt = skipSpace(s, afterParens);
    // `(...) =>`  → 箭头函数参数表
    if (s[nxt] === '=' && s[nxt + 1] === '>') {
      let k = skipSpace(s, nxt + 2);
      if (s[k] === '{') return scanBlock(s, k);
      return scanExprBody(s, k);
    }
    // 否则是包裹：里面可能又是函数值
    const inner = scanFunctionValue(s, i + 1);
    if (inner < 0) return -1;
    const afterInner = skipSpace(s, inner);
    // 内层结束后必须是 `)`，否则不是包裹结构
    if (s[afterInner] !== ')') return -1;
    return afterInner + 1;
  }

  // 标识符开头的单参数箭头
  const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i));
  if (m) {
    const after = skipSpace(s, i + m[0].length);
    if (s[after] === '=' && s[after + 1] === '>') {
      let k = skipSpace(s, after + 2);
      if (s[k] === '{') return scanBlock(s, k);
      return scanExprBody(s, k);
    }
  }
  return -1;
}

function classify(src) {
  const t = src.trim();
  const end = scanFunctionValue(t, 0);
  if (end < 0) return 'body';

  // 函数值之后：跳过空白、以及可能的语句结束分号
  let i = skipSpace(t, end);
  while (t[i] === ';') i = skipSpace(t, i + 1);

  if (i >= t.length) return 'fn';        // 纯函数值
  if (t[i] === '(') return 'called';     // 已调用 f(...)
  if (t[i] === '.') return 'called';     // f.call / apply / bind
  return 'body';
}

/**
 * 把 wix_eval 的 code 归一化成可执行的 async 函数体。
 * @param {string} code
 * @returns {{ body: string, mode: 'fn'|'called'|'body' }}
 */
export function normalizeEvalCode(code) {
  const src = String(code ?? '').trim();
  if (!src) return { body: 'return null;', mode: 'body' };

  const mode = classify(src);
  if (mode === 'fn') return { body: `return await (${src})();`, mode };
  if (mode === 'called') return { body: `return await (${src});`, mode };
  return { body: src, mode };
}
