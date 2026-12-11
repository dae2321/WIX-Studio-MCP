import { spawn } from 'node:child_process';
import path from 'node:path';

const cwd = path.join(process.cwd(), 'tools', 'wix-studio-mcp');
const child = spawn('node', [path.join(cwd, 'server.js')], {
  cwd, env: { ...process.env, WIX_CDP_URL: 'http://127.0.0.1:9222' }, stdio: ['pipe', 'pipe', 'pipe']
});
let buf = '';
const pending = new Map();
child.stdout.on('data', d => {
  buf += d.toString(); let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    try { const m = JSON.parse(line); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } } catch (e) {}
  }
});
child.stderr.on('data', d => console.error('[err] ' + d.toString().slice(0, 300)));
const send = o => child.stdin.write(JSON.stringify(o) + '\n');
let seq = 1;
const rpc = (method, params) => {
  const id = seq++;
  return new Promise((res, rej) => {
    pending.set(id, res);
    send({ jsonrpc: '2.0', id, method, params });
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout')); } }, 180000);
  });
};
const call = async (name, args = {}) => {
  const r = await rpc('tools/call', { name, arguments: args });
  const t = r.result?.content?.[0]?.text || '';
  if (r.result?.isError) return { __err: t };
  try { return JSON.parse(t); } catch (e) { return { __raw: t.slice(0, 300) }; }
};

const R = [];
const ok = (n, note) => R.push({ n, s: 'PASS', note: note || '' });
const bad = (n, note) => R.push({ n, s: 'FAIL', note: (note || '').slice(0, 150) });
const skip = (n, note) => R.push({ n, s: 'SKIP', note: note || '' });

const t = async (name, args, fmt, opts = {}) => {
  if (opts.skip) { skip(name, opts.skip); return null; }
  try {
    const r = await call(name, args);
    if (r && r.__err) {
      if (opts.expectError) ok(name, '按预期被拦截');
      else bad(name, r.__err);
      return r;
    }
    ok(name, fmt ? String(fmt(r)).slice(0, 90) : '');
    return r;
  } catch (e) { bad(name, e.message); return null; }
};

try {
  await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'selftest', version: '1' } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
  const list = await rpc('tools/list', {});
  const allTools = (list.result?.tools || []).map(x => x.name);
  console.log('REGISTERED=' + allTools.length);

  // ---------- Phase 1 环境与界面 ----------
  await t('wix_set_canvas', { canvasWidth: 1485 }, r => 'canvas=' + r.canvasWidth);
  await t('wix_ui_panel_state', {}, r => 'bp=' + r.breakpoint + ' dialogs=' + r.visibleDialogs + ' canvas=' + r.canvasWidth);
  await t('wix_ui_list_hooks', { filter: 'breakpoint' }, r => 'hooks=' + r.count);
  await t('wix_ui_close_overlays', { rounds: 1 }, r => 'stillCovered=' + r.stillCovered);
  await t('wix_set_breakpoint', { device: 'tablet' }, r => JSON.stringify(r).slice(0, 40));
  await t('wix_set_breakpoint', { device: 'desktop' }, r => JSON.stringify(r).slice(0, 40));

  // ---------- Phase 2 只读结构 ----------
  const pages = await t('wix_list_pages', {}, r => 'pages=' + (Array.isArray(r) ? r.length : JSON.stringify(r).slice(0, 40)));
  const pid = 'c1dmp';
  await t('wix_get_page', { pageId: pid }, r => 'title=' + r.title);
  await t('wix_page_structure', { pageId: pid, textOnly: true, maxDepth: 3 }, r => 'nodes=' + (Array.isArray(r) ? r.length : 'obj'));
  await t('wix_list_sections', { pageId: pid }, r => 'sections=' + (Array.isArray(r) ? r.length : 'obj'));
  await t('wix_find_images', { pageId: pid }, r => 'images=' + (Array.isArray(r) ? r.length : 'obj'));
  await t('wix_get_component', { componentId: 'comp-mx5w4czg' }, r => 'hasData=' + !!r);
  await t('wix_get_component_style', { componentId: 'comp-mx5w4czo' }, r => 'font=' + (r.style && r.style.properties ? r.style.properties.fontSize : '?'));
  await t('wix_get_responsive_layout', { componentId: 'comp-mx5w4czg' }, r => 'hasLayout=' + !!r.layout);
  await t('wix_diagnose_layout', {}, r => 'overlaps=' + (r.overlaps ? r.overlaps.length : r.overlapCount));
  await t('wix_sections_audit', {}, r => 'secs=' + r.sectionCount + ' overlaps=' + r.overlapCount);
  await t('wix_measure', { componentIds: ['comp-mx5w4czg', 'comp-mx5w4czo'] }, r => 'items=' + r.items.length);
  await t('wix_baseline_save', {}, r => 'heights=' + JSON.stringify(r.heights));
  await t('wix_baseline_diff', {}, r => 'changed=' + r.changed + ' n=' + r.diffCount);
  await t('wix_checkpoint', { label: 'selftest' }, r => 'snap=' + String(r.snapshotId).slice(0, 18));
  await t('wix_reindex_rows', {}, r => 'rewritten=' + r.changed.length);

  // ---------- Phase 3 CSS ----------
  const css = await t('wix_css_get', {}, r => 'len=' + r.length + ' nth=' + r.nthOfTypeRules.length);
  const originalCss = css && css.content ? css.content : null;
  await t('wix_css_diff', { content: originalCss || '' }, r => 'changed=' + r.changed);
  await t('wix_css_block_list', {}, r => 'blocks=' + r.blocks.length);
  await t('wix_css_plan', {}, r => 'stable=' + r.plans.filter(p => !p.fragile).length + '/' + r.plans.length);
  await t('wix_css_block_set', { name: 'mcp-selftest', css: '/* selftest block, will be removed */' }, r => r.action + ' len=' + r.afterLength);
  await t('wix_css_block_list', {}, r => 'blocks=' + r.blocks.length + ' names=' + JSON.stringify(r.blocks.map(b => b.name)));
  if (originalCss) {
    await t('wix_css_set', { content: originalCss, probeSelector: 'main > section:nth-of-type(3) h2' }, r => 'len=' + r.afterLength + ' font=' + (r.probe ? r.probe.fontSize : '?'));
    await t('wix_css_block_list', {}, r => 'restored blocks=' + r.blocks.length);
  }

  // ---------- Phase 4 代码 ----------
  await t('wix_list_code', {}, r => 'roots=' + (Array.isArray(r) ? r.length : 'obj'));
  await t('wix_read_code', { path: 'styles/global.css' }, r => 'len=' + (r.content ? r.content.length : '?'));
  await t('wix_code_search', { query: 'nth-of-type', path: 'styles' }, r => 'hits=' + r.matchCount);
  await t('wix_code_lint', {}, r => 'files=' + r.scannedFiles + ' ' + JSON.stringify(r.summary));
  const bk = await t('wix_code_backup', { path: 'styles/global.css' }, r => 'files=' + r.fileCount);

  // ---------- Phase 5 截图 ----------
  await t('wix_shot_section', { componentId: 'comp-mx5w4czg' }, r => 'shot=' + r.file.split('\\').pop());
  await t('wix_ui_shot_window', {}, r => 'shot=' + r.file.split('\\').pop());

  // ---------- Phase 6 可回滚写入 ----------
  const style = await call('wix_get_component_style', { componentId: 'comp-mx5w4d03__item1' });
  const origSize = style && style.style && style.style.properties ? style.style.properties.fontSize : null;
  if (origSize) {
    await t('wix_set_text_style', { componentId: 'comp-mx5w4d03__item1', fontSize: '35px' }, r => JSON.stringify(r).slice(0, 40));
    const chk = await call('wix_get_component_style', { componentId: 'comp-mx5w4d03__item1' });
    const nowSize = chk && chk.style && chk.style.properties ? chk.style.properties.fontSize : null;
    if (nowSize === '35px') ok('wix_set_text_style:verify', '35px 生效');
    else bad('wix_set_text_style:verify', '期望 35px，实得 ' + nowSize);
    await t('wix_set_text_style', { componentId: 'comp-mx5w4d03__item1', fontSize: origSize }, r => 'restored ' + origSize);
  } else {
    skip('wix_set_text_style', '取不到原始字号');
  }

  const comp = await call('wix_get_component', { componentId: 'comp-mx5w4czo' });
  const compHtml = comp && comp.data ? comp.data.text : null;
  if (compHtml) {
    await t('wix_set_text', { componentId: 'comp-mx5w4czo', html: compHtml }, r => 'noop write ok');
  } else skip('wix_set_text', '取不到原始 html');

  const pg = await call('wix_get_page', { pageId: pid });
  if (pg && pg.title) {
    await t('wix_update_page', { pageId: pid, title: pg.title }, r => 'noop title=' + (r.title || '?'));
  } else skip('wix_update_page', '取不到页面标题');

  await t('wix_set_section_visible', { componentId: 'comp-mx5w4cyy', visible: true }, r => 'hidden=' + r.hidden);

  // ---------- Phase 7 保护与官方 ----------
  await t('wix_publish', { confirm: false }, null, { expectError: true });
  await t('wix_auth_status', {}, r => 'authorized=' + r.authorized);
  const ot = await call('wix_official_tools', {});
  if (ot && ot.__err) skip('wix_official_tools', '未授权，需先 wix_auth_login');
  else ok('wix_official_tools', 'total=' + ot.total);
  skip('wix_official_call', '依赖官方授权');
  await t('wix_eval', { code: 'return 1 + 1;' }, r => 'eval=' + JSON.stringify(r));

  // 高危/破坏性：跳过并说明
  for (const [n, why] of [
    ['wix_create_page', '会新建页面'],
    ['wix_duplicate_page', '会复制页面'],
    ['wix_delete_page', '删除不可轻易恢复'],
    ['wix_delete_component', '删除不可轻易恢复'],
    ['wix_duplicate_component', '会在页面留副本'],
    ['wix_insert_section_after', '会新增区块并改行号'],
    ['wix_reorder_sections', '会改区块顺序'],
    ['wix_move_component', '会跨容器移动组件'],
    ['wix_rich_text_gap', '会改动富文本内容'],
    ['wix_write_code', '整文件覆盖（已由 code_apply 覆盖）'],
    ['wix_delete_code', '删除代码文件'],
    ['wix_set_image', '会替换图片'],
    ['wix_set_link', '会改链接'],
    ['wix_set_button', '会改按钮'],
    ['wix_set_section_background', '会改区块底色'],
    ['wix_set_page_background', '会改页面底色'],
    ['wix_set_theme_color', '会改全站主题色'],
    ['wix_set_button_style', '会改按钮样式'],
    ['wix_set_component_style', '会整体覆盖样式'],
    ['wix_set_texts', '批量改文本'],
    ['wix_set_layout', '对响应式容器无效'],
    ['wix_add_menu_item', '会改导航'],
    ['wix_remove_menu_item', '会改导航'],
    ['wix_add_section', '会追加区块'],
    ['wix_copy_section', '会复制区块'],
    ['wix_update_responsive_layout', '会改布局（其他工具已覆盖）'],
    ['wix_code_apply', '已单独验证过'],
    ['wix_code_restore', '已单独验证过'],
    ['wix_auth_login', '需要人工点浏览器同意'],
    ['wix_auth_logout', '会清掉授权'],
    ['wix_ui_click', '已单独验证过'],
    ['wix_ui_set_files', '需要开着媒体管理器'],
    ['wix_add_menu_item_dummy', '占位']
  ]) { if (allTools.includes(n)) skip(n, why); }

  console.log('\n=== RESULT ===');
  const pass = R.filter(x => x.s === 'PASS').length;
  const fail = R.filter(x => x.s === 'FAIL').length;
  const sk = R.filter(x => x.s === 'SKIP').length;
  for (const x of R) console.log([x.s.padEnd(4), x.n.padEnd(34), x.note].join(' '));
  console.log('\nPASS=' + pass + ' FAIL=' + fail + ' SKIP=' + sk + ' TOTAL_REPORTED=' + R.length + ' REGISTERED=' + allTools.length);
} catch (e) {
  console.log('FATAL ' + e.message);
}
child.kill();
process.exit(0);
