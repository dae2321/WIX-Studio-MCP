import {checkTextWrites,textStructure,nativeAdvice,limitationHelp,compareTextState} from './native-first.mjs';
import {createHash} from 'node:crypto';
import {registerProduction} from './production.mjs';
import {registerNativePanel} from './native-panel.mjs';
import {registerPreviewReview} from './preview-review.mjs';
import {registerWorkflow,gridPlan} from './workflow.mjs';
import {registerLibrary} from './library.mjs';
import {bindings} from './bindings.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {editor} from './editor-ops.mjs';
import {identity,validateRichText} from './guard.mjs';
import {registerCMS} from './cms.mjs';

export function registerStudio({server,z,ok,fail,official,state,site,dsEval,uiPage,ensureFrame,FS_HELPERS,connect,setSession,activeSite,hostMode=false}){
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
  registerNativePanel({tool,z,dsEval,activeSite,execute,save,uiPage});
  registerPreviewReview({tool,z,dsEval,activeSite,uiPage,state});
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
  tool('wix_bootstrap','连接指定 Studio。优先传完整 editorUrl，自动读取 metaSiteId。没有地址先调 wix_start_here。startEdge:true 允许启动专用 Edge。WorkBuddy 宿主内置浏览器模式只记录目标站点，不连 CDP。',{editorUrl:z.string().url().optional(),startEdge:z.boolean().optional(),siteId:z.string().uuid().optional()},async a=>{
    if(a.editorUrl){
      const target=identity(a.editorUrl);
      if(!target)throw Error('需要 https://站点子域名.editor.wix.com/studio/编辑器ID?metaSiteId=站点ID，调用 wix_start_here 获取地址');
      if(!z.string().uuid().safeParse(target.siteId).success)throw Error('地址缺少有效的 metaSiteId，请使用 wix_start_here 返回的 bootstrapArgs');
      if(a.siteId && target.siteId!==a.siteId)throw Error('siteId 必须与 URL 查询参数 metaSiteId 一致，不能填 /studio/ 后的编辑器 ID。请核对目标后重试');
      a={...a,siteId:target.siteId};
      setSession(a.editorUrl)
    }
    if(!a.siteId)throw Error('请传完整 editorUrl 或调用 wix_start_here 获取 bootstrapArgs');
    if(hostMode){
      if(a.startEdge)throw Error('当前进程仅使用 WorkBuddy 内置浏览器，不启动 Edge。');
      return {nativeFirst:nativeAdvice,siteId:a.siteId,channel:'workbuddy-iab',ready:false,
        note:'宿主内置浏览器没有 documentServices：已记录目标站点，页面操作走 mcp__browser__*，核对用 wix_workbuddy_iab + wix_iab_snapshot。',
        next:['mcp__browser__tab_url','mcp__browser__dom_cua_get_visible_dom','wix_iab_snapshot']};
    }
    if(site()!==a.siteId)throw Error('仅凭 siteId 无法定位未绑定站点，请调用 wix_start_here 获取 bootstrapArgs 或提供完整 editorUrl');
    await connect(a.startEdge);
    if(await activeSite()!==a.siteId)throw Error('编辑器目标错误');
    return {nativeFirst:nativeAdvice,siteId:a.siteId,...await dsEval('return {pageId:ds.pages.getCurrentPageId(),ready:!!ds.components,code:!!ds.wixCode?.fileSystem}')};
  });
  tool('wix_environment_probe','检查当前站点、页面、代码和组件接口，不写入。WorkBuddy 宿主内置浏览器模式返回宿主通道能力，不连 CDP。',{},async()=>{
    if(hostMode)return {siteId:site()||null,mode:'iab',channel:'workbuddy-iab',cdp:false,documentServices:false,
      capabilities:{visibleDom:true,actionBatch:true,nativeBatch:true,validateRichText:true,responsiveReview:true,officialHttp:true,jsEval:false},
      note:'宿主内置浏览器没有 JS 求值与 documentServices：页面读取用 mcp__browser__* + wix_iab_snapshot，写前预检用 wix_native_batch / wix_validate_rich_text。'};
    return {siteId:await activeSite(),...await dsEval('return {pageId:ds.pages.getCurrentPageId(),code:ds.wixCode?.isProvisioned?.()??false,components:typeof ds.components?.duplicate==="function",layout:typeof ds.responsiveLayout?.update==="function",breakpoints:typeof ds.breakpoints?.get==="function",canvas:innerWidth}')};
  });
  // Store no copy in the result or on disk. The caller controls the native edit.
  const baselines=new Map();
  async function textState(a){
    const siteId=await activeSite(),state=await execute('textState',{pageId:a.pageId});
    if(siteId!==await activeSite())throw Error('站点已变化');
    const risks=[];
    for(const item of state.items){
      const {html}=item,info=textStructure(html);
      delete item.html;
      item.htmlHash=createHash('sha256').update(html).digest('hex');
      if(!info.nativeReady)risks.push({id:item.id,visible:item.visible,blocks:info.blocks,issues:info.issues});
    }
    return {...state,siteId,pageId:a.pageId,risks};
  }
  tool('wix_text_edit_check','只读。先传 pageId 采集文字和图文位置，实际进入并退出原生文字编辑后在同进程传 pageId 和 baselineId 比对。不代替实际编辑操作。',{...page,baselineId:z.string().uuid().optional()},async a=>{
    const now=await textState(a);
    const report={width:now.width,measured:now.items.length,risks:now.risks};
    if(a.baselineId){
      const before=baselines.get(a.baselineId);
      if(!before)throw Error('基线已过期或进程已重启，重新采集');
      return {...report,...compareTextState(before,now)};
    }
    if(baselines.size>=16)baselines.delete(baselines.keys().next().value);
    const baselineId=randomUUID();baselines.set(baselineId,now);
    return {...report,baselineId,next:'原生编辑文字，不改内容，退出并等动画结束，使用相同 pageId 和 baselineId 回读。'};
  });
  tool('wix_validate_rich_text','离线检查原生编辑稳定性、混排、易过滤样式、空链接及固定宽度。',{html:z.string()},a=>({...textStructure(a.html),issues:validateRichText(a.html),advice:nativeAdvice}));
  tool('wix_page_audit','检查当前画布溢出、文字重叠、图片、链接、断点重复网格及缺失文案。',{...page,expected:z.array(z.string()).optional()},async a=>({...await execute('inspect',a),textEditRisks:(await textState(a)).risks}));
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
  tool('wix_batch_rich_text','批量设置富文本与按序对应的 PageLink 或 HTTPS 链接。预检后备份，回读失败尝试恢复。',{...page,dryRun,nativeLimitation:z.string().max(1000).optional().describe(limitationHelp),changes:z.array(z.object({id,text:z.string().optional(),links:z.array(z.union([z.object({pageId:id}).strict(),z.object({url:z.string().url()}).strict()])).optional()})).min(1).max(100)},async a=>{
    const warnings=a.changes.flatMap(c=>validateRichText(c.text||'').map(issue=>({id:c.id,issue})));
    if(warnings.some(x=>x.issue.startsWith('活动')))throw Error('富文本包含不支持的脚本');
    const plan=await execute('plan',a);
    const inputs=plan.map(x=>({id:x.id,text:x.after.text}));
    if(!a.dryRun)checkTextWrites(inputs,a.nativeLimitation);
    const risks=inputs.filter(x=>!textStructure(x.text).nativeReady).map(x=>x.id);
    return {...await change(a,plan),warnings,risks,advice:risks.length?nativeAdvice:undefined};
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
