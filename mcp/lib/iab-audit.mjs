// 匿名几何审计：把宿主采集的 [tag, 匿名标签, x, y, w, h, overflow] 行
// 与同宽基线比较，输出越界、相交、位移和数量变化。纯函数，不访问浏览器。
export function wixAudit(rows, width, baseline) {
  const flags = [], moved = [], headings = [];
  const sorted = rows.map((r, i) => [...r, i]).sort((a, b) => a[3] - b[3]);
  for (let j = 0; j < sorted.length; j++) {
    const [tag, label, x, y, w, h, overflow, i] = sorted[j];
    if (tag !== 'P') headings.push([i, label, y]);
    if (overflow || x < -2 || x + w > width + 2) flags.push(['overflow', i]);
    if (baseline) {
      const b = baseline[i];
      if (!b || tag !== b[0] || label !== b[1]) moved.push([i, 'content/order']);
      else if ([x, y, w, h].some((v, k) => Math.abs(v - b[k + 2]) > 2)) moved.push([i, 'geometry']);
    }
    for (let k = j + 1; k < sorted.length && sorted[k][3] < y + h - 2; k++) {
      const [, , u, v, a, b, , idx] = sorted[k];
      if (Math.min(x + w, u + a) - Math.max(x, u) > 2 && b > 2) flags.push(['intersection', i, idx]);
    }
  }
  return {
    count: rows.length, headings, flagCount: flags.length, flags: flags.slice(0, 30),
    changes: moved.length, examples: moved.slice(0, 15),
    countDelta: baseline ? rows.length - baseline.length : null
  };
}
