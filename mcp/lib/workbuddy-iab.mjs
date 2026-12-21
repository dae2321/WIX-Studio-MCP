// WorkBuddy 内置浏览器（browser-use / mcp__browser__*）宿主路由与离线分析。
//
// 背景：WorkBuddy 的内置浏览器（IAB）只通过 mcp__browser__* 暴露标签、可见 DOM、坐标操作、
// 截图与批量执行，没有任意 JS 求值，也没有可连接的 CDP 端点。因此这个通道里 MCP 进程
// 不连浏览器、不起桥、不启动 Edge，只做四件事：
//   1) 路由：把宿主列出的浏览器/标签匹配到目标 Wix 编辑器，给出下一步 mcp__browser__* 调用；
//   2) 错误恢复：把 WorkBuddy 的 browser error code 归类成可执行的恢复建议（不重放写入）；
//   3) 快照解析：解析 dom_cua_get_visible_dom 的可见 DOM 文本，筛出可操作节点与风险控件；
//   4) 批次规划：校验并生成 cua_execute 批次，按截图缩放比例把坐标换算回 CSS 像素。
//
// 纯函数模块：不访问浏览器、不发网络请求、不读写状态文件、不返回页面原文或会话参数。
import {wixAudit} from './iab-audit.mjs';
export {wixAudit};

/** 宿主路由共用的访问状态字段：hostAccess 是观察值，accessIssue 只接受原因类别。 */
export function iabAccessFields(z) {
  return {
    hostAccess: z.enum(['unknown', 'allowed', 'blocked']).optional(),
    accessIssue: z.enum(Object.keys(ACCESS_HINTS)).optional()
  };
}

export const WORKBUDDY_IAB_TOOLS = Object.freeze([
  'browsers_list', 'browser_info', 'user_open_tabs', 'tabs_claim', 'tabs_list', 'tabs_get',
  'tabs_finalize', 'tabs_close', 'tabs_new', 'tab_url', 'tab_title', 'tab_goto', 'tab_reload',
  'tab_focus', 'tab_screenshot', 'dom_cua_get_visible_dom', 'dom_cua_click', 'dom_cua_double_click',
  'dom_cua_type', 'dom_cua_keypress', 'dom_cua_scroll', 'dom_cua_set_form_value',
  'cua_click', 'cua_double_click', 'cua_move', 'cua_drag', 'cua_scroll', 'cua_keypress',
  'cua_type', 'cua_execute'
]);
export const WORKBUDDY_IAB_CAPABILITIES = Object.freeze([
  'navigation', 'screenshot', 'cua', 'batch', 'dom_cua', 'dom_cua_form', 'visibility', 'user_tabs'
]);
// 协议 limits（browser_info 返回值）；只保留会直接影响规划的字段。
export const WORKBUDDY_IAB_LIMITS = Object.freeze({
  maxBrowsers: 1, maxTabs: 256, tabModel: 'multi_tab', screenshotDimension: 16384,
  batchActions: 100, domSnapshotCharacters: 20000, domSnapshotElements: 200,
  textCharacters: 1000000, keySequence: 8, dragPoints: 256
});

const ACCESS_HINTS = {
  'origin-denied': '宿主拒绝站点访问（origin_not_approved）。请用户核对 WorkBuddy 浏览器控制的站点授权；不要改用外部浏览器或注入脚本。得到确认后在同一标签只读复核。',
  'prompt-unavailable': '宿主无法弹出审批。请用户在可交互的会话中开启浏览器控制并完成授权；保留已确认的单站规则，不自动修改安全策略。',
  'rule-still-denied': '已确认放行仍被拒绝：保留草稿与进度，核对生效策略或客户端版本，不重复要求修改同一设置。',
  'managed-deny': '宿主明确提示受管理策略限制：由管理员核对有效策略，不能自动改用其他入口。'
};

// WorkBuddy browser error code → [category, hint, retryable]
// 来源：browser-mcp 的 error.code 枚举（protocol v1）。
const ERROR_TABLE = {
  unavailable: ['client', '浏览器控制当前不可用：确认 WorkBuddy「设置 > Agent > 浏览器控制」已开启且 Browser Use 插件已启用，再从 mcp__browser__browsers_list 开始。', false],
  unsupported_platform: ['client', '当前平台不支持 WorkBuddy 浏览器控制。不要改用其他浏览器或注入脚本，如实告知用户。', false],
  protocol_mismatch: ['client', '浏览器控制协议版本不一致：需要更新 WorkBuddy 或浏览器扩展，不要绕过协议。', false],
  unsupported_method: ['client', '当前浏览器实例不支持该方法：先用 mcp__browser__browser_info 核对 capabilities，只调用已声明能力内的工具。', false],
  invalid_params: ['params', '参数不符合 schema：坐标非负、keys 1–8 项、drag 2–256 点、clip 不超出视口、批量 ≤100 步。修正后再调用，不要原样重试。', false],
  session_not_active: ['session', '会话授权已失效：重新 browsers_list → browser_info → user_open_tabs → tabs_claim，不复用旧 browser_id/tab_id。', true],
  renderer_not_ready: ['transient', '页面/渲染器尚未就绪：只读等待后重新 dom_cua_get_visible_dom 或截图，不重复写入。', true],
  preview_not_mounted: ['transient', '预览尚未挂载：确认已进入预览并等画面出现，再重新读取可见 DOM 或截图。', true],
  clip_outside_viewport: ['params', '截图裁剪区超出视口：把 clip 收进视口，或先滚动/缩小区域再截。', false],
  browser_not_found: ['stale', '浏览器实例已变化：从 mcp__browser__browsers_list 重新开始，不复用旧 browser_id。', true],
  host_restarted: ['stale', '宿主已重启：旧 browser_id/tab_id/node_id 全部作废，从 browsers_list 重新开始。', true],
  tab_not_found: ['stale', '标签不存在或已关闭：重新 mcp__browser__user_open_tabs / tabs_list 并重新 claim。', true],
  stale_tab: ['stale', '标签已导航或重建：重新列出并 claim 标签，旧 node_id 一并作废。', true],
  stale_ref: ['stale', '仅 node_id 过期，操作未发送。重新 mcp__browser__dom_cua_get_visible_dom 取新 node_id；目标不明确就停止并报告，不要重试旧 id。', true],
  tab_not_owned: ['claim', '该标签归其他会话所有：不要操作；只处理本会话 tabs_list 返回的受控标签。', false],
  claim_required: ['claim', '先对 user_open_tabs 返回的精确 tab_id 调用 mcp__browser__tabs_claim，成功后再操作。', true],
  url_not_allowed: ['access', '宿主不允许访问该 URL：停止该标签操作，请用户确认浏览器控制与站点放行；不要换浏览器或注入脚本。', false],
  origin_not_approved: ['access', '宿主未放行该来源：请用户在 WorkBuddy 中放行该站点后，在同一标签只读复核；不要请求全局放行。', false],
  interaction_denied: ['access', '交互被安全确认拒绝：说明将执行的动作和影响，等用户明确确认后再继续，不得绕过。', false],
  cancelled: ['cancelled', '操作已被用户或宿主取消：停止当前流程并保留现场。', false],
  deadline_exceeded: ['unknown', '结果未知（可能已生效）：先只读核对 URL、可见 DOM 或截图，确认未生效前不得重放写入。', true],
  outcome_unknown: ['unknown', '结果未知（可能已生效）：先只读核对现场，确认未生效前不得重放写入。', true],
  extension_disconnected: ['client', '浏览器扩展已断开：请用户在 WorkBuddy「设置 > Agent > 浏览器控制」重新连接扩展，或改用内置浏览器（desktop）。', true],
  extension_update_required: ['client', '浏览器扩展版本过旧：请用户在浏览器控制设置里更新 WorkBuddy 扩展后再试。', false],
  desktop_update_required: ['client', 'WorkBuddy 客户端版本过旧，无法使用当前浏览器控制协议：请更新 WorkBuddy，不要绕过协议。', false],
  resource_exhausted: ['transient', '资源不足：关闭本会话多余的受控标签或缩小截图区域后再试。', true],
  internal: ['internal', '宿主内部错误：只读重试一次 browsers_list；仍失败则报告并停止。', true]
};
export const WORKBUDDY_ERROR_CODES = Object.freeze(Object.keys(ERROR_TABLE));

const isPosInt = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1;
export const toWorkbuddyId = (v) => {
  if (isPosInt(v)) return v;
  if (typeof v === 'string' && /^[1-9]\d{0,11}$/.test(v.trim())) return Number(v.trim());
  return null;
};

function parseUrl(raw) {
  try { return new URL(String(raw || '')); } catch { return null; }
}
function isLoginUrl(u) {
  return u.hostname === 'users.wix.com' && u.pathname.startsWith('/signin');
}
// 只认 HTTPS、默认端口、无凭据的 Wix Studio 编辑器地址；返回 {siteId, kind} 或 null。
function editorOf(u) {
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  if (u.hostname === 'manage.wix.com') {
    const m = /^\/editor\/([^/]+)\/?$/.exec(u.pathname);
    return m ? {siteId: m[1], kind: 'manage'} : null;
  }
  if (u.hostname.endsWith('.editor.wix.com')) {
    if (!/^\/studio\/[^/]+\/?$/.test(u.pathname)) return null;
    const sid = u.searchParams.get('metaSiteId');
    return sid ? {siteId: sid, kind: 'studio'} : null;
  }
  return null;
}

function normalizeCapabilities(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((x) => typeof x === 'string' && WORKBUDDY_IAB_CAPABILITIES.includes(x)))];
}
// browser_info 返回的 limits 是 snake_case；统一成 camelCase，只保留已知字段。
const LIMIT_KEYS = {
  maxBrowsers: 'max_browsers', maxTabs: 'max_tabs', tabModel: 'tab_model',
  screenshotDimension: 'screenshot_dimension', batchActions: 'batch_actions',
  domSnapshotCharacters: 'dom_snapshot_characters', domSnapshotElements: 'dom_snapshot_elements',
  textCharacters: 'text_characters', keySequence: 'key_sequence', dragPoints: 'drag_points'
};
function normalizeLimits(limits) {
  if (!limits || typeof limits !== 'object') return null;
  const out = {};
  for (const [camel, snake] of Object.entries(LIMIT_KEYS)) {
    const raw = limits[snake] ?? limits[camel];
    if (camel === 'tabModel') { if (raw === 'single_tab' || raw === 'multi_tab') out[camel] = raw; }
    else if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) out[camel] = raw;
  }
  return Object.keys(out).length ? out : null;
}
function publicBrowser(b) {
  const id = toWorkbuddyId(b && b.browser_id);
  if (!id) return null;
  const type = b.type === 'extension' ? 'extension' : 'desktop';
  return {
    browserId: id, type,
    name: typeof b.name === 'string' ? b.name.slice(0, 80) : '',
    capabilities: normalizeCapabilities(b.capabilities)
  };
}

/** WorkBuddy IAB 通道的只读状态（wix_browser_status）。 */
export function workbuddyIabStatus(version) {
  return {
    version, agent: 'workbuddy', mode: 'iab', source: 'env',
    channel: 'workbuddy-iab', preferredChannel: 'workbuddy-iab',
    hostBrowser: {
      tool: 'wix_workbuddy_iab', browser: 'iab', transport: 'mcp__browser__*', directMcp: false,
      preferred: true, access: 'check-with-host', start: 'wix_start_here', noJsEval: true,
      tools: [...WORKBUDDY_IAB_TOOLS], capabilities: [...WORKBUDDY_IAB_CAPABILITIES],
      limits: {...WORKBUDDY_IAB_LIMITS}
    },
    connectionScope: 'host-only', connected: false, independentBrowserEnabled: false,
    siteId: null, editorAttached: false, hostAccess: 'unknown', login: 'unknown',
    offlineReview: 'wix_responsive_review', nativeBatch: 'wix_native_batch',
    visibleDom: 'wix_iab_snapshot', actionBatch: 'wix_iab_actions',
    inappHint: 'WorkBuddy 内置浏览器由宿主通过 mcp__browser__* 控制，没有 JS 求值也没有 CDP：connected 恒为 false 只表示本进程不连独立浏览器。流程：browsers_list → browser_info → user_open_tabs → tabs_claim → wix_workbuddy_iab 匹配站点 → dom_cua_get_visible_dom（交给 wix_iab_snapshot 解析）→ dom_cua_click/type 或截图 + wix_iab_actions 生成 cua_execute 批次 → tabs_finalize 交还有用标签。'
  };
}

// browser-mcp 的工具返回是 {ok:true, result} / {ok:false, error} 信封，模型也可能只传裸 result。
// 两种形态都接受；信封里的 error 直接进入错误恢复。
function unwrapEnvelope(x) {
  if (x && typeof x === 'object' && !Array.isArray(x)) {
    if (x.ok === true && Object.hasOwn(x, 'result')) return {value: x.result};
    if (x.ok === false && x.error && typeof x.error === 'object') return {error: x.error};
  }
  return {value: x};
}

/** 把 browser-mcp 的错误码归类成恢复动作；不接收 message（可能含页面文本）。 */
export function recoverWorkbuddyError(error = {}) {
  const u = unwrapEnvelope(error);
  if (u.error) error = u.error;
  const code = typeof error.code === 'string' ? error.code : 'internal';
  const row = ERROR_TABLE[code] || ['internal', '未识别的错误码：只读核对现场，不重放写入。', false];
  const [category, hint, retryable] = row;
  const outcome = ['not_started', 'not_applied', 'applied', 'unknown'].includes(error.outcome) ? error.outcome : null;
  return {
    action: 'recover', channel: 'workbuddy-iab', browser: 'iab', transport: 'mcp__browser__*', directMcp: false,
    code: ERROR_TABLE[code] ? code : 'unknown', category,
    retryable: typeof error.retryable === 'boolean' ? error.retryable : retryable,
    outcome, noReplay: outcome === 'applied' || outcome === 'unknown' || category === 'unknown',
    automatedRetry: false, next: hint
  };
}

/**
 * WorkBuddy 内置浏览器宿主路由。
 * 输入全部来自宿主工具返回值（browsers_list / browser_info / user_open_tabs / tabs_list）或错误对象。
 * 输出只含下一步动作、脱敏 id 与提示，不回显 URL 查询参数、页面文本或浏览器 metadata。
 */
export function routeWorkbuddyIab(input = {}) {
  const {siteId, browserId, tabId, hostAccess = 'unknown', accessIssue, audit, claimedOnly} = input;
  if (audit) return {...wixAudit(audit.rows, audit.width, audit.baseline), channel: 'workbuddy-iab', offline: true, written: false};
  const envs = ['error', 'browsers', 'browserInfo', 'tabs'].map((k) => unwrapEnvelope(input[k]));
  const envError = envs.find((e) => e.error);
  if (envError) return recoverWorkbuddyError(envError.error);
  let error = envs[0].value;
  let browsers = envs[1].value;
  let browserInfo = envs[2].value;
  let tabs = envs[3].value;
  if (error) return recoverWorkbuddyError(error);

  const base = {
    channel: 'workbuddy-iab', browser: 'iab', transport: 'mcp__browser__*', directMcp: false,
    hostAccess, siteId: siteId || null, browserId: toWorkbuddyId(browserId) ?? null
  };
  const result = (action, more = {}) => ({...base, action, ...more});

  if (hostAccess === 'blocked' || accessIssue) {
    const issue = accessIssue || 'origin-denied';
    if (!Object.hasOwn(ACCESS_HINTS, issue)) throw Error('Unknown host access issue');
    return result('requestHostAccess', {
      blocked: true, hostAccess: 'blocked', login: 'unknown',
      recovery: {issue, automatedRetry: false, otherBrowser: false, next: ACCESS_HINTS[issue]}
    });
  }

  const list = Array.isArray(browsers) ? browsers.map(publicBrowser).filter(Boolean) : null;
  let info = null;
  if (browserInfo) {
    const id = toWorkbuddyId(browserInfo.browser_id);
    if (!id) return result('invalidInput', {next: 'browserInfo 缺少有效的 browser_id：把 mcp__browser__browser_info 的返回原样传入。'});
    info = {
      browserId: id, type: browserInfo.type === 'extension' ? 'extension' : 'desktop',
      name: typeof browserInfo.name === 'string' ? browserInfo.name.slice(0, 80) : '',
      capabilities: normalizeCapabilities(browserInfo.capabilities),
      protocol: browserInfo.protocol || null, limits: normalizeLimits(browserInfo.limits)
    };
    base.browserId = id;
  }

  if (list) {
    if (!list.length) {
      return result('enableBrowserControl', {
        next: 'mcp__browser__browsers_list',
        hint: '没有可用浏览器：在 WorkBuddy「设置 > Agent > 浏览器控制」开启 Browser Use（内置浏览器无需扩展）；若用扩展浏览器，确认扩展已连接。'
      });
    }
    if (base.browserId && !list.some((b) => b.browserId === base.browserId)) {
      return result('selectBrowser', {
        candidates: list, next: '传入的 browserId 不在当前清单中（可能已重启）：从候选中选择，再调用 browser_info。'
      });
    }
    if (!base.browserId) {
      const desktops = list.filter((b) => b.type === 'desktop');
      if (desktops.length === 1) base.browserId = desktops[0].browserId;
      else if (!desktops.length && list.length === 1) base.browserId = list[0].browserId;
      else {
        return result('selectBrowser', {
          candidates: list,
          next: '优先选择 type=desktop 的 WorkBuddy Browser（内置浏览器）；用户明确要用自己的登录态时才选 extension。'
        });
      }
    }
  }

  if (info) {
    if (info.protocol && info.protocol.major !== 1) {
      return {...recoverWorkbuddyError({code: 'protocol_mismatch'}), browserId: info.browserId};
    }
    base.browserType = info.type;
    base.capabilities = info.capabilities;
    if (info.limits) base.limits = info.limits;
    base.domCua = info.capabilities.includes('dom_cua');
    base.domCuaForm = info.capabilities.includes('dom_cua_form');
    const notes = [];
    if (!base.domCua) notes.push('该浏览器实例未声明 dom_cua：不能用 wix_iab_snapshot 解析可见 DOM，只能截图 + 坐标操作。');
    if (!info.capabilities.includes('batch')) notes.push('未声明 batch：不能使用 cua_execute，逐步调用 cua_* / tab_screenshot。');
    if (info.type === 'extension') notes.push('当前是扩展浏览器（非 WorkBuddy 内置浏览器）：可复用登录态，但仅在用户明确指定时使用。');
    if (notes.length) base.notes = notes;
  }

  if (!base.browserId) {
    if (tabs) {
      const ids = [...new Set(tabs.map((t) => toWorkbuddyId(t && t.browser_id)).filter(Boolean))];
      if (ids.length === 1) base.browserId = ids[0];
    }
    if (!base.browserId) {
      return result('listBrowsers', {
        next: 'mcp__browser__browsers_list',
        hint: '先列出浏览器并调用 browser_info，确认 browser_id 后连同 tabs 一起传入。'
      });
    }
  }

  if (!info && !tabs) {
    return result('readBrowserInfo', {
      next: 'mcp__browser__browser_info', arguments: {browser_id: base.browserId},
      then: '把返回结果作为 browserInfo 传入，或直接调用 user_open_tabs 列出标签。'
    });
  }

  if (tabs == null) {
    return result('listTabs', {
      next: claimedOnly ? 'mcp__browser__tabs_list' : 'mcp__browser__user_open_tabs',
      arguments: {browser_id: base.browserId},
      after: '把返回的标签数组原样传给 wix_workbuddy_iab（保留 browser_id/tab_id/url/claimed/state 即可）。'
    });
  }
  if (!Array.isArray(tabs)) return result('invalidInput', {next: 'tabs 必须是数组。'});

  const scoped = tabs.filter((t) => {
    const b = toWorkbuddyId(t && t.browser_id);
    return !b || b === base.browserId;
  });
  if (tabs.length && !scoped.length) {
    return result('listTabs', {
      next: claimedOnly ? 'mcp__browser__tabs_list' : 'mcp__browser__user_open_tabs',
      arguments: {browser_id: base.browserId},
      hint: '传入的标签属于其他浏览器实例：重新列出当前 browser_id 的标签。'
    });
  }

  const norm = [];
  for (const t of scoped) {
    const tid = toWorkbuddyId(t && (t.tab_id ?? t.id));
    if (!tid) continue;
    const u = parseUrl(t.url);
    if (!u) continue;
    norm.push({
      tabId: tid,
      claimed: t.claimed === true || t.state === 'controlled',
      selected: t.selected === true,
      login: isLoginUrl(u),
      editor: editorOf(u)
    });
  }

  if (!siteId) {
    const candidates = norm.filter((t) => t.editor).map((t) => ({tabId: t.tabId, siteId: t.editor.siteId, claimed: t.claimed}));
    return result('needSiteId', {
      candidates,
      next: candidates.length
        ? '从 candidates 或用户处确认目标站点 siteId 后重新调用；候选只含 tabId 与站点 ID。'
        : '没有发现 Wix 编辑器标签：确认目标站点 siteId，并用 tabs_new 打开 https://manage.wix.com/editor/<siteId>。'
    });
  }

  const wantTab = tabId === undefined || tabId === null ? null : toWorkbuddyId(tabId);
  if (tabId !== undefined && tabId !== null && !wantTab) {
    return result('invalidInput', {next: 'tabId 必须是正整数（WorkBuddy 的 tab_id）。'});
  }
  const openEditor = () => result('openEditor', {
    url: 'https://manage.wix.com/editor/' + siteId,
    next: 'mcp__browser__tabs_new',
    arguments: {browser_id: base.browserId, url: 'https://manage.wix.com/editor/' + siteId},
    note: 'tabs_new 打开的标签直接受控；加载完成后重新列出标签核对站点、页面、断点与画布宽度。'
  });
  const inspect = (t) => result('inspectEditor', {
    tabId: t.tabId, selected: t.selected,
    next: ['mcp__browser__tab_url', 'mcp__browser__tab_title', 'mcp__browser__dom_cua_get_visible_dom', 'mcp__browser__tab_screenshot'],
    verify: '核对站点、当前页、断点与画布实际宽度，再开始原生编辑或截图。可见 DOM 交给 wix_iab_snapshot 解析；没有 JS 求值，不要调用依赖 ds 的工具。',
    offline: ['wix_iab_snapshot', 'wix_iab_actions', 'wix_native_batch', 'wix_validate_rich_text']
  });
  const claim = (t) => result('claimTab', {
    tabId: t.tabId,
    next: 'mcp__browser__tabs_claim',
    arguments: {browser_id: base.browserId, tab_id: t.tabId},
    then: 'claim 成功后用返回的受控标签再次调用 wix_workbuddy_iab，或直接 tab_url/tab_title + dom_cua_get_visible_dom 核对。'
  });

  if (wantTab) {
    const t = norm.find((x) => x.tabId === wantTab);
    if (!t) {
      return result('refreshTabs', {
        tabId: wantTab, next: 'mcp__browser__user_open_tabs',
        hint: 'tab_id 不在当前清单中（可能已关闭或属于其他会话）：重新列出标签，不要复用旧 id。'
      });
    }
    if (t.login) {
      return result('authentication', {
        tabId: t.tabId, login: 'required',
        next: '请用户在该标签完成 Wix 登录；登录后重新列出标签并核对编辑器标签，不要在登录页输入凭据。'
      });
    }
    if (t.editor && t.editor.siteId === siteId) return t.claimed ? inspect(t) : claim(t);
    if (t.editor) {
      return result('siteMismatch', {
        tabId: t.tabId, tabSiteId: t.editor.siteId,
        hint: '该标签属于另一个站点，未切换。核对 siteId，或在目标站点新开标签。'
      });
    }
    return {...openEditor(), hint: '指定标签不是 Wix Studio 编辑器：用新标签打开目标站点，不要接管无关标签。'};
  }

  const editors = norm.filter((t) => t.editor && t.editor.siteId === siteId);
  if (editors.length > 1) {
    return result('selectTab', {
      candidates: editors.map((t) => ({tabId: t.tabId, claimed: t.claimed, selected: t.selected})),
      hint: '多个标签指向同一站点：询问用户或只保留一个；未确认前不写入。'
    });
  }
  if (editors.length === 1) return editors[0].claimed ? inspect(editors[0]) : claim(editors[0]);

  const logins = norm.filter((t) => t.login);
  if (logins.length) {
    return result('authentication', {
      ids: logins.map((t) => t.tabId), login: 'required',
      next: '未发现目标站点编辑器，但存在 Wix 登录页：请用户先登录；登录后重新列出标签并核对编辑器标签。'
    });
  }
  return openEditor();
}

// ---------------------------------------------------------------------------
// 可见 DOM 快照解析（dom_cua_get_visible_dom → snapshot 字符串）
// ---------------------------------------------------------------------------
// 协议格式：每个节点是 `<tag node_id=N attr="v" ...>text</tag>` 或 `<tag node_id=N ... />`，
// 多个节点用空格连接；文本与属性值只转义 & < > " 换行 制表符；node_id 不带引号。

const INTERACTIVE_TAGS = new Set(['a', 'button', 'details', 'input', 'option', 'select', 'summary', 'textarea']);
const INTERACTIVE_ROLES = new Set(['button', 'checkbox', 'combobox', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'radio', 'slider', 'spinbutton', 'switch', 'tab', 'textbox']);
const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', '#13': '\r', '#10': '\n', '#9': '\t'};
const decodeEntities = (s) => String(s).replace(/&(amp|lt|gt|quot|#13|#10|#9);/g, (_, k) => ENTITIES[k]);
const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const RISK_PATTERNS = [
  ['publish', /\bpublish\b|发布/i],
  ['delete', /\bdelete\b|\bremove\b|\bdiscard\b|删除|移除|丢弃/i],
  ['save', /\bsave\b|保存/i],
  ['payment', /\bpay\b|\bcheckout\b|\bbuy\b|支付|付款|下单|购买/i],
  ['signout', /\bsign\s*out\b|\blog\s*out\b|退出登录|注销/i],
  ['breakpoint', /\bdesktop\b|\btablet\b|\bmobile\b|桌面|平板|手机/i],
  ['preview', /\bpreview\b|预览/i]
];

function deriveRole(tag, attrs) {
  if (attrs.role) return attrs.role.trim().toLowerCase();
  if (tag === 'a') return attrs.href !== undefined ? 'link' : '';
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (tag === 'option') return 'option';
  if (tag === 'input') {
    const type = (attrs.type || 'text').toLowerCase();
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'range') return 'slider';
    if (type === 'number') return 'spinbutton';
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (type === 'hidden') return '';
    return 'textbox';
  }
  return '';
}

function formControl(tag, attrs) {
  if (tag === 'select') return 'select';
  if (tag === 'textarea') return 'textarea';
  if (tag !== 'input') return null;
  const type = (attrs.type || 'text').toLowerCase();
  if (type === 'checkbox' || type === 'radio') return type;
  if (['number', 'date', 'datetime-local', 'month', 'week', 'time'].includes(type)) return 'native-value';
  if (['text', 'search', 'email', 'url', 'tel', 'password'].includes(type)) return 'native-value';
  if (type === 'file') return 'file';
  return 'other';
}

function makeNode(tag, attrs, text) {
  const role = deriveRole(tag, attrs);
  const label = attrs['aria-label'] || attrs.title || attrs.placeholder || attrs.name || '';
  const state = [];
  if (attrs.disabled === 'true' || attrs['aria-disabled'] === 'true') state.push('disabled');
  if (attrs.checked === 'true') state.push('checked');
  if (attrs.selected === 'true') state.push('selected');
  if (attrs.required === 'true') state.push('required');
  if (attrs.readonly === 'true') state.push('readonly');
  const interactive = INTERACTIVE_TAGS.has(tag) || INTERACTIVE_ROLES.has(role) || attrs.contenteditable !== undefined || attrs.href !== undefined;
  const hay = `${label} ${text}`;
  const risk = RISK_PATTERNS.filter(([, re]) => re.test(hay)).map(([k]) => k);
  const control = formControl(tag, attrs);
  let linkHost = null;
  if (attrs.href) {
    try { const u = new URL(attrs.href); linkHost = u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname : null; } catch { /* ignore */ }
  }
  const node = {node_id: attrs.node_id, tag, role: role || null, interactive};
  if (label) node.label = clip(decodeEntities(label), 80);
  if (text) node.text = clip(text, 120);
  if (state.length) node.state = state;
  if (control) node.control = control;
  if (tag === 'select' && typeof attrs['selected-options'] === 'string') {
    try {
      const sel = JSON.parse(attrs['selected-options']);
      if (Array.isArray(sel)) node.selectedOptions = sel.length;
    } catch { /* ignore */ }
  }
  if (linkHost) node.linkHost = linkHost;
  if (risk.length) node.risk = risk;
  return node;
}

/** 解析 dom_cua_get_visible_dom 的 snapshot 字符串；返回节点数组（不回显 value、href 查询参数）。 */
export function parseVisibleDom(snapshot) {
  const s = String(snapshot || '');
  const nodes = [];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const gt = s.indexOf('>', lt);
    if (gt < 0) break;
    const head = s.slice(lt + 1, gt);
    if (head.startsWith('/')) { i = gt + 1; continue; }
    const selfClose = /\/\s*$/.test(head);
    const body = selfClose ? head.replace(/\/\s*$/, '') : head;
    const m = /^([a-zA-Z][a-zA-Z0-9-]*)\s+([\s\S]*)$/.exec(body);
    if (!m) { i = gt + 1; continue; }
    const tag = m[1].toLowerCase();
    const attrStr = m[2];
    const idm = /(?:^|\s)node_id=(\d+)/.exec(attrStr);
    if (!idm) { i = gt + 1; continue; }
    const attrs = {node_id: idm[1]};
    const rest = attrStr.replace(/(?:^|\s)node_id=\d+/, ' ');
    const are = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g;
    let am;
    while ((am = are.exec(rest))) attrs[am[1].toLowerCase()] = decodeEntities(am[2]);
    let inner = '';
    if (!selfClose) {
      const close = `</${tag}>`;
      const end = s.indexOf(close, gt + 1);
      // 正常快照不会嵌套标签；遇到嵌套时只取文本、继续扫描内部节点，不吞掉子节点。
      if (end >= 0) inner = s.slice(gt + 1, end).replace(/<[^>]*>/g, ' ');
    }
    i = gt + 1;
    nodes.push(makeNode(tag, attrs, decodeEntities(inner).replace(/\s+/g, ' ').trim()));
  }
  return nodes;
}

/**
 * 解析并筛选可见 DOM。filter: {roles?, tags?, text?, interactiveOnly?, limit?}
 * 只返回定位所需字段；text/label 来自页面，仅作定位与风险提示。
 */
export function analyzeVisibleDom({snapshot, filter = {}} = {}) {
  const raw = String(snapshot || '');
  if (!raw.trim()) throw Error('snapshot 为空：先调用 mcp__browser__dom_cua_get_visible_dom 并把 snapshot 原样传入');
  const nodes = parseVisibleDom(raw);
  const roles = filter.roles ? new Set(filter.roles.map((x) => String(x).toLowerCase())) : null;
  const tags = filter.tags ? new Set(filter.tags.map((x) => String(x).toLowerCase())) : null;
  const q = typeof filter.text === 'string' && filter.text.trim() ? filter.text.trim().toLowerCase() : null;
  const limit = Number.isInteger(filter.limit) ? Math.min(80, Math.max(1, filter.limit)) : 40;

  const matched = nodes.filter((n) => {
    if (filter.interactiveOnly && !n.interactive) return false;
    if (roles && !(n.role && roles.has(n.role))) return false;
    if (tags && !tags.has(n.tag)) return false;
    if (q) {
      const hay = `${n.label || ''} ${n.text || ''} ${n.tag} ${n.role || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const byRole = {}, risks = {};
  for (const n of nodes) {
    const k = n.role || n.tag;
    byRole[k] = (byRole[k] || 0) + 1;
    for (const r of n.risk || []) risks[r] = (risks[r] || 0) + 1;
  }
  const topRoles = Object.fromEntries(Object.entries(byRole).sort((a, b) => b[1] - a[1]).slice(0, 12));
  const interactive = nodes.filter((n) => n.interactive).length;
  const truncated = nodes.length >= WORKBUDDY_IAB_LIMITS.domSnapshotElements || raw.length >= WORKBUDDY_IAB_LIMITS.domSnapshotCharacters - 100;
  const shown = matched.slice(0, limit);

  let next;
  if (shown.length) {
    next = '用 mcp__browser__dom_cua_click({browser_id,tab_id,node_id}) 点击，dom_cua_type/dom_cua_keypress 输入，dom_cua_set_form_value 设置原生表单（需 dom_cua_form 能力）。node_id 只对本次快照有效；操作后重新读取。';
  } else if (truncated) {
    next = '快照达到上限（200 元素 / 20000 字符），目标可能在未包含的画布区域：先滚动/切换面板再重新 dom_cua_get_visible_dom，或用 tab_screenshot + wix_iab_actions 做坐标操作。';
  } else {
    next = '没有匹配节点：放宽 filter，或改用 tab_screenshot 查看画面。可见 DOM 只含可交互元素与弹层文字，普通段落不会出现。';
  }
  if (truncated && shown.length) next = '快照达到上限（200 元素 / 20000 字符），可能未包含画布全部元素；找不到目标时先滚动或切换面板再重新读取。' + next;
  return {
    channel: 'workbuddy-iab', offline: true, written: false,
    parsed: {elements: nodes.length, interactive, truncated, length: raw.length},
    byRole: topRoles, risks,
    matched: matched.length, shown: shown.length,
    nodes: shown,
    ...(matched.length > shown.length ? {omitted: matched.length - shown.length} : {}),
    next
  };
}

// ---------------------------------------------------------------------------
// cua_execute 批次规划与坐标换算
// ---------------------------------------------------------------------------

const BUTTONS = {left: 'left', l: 'left', 1: 'left', middle: 'middle', m: 'middle', 2: 'middle', right: 'right', r: 'right', 3: 'right'};
const ACTION_TYPES = ['click', 'double_click', 'move', 'drag', 'scroll', 'keypress', 'type', 'screenshot'];
const ACTION_FIELDS = {
  click: ['x', 'y', 'button', 'keypress'], double_click: ['x', 'y', 'button', 'keypress'],
  move: ['x', 'y', 'keys'], drag: ['path', 'keys'], scroll: ['x', 'y', 'scroll_x', 'scroll_y', 'keypress'],
  keypress: ['keys'], type: ['text'], screenshot: ['clip', 'format', 'quality']
};

function normalizeKeys(keys, problems, index, field) {
  const parts = typeof keys === 'string' ? keys.split('+').map((x) => x.trim()).filter(Boolean) : keys;
  if (!Array.isArray(parts) || parts.length < 1 || parts.length > WORKBUDDY_IAB_LIMITS.keySequence) {
    problems.push({index, field, code: 'keys', message: `keys 需为 1–${WORKBUDDY_IAB_LIMITS.keySequence} 个非空按键（字符串用 + 连接，如 "Control+A"）`});
    return undefined;
  }
  const out = [];
  for (const p of parts) {
    if (typeof p !== 'string' || !p.trim()) { problems.push({index, field, code: 'keys', message: 'keys 含空按键'}); return undefined; }
    out.push(p.trim());
  }
  return typeof keys === 'string' ? out.join('+') : out;
}
function normalizeButton(button, problems, index, field) {
  if (button === undefined) return undefined;
  const b = BUTTONS[button];
  if (!b) { problems.push({index, field, code: 'button', message: 'button 只能是 left/middle/right 或 1/2/3'}); return undefined; }
  return b;
}

/**
 * 校验并生成 mcp__browser__cua_execute 批次。
 * scale: {image:{width,height}, capture:{width,height}} —— 截图被压缩后，把在截图上读到的坐标
 * 换算回截图原始捕获尺寸（browser-mcp 提示 "Resized from WxH to WxH" 时使用）。
 */
export function planIabActions({actions, scale, viewport, browserId, tabId} = {}) {
  if (!Array.isArray(actions) || !actions.length) throw Error('actions 需要 1 条以上的 cua_execute 动作');
  const problems = [], warnings = [];
  let fx = 1, fy = 1;
  if (scale) {
    const im = scale.image || {}, cap = scale.capture || {};
    const okNum = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
    if (![im.width, im.height, cap.width, cap.height].every(okNum)) throw Error('scale 需要 image/capture 的正数 width 与 height');
    fx = cap.width / im.width; fy = cap.height / im.height;
    if (fx < 0.2 || fx > 5 || fy < 0.2 || fy > 5) warnings.push({code: 'unusual-scale', message: '缩放比例超出 0.2–5 倍，请确认 image 与 capture 尺寸没有填反'});
    if (Math.abs(fx - fy) > 0.02) warnings.push({code: 'non-uniform-scale', message: '横纵缩放比例不一致，坐标可能有偏差'});
  }
  const sx = (v) => Math.round(v * fx), sy = (v) => Math.round(v * fy);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const out = [];

  for (let index = 0; index < actions.length; index++) {
    const a = actions[index];
    const add = (field, code, message) => problems.push({index, field, code, message});
    if (!a || typeof a !== 'object' || Array.isArray(a)) { add('action', 'type', '动作必须是对象'); continue; }
    let type = a.type === 'doubleClick' ? 'double_click' : a.type;
    if (!ACTION_TYPES.includes(type)) { add('type', 'type', `未知动作类型 ${JSON.stringify(a.type)}；支持 ${ACTION_TYPES.join('/')}`); continue; }
    for (const k of Object.keys(a)) {
      if (k !== 'type' && !ACTION_FIELDS[type].includes(k)) add(k, 'unknown-field', `${type} 动作不支持字段 ${k}`);
    }
    const n = {type};
    const point = (field, x, y) => {
      if (!isNum(x) || !isNum(y)) { add(field, 'point', '需要有限数值 x 与 y'); return null; }
      if (x < 0 || y < 0) { add(field, 'point', '坐标必须非负'); return null; }
      const px = sx(x), py = sy(y);
      if (scale) {
        if (x > scale.image.width || y > scale.image.height) add(field, 'outside-image', '坐标超出截图 image 尺寸，无法换算');
        if (px > scale.capture.width + 1 || py > scale.capture.height + 1) add(field, 'outside-capture', '换算后坐标超出 capture 尺寸');
      }
      if (viewport && (px > viewport.width + 1 || py > viewport.height + 1)) warnings.push({index, field, code: 'outside-viewport', message: `坐标 (${px},${py}) 超出 viewport ${viewport.width}x${viewport.height}`});
      return {x: px, y: py};
    };

    if (type === 'click' || type === 'double_click' || type === 'move' || type === 'scroll') {
      const p = point('point', a.x, a.y);
      if (p) { n.x = p.x; n.y = p.y; }
      if (type === 'click' || type === 'double_click') {
        const b = normalizeButton(a.button, problems, index, 'button');
        if (b) n.button = b;
        if (a.keypress !== undefined) { const k = normalizeKeys(a.keypress, problems, index, 'keypress'); if (k !== undefined) n.keypress = k; }
      } else if (type === 'move') {
        if (a.keys !== undefined) { const k = normalizeKeys(a.keys, problems, index, 'keys'); if (k !== undefined) n.keys = k; }
      } else {
        if (!isNum(a.scroll_x) || !isNum(a.scroll_y)) add('scroll', 'scroll', 'scroll 需要有限数值 scroll_x 与 scroll_y');
        else { n.scroll_x = a.scroll_x; n.scroll_y = a.scroll_y; }
        if (a.keypress !== undefined) { const k = normalizeKeys(a.keypress, problems, index, 'keypress'); if (k !== undefined) n.keypress = k; }
      }
    } else if (type === 'drag') {
      if (!Array.isArray(a.path) || a.path.length < 2 || a.path.length > WORKBUDDY_IAB_LIMITS.dragPoints) {
        add('path', 'drag', `drag.path 需要 2–${WORKBUDDY_IAB_LIMITS.dragPoints} 个点`);
      } else {
        const path = [];
        for (let j = 0; j < a.path.length; j++) {
          const pt = a.path[j];
          if (!pt || !isNum(pt.x) || !isNum(pt.y) || pt.x < 0 || pt.y < 0) { add(`path[${j}]`, 'drag', '路径点需要非负有限数值 x/y'); break; }
          if (scale && (pt.x > scale.image.width || pt.y > scale.image.height)) { add(`path[${j}]`, 'outside-image', '路径点超出截图 image 尺寸'); break; }
          path.push({x: sx(pt.x), y: sy(pt.y)});
        }
        if (path.length === a.path.length) n.path = path;
      }
      if (a.keys !== undefined) { const k = normalizeKeys(a.keys, problems, index, 'keys'); if (k !== undefined) n.keys = k; }
    } else if (type === 'keypress') {
      const k = normalizeKeys(a.keys, problems, index, 'keys');
      if (k !== undefined) n.keys = k;
    } else if (type === 'type') {
      if (typeof a.text !== 'string') add('text', 'type', 'type 动作需要字符串 text');
      else if (a.text.length > WORKBUDDY_IAB_LIMITS.textCharacters) add('text', 'type', `text 超过 ${WORKBUDDY_IAB_LIMITS.textCharacters} 字符上限`);
      else n.text = a.text;
    } else if (type === 'screenshot') {
      if (a.clip !== undefined) {
        const c = a.clip;
        if (!c || !isNum(c.x) || !isNum(c.y) || !isNum(c.width) || !isNum(c.height) || c.x < 0 || c.y < 0 || c.width <= 0 || c.height <= 0) {
          add('clip', 'clip', 'clip 需要 x≥0、y≥0、width>0、height>0');
        } else {
          const clip = {x: sx(c.x), y: sy(c.y), width: Math.max(1, sx(c.width)), height: Math.max(1, sy(c.height))};
          if (clip.width > WORKBUDDY_IAB_LIMITS.screenshotDimension || clip.height > WORKBUDDY_IAB_LIMITS.screenshotDimension) add('clip', 'clip', `clip 超过 ${WORKBUDDY_IAB_LIMITS.screenshotDimension}px 上限`);
          if (viewport && (clip.x + clip.width > viewport.width + 1 || clip.y + clip.height > viewport.height + 1)) warnings.push({index, field: 'clip', code: 'clip-outside-viewport', message: '裁剪区超出 viewport，宿主可能返回 clip_outside_viewport'});
          n.clip = clip;
        }
      }
      if (a.format !== undefined) { if (a.format === 'png' || a.format === 'jpeg') n.format = a.format; else add('format', 'format', 'format 只能是 png 或 jpeg'); }
      if (a.quality !== undefined) { if (Number.isInteger(a.quality) && a.quality >= 1 && a.quality <= 100) n.quality = a.quality; else add('quality', 'quality', 'quality 需为 1–100 的整数'); }
    }
    out.push(n);
  }

  const batchSize = WORKBUDDY_IAB_LIMITS.batchActions;
  const chunks = [];
  for (let i = 0; i < out.length; i += batchSize) chunks.push(out.slice(i, i + batchSize));
  const valid = problems.length === 0;
  const bid = toWorkbuddyId(browserId), tid = toWorkbuddyId(tabId);
  const calls = valid && bid && tid
    ? chunks.map((chunk) => ({tool: 'mcp__browser__cua_execute', arguments: {browser_id: bid, tab_id: tid, actions: chunk}}))
    : [];
  return {
    channel: 'workbuddy-iab', offline: true, written: false,
    valid, count: out.length, chunkCount: chunks.length,
    scaled: !!(scale && (fx !== 1 || fy !== 1)), factor: {x: Number(fx.toFixed(4)), y: Number(fy.toFixed(4))},
    problems, warnings, actions: out, calls,
    ...(!bid || !tid ? {missing: '传 browserId 与 tabId 才能生成可直接调用的 calls（browser_id/tab_id 为正整数）'} : {}),
    note: valid
      ? 'cua_execute 按顺序执行；中途失败时前面的动作可能已生效（outcome 可能为 applied）。失败后先重新读取可见 DOM、URL 或截图确认现场，不要盲目重放整批。'
      : '存在 problems，未生成 calls。修正后重新调用；不要直接发送给宿主。'
  };
}

// ---------------------------------------------------------------------------
// Zod schema 工厂（server.js 注册工具用）
// ---------------------------------------------------------------------------

export function workbuddyTabSchema(z) {
  const id = z.union([z.number().int().min(1), z.string().regex(/^[1-9]\d{0,11}$/)]);
  return z.object({
    browser_id: z.number().int().min(1).optional(),
    tab_id: id.optional(),
    id: z.union([z.string().min(1).max(128), z.number().int().min(1)]).optional(),
    url: z.string().max(4096),
    title: z.string().max(300).optional(),
    claimed: z.boolean().optional(),
    selected: z.boolean().optional(),
    state: z.enum(['observed', 'controlled']).optional(),
    generation: z.number().int().min(1).optional()
  }).strict();
}

export function workbuddyErrorSchema(z) {
  const inner = z.object({
    code: z.enum(WORKBUDDY_ERROR_CODES),
    outcome: z.enum(['not_started', 'not_applied', 'applied', 'unknown']).optional(),
    retryable: z.boolean().optional()
  }).strict();
  return z.union([inner, z.object({ok: z.literal(false), error: inner}).strict()]);
}

export function workbuddyBrowserSchema(z) {
  // limits 不设 strict：协议新增字段时不让整个调用失败，normalizeLimits 只取已知项。
  const limits = z.object({
    max_browsers: z.number().int().min(1).optional(), max_tabs: z.number().int().min(1).optional(),
    tab_model: z.enum(['single_tab', 'multi_tab']).optional(),
    screenshot_bytes: z.number().int().min(0).optional(), screenshot_dimension: z.number().int().min(0).optional(),
    drag_points: z.number().int().min(2).optional(), text_characters: z.number().int().min(0).optional(),
    key_sequence: z.number().int().min(1).optional(), batch_actions: z.number().int().min(1).optional(),
    dom_snapshot_characters: z.number().int().min(0).optional(), dom_snapshot_elements: z.number().int().min(0).optional()
  });
  return z.object({
    browser_id: z.number().int().min(1),
    type: z.enum(['desktop', 'extension']),
    name: z.string().max(120),
    capabilities: z.array(z.string().min(1).max(40)).max(24),
    family: z.string().max(120).optional(),
    protocol: z.object({major: z.number().int(), minor: z.number().int().min(0)}).strict().optional(),
    limits: limits.optional(),
    metadata: z.record(z.string()).optional()
  }).strict();
}

// mcp__browser__* 工具返回 {ok:true,result} / {ok:false,error} 信封；裸 result 也接受。
export function workbuddyBrowsersSchema(z) {
  const arr = z.array(workbuddyBrowserSchema(z)).max(16);
  return z.union([arr, z.object({ok: z.literal(true), result: arr}).strict(), z.object({ok: z.literal(false), error: workbuddyErrorSchema(z)}).strict()]);
}
export function workbuddyBrowserInfoSchema(z) {
  const one = workbuddyBrowserSchema(z);
  return z.union([one, z.object({ok: z.literal(true), result: one}).strict(), z.object({ok: z.literal(false), error: workbuddyErrorSchema(z)}).strict()]);
}
export function workbuddyTabListSchema(z) {
  const arr = z.array(workbuddyTabSchema(z)).max(256);
  return z.union([arr, z.object({ok: z.literal(true), result: arr}).strict(), z.object({ok: z.literal(false), error: workbuddyErrorSchema(z)}).strict()]);
}

export function workbuddyAuditSchema(z) {
  const rows = z.array(z.tuple([z.string().max(8), z.string().max(50), z.number(), z.number(), z.number().positive(), z.number().positive(), z.boolean()])).min(1).max(1000);
  return z.object({width: z.number().positive(), rows, baseline: rows.optional()}).strict();
}

export function workbuddyIabSchema(z) {
  return {
    siteId: z.string().uuid().optional(),
    browserId: z.number().int().min(1).optional(),
    tabId: z.union([z.number().int().min(1), z.string().regex(/^[1-9]\d{0,11}$/)]).optional(),
    claimedOnly: z.boolean().optional().describe('true 时改列 tabs_list（已受控标签）；默认 user_open_tabs'),
    browsers: workbuddyBrowsersSchema(z).optional().describe('mcp__browser__browsers_list 的返回（信封或数组原样传入均可）'),
    browserInfo: workbuddyBrowserInfoSchema(z).optional().describe('mcp__browser__browser_info 的返回（信封或对象原样传入均可）'),
    tabs: workbuddyTabListSchema(z).optional().describe('mcp__browser__user_open_tabs 或 tabs_list 的返回（信封或数组原样传入均可）'),
    error: workbuddyErrorSchema(z).optional().describe('mcp__browser__* 失败时返回的 error（信封或 error 对象；只传 code/outcome/retryable，不传 message）'),
    audit: workbuddyAuditSchema(z).optional(),
    ...iabAccessFields(z)
  };
}
