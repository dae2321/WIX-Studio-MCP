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
test('collections without _id sort or total still scan safely',async()=>{
 // Wix 应用集合（如 Members/FullData）拒绝按 _id 排序：WDE0080
 const sortErr=Object.assign(new Error('Wix CMS response invalid: WDE0080'),{code:'WDE0080',sortUnsupported:true});
 let attempts=0;
 const noSort=await scan(async(e,d,b)=>{attempts++;if(b.query.sort)throw sortErr;return {dataItems:items,pagingMetadata:{total:2}}},'Members/FullData');
 assert.deepEqual(noSort,items);assert.equal(attempts,2);
 // 不返回 total 的集合（Locations）：按 hasNext 结束，不误报「总数不稳定」
 const noTotal=await scan(async(e,d,b)=>({dataItems:b.query.paging.offset?[]:items,pagingMetadata:{hasNext:b.query.paging.offset===0}}),'Locations/Locations');
 assert.deepEqual(noTotal,items);
 // 不返回 total 且一直 hasNext：受 max 限制，不无限循环
 let n=0;
 await assert.rejects(scan(async()=>({dataItems:[{id:'r'+(n++),data:{}}],pagingMetadata:{hasNext:true}}),'Loop/Collection',3),/超过扫描上限/);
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
 assert.ok(names.includes('wix_text_edit_check'));
 for(const name of ['wix_gallery_reflow','wix_native_select','wix_edit_roundtrip','wix_preview_review'])assert.ok(names.includes(name));
 assert.equal(names.length,47);
 assert.equal(new Set(names).size,names.length);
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
 registerLibrary({tool:(n,d,s,f)=>{if(n==='wix_binding_apply')apply=f},z,state:'.',activeSite:()=> 'site',save:()=> 'snapshot',FS_HELPERS:'const __fs=ds.fs,__resolve=f=>f,__writeChecked='+checkedWrite.toString()+';',dsEval:s=>new Function('ds','return (async()=>{'+s+'})()')(ds)});
 const a={siteId:'site',pageId:'home',binding:{collectionId:'Posts',repeaterId:'cards',sort:'title',fields:[{selector:'label',field:'title',property:'text'}]},dryRun:true};
 const {token}=await apply(a);
 body+=' edit';
 await assert.rejects(apply({...a,dryRun:false,token}));
 const result=await apply({...a,dryRun:false,token:(await apply(a)).token});
 assert.ok(result.verified);assert.ok(body.startsWith('// old edit'));
 assert.equal((await apply(a)).changed,false);
});
import {review,runReview} from '../lib/review.mjs';
test('review separates page groups, duplicate matches and placeholders',()=>{
 const pages=[{hash:'Home',blocks:[{tag:'h1',text:'A'},{tag:'p',text:'B'},{tag:'p',text:'C'},{tag:'a',text:'Nav'}]}];
 const rows=['A','A','B','C'].map((heading,i)=>({id:String(i),data:{page:i===3?'other':'Home',heading,body:i===0?'To be added.':''}}));
 const result=review(pages,rows);
 assert.equal(result.pages[0].matches.length,1);
 assert.deepEqual(result.pages[0].unresolved.map(x=>x.reason),['ambiguous','no-match']);
 assert.deepEqual(result.pages[0].summary.placeholderRows,['0']);
 assert.equal(result.unmapped.length,1);
 assert.throws(()=>review(pages,rows.concat(rows)));
});
test('cache reuses source only, invalidates on width or HTML change, rejects mismatched site',async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'review-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const file=path.join(state,'site.html'),snapshot=path.join(state,'rows.json');
 fs.writeFileSync(file,'html');fs.writeFileSync(snapshot,'[]');
 const a={file,snapshot,widths:[390]},deps={state,site:()=> 'a',renderHTML:async()=>[{hash:'Home',blocks:[{tag:'p',text:'Hello'}]}]};
 assert.equal((await runReview(a,deps)).cacheHit,false);
 fs.writeFileSync(snapshot,JSON.stringify({rows:[{id:'1',data:{page:'Home',heading:'hello'}}]}));
 const next=await runReview(a,deps);
 assert.equal(next.cacheHit,true);assert.equal(next.pages[0].matched,1);
 assert.equal((await runReview({...a,widths:[768]},deps)).cacheHit,false);
 fs.writeFileSync(file,'changed');assert.equal((await runReview(a,deps)).cacheHit,false);
 await assert.rejects(runReview({...a,snapshot:undefined,cms:{siteId:'b'}},deps));
});
test('exact heading takes priority over a mention in body, pending videos flagged',()=>{
 const rows=[{id:'video',data:{page:'Video',heading:'Behind the screen',body:'not yet uploaded'}},{id:'intro',data:{page:'Video',body:'Watch Behind the screen here'}}];
 const {pages}=review([{hash:'Video',blocks:[{tag:'h1',text:'Behind the screen'}]}],rows);
 assert.equal(pages[0].matches[0].id,'video');
 assert.deepEqual(pages[0].summary.placeholderRows,['video']);
});
import {workflow,gridPlan} from '../lib/workflow.mjs';
test('five page checkpoint, stale edit, batch clones and ambiguous timeout',async t=>{
 const state=fs.mkdtempSync(path.join(os.tmpdir(),'wf-'));
 t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
 const rows={c1dmp:'new'},writes=[],children=['src'];
 let fail=false;
 const deps={state,activeSite:()=> 'site',navigate:()=>{},save:()=> 'backup',execute:(op,a)=>{
 const k=a.pageId,v=rows[k]||'old';
 if(op==='inspect')return {grid:[]};
 if(op==='plan')return [{id:'title',before:v,after:'new'}];
 if(op==='apply'){
  if(a.checkOnly&&v==='new')return {restored:[0]};
  if(v!==a.plan[0].before)throw Error('conflict');
  if(a.checkOnly)return {restored:[]};
  rows[k]='new';writes.push(k);return {verified:true};
 }
 if(!a.confirm)return {type:'Button',existing:[...children]};
 assert.deepEqual(children,a.expectedChildren);
 const created='c'+children.length;children.push(created);
 if(fail)throw Error('timeout');
 return {created};
 }};
 const pages=['c1dmp','up1cr','aufjo','e7rn7','atfws'].map(pageId=>({pageId,changes:[{id:'title',text:'new'}]}));
 const job=await workflow(deps).plan({siteId:'site',pages});
 const run=(a=job)=>workflow(deps).run({...a,action:'apply',maxPages:2});
 await assert.rejects(run({...job,token:'bad'}));
 await run();assert.deepEqual(writes,['up1cr','aufjo']);
 rows.e7rn7='client';assert.equal((await run()).blocked.pageId,'e7rn7');
 assert.equal(rows.e7rn7,'client');rows.e7rn7='old';
 assert.ok((await run()).complete);await run();assert.equal(writes.length,4);
 const copies=()=>workflow(deps).plan({siteId:'site',pages:[{pageId:'p',copies:[{sourceId:'src',parentId:'box',count:3}]}]});
 assert.ok((await run(await copies())).complete);assert.equal(children.length,4);
 const next=await copies();fail=true;assert.ok((await run(next)).blocked);
 fail=false;assert.ok((await run(next)).blocked);assert.equal(children.length,5);
});
test('independent breakpoint order and inherited layout rejection',()=>{
 const grid=['a','b'].map((id,i)=>({id,levels:['d','m'].map(variant=>({variant,area:{columnStart:1,columnEnd:2,rowStart:i+1,rowEnd:i+2}}))}));
 const orders=[{variant:'d',ids:['a','b']},{variant:'m',ids:['b','a']}];
 assert.deepEqual(gridPlan(grid,orders).map(x=>x.variant),['m','m']);
 grid[0].levels.pop();assert.throws(()=>gridPlan(grid,orders));
});
test('sparse grid retains row slots and inherited layouts cannot silently collide',()=>{
 const grid=[1,2,8].map((rowStart,i)=>({id:String(i),levels:[{variant:'d',area:{rowStart,rowEnd:rowStart+1,columnStart:1,columnEnd:2}},{variant:'t'},{variant:'m'}]}));
 const orders=['d','t','m'].map(variant=>({variant,ids:['0','1','2']}));
 assert.deepEqual(gridPlan(grid,orders),[]);
 const swapped=orders.map(o=>({...o,ids:['2','1','0']}));
 assert.deepEqual(gridPlan(grid,swapped).map(x=>x.after.rowStart),[8,1]);
 grid[2].levels[2].area=grid[2].levels[0].area;
 assert.throws(()=>gridPlan(grid,[swapped[0]]));
 assert.throws(()=>gridPlan(grid,[swapped[1]]));
});
import {compile,profile,layout,fill,classify} from '../lib/blueprint.mjs';
import {native} from '../lib/native.mjs';
test('portable blueprint stable IDs and no native identifiers in exported profiles',()=>{
 const pages=[{hash:'Team',blocks:[{tag:'h1',text:'Team'},{tag:'p',text:'Ada'},{tag:'img',url:'x.jpg'}]}];
 const a=compile(pages,{collectionId:'People'});
 pages[0].blocks[1].text='Updated';
 assert.equal(compile(pages,{collectionId:'People'}).items[0].id,a.items[0].id);
 assert.deepEqual(['Products','Case studies','News','Team'].map(classify),['product','case','news','team']);
 const n=[{id:'local',key:'r',role:'image',type:'WPhoto'}];
 assert.equal(profile(n).fingerprint,profile([{...n[0],id:'remote'}]).fingerprint);
 assert.ok(!JSON.stringify(profile(n)).includes('local'));
 assert.equal(fill(n,{image:'wix:image://v1/pic.jpg/name'}).changes[0].uri,'pic.jpg');
 assert.equal(fill(n,{image:'javascript:abc'}).missing.length,1);
});
test('native grid plans mobile wrap and guards invalid geometry',()=>{
 const ids=['a','b','c','d'];
 assert.equal(layout(ids,3,2)[3].area.rowStart,2);
 assert.equal(layout(ids,1,4)[3].area.rowStart,4);
 assert.throws(()=>layout(ids,2,1));
 assert.throws(()=>layout(['a','a'],2,1));
});
test('native data write conflict and rollback',async()=>{
 const rows={a:{label:'a'},b:{label:'b'}},root={id:'p'};
 const ds={pages:{getCurrentPageId:()=> 'p',getReference:()=>root},breakpoints:{get:()=>({pointers:[]})},
 components:{getChildren:r=>r===root?[{id:'a'},{id:'b'}]:[],getType:()=> 'Button',data:{get:r=>rows[r.id],update:(r,d)=>{if(r.id==='b')throw Error('fail');rows[r.id]=d}}},
 waitForChangesAppliedAsync:async()=>{}};
 const plan=['a','b'].map(id=>({id,before:{label:id},after:{label:'new'}}));
 await assert.rejects(native(ds,{op:'apply',pageId:'p',plan}),/fail/);
 assert.equal(rows.a.label,'a');
 rows.b.label='changed';await assert.rejects(native(ds,{op:'apply',pageId:'p',plan}),/现场/);
 assert.equal(rows.b.label,'changed');
});
import {mapExisting} from '../lib/blueprint.mjs';
test('existing text is page specific and multiple records stay candidates',()=>{
 const plan=compile([{hash:'Home',blocks:[{tag:'h1',text:'One More Hand'}]}],{collectionId:'Demo',pageIds:{Home:'p'}});
 plan.collection.siteId='s';
 mapExisting(plan,[{siteId:'s',pageId:'p',nodes:[{role:'heading',label:'ONE MORE HAND',id:'title'}]}],['Home','Home','About'].map((page,i)=>({id:String(i),data:{page,heading:'One More Hand'}})));
 assert.deepEqual(plan.routes[0].tasks[0].existing,{components:['title'],records:['0','1']});
});
import {registerConnect} from '../lib/connect.mjs';
test('repeater maps cloned child IDs and refuses stale parent',async()=>{
 const {z}=await import('zod');
 const handlers={},existing=['src'];
 registerConnect({tool:(n,d,s,fn)=>handlers[n]=fn,z,save:()=> 'snap',activeSite:()=> 's',
 request:async a=>({nodes:[{key:'r',type:'Repeater',id:a.rootId},{key:'r.0',type:'Text',id:a.rootId+'-title',role:'heading'}]}),
 execute:async(op,a)=>{if(a.confirm){existing.push('copy');return {created:'copy'}}return {existing:[...existing],type:'Repeater'}}});
 const create=handlers.wix_repeater_create;
 const a={siteId:'s',pageId:'p',sourceId:'src',parentId:'box',fields:{'r.0':'title'},dryRun:true};
 const {token}=await create(a);
 const result=await create({...a,token,dryRun:false});
 assert.equal(result.bindings[0].id,'copy-title');
 assert.equal(result.verified,true);
 await assert.rejects(create({...a,token,dryRun:false}));
});
test('structural roles and field paths work with unrelated target component IDs',()=>{
 const nodes=id=>[{id,key:'r',role:null,type:'Box'},{id:id+'-title',key:'r.0',role:'heading',type:'WRichText'},{id:id+'-button',key:'r.1',role:'button',type:'Button'}];
 const template={...profile(nodes('siteA')),fields:{'r.0':'customTitle','r.1':'cta'}};
 assert.equal(profile(nodes('siteB')).fingerprint,template.fingerprint);
 const target=fill(nodes('siteB'),{customTitle:'News',cta:'Read',link:'https://example.org/'},template.fields);
 assert.equal(target.missing.length,0);
 assert.deepEqual(target.changes.map(c=>c.value),['News','Read']);
 assert.notEqual(profile(nodes('siteB').slice(1)).fingerprint,template.fingerprint);
});
import {canonical,checkedWrite,attach} from '../lib/session.mjs';
import {sectionPlan} from '../lib/section.mjs';
test('four Velo aliases target one public page descriptor',()=>{
 for(const file of ['pages/home.js','public/pages/home.js','src/pages/home.js','src/public/pages/home.js'])assert.equal(canonical(file),'public/pages/home.js');
 assert.equal(canonical('styles/global.css'),'styles/global.css');
 assert.throws(()=>canonical('../pages/home.js'));
});
test('write timeout after a successful operation does not replay',async()=>{
 let body='old',count=0;
 const w={readFile:()=>body,getVirtualDescriptor:x=>x,writeFile:(_,text)=>{body=text;count++;throw Error('timeout')}};
 const args=[w,x=>x,'public/pages/home.js','old','new'];
 assert.ok((await checkedWrite(...args)).recovered);
 assert.ok((await checkedWrite(...args)).unchanged);
 body='client';await assert.rejects(checkedWrite(...args));assert.equal(count,1);
});
test('only opt-in local refused CDP triggers one dedicated launch',async()=>{
 let starts=0;
 const dial=async()=>{if(!starts)throw Error('ECONNREFUSED');return 'ok'};
 const start=()=>starts++;
 await assert.rejects(attach('http://example.org:9222',dial,true,start));
 await assert.rejects(attach('http://127.0.0.1:9222',dial,false,start));
 assert.equal(await attach('http://127.0.0.1:9222',dial,true,start),'ok');
 assert.equal(starts,1);
});
test('section layout retains non-target fields and no-op filters',()=>{
 const value={containerLayout:{columns:[{},{}],rowGap:{type:'px',value:4}},itemLayout:{gridArea:{rowStart:8}}};
 const rules=[{variant:'desktop',columns:[1,2],padding:{top:35},margin:{left:{type:'spx',value:90}}}];
 const [x]=sectionPlan(rules,[{variant:'desktop',value}]);
 assert.equal(x.after.itemLayout.gridArea.rowStart,8);
 assert.equal(x.after.containerLayout.rowGap.value,4);
 assert.deepEqual(sectionPlan(rules,[{variant:'desktop',value:x.after}]),[]);
 assert.throws(()=>sectionPlan(rules,[{variant:'desktop',value:null}]));
});
import {settled,waitStable,readSaveState} from '../lib/persistence.mjs';
test('missing apply flag requires an awaited save timestamp, DOM success and stable flush',async()=>{
 let seq=1
 const ds={getAutoSaveInfo:()=>({lastTransactionId:seq,actionsCount:0}),transactions:{isRunningAny:()=>false},
   waitForChangesAppliedAsync:async()=>{},getLastSaveInfo:async()=>({date:new Date()})}
 const snapshot=await readSaveState(ds)
 assert.equal(settled(snapshot),false)
 const good={...snapshot,uiSaved:true}
 assert.equal(settled(good),true)
 for(const v of [{changesApplied:false},{flushed:false},{savedAt:null},{actionsCount:1},{running:true},{uiSaved:false},{changesApplied:true,uiSaved:false}])
   assert.equal(settled({...good,...v}),false)
 assert.equal((await readSaveState({...ds,getLastSaveInfo:async()=>null})).saved,false)
 const racing=await readSaveState({...ds,waitForChangesAppliedAsync:async()=>{seq++}})
 assert.equal(settled({...racing,uiSaved:true}),false)
})
test('save verification waits for four consecutive quiet checks',async()=>{
 const clean={saved:true,transaction:'1',changesApplied:true,actionsCount:0};
 let n=0;
 const r=await waitStable(()=>({...clean,transaction:++n<4?'1':'2'}),async()=>{});
 assert.equal(r.transaction,'2');assert.equal(n,7);
 for(const d of [{actionsCount:2},{running:true},{changesApplied:false},{saved:false},{transaction:null}])assert.equal(settled({...clean,...d}),false);
 await assert.rejects(waitStable(()=>({...clean,actionsCount:1}),async()=>{},4));
});

import {breakpointEdit,mediaReady,renderedStyle} from '../lib/render-check.mjs';
import {test as checkRender} from 'node:test';
import strictRender from 'node:assert/strict';
checkRender('breakpoints: inherited mobile, explicit create, stale guard and restore',async()=>{
 const ref={id:'c'},data={desktop:{id:'d'},tablet:{id:'t',componentLayout:{height:42}}};
 const ds={pages:{getReference:x=>x},components:{},variants:{getPointerWithVariants:(_,v)=>v},
 breakpoints:{get:()=>({pointers:['mobile','desktop','tablet'].map(id=>({id})),values:[750,2147483647,1000].map(max=>({max}))})},
 responsiveLayout:{get:p=>data[p===ref?'desktop':p.id],update:async(p,x)=>{data[p.id]=x}},waitForChangesAppliedAsync:async()=>{}};
 const call=(...args)=>breakpointEdit(ds,ref,'page',...args);
 const a={variantId:'mobile',heightAuto:true};
 strictRender.ok((await call(a)).results[0].error);
 const plan=(await call({...a,createMissing:true})).results;
 strictRender.equal(plan[0].inheritedFrom,'tablet');
 strictRender.equal(data.mobile,undefined);
 strictRender.ok((await call(a,plan)).results[0].verified);
 strictRender.equal(data.mobile.id,undefined);
 await strictRender.rejects(call(a,plan),/changed/);
 strictRender.ok((await call(a,plan,true)).results[0].warning);
 strictRender.equal(data.mobile.componentLayout.height,42);
 strictRender.equal(data.tablet.id,'t');
 strictRender.deepEqual(data.desktop,{id:'d'});
});
checkRender('frame: distinguish pending and broken images, flag tiny button labels',async()=>{
 const img=(src,complete)=>({complete,currentSrc:src,getAttribute:()=>src,naturalWidth:0,closest:()=>null,getBoundingClientRect:()=>({width:30,height:30,top:0,bottom:30})});
 const root={getBoundingClientRect:()=>({}),getClientRects:()=>[{}],querySelectorAll:s=>s==='img'?[img('',true),img('url',false),img('bad',true)]:[]};
 const doc={getElementById:()=>root,createElement:()=>({style:{}})};
 const run=fn=>Function('document','innerHeight','getComputedStyle','return ('+fn.toString()+')')(doc,600,()=>({fontSize:'6px'}));
 const status=await run(mediaReady)({componentId:'c',timeoutMs:0});
 strictRender.equal(status.pendingImages.length,2);
 strictRender.equal(status.missingImages.length,1);
 strictRender.equal((await run(renderedStyle)('c')).smallText,true);
});

checkRender('a slow preview image is distinguished from a failed or pending download',async()=>{
 let now=0
 const img={currentSrc:'image',get complete(){return now>=3600},get naturalWidth(){return this.complete?310:0},
   closest:()=>({id:'picture'}),getBoundingClientRect:()=>({width:310,height:160,top:40,bottom:200})}
 const doc={getElementById:()=>({getBoundingClientRect:()=>({width:310,height:340}),querySelectorAll:()=>[img]})}
 const run=Function('document','innerHeight','Date','setTimeout','return ('+mediaReady.toString()+')')(doc,600,{now:()=>now},(cb,ms)=>{now+=ms;cb()})
 const result=await run({componentId:'section',timeoutMs:6500})
 strictRender.equal(result.settled,true)
 strictRender.deepEqual(result.slowImages,['picture'])
 strictRender.deepEqual(result.pendingImages,[])
 strictRender.deepEqual(result.missingImages,[])
})

import {idleLease,mayStart} from '../lib/session.mjs';
test('CDP recovery honors explicit and environmental settings',()=>{
 assert.equal(mayStart(false,true,'1'),false);
 assert.equal(mayStart(undefined,true,'0'),false);
 assert.equal(mayStart(undefined,false,undefined),false);
 assert.equal(mayStart(undefined,true,undefined),true);
 assert.equal(mayStart(true,false,'0'),true);
});
test('active tools cancel idle release and the next call waits for detach',async()=>{
 let count=0,done;
 const lease=idleLease(()=>new Promise(resolve=>{count++;done=resolve}),10);
 lease.end(); await lease.begin();
 await new Promise(r=>setTimeout(r,25));assert.equal(count,0);
 lease.end();await new Promise(r=>setTimeout(r,25));assert.equal(count,1);
 let entered=false;
 const next=lease.begin().then(()=>{entered=true});
 await Promise.resolve();assert.equal(entered,false);
 done();await next;assert.equal(entered,true);
});
test('zero disables idle timers',()=>{
 idleLease(()=>{},0,()=>assert.fail('unexpected timer')).end();
});

import {profile as browserProfile,reserve} from '../lib/browser-profile.mjs';
test('explicit embedded endpoints never inherit Edge',()=>{
 const env={WIX_BROWSER_MODE:'embedded'};
 assert.throws(()=>browserProfile(env,'http://127.0.0.1:9222'));
 assert.throws(()=>browserProfile({...env,WIX_EMBEDDED_CDP_URL:'http://example.org:1234'}));
 assert.equal(browserProfile({...env,WIX_EMBEDDED_CDP_URL:'http://localhost:9222'}).dedicated,false);
});
test('built-in browser is the default channel',()=>{
 const p=browserProfile({WIX_EMBEDDED_CDP_URL:'http://127.0.0.1:9333'},'http://127.0.0.1:9222');
 assert.equal(p.mode,'embedded');
 assert.equal(p.url,'http://127.0.0.1:9333');
 assert.equal(p.dedicated,false);
 assert.equal(p.source,'embedded');
 assert.equal(browserProfile({},'http://127.0.0.1:9222').mode,'edge');
 assert.equal(browserProfile({WIX_BROWSER_MODE:'edge',WIX_EMBEDDED_CDP_URL:'http://127.0.0.1:9333'},'http://127.0.0.1:9222').mode,'edge');
});
test('Windows CDP operations exclude competing clients',{skip:process.platform!=='win32'},async()=>{
 const key='test-'+process.pid;
 const free=await reserve(key);
 try{await assert.rejects(reserve(key,{waitMs:0}))}finally{free()}
 // 排队等锁：占着锁 400ms 后释放，等待方应拿到锁而不是直接失败
 const held=await reserve(key); setTimeout(()=>held(),400);
 const t0=Date.now(); const again=await reserve(key,{waitMs:3000}); again();
 assert.ok(Date.now()-t0>=350, 'reserve waited for the lock');
 (await reserve(key))();
});


import {textStructure,checkTextWrites,checkVisualCode,compareTextState} from '../lib/native-first.mjs';
test('native text: retain inline formatting but stop mixed blocks, layout markup and empty spacing',()=>{
 for(const html of ['<h2>Our Team</h2>','<p><span title="a > b">Name</span><br><a dataquery="#link">Role</a></p>','plain 2 < 3','<p>&lt;table&gt;</p>']){
   assert.equal(textStructure(html).nativeReady,true);
   assert.doesNotThrow(()=>checkTextWrites([{html}]));
 }
 for(const html of ['<H2>Our Team</H2><p>A</p>','<p>A</p><p><br></p>','<table><tr><td>A</td></tr></table>','<p>bad','<p>one</p>two','<p style="display:grid">one</p>']){
   assert.equal(textStructure(html).nativeReady,false);
   assert.throws(()=>checkTextWrites([{componentId:'one',html:'<p>OK</p>'},{componentId:'two',html}]),/WIX_NATIVE_FIRST.*two/);
   assert.ok(validateRichText(html).length);
 }
 const why='A legacy field requires one formatted CMS value';
 assert.doesNotThrow(()=>checkTextWrites([{text:'<p>one</p><p>two</p>'}],why));
 assert.throws(()=>checkTextWrites([{text:'<script>alert(1)</script>'}],why),/活动/);
});
test('native visual guard allows removing legacy effects and ordinary Velo logic',()=>{
 assert.throws(()=>checkVisualCode('global.css','','h2{position:absolute}'),/WIX_NATIVE_FIRST/);
 assert.throws(()=>checkVisualCode('a.js','',"$w('#a').onViewportEnter(run)"),/WIX_NATIVE_FIRST/);
 assert.doesNotThrow(()=>checkVisualCode('a.js','','const items = await getItems()'));
 assert.doesNotThrow(()=>checkVisualCode('a.css','a{}\nb{}','b{}'));
 assert.doesNotThrow(()=>checkVisualCode('a.css','','a{}','The requested mask is unavailable in the native image panel'));
});
test('compare no-op editor exits and catch typography, resizing, media movement and wrong breakpoints',()=>{
 const b={siteId:'s',pageId:'a',width:1280,items:[{id:'t',typography:['H2'],h:36},{id:'photo',x:40}]};
 const n=structuredClone(b);n.items[0].h+=0.4;
 assert.ok(compareTextState(b,n).unchanged);
 n.items[0].typography=['P'];n.items[0].h=620;n.items[1].x=120;
 assert.deepEqual(compareTextState(b,n).changes.map(c=>c.fields),[['typography','h'],['x']]);
 assert.throws(()=>compareTextState(b,{...n,width:390}));
});
test('later risky pages stop workflow before navigation or writes',async()=>{
 let touched=false;
 await assert.rejects(workflow({state:'.',navigate:()=>{touched=true}}).plan({siteId:'s',pages:[{pageId:'a'},{pageId:'b',changes:[{id:'danger',text:'<h1>T</h1><p>B</p>'}]}]}),/WIX_NATIVE_FIRST/);
 assert.equal(touched,false);
});

test('native text: one paragraph with simulated metric rows is not a single editable unit',()=>{
 const html='<p><span>0.5–3 m</span><br />Detection range<br>Up to 8 h<BR>Continuous use<br>50 g<br>Frame weight<br>15–20 FPS<br>On-device inference</p>';
 assert.equal(textStructure(html).nativeReady,false);
 assert.throws(()=>checkTextWrites([{id:'spec',text:html}]),/WIX_NATIVE_FIRST/);
 assert.equal(textStructure('<h1>EiffelSight<br>AI Glasses</h1>').nativeReady,true);
 assert.equal(textStructure('<p>One<br>Two<br>Three<br>Four</p>').nativeReady,true);
});
