import test from 'node:test';
import assert from 'node:assert/strict';
import {identity,choose,serial,validateRichText,waitForPage} from '../lib/guard.mjs';
import {scan,compare,insertMissing} from '../lib/cms.mjs';
import {editor} from '../lib/editor-ops.mjs';
const url='https://demo.editor.wix.com/studio/doc?metaSiteId=site',tab={url:()=>url};
test('exact target and ambiguity',()=>{
 assert.equal(choose([tab],'site',url),tab);assert.throws(()=>choose([tab,tab]));
 assert.equal(choose([tab],'ite'),null);assert.equal(choose([tab],null,url.replace('/doc','/wrong')),null);
 assert.equal(identity('https://demo.editor.wix.com.invalid/studio/doc'),null);
});
test('queue continues after failure',async()=>{
 const q=serial(),trace=[];
 await Promise.allSettled([q(async()=>{await Promise.resolve();trace.push(1);throw Error()}),q(()=>trace.push(2))]);
 assert.deepEqual(trace,[1,2]);
});
test('rich text diagnostics',()=>assert.equal(validateRichText('<a style="gap:2px;width:500px">X</a>').length,3));
test('invalid route blocked before navigation',()=>assert.rejects(waitForPage({pages:{getPagesList:()=>[]}},'wrong')));
const items=[{id:'a',data:{text:'customer'}},{id:'b',data:{text:'new'}}];
test('multiple pages',async()=>{
 const result=await scan(async(e,d,b)=>({dataItems:[items[b.query.paging.offset]],pagingMetadata:{total:2}}),'test');
 assert.deepEqual(result,items);
});
test('duplicate and incomplete result stop writes',async()=>{
 assert.throws(()=>compare([],items.concat(items)));
 for(const dataItems of [[],items.concat(items)])await assert.rejects(scan(async()=>({dataItems,pagingMetadata:{total:2}}),'test'));
});
test('timeout after successful insert never replays, preserves edits',async()=>{
 let rows=[items[0]],calls=0;
 const api=async(endpoint,doc,b)=>{
 if(endpoint==='items/query')return {dataItems:rows,pagingMetadata:{total:rows.length}};
 assert.equal(b.dataItems.length,1);calls++;rows=rows.concat(b.dataItems);throw Error('timeout')};
 const args={collectionId:'x',items:[{id:'a',data:{text:'other'}},items[1]],maxItems:20};
 const dry=await insertMissing(api,{...args,dryRun:true});assert.equal(dry.plan.changed[0].id,'a');assert.equal(calls,0);
 const r=await insertMissing(api,args,()=>1);assert(r.verified&&r.uncertain);
 await insertMissing(api,args);assert.equal(calls,1);assert.equal(rows[0].data.text,'customer');
});
function mock(){
 const db={a:{type:'StyledText',text:'A'},b:{type:'StyledText',text:'B'}};
 const ds={pages:{getCurrentPageId:()=> 'p',getReference:()=>({id:'p'}),getPagesList:()=>[{id:'p'}]},breakpoints:{get:()=>({pointers:[{id:'v'}]})},components:{getChildren:r=>r.id==='p'?[{id:'a'},{id:'b'}]:[],data:{get:r=>db[r.id],update:(r,d)=>{db[r.id]=d}}},waitForChangesAppliedAsync:async()=>{}};
 return {ds,db};
}
const args={pageId:'p',op:'plan',changes:[{id:'a',text:'<a>A</a>',links:[{pageId:'p'}]},{id:'b',text:'BBB'}]};
test('link mapping, cross-page guard and stale patch',async()=>{
 const {ds,db}=mock();await assert.rejects(editor(ds,{...args,pageId:'bad'}));
 const plan=await editor(ds,args);assert.equal(plan[0].after.linkList[0].pageId,'#p');
 await editor(ds,{pageId:'p',op:'apply',plan});assert.match(db.a.text,/dataquery/);
 await assert.rejects(editor(ds,{pageId:'p',op:'apply',plan}));
});
test('partial write rolls back in reverse order',async()=>{
 const {ds,db}=mock(),plan=await editor(ds,args),update=ds.components.data.update;
 ds.components.data.update=(r,d)=>{if(r.id==='b')throw Error('failed');update(r,d)};
 await assert.rejects(editor(ds,{pageId:'p',op:'apply',plan}),/failed/);assert.equal(db.a.text,'A');
});
test('variant restore uses exact breakpoint and both row endpoints',async()=>{
 const {ds}=mock();let area={rowStart:1,rowEnd:2,columnStart:1,columnEnd:2};
 ds.responsiveLayout={get:()=>({itemLayout:{gridArea:area}}),update:(r,l)=>{area=l.itemLayout.gridArea}};
 const job={id:'a',variant:'v',before:area,after:{...area,rowStart:2,rowEnd:3}};
 await editor(ds,{pageId:'p',op:'apply',plan:[job]});assert.equal(area.rowEnd,3);
 await editor(ds,{pageId:'p',op:'apply',plan:[{...job,before:job.after,after:job.before}]});assert.equal(area.rowStart,1);
});

import {bindings} from '../lib/bindings.mjs';
test('repeater maps rows with escaped field names',async()=>{
 const args={collectionId:'Stories',repeaterId:'stories',sort:'title',fields:[{selector:'title',property:'text',field:'title'}]};
 const r=bindings(args);assert.equal(r.writes,false);
 const target={},rep={onItemReady(cb){this.cb=cb},forEachItem(cb){cb(()=>target,this.data[0])}};
 const w=()=>rep;let ready;w.onReady=cb=>ready=cb;
 const db={query:()=>({ascending:()=>({limit:()=>({find:()=>({items:[{title:'Hello'}]})})})})};
 new Function('$w','wixData',r.code.split('\n').slice(1).join('\n'))(w,db);await ready();assert.equal(target.text,'Hello');
 assert.throws(()=>bindings({...args,fields:args.fields.concat(args.fields)}));
});
test('restore preflight skips previously restored rows and detects later edits',async()=>{
 const {ds,db}=mock(),plan=await editor(ds,args);
 const reverse=plan.map(x=>({...x,before:x.after,after:x.before}));
 const request={pageId:'p',op:'apply',checkOnly:true,plan:reverse};
 assert.deepEqual((await editor(ds,request)).restored,[0,1]);
 db.b.text='customer';
 await assert.rejects(editor(ds,request),/拒绝覆盖/);
});
test('register all extension tools using real zod schemas',async()=>{
 const {registerStudio}=await import('../lib/studio.mjs');
 const {z}=await import('zod');
 const names=[];
 registerStudio({server:{tool:(n,d,s)=>{z.object(s);names.push(n)}},z,state:'.'});
 assert.equal(names.length,25);
 assert.equal(new Set(names).size,25);
});
import {patch,planRows,reverse,requestBody} from '../lib/cms-patch.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const content=[{id:'a',data:{title:'old',rank:0,enabled:false}},{id:'b',data:{title:'second'}}];
const changes=[{id:'a',fields:{title:'new'}},{id:'b',fields:{title:'other'}}];
test('conditional field updates are scoped to exact records',()=>{
 const body=requestBody('Stories',planRows(content,changes));
 assert.equal(body.condition.filter.$or[1]._id.$eq,'b');
 assert.equal(body.condition.filter.$or[0].title.$eq,'old');
 assert.deepEqual(body.patches[0].fieldModifications,[{fieldPath:'title',action:'SET_FIELD',setFieldOptions:{value:'new'}}]);
});
test('reject identity, type, nested and absent field modifications',()=>{
 for(const fields of [{_id:'y'},{rank:'0'},{'nested.key':1},{absent:1},{title:null},{}])assert.throws(()=>planRows(content,[{id:'a',fields}]));
 assert.equal(planRows(content,[{id:'a',fields:{rank:0,enabled:false}}]).length,0);
});
test('partial restoration preserves later changes and skips unchanged records',()=>{
 const plan=planRows(content,changes),rows=structuredClone(content);
 rows[0].data.title='new';assert.equal(reverse(rows,plan).length,1);
 rows[0].data.title='client';assert.throws(()=>reverse(rows,plan));
});
test('preview, stale hash, uncertain response, verified restoration and wrong site',async()=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'wix-patch-'));
 let writes=0;const rows=structuredClone(content);
 const ctx={state,scan:async()=>rows,api:async(e,d,b)=>{
   writes++;
   for(const p of b.patches)for(const m of p.fieldModifications)rows.find(x=>x.id===p.dataItemId).data[m.fieldPath]=m.setFieldOptions.value;
   throw Error('timeout');
 }};
 const a={siteId:'site',collectionId:'stories',changes,dryRun:true};
 const dry=await patch(ctx,a);assert.equal(writes,0);
 await assert.rejects(patch(ctx,{...a,dryRun:false,planHash:'wrong'}));
 const result=await patch(ctx,{...a,dryRun:false,planHash:dry.planHash});
 assert(result.verified&&result.uncertain);assert.equal(writes,1);
 const restore={...a,restoreId:result.backupId};delete restore.changes;
 await assert.rejects(patch(ctx,{...restore,siteId:'other'}));
 const back=await patch(ctx,restore);await patch(ctx,{...restore,dryRun:false,planHash:back.planHash});
 assert.deepEqual(rows,content);assert.equal(writes,2);
 for(const token of [dry.planHash,back.planHash])fs.unlinkSync(path.join(state,'cms-patches',token+'.json'));
 fs.rmdirSync(path.join(state,'cms-patches'));fs.rmdirSync(state);
});
import {gateway,budget,stage,remaining} from '../lib/gateway.mjs';
function fakeGateway(){
 const stats={connected:0,calls:0,closed:0};
 return {stats,log:{info(){},warn(){}},attempts:3,delay:0,retryable:()=>false,discard(){stats.closed++},async connect(){stats.connected++;return {callTool(){if(++stats.calls===1)throw Object.assign(Error(),{code:-32001});return 'ok'}}}};
}
test('only safe requests reconnect',async()=>{
 const t=fakeGateway();
 assert.equal(await gateway('CallWixSiteAPI',{method:'GET'},t),'ok');
 assert.equal(t.stats.connected,2);assert.equal(t.stats.closed,1);
 const w=fakeGateway();await assert.rejects(gateway('CallWixSiteAPI',{method:'POST',url:'https://www.wixapis.com/wix-data/v2/bulk/items/patch'},w),/未知/);assert.equal(w.stats.calls,1);
});
test('network deadline aborts a stalled request',async()=>{
 let signal;await assert.rejects(budget(null,()=>stage('request',500,opts=>{signal=opts.signal;return new Promise(()=>{})}),25),/TIMEOUT/);
 assert.equal(signal.aborted,true);
});
test('cancelled caller prevents queued network operations',async()=>{
 const c=new AbortController();c.abort();
 const t=fakeGateway();await assert.rejects(budget(c.signal,()=>gateway('listTools',{},t)),/CANCELLED/);assert.equal(t.stats.connected,0);
});
test('pagination shares one deadline',async()=>{
 await budget(null,async()=>{const start=remaining();await new Promise(r=>setTimeout(r,12));assert(remaining()<start)},200);
});
import {mergeCode,detail} from '../lib/library.mjs';
import {media} from '../lib/importer.mjs';
test('three detail templates, translation fallback and managed code',()=>{
 for(const kind of ['news','product','case']){
 const d=detail({kind,datasetId:'ds',collectionId:'Items',locales:['en','zh'],defaultLocale:'en'});
 assert.ok(d.fields.some(f=>f.key==='seoTitle_zh'));
 const src=mergeCode('const old=1;','detail',d.code);
 assert.equal(mergeCode(src,'detail',d.code),src);
 assert.match(src,/const old=1/);
 new Function(src.replace(/^import .*$/gm,''));
 assert.throws(()=>mergeCode(src+src,'detail',d.code));
 }
});
test('media dry run, site dedupe, no URL leakage, unknown result stops replay',async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'wix-media-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const file=path.join(state,'封面.jpg');fs.writeFileSync(file,Buffer.from([255,216,255,224]));
 const a={siteId:'demo',files:[file,file]};
 const p=await media(a,state);
 let calls=0;
 const api={officialCall:async()=>({content:[{text:JSON.stringify({uploadUrl:'https://upload.wixapis.com/path?private=123'})}]})};
 const put=async()=>{calls++;return {ok:true,json:async()=>({file:{id:'1'}})}};
 const input={...a,dryRun:false,expectedHashes:p.hashes};
 for(let i=0;i<2;i++)assert.doesNotMatch(JSON.stringify(await media(input,state,api,put)),/private/);
 assert.equal(calls,1);
 const other={...input,siteId:'other'};
 await media(other,state,api,async()=>{throw Error('timeout')});
 await media(other,state,api,put);assert.equal(calls,1);
 await assert.rejects(media({...input,expectedHashes:[]},state,api,put));
});
test('SEO conditional update preserves unrelated properties',async()=>{
 const data={title:'Keep'},ds={pages:{getCurrentPageId:()=> 'p',data:{get:()=>data,update:(_,v)=>Object.assign(data,v)}},waitForChangesAppliedAsync:async()=>{}};
 const before=await editor(ds,{pageId:'p',op:'seoRead'});
 const a={op:'seoWrite',pageId:'p',before,after:{pageTitleSEO:'New',descriptionSEO:'desc'}};
 assert.equal((await editor(ds,a)).verified,true);
 assert.equal(data.title,'Keep');await assert.rejects(editor(ds,a));
});
test('native drag requires matching tree and reads real additions, rejects stale retries',async()=>{
 const {registerLibrary}=await import('../lib/library.mjs'),{z}=await import('zod');
 const handlers={},tree=[],page={locator:()=>({count:()=>1,boundingBox:()=>({x:0,y:0,width:10,height:10})}),mouse:{move:()=>{},down:()=>{},up:()=>tree.push({id:'new',type:'Repeater'})},waitForTimeout:()=>{}};
 registerLibrary({tool:(n,d,s,f)=>handlers[n]=f,z,state:'.',execute:()=>[...tree],uiPage:()=>page,ensureFrame:()=>({frameElement:()=>({evaluate:()=> 'IFRAME'})}),activeSite:()=> 'site',save:()=> 'snapshot'});
 const insert=handlers.wix_native_insert,a={siteId:'site',pageId:'home',kind:'repeater',hook:'card',x:100,y:200,dryRun:true};
 const {token}=await insert(a);
 assert.equal(tree.length,0);
 const write={...a,dryRun:false,token};
 assert.equal((await insert(write)).created,'new');
 await assert.rejects(insert(write));
});
test('binding install keeps old page code, stops on concurrent edit and is idempotent',async()=>{
 const {registerLibrary}=await import('../lib/library.mjs'),{z}=await import('zod');
 let body='// old',apply;
 const ds={pages:{getCurrentPageId:()=> 'home'},fs:{readFile:()=>body,getVirtualDescriptor:f=>f,writeFile:(_,v)=>body=v,flush:()=>{}}};
 registerLibrary({tool:(n,d,s,f)=>{if(n==='wix_binding_apply')apply=f},z,state:'.',activeSite:()=> 'site',save:()=> 'snapshot',FS_HELPERS:'const __fs=ds.fs,__resolve=f=>f;',dsEval:s=>new Function('ds','return (async()=>{'+s+'})()')(ds)});
 const a={siteId:'site',pageId:'home',binding:{collectionId:'Posts',repeaterId:'cards',sort:'title',fields:[{selector:'label',field:'title',property:'text'}]},dryRun:true};
 const {token}=await apply(a);
 body+=' edit';
 await assert.rejects(apply({...a,dryRun:false,token}));
 const result=await apply({...a,dryRun:false,token:(await apply(a)).token});
 assert.ok(result.verified);assert.ok(body.startsWith('// old edit'));
 assert.equal((await apply(a)).changed,false);
});
