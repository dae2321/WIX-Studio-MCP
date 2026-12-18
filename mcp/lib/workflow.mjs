import {checkTextWrites} from './native-first.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {validateRichText,waitForPage} from './guard.mjs';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const same=(a,b)=>digest(a)===digest(b);
export function gridPlan(grid,orders){
 if(!orders.length)return [];
 const variants=grid[0]?.levels.map(l=>l.variant)||[];
 if(!variants.length||grid.some(g=>!same(g.levels.map(l=>l.variant),variants)))throw Error('断点列表不一致');
 const byVariant=new Map(orders.map(o=>[o.variant,o.ids]));
 if(byVariant.size!==orders.length||orders.some(o=>!o.variant||!variants.includes(o.variant)))throw Error('断点重复或不存在');
 const plan=[],original=new Map(),effective=new Map();
 for(const [i,variant] of variants.entries()){
  for(const g of grid){
   const area=g.levels[i].area;
   if(area){original.set(g.id,area);effective.set(g.id,area)}
  }
  const ids=byVariant.get(variant);
  if(ids){
   if(!ids.length||original.size!==ids.length||new Set(ids).size!==ids.length||ids.some(id=>!original.has(id)))throw Error('完整有效网格列表 '+[...original.keys()].join(','));
   const slots=[...original.values()].map(a=>a.rowStart).sort((a,b)=>a-b);
   if(new Set(slots).size!==slots.length)throw Error('原有行重叠，无法推断空行用途');
   for(const g of grid){
    const id=g.id,area=effective.get(id);
    if(!area)continue;
    if(!Number.isInteger(area.rowStart)||area.rowStart<1||area.columnStart!==1||area.columnEnd!==2||area.rowEnd!==area.rowStart+1)throw Error('仅支持单列独占行 '+id);
    const rowStart=slots[ids.indexOf(id)];
    if(rowStart===area.rowStart)continue;
    if(!g.levels[i].area)throw Error('不能改写继承行 '+variant+' '+id);
    const after={...area,rowStart,rowEnd:rowStart+1};
    plan.push({id,variant,before:area,after});effective.set(id,after);
   }
  }
  if(plan.length&&new Set([...effective.values()].map(a=>a.rowStart)).size!==effective.size)throw Error('改动导致下级断点行重叠 '+variant);
 }
 return plan;
}
function saveFile(file,value){
 const tmp=file+'.'+randomUUID()+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(value),{flag:'wx',mode:0o600});
 fs.renameSync(tmp,file);
}
export function workflow({state,activeSite,execute,navigate,save}){
 const dir=path.join(state,'workflows');
 const filename=id=>path.join(dir,id+'.json');
 const check=async siteId=>{if(await activeSite()!==siteId)throw Error('当前站点不符')};
 const open=async(siteId,pageId)=>{await check(siteId);await navigate(pageId);await check(siteId)};
 const summary=j=>({jobId:j.id,siteId:j.siteId,token:j.token,pages:j.pages.map(p=>({
 pageId:p.pageId,status:p.status,inspection:p.inspection,changes:p.patch.length,targets:p.patch.map(x=>({id:x.id,variant:x.variant})),copies:p.copies.length,templates:p.copies.map(({parentId,sourceId})=>({parentId,sourceId})),created:p.created,backupId:p.backupId,pending:p.pending,warnings:p.warnings
 })),complete:j.pages.every(p=>p.status==='verified'),published:false});
 async function plan({siteId,pages},signal){
  if(new Set(pages.map(p=>p.pageId)).size!==pages.length)throw Error('页面重复');
  // Workflows have no blanket exception. Isolate exceptional text in a targeted operation.
  for(const p of pages)checkTextWrites(p.changes||[]);
  const j={id:randomUUID(),siteId,pages:[]};
  for(const a of pages){
   signal?.throwIfAborted();
   const {pageId,changes=[],copies=[],orders=[]}=a;
   await open(siteId,pageId);
   const {grid,overflow,collisions,missingImages,pendingImages,overlaps}=await execute('inspect',{pageId});
   const warnings=changes.flatMap(c=>validateRichText(c.text||'').map(issue=>({id:c.id,issue})));
   if(warnings.some(w=>w.issue.startsWith('活动')))throw Error('富文本含活动内容');
   const patch=gridPlan(grid,orders);
   if(changes.length)patch.push(...await execute('plan',{pageId,changes}));
   checkTextWrites(patch.map(x=>({id:x.id,text:x.after?.text})));
   const {restored}=patch.length?await execute('apply',{pageId,plan:patch,checkOnly:true}):{restored:[]};
   const remaining=patch.filter((_,i)=>!restored.includes(i));
   const prepared=[];
   for(const c of copies){
    const {type,existing}=await execute('clone',{pageId,sourceId:c.sourceId,parentId:c.parentId,confirm:false});
    for(let i=0;i<(c.count??1);i++)prepared.push({sourceId:c.sourceId,parentId:c.parentId,type,existing});
   }
   if(prepared.length>50)throw Error('单页最多复制 50 项');
   const inspection={overflow,collisions,missingImages,pendingImages,overlaps,grid:grid.map(g=>({id:g.id,levels:g.levels.map(l=>[l.variant,l.area?.rowStart??null])}))};
   j.pages.push({pageId,inspection,warnings,patch:remaining,copies:prepared,created:[],status:remaining.length||prepared.length?'planned':'verified'});
  }
  j.token=digest([j.id,siteId,j.pages.map(p=>[p.pageId,p.patch,p.copies])]);
  fs.mkdirSync(dir,{recursive:true});saveFile(filename(j.id),j);
  return summary(j);
 }
 async function run({jobId,siteId,token,action='status',maxPages=5},signal){
  const file=filename(jobId);
  const load=()=>{
   const j=JSON.parse(fs.readFileSync(file,'utf8'));
   if(j.siteId!==siteId||j.id!==jobId)throw Error('任务目标不符');
   return j;
  };
  if(action==='status')return summary(load());
  const lock=file+'.lock';
  let fd;try{fd=fs.openSync(lock,'wx')}catch(e){if(e.code==='EEXIST')throw Error('任务锁已存在，请核实原进程及现场 '+lock);throw e}
  try{
   fs.writeFileSync(fd,JSON.stringify({pid:process.pid,at:new Date()}));
   const j=load();
   if(token!==j.token||token!==digest([j.id,siteId,j.pages.map(p=>[p.pageId,p.patch,p.copies])]))throw Error('计划已变更或 token 无效');
   for(const p of j.pages)if(p.status!=='verified')checkTextWrites(p.patch.map(x=>({id:x.id,text:x.after?.text})));
   let n=0;
   for(const p of j.pages){
    if(p.status==='verified')continue;
    if(n++>=maxPages)break;
    const pageId=p.pageId;
    try{
     signal?.throwIfAborted();
     await open(siteId,pageId);
     if(p.pending)throw Error('上次复制结果未确认，请核对组件树，禁止重放');
     if(p.patch.length){
      const {restored}=await execute('apply',{pageId,plan:p.patch,checkOnly:true});
      const todo=p.patch.filter((_,i)=>!restored.includes(i));
      if(todo.length){
       if(p.backupId)throw Error('已执行的补丁与目标不一致，需重新预检');
       await check(siteId);signal?.throwIfAborted();
       p.backupId=save(siteId,pageId,'patch',todo);
       p.status='writing';saveFile(file,j);
       const result=await execute('apply',{pageId,plan:todo});
       if(!result.verified)throw Error('补丁回读失败');
      }
     }
     while(p.created.length<p.copies.length){
      const i=p.created.length,c=p.copies[i];
      const request={pageId,parentId:c.parentId,sourceId:c.sourceId};
      await check(siteId);signal?.throwIfAborted();
      const now=await execute('clone',{...request,confirm:false});
      const expected=[...c.existing,...p.created.filter(x=>x.parentId===c.parentId).map(x=>x.id)];
      if(c.type!==now.type||!same([...now.existing].sort(),expected.sort()))throw Error('父容器或模板已变更');
      p.pending={index:i,...request,before:now.existing};p.status='writing';saveFile(file,j);
      await check(siteId);signal?.throwIfAborted();
      const result=await execute('clone',{...request,confirm:true,expectedChildren:now.existing});
      if(!result.created||expected.includes(result.created))throw Error('新增组件无法核实');
      const after=await execute('clone',{...request,confirm:false});
      if(!same([...after.existing].sort(),[...expected,result.created].sort()))throw Error('复制后组件树不符');
      p.created.push({id:result.created,parentId:c.parentId,sourceId:c.sourceId});
      delete p.pending;saveFile(file,j);
     }
     p.status='verified';saveFile(file,j);
    }catch(e){
     p.status='blocked';saveFile(file,j);
     return {...summary(j),blocked:{pageId,message:e.message}};
    }
   }
   return summary(j);
  }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
 }
 return {plan,run};
}
export function registerWorkflow({tool,z,dsEval,...deps}){
 const {plan,run}=workflow({...deps,navigate:pageId=>dsEval('await ('+waitForPage.toString()+')(ds,'+JSON.stringify(pageId)+');return true')});
 const id=z.string().min(1).max(150),siteId=z.string().uuid();
 const changes=z.array(z.object({id,text:z.string().optional(),links:z.array(z.union([z.object({pageId:id}).strict(),z.object({url:z.string().url()}).strict()])).optional()}).strict()).max(100);
 tool('wix_workflow_plan','逐页切换检查组件和网格，预检原生复制、文本、显式断点行序。只写本地任务。',{
 siteId,pages:z.array(z.object({pageId:id,changes:changes.optional(),orders:z.array(z.object({variant:id,ids:z.array(id).min(1)}).strict()).max(10).optional(),copies:z.array(z.object({sourceId:id,parentId:id,count:z.number().int().min(1).max(50).default(1)}).strict()).max(50).optional()}).strict()).min(1).max(30)
 },plan);
 tool('wix_workflow_run','默认 status 查看任务，apply 按预检 token 分页执行或续做，遇冲突停止，不发布。',{
 siteId,jobId:z.string().uuid(),action:z.enum(['status','apply']).default('status'),token:z.string().length(64).optional(),maxPages:z.number().int().min(1).max(30).default(5)
 },run);
}
