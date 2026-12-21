import test from 'node:test'
import assert from 'node:assert/strict'
import {
  routeWorkbuddyIab, recoverWorkbuddyError, analyzeVisibleDom, parseVisibleDom, planIabActions,
  workbuddyIabStatus, workbuddyIabSchema, iabAccessFields, wixAudit, WORKBUDDY_ERROR_CODES
} from '../lib/workbuddy-iab.mjs'
import {profile} from '../lib/browser-profile.mjs'
import {offlineTool, useHostRoute} from '../lib/responsive-review.mjs'
import {z} from 'zod'

const SITE = '11111111-2222-3333-4444-555555555555'
const editorUrl = 'https://abc.editor.wix.com/studio/page1?metaSiteId=' + SITE + '&editorSessionId=secret-token'
const manageUrl = 'https://manage.wix.com/editor/' + SITE + '?session=private'
const loginUrl = 'https://users.wix.com/signin?redirect=https%3A%2F%2Fexample.com%2F%3Ftoken%3Dhidden'
const tab = (extra = {}) => ({browser_id: 1, tab_id: 7, url: editorUrl, title: 'Page | Site | Wix Studio', selected: true, claimed: false, state: 'observed', ...extra})
const info = {
  browser_id: 1, type: 'desktop', name: 'WorkBuddy Browser',
  capabilities: ['navigation', 'screenshot', 'cua', 'batch', 'dom_cua', 'dom_cua_form', 'visibility', 'user_tabs'],
  protocol: {major: 1, minor: 2},
  limits: {
    max_browsers: 1, max_tabs: 256, tab_model: 'multi_tab', screenshot_bytes: 1000, screenshot_dimension: 16384,
    drag_points: 256, text_characters: 1000000, key_sequence: 8, batch_actions: 100,
    dom_snapshot_characters: 20000, dom_snapshot_elements: 200
  }
}

test('workbuddy iab profile is host-only and never infers an endpoint', () => {
  for (const agent of ['workbuddy', 'workbuddy-ai', 'WorkBuddy']) {
    // 即使遗留配置里还写着 edge 或给了 embedded 端点，WorkBuddy 也固定走宿主内置浏览器
    for (const extra of [{}, {WIX_BROWSER_MODE: 'iab'}, {WIX_BROWSER_MODE: 'edge'}, {WIX_EMBEDDED_CDP_URL: 'http://127.0.0.1:1'}]) {
      const p = profile({WIX_AGENT: agent, ...extra}, 'http://127.0.0.1:9222')
      assert.equal(p.agent, 'workbuddy')
      assert.equal(p.mode, 'iab')
      assert.equal(p.url, null)
      assert.equal(p.dedicated, false)
      assert.equal(p.key, 'workbuddy-iab')
      assert.equal(useHostRoute(p), true)
      for (const name of ['wix_workbuddy_iab', 'wix_iab_snapshot', 'wix_iab_actions', 'wix_native_batch', 'wix_responsive_review']) {
        assert.ok(offlineTool(name, {}, p), name)
      }
      assert.ok(offlineTool('wix_start_here', {}, p))
    }
  }
  // 其它 agent 不能借 WIX_BROWSER_MODE=iab 混进宿主通道
  assert.throws(() => profile({WIX_BROWSER_MODE: 'iab', WIX_AGENT: 'codex'}, 'x'), /WIX_AGENT=workbuddy/)
  assert.throws(() => profile({WIX_BROWSER_MODE: 'iab'}, 'x'), /WIX_AGENT=workbuddy/)
  assert.equal(useHostRoute({agent: 'codex', mode: 'cdp', source: 'default'}), false)
})

test('doubao sessions own the in-app bridge and others default to Edge', () => {
  for (const agent of ['doubao', 'doubao-work', 'DoubaoWork']) {
    for (const extra of [{}, {WIX_BROWSER_MODE: 'doubao'}, {WIX_BROWSER_MODE: 'inapp'}, {WIX_BROWSER_MODE: 'edge'}, {WIX_EMBEDDED_CDP_URL: 'http://127.0.0.1:1'}]) {
      const p = profile({WIX_AGENT: agent, ...extra}, 'http://127.0.0.1:9222')
      assert.equal(p.agent, 'doubao')
      assert.equal(p.mode, 'inapp')
      assert.equal(p.url, null)
      assert.equal(p.dedicated, false)
      assert.equal(p.key, 'doubao-inapp')
      assert.equal(useHostRoute(p), false)
    }
  }
  // 非豆包会话不能借 WIX_BROWSER_MODE 混进豆包桥
  assert.throws(() => profile({WIX_BROWSER_MODE: 'doubao'}, 'x'), /WIX_AGENT=doubao/)
  assert.throws(() => profile({WIX_BROWSER_MODE: 'inapp'}, 'x'), /WIX_AGENT=doubao/)
  assert.throws(() => profile({WIX_BROWSER_MODE: 'doubao', WIX_AGENT: 'workbuddy'}, 'x'), /WIX_BROWSER_MODE=doubao/)
  // 未声明 agent 或其它 agent：默认专用 Edge，即使豆包桥在跑也不会被选中
  for (const agent of [undefined, 'generic', 'codex', 'claude']) {
    const env = agent ? {WIX_AGENT: agent} : {}
    const p = profile(env, 'http://127.0.0.1:9222')
    assert.equal(p.agent, 'generic')
    assert.equal(p.mode, 'edge')
    assert.equal(p.dedicated, true)
    assert.equal(p.key, '127.0.0.1:9222')
    assert.equal(useHostRoute(p), false)
  }
})

test('access fields accept only reason categories and never echo raw errors', () => {
  const check = z.object(iabAccessFields(z)).strict()
  for (const accessIssue of ['origin-denied', 'managed-deny', 'prompt-unavailable', 'rule-still-denied']) {
    const r = routeWorkbuddyIab({...check.parse({accessIssue, hostAccess: 'allowed'}), tabs: [tab()], siteId: SITE})
    assert.equal(r.blocked, true)
    assert.equal(r.login, 'unknown')
    assert.equal(r.hostAccess, 'blocked')
    assert.equal(r.recovery.issue, accessIssue)
    assert.equal(r.recovery.automatedRetry, false)
    assert.equal(r.recovery.otherBrowser, false)
    assert.equal(r.tabId, undefined)
    assert.ok(!JSON.stringify(r).includes('secret-token'))
  }
  assert.throws(() => check.parse({accessIssue: 'raw exception'}))
})

test('audit geometry compares rows against a same-width baseline', () => {
  const a = ['H2', 'abc', 0, 0, 100, 30, false], b = ['P', 'def', 0, 30, 100, 40, false]
  assert.equal(wixAudit([a, b], 100, [a, b]).flagCount, 0)
  const r = wixAudit([a, [...b.slice(0, 3), 20, 120, 40, false]], 100, [a, b])
  assert.equal(r.changes, 1)
  assert.equal(r.flagCount, 2)
  assert.equal(wixAudit([b], 100, [a, b]).countDelta, -1)
})

test('status reports host-owned browser tools and no independent connection', () => {
  const s = workbuddyIabStatus('2.10.0')
  assert.equal(s.version, '2.10.0')
  assert.equal(s.agent, 'workbuddy')
  assert.equal(s.mode, 'iab')
  assert.equal(s.channel, 'workbuddy-iab')
  assert.equal(s.connected, false)
  assert.equal(s.independentBrowserEnabled, false)
  assert.equal(s.hostBrowser.directMcp, false)
  assert.equal(s.hostBrowser.noJsEval, true)
  assert.equal(s.hostBrowser.transport, 'mcp__browser__*')
  assert.equal(s.hostBrowser.tool, 'wix_workbuddy_iab')
  assert.ok(s.hostBrowser.tools.includes('dom_cua_get_visible_dom'))
  assert.ok(s.hostBrowser.tools.includes('cua_execute'))
  assert.equal(s.hostBrowser.limits.batchActions, 100)
  assert.equal(s.hostAccess, 'unknown')
  assert.equal(s.login, 'unknown')
})

test('route starts from browsers_list and prefers the desktop in-app browser', () => {
  assert.equal(routeWorkbuddyIab({}).action, 'listBrowsers')
  assert.equal(routeWorkbuddyIab({browsers: []}).action, 'enableBrowserControl')
  const browsers = [
    {browser_id: 1, type: 'desktop', name: 'WorkBuddy Browser', capabilities: ['navigation', 'dom_cua']},
    {browser_id: 2, type: 'extension', name: 'Chrome', capabilities: ['navigation']}
  ]
  const r = routeWorkbuddyIab({browsers})
  assert.equal(r.action, 'readBrowserInfo')
  assert.equal(r.browserId, 1)
  assert.equal(r.next, 'mcp__browser__browser_info')
  const onlyExt = routeWorkbuddyIab({browsers: [browsers[1]]})
  assert.equal(onlyExt.action, 'readBrowserInfo')
  assert.equal(onlyExt.browserId, 2)
  const twoDesk = routeWorkbuddyIab({browsers: [browsers[0], {...browsers[0], browser_id: 3}]})
  assert.equal(twoDesk.action, 'selectBrowser')
  assert.deepEqual(twoDesk.candidates.map((x) => x.browserId), [1, 3])
  const staleBid = routeWorkbuddyIab({browsers, browserId: 9})
  assert.equal(staleBid.action, 'selectBrowser')
  const mismatch = routeWorkbuddyIab({browserInfo: {...info, protocol: {major: 2, minor: 0}}})
  assert.equal(mismatch.action, 'recover')
  assert.equal(mismatch.code, 'protocol_mismatch')
})

test('route lists tabs, requires claim, then inspects the matched editor', () => {
  const listed = routeWorkbuddyIab({browserInfo: info})
  assert.equal(listed.action, 'listTabs')
  assert.equal(listed.next, 'mcp__browser__user_open_tabs')
  assert.deepEqual(listed.arguments, {browser_id: 1})
  assert.equal(routeWorkbuddyIab({browserInfo: info, claimedOnly: true}).next, 'mcp__browser__tabs_list')
  assert.equal(routeWorkbuddyIab({browserInfo: info, tabs: []}).action, 'needSiteId')
  assert.equal(routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: []}).action, 'openEditor')

  const claim = routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: [tab()]})
  assert.equal(claim.action, 'claimTab')
  assert.equal(claim.tabId, 7)
  assert.equal(claim.next, 'mcp__browser__tabs_claim')
  assert.deepEqual(claim.arguments, {browser_id: 1, tab_id: 7})
  assert.ok(!JSON.stringify(claim).includes('secret-token'))

  const inspect = routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: [tab({claimed: true, state: 'controlled'})]})
  assert.equal(inspect.action, 'inspectEditor')
  assert.equal(inspect.tabId, 7)
  assert.equal(inspect.directMcp, false)
  assert.ok(inspect.next.includes('mcp__browser__dom_cua_get_visible_dom'))
  assert.ok(inspect.offline.includes('wix_iab_snapshot'))
  assert.ok(!JSON.stringify(inspect).includes('editorSessionId'))

  const manage = routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: [tab({url: manageUrl, claimed: true})]})
  assert.equal(manage.action, 'inspectEditor')
  assert.ok(!JSON.stringify(manage).includes('private'))

  const extInfo = {...info, type: 'extension'}
  const extRoute = routeWorkbuddyIab({siteId: SITE, browserInfo: extInfo, tabs: [tab({claimed: true})]})
  assert.equal(extRoute.action, 'inspectEditor')
  assert.ok(extRoute.notes.some((n) => n.includes('扩展浏览器')))
})

test('route handles ambiguity, login, stale ids, wrong site and missing siteId', () => {
  const two = routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: [tab({claimed: true}), tab({tab_id: 8, claimed: true})]})
  assert.equal(two.action, 'selectTab')
  assert.deepEqual(two.candidates.map((x) => x.tabId), [7, 8])

  const login = routeWorkbuddyIab({siteId: SITE, browserInfo: info, tabs: [tab({tab_id: 3, url: loginUrl})]})
  assert.equal(login.action, 'authentication')
  assert.equal(login.login, 'required')
  assert.deepEqual(login.ids, [3])
  assert.ok(!JSON.stringify(login).includes('hidden'))

  const onLogin = routeWorkbuddyIab({siteId: SITE, tabId: 3, browserInfo: info, tabs: [tab({tab_id: 3, url: loginUrl})]})
  assert.equal(onLogin.action, 'authentication')
  assert.equal(onLogin.tabId, 3)

  const missing = routeWorkbuddyIab({siteId: SITE, tabId: 99, browserInfo: info, tabs: [tab()]})
  assert.equal(missing.action, 'refreshTabs')
  assert.equal(missing.next, 'mcp__browser__user_open_tabs')

  const otherSite = routeWorkbuddyIab({siteId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', tabId: 7, browserInfo: info, tabs: [tab()]})
  assert.equal(otherSite.action, 'siteMismatch')
  assert.equal(otherSite.tabId, 7)

  const unrelated = routeWorkbuddyIab({siteId: SITE, tabId: 7, browserInfo: info, tabs: [tab({url: 'https://example.com/page'})]})
  assert.equal(unrelated.action, 'openEditor')
  assert.equal(unrelated.next, 'mcp__browser__tabs_new')
  assert.equal(unrelated.arguments.url, 'https://manage.wix.com/editor/' + SITE)

  const needSite = routeWorkbuddyIab({browserInfo: info, tabs: [tab({url: manageUrl})]})
  assert.equal(needSite.action, 'needSiteId')
  assert.deepEqual(needSite.candidates, [{tabId: 7, siteId: SITE, claimed: false}])

  const needBrowser = routeWorkbuddyIab({siteId: SITE, tabs: [{tab_id: 5, url: editorUrl}]})
  assert.equal(needBrowser.action, 'listBrowsers')
  const inferred = routeWorkbuddyIab({siteId: SITE, tabs: [tab({claimed: true})]})
  assert.equal(inferred.action, 'inspectEditor')
  assert.equal(inferred.browserId, 1)
})

test('route honours host access blocks and WorkBuddy error recovery', () => {
  const blocked = routeWorkbuddyIab({siteId: SITE, hostAccess: 'blocked', tabs: [tab()]})
  assert.equal(blocked.action, 'requestHostAccess')
  assert.equal(blocked.blocked, true)
  assert.equal(blocked.tabId, undefined)
  assert.equal(blocked.recovery.automatedRetry, false)
  assert.equal(blocked.recovery.otherBrowser, false)
  assert.equal(routeWorkbuddyIab({accessIssue: 'managed-deny'}).recovery.issue, 'managed-deny')

  assert.equal(WORKBUDDY_ERROR_CODES.length, 27)
  assert.equal(recoverWorkbuddyError({code: 'extension_disconnected'}).category, 'client')
  assert.equal(recoverWorkbuddyError({code: 'desktop_update_required'}).category, 'client')
  const stale = recoverWorkbuddyError({code: 'stale_ref', outcome: 'not_applied', retryable: true})
  assert.equal(stale.action, 'recover')
  assert.equal(stale.category, 'stale')
  assert.equal(stale.noReplay, false)
  assert.match(stale.next, /dom_cua_get_visible_dom/)
  assert.equal(recoverWorkbuddyError({code: 'claim_required'}).category, 'claim')
  assert.equal(recoverWorkbuddyError({code: 'origin_not_approved'}).category, 'access')
  const unknown = recoverWorkbuddyError({code: 'deadline_exceeded', outcome: 'unknown'})
  assert.equal(unknown.category, 'unknown')
  assert.equal(unknown.noReplay, true)
  assert.equal(unknown.automatedRetry, false)
  const applied = routeWorkbuddyIab({error: {code: 'deadline_exceeded', outcome: 'applied'}})
  assert.equal(applied.noReplay, true)
  assert.equal(applied.code, 'deadline_exceeded')
  const bogus = recoverWorkbuddyError({code: 'raw exception with page text'})
  assert.equal(bogus.code, 'unknown')
  assert.equal(bogus.category, 'internal')
})

test('audit stays local and never touches tabs', () => {
  const a = ['H2', 'a1', 0, 0, 100, 30, false], b = ['P', 'b1', 0, 30, 100, 40, false]
  const r = routeWorkbuddyIab({siteId: SITE, tabs: [tab()], audit: {width: 100, rows: [a, b], baseline: [a, b]}})
  assert.equal(r.channel, 'workbuddy-iab')
  assert.equal(r.written, false)
  assert.equal(r.flagCount, 0)
  assert.equal(r.action, undefined)
})

test('visible DOM parser reads snapshot nodes, entities, forms and risk labels', () => {
  const snapshot = [
    '<button node_id=1 aria-label="Publish" role="button" type="button">Publish</button>',
    '<button node_id=2 aria-disabled="true" role="button">Desktop</button>',
    '<input node_id=3 name="email" placeholder="Email &amp; more" type="email" value="secret@example.com" />',
    '<input node_id=4 checked="true" type="checkbox" />',
    '<select node_id=5 name="page"><option node_id=6 selected="true">Home</option></select>',
    '<input node_id=7 type="date" />',
    '<textarea node_id=8 placeholder="Note">hello</textarea>',
    '<a node_id=9 href="https://site.example.com/path?token=hidden" role="link">Open &lt;site&gt;</a>',
    '<div node_id=10>Unsaved changes</div>',
    '<button node_id=11>Delete</button>'
  ].join(' ')
  const nodes = parseVisibleDom(snapshot)
  assert.equal(nodes.length, 11)
  const byId = Object.fromEntries(nodes.map((n) => [n.node_id, n]))
  assert.equal(byId['1'].risk[0], 'publish')
  assert.deepEqual(byId['2'].state, ['disabled'])
  assert.ok(byId['2'].risk.includes('breakpoint'))
  assert.equal(byId['3'].control, 'native-value')
  assert.equal(byId['3'].label, 'Email & more')
  assert.equal(byId['3'].value, undefined)
  assert.ok(!JSON.stringify(nodes).includes('secret@example.com'))
  assert.deepEqual(byId['4'].state, ['checked'])
  assert.equal(byId['5'].control, 'select')
  assert.equal(byId['6'].role, 'option')
  assert.equal(byId['7'].control, 'native-value')
  assert.equal(byId['8'].control, 'textarea')
  assert.equal(byId['9'].text, 'Open <site>')
  assert.equal(byId['9'].linkHost, 'site.example.com')
  assert.ok(!JSON.stringify(nodes).includes('token=hidden'))
  assert.equal(byId['10'].interactive, false)
  assert.ok(byId['11'].risk.includes('delete'))

  const buttons = analyzeVisibleDom({snapshot, filter: {roles: ['button'], interactiveOnly: true}})
  assert.equal(buttons.matched, 3)
  assert.deepEqual(buttons.nodes.map((n) => n.node_id), ['1', '2', '11'])
  assert.equal(buttons.risks.publish, 1)
  assert.equal(buttons.parsed.elements, 11)

  const find = analyzeVisibleDom({snapshot, filter: {text: 'unsaved'}})
  assert.deepEqual(find.nodes.map((n) => n.node_id), ['10'])
  const limited = analyzeVisibleDom({snapshot, filter: {limit: 2}})
  assert.equal(limited.nodes.length, 2)
  assert.equal(limited.omitted, 9)
  assert.throws(() => analyzeVisibleDom({snapshot: '   '}), /snapshot 为空/)
  const empty = analyzeVisibleDom({snapshot: '<button node_id=1>Save</button>'})
  assert.ok(empty.risks.save >= 1)
})

test('visible DOM digest flags the 200 element / 20000 character snapshot cap', () => {
  const many = Array.from({length: 200}, (_, i) => `<button node_id=${i + 1}>B${i}</button>`).join(' ')
  const r = analyzeVisibleDom({snapshot: many, filter: {text: 'B199'}})
  assert.equal(r.parsed.elements, 200)
  assert.equal(r.parsed.truncated, true)
  assert.match(r.next, /快照达到上限|dom_cua_get_visible_dom/)
})

test('action planner scales screenshot coordinates and builds a cua_execute call', () => {
  const r = planIabActions({
    browserId: 1, tabId: 7,
    scale: {image: {width: 1024, height: 614}, capture: {width: 1500, height: 900}},
    viewport: {width: 1500, height: 900},
    actions: [
      {type: 'click', x: 512, y: 307},
      {type: 'doubleClick', x: 100, y: 50, button: 'r'},
      {type: 'scroll', x: 200, y: 300, scroll_x: 0, scroll_y: 400, keypress: 'Control+End'},
      {type: 'drag', path: [{x: 10, y: 10}, {x: 100, y: 100}], keys: ['Shift']},
      {type: 'keypress', keys: 'Control+A'},
      {type: 'type', text: 'Hello'},
      {type: 'screenshot', clip: {x: 100, y: 100, width: 200, height: 100}, format: 'png', quality: 90}
    ]
  })
  assert.equal(r.valid, true)
  assert.equal(r.count, 7)
  assert.equal(r.chunkCount, 1)
  assert.equal(r.scaled, true)
  assert.equal(r.calls.length, 1)
  assert.equal(r.calls[0].tool, 'mcp__browser__cua_execute')
  const acts = r.calls[0].arguments.actions
  assert.deepEqual(r.calls[0].arguments.browser_id, 1)
  assert.deepEqual(r.calls[0].arguments.tab_id, 7)
  assert.deepEqual(acts[0], {type: 'click', x: 750, y: 450})
  assert.deepEqual(acts[1], {type: 'double_click', x: 146, y: 73, button: 'right'})
  assert.deepEqual(acts[2], {type: 'scroll', x: 293, y: 440, scroll_x: 0, scroll_y: 400, keypress: 'Control+End'})
  assert.deepEqual(acts[3].path, [{x: 15, y: 15}, {x: 146, y: 147}])
  assert.deepEqual(acts[3].keys, ['Shift'])
  assert.equal(acts[4].keys, 'Control+A')
  assert.equal(acts[5].text, 'Hello')
  assert.deepEqual(acts[6], {type: 'screenshot', clip: {x: 146, y: 147, width: 293, height: 147}, format: 'png', quality: 90})
  assert.equal(r.problems.length, 0)
})

test('action planner rejects invalid steps before anything reaches the host', () => {
  const r = planIabActions({
    browserId: 1, tabId: 7,
    actions: [
      {type: 'click', x: -1, y: 5},
      {type: 'click', x: 1, y: 2, full_page: true},
      {type: 'drag', path: [{x: 1, y: 1}]},
      {type: 'keypress', keys: 'A+B+C+D+E+F+G+H+I'},
      {type: 'scroll', x: 1, y: 2},
      {type: 'zoom', x: 1, y: 2},
      {type: 'screenshot', clip: {x: 0, y: 0, width: 0, height: 10}, format: 'gif', quality: 200}
    ]
  })
  assert.equal(r.valid, false)
  assert.equal(r.calls.length, 0)
  const codes = r.problems.map((p) => p.code)
  for (const c of ['point', 'unknown-field', 'drag', 'keys', 'scroll', 'type', 'clip', 'format', 'quality']) assert.ok(codes.includes(c), c)
  assert.equal(r.problems[0].index, 0)

  const outside = planIabActions({
    browserId: 1, tabId: 7, viewport: {width: 800, height: 600},
    actions: [{type: 'click', x: 900, y: 10}, {type: 'click', x: 10, y: 10}]
  })
  assert.equal(outside.valid, true)
  assert.ok(outside.warnings.some((w) => w.code === 'outside-viewport'))
  assert.equal(outside.calls.length, 1)

  const missing = planIabActions({actions: [{type: 'click', x: 1, y: 2}]})
  assert.equal(missing.valid, true)
  assert.equal(missing.calls.length, 0)
  assert.ok(missing.missing)
  assert.throws(() => planIabActions({actions: []}), /1 条以上/)
  assert.throws(() => planIabActions({actions: [{type: 'click', x: 1, y: 2}], scale: {image: {width: 0, height: 1}, capture: {width: 1, height: 1}}}), /scale/)
})

test('action planner chunks batches at the protocol limit of 100 actions', () => {
  const actions = Array.from({length: 205}, (_, i) => ({type: 'move', x: i % 50, y: i % 30}))
  const r = planIabActions({browserId: 2, tabId: 9, actions})
  assert.equal(r.valid, true)
  assert.equal(r.count, 205)
  assert.equal(r.chunkCount, 3)
  assert.deepEqual(r.calls.map((c) => c.arguments.actions.length), [100, 100, 5])
  assert.ok(r.calls.every((c) => c.arguments.browser_id === 2 && c.arguments.tab_id === 9))
  const scaled = planIabActions({
    browserId: 1, tabId: 1, scale: {image: {width: 1000, height: 1000}, capture: {width: 500, height: 500}},
    actions: [{type: 'click', x: 1001, y: 10}]
  })
  assert.equal(scaled.valid, false)
  assert.ok(scaled.problems.some((p) => p.code === 'outside-image'))
})

test('tool schema accepts real browser-mcp payload shapes and rejects raw messages', () => {
  const schema = z.object(workbuddyIabSchema(z)).strict()
  const parsed = schema.parse({
    siteId: SITE, browserInfo: info,
    browsers: [{browser_id: 1, type: 'desktop', name: 'WorkBuddy Browser', capabilities: info.capabilities, family: 'workbuddy', metadata: {k: 'v'}}],
    tabs: [tab()],
    error: {code: 'stale_ref', outcome: 'not_applied', retryable: true},
    hostAccess: 'allowed', accessIssue: 'origin-denied'
  })
  assert.equal(parsed.tabs[0].tab_id, 7)
  assert.equal(parsed.browserInfo.limits.batch_actions, 100)
  assert.throws(() => schema.parse({error: {code: 'stale_ref', message: 'page text'}}))
  assert.throws(() => schema.parse({error: {code: 'not-a-code'}}))
  const route = routeWorkbuddyIab(parsed)
  assert.equal(route.action, 'recover')
  assert.equal(route.code, 'stale_ref')
  // 未知能力被忽略而不是让整个调用失败
  const future = routeWorkbuddyIab({siteId: SITE, browserInfo: {...info, capabilities: ['dom_cua', 'future_cap']}, tabs: [tab({claimed: true})]})
  assert.equal(future.action, 'inspectEditor')
  assert.equal(future.domCua, true)
})

test('route unwraps browser-mcp {ok, result} / {ok, error} envelopes', () => {
  const schema = z.object(workbuddyIabSchema(z)).strict()
  const parsed = schema.parse({
    siteId: SITE,
    browsers: {ok: true, result: [{browser_id: 1, type: 'desktop', name: 'WorkBuddy Browser', capabilities: info.capabilities}]},
    browserInfo: {ok: true, result: info},
    tabs: {ok: true, result: [tab({claimed: true})]}
  })
  const r = routeWorkbuddyIab(parsed)
  assert.equal(r.action, 'inspectEditor')
  assert.equal(r.browserId, 1)
  assert.equal(r.tabId, 7)
  const failed = routeWorkbuddyIab(schema.parse({tabs: {ok: false, error: {code: 'claim_required', outcome: 'not_applied', retryable: true}}}))
  assert.equal(failed.action, 'recover')
  assert.equal(failed.code, 'claim_required')
  assert.equal(failed.category, 'claim')
  assert.equal(recoverWorkbuddyError({ok: false, error: {code: 'origin_not_approved'}}).category, 'access')
  const infoFailed = routeWorkbuddyIab(schema.parse({browserInfo: {ok: false, error: {code: 'browser_not_found'}}}))
  assert.equal(infoFailed.action, 'recover')
  assert.equal(infoFailed.code, 'browser_not_found')
})
