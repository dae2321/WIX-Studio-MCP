import {checkTextWrites} from './native-first.mjs';
import {registerPersistence} from './persistence.mjs';
import {registerSection} from './section.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {mapExisting,compile,digest,profile,fill,layout} from './blueprint.mjs';
import {visual} from './visual-audit.mjs';
import {extract,media} from './importer.mjs';
import {native} from './native.mjs';
import {registerConnect} from './connect.mjs';
const localJSON=file=>{
 if(!path.isAbsolute(file)||/^[/\\]{2}/.test(file)||!file.endsWith('.json')||!fs.lstatSync(file).isFile()||fs.statSync(file).size>32000000)throw Error('需本地 JSON 文件');
 return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
};
export function registerProduction(deps){
 const {tool,z,state,site,activeSite,dsEval,save,official}=deps;
 const dir=path.resolve(state,'production');
 function artifact(kind,data){
 fs.mkdirSync(dir,{recursive:true});const file=path.join(dir,kind+'-'+randomUUID()+'.json');
 fs.writeFileSync(file,JSON.stringify(data,null,2),{mode:0o600,flag:'wx'});return file;
 }
 const id=z.string().min(1).max(150),siteId=z.string().uuid(),pageId=id,base={siteId,pageId},channel=z.enum(['chrome','msedge']).default('chrome');
 const target={...base,rootId:id},token=z.string().length(64).optional(),dryRun=z.boolean().default(true);
 const field=z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/);
 const request=async(a,op,params={})=>{
 if(await activeSite()!==a.siteId)throw Error('站点不符');
 return dsEval('return await ('+native.toString()+')(ds,'+JSON.stringify({op,pageId:a.pageId,rootId:a.rootId,...params})+')');
 };
 tool('wix_build_blueprint','从 HTML、提取 JSON 或 review 报告生成分组、字段、CMS 导入批次及模板复制任务，不写站点。',{
 siteId,inventories:z.string().optional(),snapshot:z.string().optional(),file:z.string(),collectionId:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),pageIds:z.record(id).default({}),categories:z.record(z.enum(['product','news','team','case','editorial'])).default({}),templates:z.record(z.object({sourceId:id,parentId:id})).default({}),render:z.boolean().default(false),channel,routes:z.array(id).min(1).max(30).optional()
 },async a=>{
 let pages;
 if(/\.html?$/i.test(a.file)){
 pages=await extract({file:a.file,channel:a.channel,render:a.render,discover:!a.routes&&a.render,routes:a.routes||['']});
 if(!a.routes&&pages.length>1&&pages.slice(1).some(p=>digest(p.blocks)===digest(pages[0].blocks)))pages.shift();
 }else{const raw=localJSON(a.file);pages=Array.isArray(raw)?raw:raw.pages}
 if(new Set(Object.values(a.pageIds)).size!==Object.values(a.pageIds).length)throw Error('多个路由指向同页，停止自动复制');
 if(!Array.isArray(pages)||!pages.length||pages.length>30)throw Error('需要 1–30 个页面');
 const plan=compile(pages,a);
 plan.collection.siteId=a.siteId;
 const source=a.snapshot?localJSON(a.snapshot):[];
 if(source.siteId&&source.siteId!==a.siteId)throw Error('CMS 快照站点错误');
 mapExisting(plan,a.inventories?localJSON(a.inventories):[],Array.isArray(source)?source:source.rows);
 plan.existing=[];
 plan.batches=[];
 const proposed=plan.items.filter(x=>!plan.routes.some(r=>r.tasks.some(t=>t.id===x.id&&(t.existing.records.length||t.existing.components.length))));
 for(let i=0;i<proposed.length;i+=100)plan.batches.push({siteId:a.siteId,collectionId:a.collectionId,dryRun:true,items:proposed.slice(i,i+100)});
 plan.workflow={siteId:a.siteId,pages:[]};
 plan.unmapped=[];
 for(const r of plan.routes){
 const copies=[];
 for(const t of r.tasks){
 if(t.existing.components.length||t.existing.records.length){plan.existing.push(t.id);continue}
 const template=a.templates[r.route+':'+t.kind]||a.templates[r.route];
 if(!template?.sourceId||!r.pageId){plan.unmapped.push(t.id);continue}
 t.copyIndex=copies.length;copies.push({...template,count:1});
 }
 if(copies.length>50)throw Error('模板复制超过单页上限，请拆分');
 if(copies.length)plan.workflow.pages.push({pageId:r.pageId,copies});
 }
 return {file:artifact('blueprint',plan),items:plan.items.length,fields:plan.collection.fields.map(f=>f.key),pages:plan.routes.map(r=>[r.route,r.tasks.length]),existingCandidates:plan.existing.length,unmapped:plan.unmapped.length,reviewRequired:true};
 });
 tool('wix_component_map','识别当前原生子树并导出不含站点 ID 与文案的跨项目结构模板。',{...base,rootId:id.optional(),fields:z.record(field).default({})},async a=>{
 const {nodes,variants}=await request(a,'inventory');
 const portable={version:1,...profile(nodes),fields:a.fields};
 return {siteId:a.siteId,pageId:a.pageId,nodes,variants,roles:portable.roles,template:artifact('template',portable)};
 });
 const record=z.record(z.unknown());
 const grid=z.object({variant:id,columns:z.number().int().min(1).max(12),gap:z.number().int().min(0).max(200).default(16),ids:z.array(id).min(1).max(120)});
 async function apply(a,plan){
 const key=digest([a.siteId,a.pageId,plan]);
 const targets=plan.map(p=>({id:p.id,variant:p.variant}));
 if(a.dryRun||!plan.length)return {dryRun:a.dryRun,targets,token:key,changed:plan.length};
 if(key!==a.token)throw Error('重新预检，组件或数据有变化');
 const backupId=save(a.siteId,a.pageId,'native',plan);
 try{return {...await request(a,'apply',{plan}),backupId}}catch(e){throw Error(e.message+' backupId '+backupId)}
 }
 async function prepare(a){
 const {nodes}=await request(a,'inventory'),template=a.template?localJSON(a.template):null;
 if(template&&profile(nodes).fingerprint!==template.fingerprint)throw Error('目标原生模板结构不一致');
 const fields=z.record(field).parse({...template?.fields,...a.fields});
 const {changes,missing}=fill(nodes,a.record,fields);
 if(!changes.length)throw Error('没有可填充的有效槽位');
 if(missing.length&&!a.allowPartial)throw Error('缺少字段或媒体映射 '+missing.join(','));
 const plan=await request(a,'prepare',{changes});
 checkTextWrites(plan.map(x=>({id:x.id,text:x.after?.text})));
 return {plan,missing};
 }
 const options={template:z.string().optional(),fields:z.record(field).default({}),allowPartial:z.boolean().default(false),dryRun,token};
 tool('wix_native_fill','按字段填充原生文字、图片、按钮。可导入结构模板，默认仅预检。',{...target,...options,record},async a=>{
 const {plan,missing}=await prepare(a);return {...await apply(a,plan),missing};
 });
 tool('wix_fill_copies','从已验证的工作流读取复制结果，按蓝图索引批量填充，可接 CMS 记录快照。',{
 ...base,...options,jobId:z.string().uuid(),blueprint:z.string(),snapshot:z.string().optional()
 },async a=>{
 const job=localJSON(path.resolve(state,'workflows',a.jobId+'.json')),bp=localJSON(a.blueprint);
 const page=job.pages.find(p=>p.pageId===a.pageId),route=bp.routes.find(r=>r.pageId===a.pageId);
 if(job.siteId!==a.siteId||bp.collection.siteId!==a.siteId||!page?.created?.length||page.status!=='verified'||!route)throw Error('任务未确认或目标不符');
 const raw=a.snapshot?localJSON(a.snapshot):bp.items;
 if(raw.collectionId&&raw.collectionId!==bp.collection.collectionId)throw Error('CMS 集合不符');
 if(raw.siteId&&raw.siteId!==a.siteId)throw Error('快照站点不符');
 const rows=Array.isArray(raw)?raw:raw.rows;
 const records=new Map(rows.map(r=>[r.id,r.data]));
 if(records.size!==rows.length)throw Error('记录重复');
 const tasks=route.tasks.filter(t=>Number.isInteger(t.copyIndex));
 if(tasks.length!==page.created.length)throw Error('模板数量不符');
 const plan=[],missing=[];
 for(const [i,t] of tasks.entries()){
 const created=page.created[i],expected=bp.workflow.pages.find(p=>p.pageId===a.pageId).copies[i];
 if(i!==t.copyIndex||expected.sourceId!==created.sourceId||expected.parentId!==created.parentId||!records.has(t.id))throw Error('复制映射不符 '+t.id);
 const res=await prepare({...a,rootId:created.id,record:records.get(t.id)});
 plan.push(...res.plan);if(res.missing.length)missing.push({id:t.id,keys:res.missing});
 }
 return {...await apply(a,plan),missing};
 });
 tool('wix_card_grid','按断点将原生网格全部直接子项自动换行，设置列数、行数和间距。仅显式网格。注意：会重写每个子项的 gridArea、justifySelf=stretch 与 width=100%，并重建容器行列（原有百分比宽度/绝对定位会被覆盖）；只适合规整网格，重叠布局（子项 gridArea 跨行/多列）会被压平，预检会报错拒绝。',{
 ...target,layouts:z.array(grid).min(1).max(8),dryRun,token
 },async a=>{
 if(new Set(a.layouts.map(l=>l.variant)).size!==a.layouts.length)throw Error('断点重复');
 // 预检：确认容器是规整网格，避免把重叠布局压平（实测事故：The Problem 区块 372→772）
 const pre=await request(a,'prepare',{grids:a.layouts.map(g=>{const rows=Math.ceil(g.ids.length/g.columns);return {...g,rows,cells:layout(g.ids,g.columns,rows)}})});
 return apply(a,pre);
 });
 tool('wix_native_restore','按 native 备份恢复内容或多列布局，检测后续改动。',{...base,backupId:z.string().uuid(),token,dryRun},a=>{
 const b=localJSON(path.resolve(state,'studio-backups',a.backupId+'.json'));
 if(b.siteId!==a.siteId||b.pageId!==a.pageId||b.kind!=='native')throw Error('备份不匹配');
 return apply(a,b.value.map(p=>({...p,before:p.after,after:p.before})).reverse());
 });
 tool('wix_link_assets','按明确记录 ID 批量上传并关联 Wix 媒体，返回可导入记录文件，不直接覆盖 CMS。',{
 siteId,snapshot:z.string(),links:z.array(z.object({id,field,file:z.string()})).min(1).max(30),token,dryRun
 },async a=>{
 if(site()&&site()!==a.siteId)throw Error('站点不符');
 const raw=localJSON(a.snapshot),rows=Array.isArray(raw)?raw:raw.rows||raw.items;
 if((raw.siteId||raw.collection?.siteId)&&a.siteId!==(raw.siteId||raw.collection.siteId))throw Error('站点不符');
 const index=new Map(rows.map(r=>[r.id,r]));
 if(index.size!==rows.length||new Set(a.links.map(l=>l.id+':'+l.field)).size!==a.links.length)throw Error('重复映射');
 for(const l of a.links)if(!index.has(l.id)||Object.hasOwn(Object.prototype,l.field))throw Error('记录或字段无效');
 const files=a.links.map(l=>l.file),options={siteId:a.siteId,files};
 const pre=await media(options,state,official),key=digest([a.siteId,rows,a.links,pre.hashes]);
 if(a.dryRun)return {token:key,files:pre.results};
 if(key!==a.token)throw Error('文件或映射变化');
 const done=await media({...options,dryRun:false,expectedHashes:pre.hashes},state,official);
 const byHash=new Map((await media({siteId:a.siteId},state,official)).map(r=>[r.hash,r]));
 const unresolved=[];
 for(const [i,l] of a.links.entries()){
 const r=byHash.get(pre.hashes[i]);
 if(!r?.url||r.status!=='uploaded'){unresolved.push(l.id);continue}
 index.get(l.id).data[l.field]=r.url;
 }
 return {file:artifact('linked',{siteId:a.siteId,rows}),unresolved,processed:done.processed,cmsWritten:false};
 });
 tool('wix_visual_compare','按实际截图尺寸离线渲染 HTML，输出差异图和分带像素差。',{file:z.string(),render:z.boolean().default(false),channel,threshold:z.number().int().min(0).max(255).default(35),shots:z.array(z.object({actual:z.string(),route:z.string().max(100),offset:z.number().int().min(0).optional()})).min(1).max(30)},a=>visual(a,state));
 const checkpoint=async a=>{
  const prev=a.checkpointId?localJSON(path.resolve(state,'studio-backups',a.checkpointId+'.json')):null;
  if(prev&&(prev.siteId!==a.siteId||prev.pageId!==a.pageId||prev.kind!=='checkpoint'))throw Error('检查点目标不符');
  const ids=prev?.value.rows.map(r=>r.id)??a.ids;
  if(!ids?.length||new Set(ids).size!==ids.length)throw Error('需要不重复的组件 ID');
  const {values,documentAt}=await request(a,'checkpoint',{ids});
  const rows=values.map(({id,layouts,...content})=>({id,layout:digest(layouts),content:digest(content)}));
  if(!prev)return {checkpointId:save(a.siteId,a.pageId,'checkpoint',{rows,documentAt}),count:rows.length};
  const changes=rows.flatMap((r,i)=>['layout','content'].filter(k=>r[k]!==prev.value.rows[i][k]).map(field=>({id:r.id,field})));
  return {sameDocument:documentAt===prev.value.documentAt,matched:!changes.length,changes,count:rows.length};
 };
 tool('wix_draft_check','记录指定组件布局与内容指纹。重开后传 checkpointId 复核，区分同一文档与重新加载。',{...base,ids:z.array(id).min(1).max(200).optional(),checkpointId:z.string().uuid().optional()},checkpoint);
 registerPersistence({...deps,checkpoint});
 registerSection({tool,z,request,apply});
 registerConnect({...deps,request});
}
