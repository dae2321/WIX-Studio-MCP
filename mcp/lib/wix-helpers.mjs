// Wix 通用辅助：文本 diff、iframe 偏移、global.css 读取脚本
// 这些与原 server.js 内的实现保持一致，改动需同步验证。

// 逐行朴素 diff：返回公共前缀/后缀之外的变化块，够用于人工核对
export function lineDiff(before, after) {
  const a = String(before).split("\n");
  const b = String(after).split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++;
  const removed = a.slice(head, a.length - tail);
  const added = b.slice(head, b.length - tail);
  return {
    changed: removed.length > 0 || added.length > 0,
    startLine: head + 1,
    removedLines: removed.length,
    addedLines: added.length,
    removed: removed.slice(0, 40),
    added: added.slice(0, 40)
  };
}

// 取编辑器 iframe 在页面坐标系中的偏移，用于 CDP 裁剪截图
export async function frameOffset(p) {
  return p.evaluate(() => {
    const ifr = [...document.querySelectorAll("iframe")].find((f) =>
      /renderer\/render\/document/.test(f.src || "")
    );
    if (!ifr) return null;
    const b = ifr.getBoundingClientRect();
    return { x: b.x, y: b.y };
  });
}

// 读取 styles/global.css 描述符（注入到 dsEval 的函数体里用）
export const CSS_READ_BODY = `
  const fsys = ds.wixCode.fileSystem;
  const roots = fsys.getRoots();
  const kids = await fsys.getChildren(roots.styles);
  const file = Object.values(kids || {}).find(d => d && d.name === 'global.css');
  if (!file) throw new Error('没有找到 styles/global.css');
`;
