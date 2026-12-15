import {registerProduction} from './production.mjs';
import {registerWorkflow,gridPlan} from './workflow.mjs';
import {registerLibrary} from './library.mjs';
import {bindings} from './bindings.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {editor} from './editor-ops.mjs';
import {identity,validateRichText} from './guard.mjs';
import {registerCMS} from './cms.mjs';

export function registerStudio({server,z,ok,fail,official,state,site,dsEval,uiPage,ensureFrame,FS_HELPERS,connect,setSession,activeSite}){
  const tool=(name,description,schema,fn)=>server.tool(name,description,schema,async (a,extra)=>{
    try{return ok(await (name.startsWith('wix_workflow_')?fn(a,extra?.signal):fn(a)))}catch(e){return fail(e)}
  });
  const id=z.string().min(1).max(150),page={pageId:id},dryRun=z.boolean().default(true);
  const selector=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/);
  tool('wix_repeater_binding_plan','生成现有 Repeater 的 Wix CMS 读取和子组件映射 Velo 代码，不改站点。',{
    collectionId:id,repeaterId:selector,sort:id.default('_createdDate'),limit:z.number().int().min(1).max(1000).default(100),
    fields:z.array(z.object({selector,field:id,property:z.enum(['text','src','link','label','alt'])})).min(1)
  },bindings);
  registerCMS({tool,z,official,state,site});

  const execute=(op,a)=>dsEval('return await ('+editor.toString()+')(ds,'+JSON.stringify({...a,op})+')');
  const dir=path.join(state,'studio-backups');
  function save(siteId,pageId,kind,value){
    fs.mkdirSync(dir,{recursive:true});
    const token=randomUUID();
    fs.writeFileSync(path.join(dir,token+'.json'),JSON.stringify({siteId,pageId,kind,value,at:new Date()},null,2),{flag:'wx',mode:0o600});
    return token;
  }
  registerProduction({tool,z,dsEval,state,activeSite,execute,save,uiPage,site,official});
  registerWorkflow({tool,z,dsEval,state,activeSite,execute,save});
  registerLibrary({tool,z,state,official,site,activeSite,execute,uiPage,ensureFrame,save,dsEval,FS_HELPERS});
  async function change(a,plan){
    if(!plan.length||a.dryRun)return {dryRun:a.dryRun,count:plan.length,ids:plan.map(x=>x.id),verified:!plan.length};
    const siteId=await activeSite();
    const backupId=save(siteId,a.pageId,'patch',plan);
    try{
      if(await activeSite()!==siteId)throw Error('站点已变更');
      return {...await execute('apply',{pageId:a.pageId,plan}),backupId};
    }catch(e){throw Error(e.message+'；备份 '+backupId)}
  }
  tool('wix_bootstrap','检查并连接指定 Studio，startEdge:true 时允许启动已有本机专用 Edge。',{editorUrl:z.string().url().optional(),startEdge:z.boolean().default(false),siteId:z.string().uuid()},async a=>{
    if(a.editorUrl){if(identity(a.editorUrl)?.siteId!==a.siteId)throw Error('目标地址与站点不符');setSession(a.editorUrl)}
    if(site()!==a.siteId)throw Error('请先配置对应编辑器地址');
    await connect(a.startEdge);
    if(await activeSite()!==a.siteId)throw Error('编辑器目标错误');
    return {siteId:a.siteId,...await dsEval('return {pageId:ds.pages.getCurrentPageId(),ready:!!ds.components,code:!!ds.wixCode?.fileSystem}')};
  });
  tool('wix_environment_probe','检查当前站点、页面、代码和组件接口，不写入。',{},async()=>({
    siteId:await activeSite(),...await dsEval('return {pageId:ds.pages.getCurrentPageId(),code:ds.wixCode?.isProvisioned?.()??false,components:typeof ds.components?.duplicate==="function",layout:typeof ds.responsiveLayout?.update==="function",breakpoints:typeof ds.breakpoints?.get==="function",canvas:innerWidth}')
  }));
  tool('wix_validate_rich_text','本地检查 Wix 易过滤样式、空链接及固定宽度。',{html:z.string()},a=>({issues:validateRichText(a.html)}));
  tool('wix_page_audit','检查当前画布溢出、文字重叠、图片、链接、断点重复网格及缺失文案。',{...page,expected:z.array(z.string()).optional()},a=>execute('inspect',a));
  tool('wix_page_snapshot','备份当前页面组件数据和各断点布局，供人工比对。',{...page,ids:z.array(id).optional()},async a=>{
    const siteId=await activeSite(),rows=await execute('snapshot',a);
    return {snapshotId:save(siteId,a.pageId,'page',rows),components:rows.length};
  });
  tool('wix_clone_native','用已有原生组件作模板复制到指定容器。默认预检，先核对父容器列表，复制后需排版。',{...page,sourceId:id,parentId:id,confirm:z.boolean().default(false),expectedChildren:z.array(id).optional()},async a=>{
    const siteId=await activeSite();
    if(!a.confirm)return execute('clone',a);
    if(!a.expectedChildren)throw Error('先预检并传回 existing 作为 expectedChildren');
    const snapshotId=save(siteId,a.pageId,'parent',await execute('snapshot',{pageId:a.pageId,ids:a.expectedChildren}));
    try{return {...await execute('clone',a),snapshotId}}catch(e){throw Error(e.message+'；父容器快照 '+snapshotId)}
  });
  tool('wix_batch_rich_text','批量设置富文本与按序对应的 PageLink 或 HTTPS 链接。预检后备份，回读失败尝试恢复。',{...page,dryRun,changes:z.array(z.object({id,text:z.string().optional(),links:z.array(z.union([z.object({pageId:id}).strict(),z.object({url:z.string().url()}).strict()])).optional()})).min(1).max(100)},async a=>{
    const warnings=a.changes.flatMap(c=>validateRichText(c.text||'').map(issue=>({id:c.id,issue})));
    if(warnings.some(x=>x.issue.startsWith('活动')))throw Error('富文本包含不支持的脚本');
    return {...await change(a,await execute('plan',a)),warnings};
  });
  tool('wix_restore_patch','按 backupId 恢复新版网格或富文本补丁。检查站点、页面、断点和写后值，拒绝覆盖后续修改。',{...page,backupId:z.string().uuid(),dryRun},async a=>{
    const src=JSON.parse(fs.readFileSync(path.join(dir,a.backupId+'.json'),'utf8'));
    if(src.kind!=='patch'||src.pageId!==a.pageId||src.siteId!==await activeSite())throw Error('备份类型或目标错误');
    const plan=src.value.map(x=>({...x,before:x.after,after:x.before}));
    const check=await execute('apply',{pageId:a.pageId,plan,checkOnly:true});
    return change(a,plan.filter((_,i)=>!check.restored.includes(i)));
  });
  tool('wix_order_grid_rows','按完整顺序排列单列独占行，含页眉页脚，跳过浮层。默认预检，写入前备份，可用 wix_restore_patch 恢复。',{...page,ids:z.array(id).min(2),dryRun},async a=>{
    const {grid}=await execute('inspect',{pageId:a.pageId});
    const plan=gridPlan(grid,(grid[0]?.levels||[]).map(l=>({variant:l.variant,ids:a.ids})));
    return {...await change(a,plan),summary:plan.map(x=>({id:x.id,breakpoint:x.variant,from:x.before.rowStart,to:x.after.rowStart}))};
  });
}
