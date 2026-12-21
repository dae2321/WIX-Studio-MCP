import test from 'node:test'
import assert from 'node:assert/strict'
import {routeIab,wixAudit,iabStatus,iabAccessFields} from '../lib/codex-iab.mjs'
import {profile} from '../lib/browser-profile.mjs'
import {offlineTool} from '../lib/responsive-review.mjs'
import {z} from 'zod'
test('explicit Codex IAB is independent of browser endpoints and reports no invented access',()=>{
 const p=profile({WIX_BROWSER_MODE:'iab',WIX_AGENT:'codex',WIX_EMBEDDED_CDP_URL:'ignored'},'not-an-endpoint')
 assert.equal(p.mode,'iab')
 assert.equal(p.dedicated,false)
 assert.equal(p.url,null)
 assert.ok(offlineTool('wix_start_here',{},p))
 const status=iabStatus('test-version')
 assert.equal(status.version,'test-version')
 assert.equal(status.hostAccess,'unknown')
 assert.equal(status.hostBrowser.directMcp,false)
 assert.equal(status.login,'unknown')
 assert.equal(status.independentBrowserEnabled,false)
 assert.throws(()=>profile({WIX_BROWSER_MODE:'iab',WIX_AGENT:'doubao'},'http://localhost:9222'))
})
test('denial produces one scoped diagnosis, does not retry, echo a tab or guess a login',()=>{
 const check=z.object(iabAccessFields(z)).strict()
 const tabs=[{id:'test',url:'https://a.editor.wix.com/studio/p?metaSiteId=x&editorSessionId=private'}]
 for(const accessIssue of ['origin-denied','managed-deny','prompt-unavailable','rule-still-denied']){
  const r=routeIab({...check.parse({accessIssue,hostAccess:'allowed'}),tabs,siteId:'x'})
  assert.equal(r.blocked,true)
  assert.equal(r.login,'unknown')
  assert.equal(r.hostAccess,'blocked')
  assert.equal(r.recovery.issue,accessIssue)
  assert.equal(r.recovery.automatedRetry,false)
  assert.equal(r.recovery.otherBrowser,false)
  assert.equal(r.tabId,undefined)
  assert.equal(r.url,undefined)
  assert.ok(!JSON.stringify(r).includes('private'))
 }
 assert.throws(()=>check.parse({accessIssue:'raw exception'}))
})
test('host access is an observation, never inferred from tab discovery or CDP',()=>{
 const tabs=[{id:'a',url:'https://a.editor.wix.com/studio/p?metaSiteId=x'}]
 assert.equal(routeIab({siteId:'x',tabs}).hostAccess,'unknown')
 const blocked=routeIab({siteId:'x',tabs,hostAccess:'blocked'})
 assert.equal(blocked.blocked,true)
 assert.equal(blocked.action,'requestHostAccess')
 assert.equal(blocked.tabId,undefined)
 assert.equal(blocked.url,undefined)
 assert.equal(routeIab({siteId:'x',tabs,hostAccess:'allowed'}).tabId,'a')
})
test('iab target and ambiguity',()=>{
 const t={id:'1',url:'https://a.editor.wix.com/studio/p?metaSiteId=x&editorSessionId=secret'}
 const route=tabs=>routeIab({siteId:'x',tabs})
 assert.equal(route([t]).tabId,'1')
 assert.equal(route([t,{...t,id:'2'}]).action,'selectTab')
 assert.equal(route([{...t,url:t.url.replace('.com/','.com.invalid/')}]).action,'openEditor')
 assert.ok(!JSON.stringify(route([t])).includes('secret'))
})
test('iab batch geometry',()=>{
 const a=['H2','abc',0,0,100,30,false],b=['P','def',0,30,100,40,false]
 assert.equal(wixAudit([a,b],100,[a,b]).flagCount,0)
 const r=wixAudit([a,[...b.slice(0,3),20,120,40,false]],100,[a,b])
 assert.equal(r.changes,1)
 assert.equal(r.flagCount,2)
 assert.equal(wixAudit([b],100,[a,b]).countDelta,-1)
})
