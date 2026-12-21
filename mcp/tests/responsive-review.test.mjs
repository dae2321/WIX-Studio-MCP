import test from 'node:test'
import assert from 'node:assert/strict'
import {reviewNative,reviewSchema,offlineTool,useHostRoute} from '../lib/responsive-review.mjs'
import {z} from 'zod'
const check=a=>reviewNative(z.object(reviewSchema(z)).parse(a))
const section=(items,extra={})=>({id:'s',width:375,height:540,items,...extra})
const gallery=[9,134,259].flatMap((x,i)=>[
  ['i'+i,'IMG',x,326,107,67,10,0,0,false],
  ['p'+i,'P',x,407,107,68,15,23,42,false]
])
test('WorkBuddy host routing, status and validation require no bridge or browser lock',()=>{
  const a={agent:'workbuddy',mode:'iab',source:'agent'}
  for(const n of ['wix_workbuddy_iab','wix_iab_snapshot','wix_iab_actions','wix_browser_status','wix_validate_rich_text','wix_responsive_review','wix_start_here'])
    assert.ok(offlineTool(n,{},a))
  assert.equal(offlineTool('wix_set_text',{},a),false)
  assert.equal(offlineTool('wix_start_here',{browser:'doubao'},a),false)
  // WorkBuddy 会话固定走宿主内置浏览器：browser=legacy 也不再切到独立通道
  assert.equal(useHostRoute(a,{browser:'legacy'}),false)
  assert.equal(useHostRoute(a,{startEdge:true}),false)
  assert.equal(useHostRoute(a),true)
  assert.equal(useHostRoute({...a,source:'env'}),true)
  assert.equal(useHostRoute({...a,source:'env'},{browser:'iab'}),true)
  assert.equal(useHostRoute({agent:'generic'},{browser:'iab'}),true)
  assert.equal(useHostRoute({agent:'codex',mode:'cdp',source:'default'}),false)
  assert.equal(useHostRoute({agent:'doubao',mode:'inapp',source:'agent'}),false)
})
test('pair images with captions by position, including non-DOM ordering',()=>{
  const r=check({sections:[section(gallery.slice().reverse())]}).sections[0]
  assert.deepEqual(r.pairs,[[['i0','p0'],['i1','p1'],['i2','p2']]])
  assert.equal(r.flags.filter(f=>f.code==='narrow-copy').length,3)
  assert.equal(check({sections:[section(gallery.filter(a=>a[1]==='IMG'))]}).issueCount,0)
  const short=[...gallery.slice(0,-1)]
  assert.deepEqual(check({sections:[section(short)]}).sections[0].pairs,[])
})
test('explicit blank disclosure, no guessing from lazy loads',()=>{
  const s=section([['photo','IMG',675,105,488,365,10,0,0,false],
    ...[0,1,2,3].map(i=>['p'+i,'P',88,60+i*90,488,75,17,25,124,false])],{width:1250,height:580})
  assert.deepEqual(check({sections:[s]}).sections[0].flags.map(a=>a.code),['dense-copy'])
  assert.deepEqual(check({sections:[{...s,blankMedia:['photo']}]}).sections[0].flags.map(a=>a.code),['blank-media','single-sided','dense-copy'])
  assert.throws(()=>check({sections:[{...s,blankMedia:['p2']}]}),/Unknown media/)
})
test('resize, small text and candidate media overlap',()=>{
  const s=section([['p','P',26,283,322,79,13,25,104,false],['i','IMG',22,350,405,120,0,0,0,false]])
  const codes=check({sections:[s]}).sections[0].flags.map(f=>f.code)
  assert.deepEqual(codes,['small-text','overflow','check-text-on-media'])
  assert.equal(check({sections:[section([['p','P',26,283,322,79,16,25,104,false],['i','IMG',22,375,310,120,0,0,0,false]])]}).issueCount,0)
})
test('individual native fields only, reject stale ids and duplicate edits',()=>{
  const changes=[{id:'p1',html:'<p>Frame</p>'}]
  assert.equal(check({sections:[section(gallery)],changes}).textReady,true)
  assert.throws(()=>check({changes:changes.concat(changes)}),/Duplicate/)
  const bad=check({sections:[section(gallery)],changes:[{id:'x',html:'<p>gone</p>'},{id:'i1',html:'<p>photo</p>'},
    {id:'p1',html:'<p>A</p><p>B</p>'},{id:'p2',html:'<p>&nbsp;</p>'}]})
  assert.equal(bad.textReady,false)
  assert.equal(bad.rejected.length,4)
  assert.throws(()=>check({sections:[section([['a','P',0,0,1,0,14,20,3,false]])]}))
  assert.throws(()=>check({}),/Supply/)
})
