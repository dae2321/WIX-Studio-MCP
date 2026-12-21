import {waitForPage} from './guard.mjs';
// Runs inside the active document. Some Wix sessions omit changesApplied even
// when a save completed. In that case require both a quiet flush and the UI.
export async function readSaveState(ds){
 const start=await ds.getAutoSaveInfo?.()||{};
 let flushed=false;
 if(start.changesApplied===undefined&&start.actionsCount===0&&typeof ds.waitForChangesAppliedAsync==='function'){
   await ds.waitForChangesAppliedAsync();
   flushed=true;
 }
 const info=await ds.getAutoSaveInfo?.()||{};
 const last=await ds.getLastSaveInfo?.();
 const stamp=last?.date!=null?new Date(last.date).getTime():NaN;
 const same=start.lastTransactionId===info.lastTransactionId;
 return {transaction:info.lastTransactionId,actionsCount:info.actionsCount,changesApplied:info.changesApplied,
   flushed:flushed&&same,saved:Number.isFinite(stamp),savedAt:Number.isFinite(stamp)?stamp:null,
   running:!same||(await ds.transactions?.isRunningAny?.()??true),documentAt:performance.timeOrigin};
}
export function settled(x){
 const applied=x?.changesApplied===true||(x?.changesApplied===undefined&&x?.flushed===true&&x?.uiSaved===true&&Number.isFinite(x?.savedAt))
 return !!x&&applied&&x.actionsCount===0&&x.saved===true&&x.transaction!=null&&!x.running&&x.uiSaved!==false;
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
 const read=async()=>{
   await guard();
   const s=await dsEval(current+'return await ('+readSaveState.toString()+')(ds);');
   const visible=await page.locator('[data-hook="autosave-indicator"]').evaluateAll(ns=>ns.filter(n=>{
     const style=getComputedStyle(n);
     return n.offsetWidth&&style.visibility==='visible'&&Number(style.opacity)>.02
   }).map(n=>n.id));
   if(visible.length)s.uiSaved=visible.length===1&&visible[0]==='success';
   return s
 };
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
 if(!settled(final)||ready.transaction!==final.transaction||ready.savedAt!==final.savedAt||state.documentAt!==final.documentAt)throw Error('保存状态已变化，停止重载');
 if(await page.locator('iframe[title^="Rich Text Editor"]:visible').evaluateAll(nodes=>nodes.some(n=>{
   const r=n.getBoundingClientRect()
   return n===document.activeElement||r.top<innerHeight&&r.bottom>0&&r.left<innerWidth&&r.right>0
 })))throw Error('文字编辑仍在进行，停止重载');
 await page.reload({waitUntil:'commit',timeout:30000});
 await guard();
 await dsEval('await ('+waitForPage.toString()+')(ds,'+JSON.stringify(a.pageId)+');return true;');
 const after=await checkpoint(a),now=await read();
 return {checkpointId:a.checkpointId,saveRequested:a.mode==='saveReload',verified:after.matched&&!after.sameDocument&&now.documentAt!==state.documentAt,after,published:false};
 });
}
