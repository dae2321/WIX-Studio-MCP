import test from 'node:test'
import assert from 'node:assert/strict'
import {bridgeLayout} from '../lib/bridge-layout.mjs'
const a={siteId:'one'},client={id:'a',site:'one'}
const health=async()=>({clients:[client]})
test('bridge isolates target and compares snapshots',async()=>{
 let x=0,width=360
 const exec=async(code,ms,opts)=>{
  assert.deepEqual(opts,{mode:'top',site:'one',clientId:'a'})
  return {ok:JSON.stringify({page:'/home',width,scroll:[0,0],rows:[['P','abc',x,0,350,20,false]]})}
 }
 const first=await bridgeLayout(a,health,exec)
 x=30
 const args={...a,compareTo:first.snapshotId}
 const next=await bridgeLayout(args,health,exec)
 assert.equal(next.changes,1)
 assert.equal(next.flagCount,1)
 width=1280
 await assert.rejects(bridgeLayout(args,health,exec),/基线/)
})
test('ambiguous and missing clients fail closed',async()=>{
 for(const clients of [[],[client,client]])await assert.rejects(bridgeLayout(a,async()=>({clients})),/客户端/)
})
