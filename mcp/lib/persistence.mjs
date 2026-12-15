import {waitForPage} from './guard.mjs';
export function settled(x){
 return !!x&&x.changesApplied===true&&x.actionsCount===0&&x.saved===true&&x.transaction!=null&&!x.running;
}
export async function waitStable(read,pause,attempts=30){
 let last,count=0;
 for(let n=0;n<attempts;n++){
  const state=await read();
  if(!settled(state))count=0;
  else count=last===state.transaction?count+1:1;
  if(count>=4)return state;
  last=state.transaction;
  await pause(700);
 }
 throw Error('未确认草稿稳定，未重新加载。先检查 Wix 保存提示');
}
export function registerPersistence({z,tool,activeSite,uiPage,dsEval,checkpoint}){
 tool('wix_save_verify','默认只检查状态。确认后保存草稿并重载，或只重载已保存草稿，验证指定检查点。不会发布。',{
 siteId:z.string().uuid(),pageId:z.string().min(1),checkpointId:z.string().uuid(),
 mode:z.enum(['status','saveReload','reloadOnly']).default('status'),confirm:z.boolean().default(false)
 },async a=>{
 const check=async()=>{if(await activeSite()!==a.siteId)throw Error('目标站点已改变')};
 await check();
 const page=await uiPage();
 const guard=async()=>{await check();if(page!==await uiPage())throw Error('编辑器已切换')};
 const current='if(ds.pages.getCurrentPageId()!=='+JSON.stringify(a.pageId)+')throw Error("页面已切换");';
 const read=async()=>{await guard();return dsEval(current+`
 const info=ds.getAutoSaveInfo?.()||{};
 return {transaction:info.lastTransactionId,actionsCount:info.actionsCount,changesApplied:info.changesApplied,saved:!!ds.getLastSaveInfo?.(),running:ds.transactions?.isRunningAny?.()??false,documentAt:performance.timeOrigin};
 `)};
 const before=await checkpoint(a),state=await read();
 if(a.mode==='status')return {before,state,verified:before.matched&&!before.sameDocument&&settled(state)};
 if(!a.confirm||!before.matched)throw Error('需 confirm 且当前值必须匹配检查点');
 if(a.mode==='saveReload'){
 await guard();
 await dsEval(current+'await ds.waitForChangesAppliedAsync();await ds.save();return true;');
 }
 const ready=await waitStable(read,n=>page.waitForTimeout(n));
 if(!(await checkpoint(a)).matched)throw Error('保存期间内容变化，停止重载');
 const final=await read();
 if(!settled(final)||ready.transaction!==final.transaction||state.documentAt!==final.documentAt)throw Error('保存状态已变化，停止重载');
 await page.reload({waitUntil:'commit',timeout:30000});
 await guard();
 await dsEval('await ('+waitForPage.toString()+')(ds,'+JSON.stringify(a.pageId)+');return true;');
 const after=await checkpoint(a),now=await read();
 return {checkpointId:a.checkpointId,saveRequested:a.mode==='saveReload',verified:after.matched&&!after.sameDocument&&now.documentAt!==state.documentAt,after,published:false};
 });
}
