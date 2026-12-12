import {digest,profile} from './blueprint.mjs';
export async function connectPanel(page,a,guard){
 const hook=h=>page.locator('[data-hook="'+h+'"]:visible');
 const panel=hook(a.panelHook);
 const read=async control=>control.evaluate(e=>(e.value||e.innerText||e.getAttribute('aria-label')||'').trim());
 async function check(){
 await guard();
 if(await panel.count()!==1||await read(panel.locator('[data-hook="'+a.identityHook+'"]:visible'))!==a.componentLabel)throw Error('当前 CMS 面板与目标不一致');
 }
 await check();
 const steps=[{control:a.datasetHook,value:a.dataset},...a.fields];
 const before=[];
 for(const s of steps){
 const el=panel.locator('[data-hook="'+s.control+'"]:visible');
 before.push(await el.count()===1?await read(el):null);
 }
 const key=digest([{...a,dryRun:true,token:null},before]);
 if(a.dryRun)return {token:key,before,steps,verified:false};
 if(key!==a.token)throw Error('CMS 面板变化，请重新预检');
 const applied=[];
 try{
 for(const [i,s] of steps.entries()){
 await check();
 const el=panel.locator('[data-hook="'+s.control+'"]:visible');
 await el.waitFor({timeout:3500});
 const actual=await read(el);
 if(actual!==s.value){
 if(before[i]!==null&&i===0&&actual!==before[i])throw Error('Dataset 选择已变更');
 await el.click({timeout:3000});
 const option=page.getByRole('option',{name:s.value,exact:true});
 await option.waitFor({state:'visible',timeout:3500});
 await check();await option.click({timeout:3000});
 for(let n=0;n<15&&await read(el)!==s.value;n++)await page.waitForTimeout(150);
 if(await read(el)!==s.value)throw Error('选项未回读 '+s.control);
 applied.push(s.control);
 }
 }
 await check();
 for(const s of steps)if(await read(panel.locator('[data-hook="'+s.control+'"]:visible'))!==s.value)throw Error('最终回读不符');
 return {verifiedPanel:true,applied,before,previewRequired:true};
 }catch(e){return {verifiedPanel:false,applied,before,blocked:e.message,inspectBeforeRetry:true}}
}
export function registerConnect({tool,z,uiPage,request,execute,activeSite,save}){
 const id=z.string().min(1).max(150),hook=z.string().regex(/^[\w:.-]{1,120}$/),base={siteId:z.string().uuid(),pageId:id,dryRun:z.boolean().default(true),token:z.string().length(64).optional()};
 tool('wix_dataset_connect','在已打开的 Connect to CMS 面板选择已有 Dataset 和字段。需真实 data-hook 和目标标签。按面板回读，未验证发布。',{
 ...base,rootId:id,panelHook:hook,identityHook:hook,componentLabel:id,datasetHook:hook,dataset:id,fields:z.array(z.object({control:hook,value:id})).max(15)
 },async a=>{
 const names=[a.datasetHook,...a.fields.map(f=>f.control)];
 if(new Set(names).size!==names.length)throw Error('控件重复');
 const page=await uiPage();
 return connectPanel(page,a,async()=>{
 const inv=await request(a,'inventory');
 if(inv.nodes[0]?.id!==a.rootId||await uiPage()!==page)throw Error('组件或编辑器改变');
 });
 });
 tool('wix_repeater_create','复制当前页已有完整原生 Repeater，并核对内部子组件结构，返回 CMS 控件映射。',{
 ...base,sourceId:id,parentId:id,fields:z.record(id).default({})
 },async a=>{
 const inventory=async rootId=>(await request({...a,rootId},'inventory')).nodes;
 const src=await inventory(a.sourceId);
 if(!/Repeater/i.test(src[0].type)||src.length<2)throw Error('需要含子组件的原生 Repeater 模板');
 const shape=profile(src);
 if(Object.keys(a.fields).some(k=>!src.some(n=>n.key===k&&n.role)))throw Error('模板字段路径不匹配');
 const plan=await execute('clone',{...a,confirm:false});
 const key=digest([a.siteId,a.pageId,a.sourceId,a.parentId,shape,plan,a.fields]);
 if(a.dryRun)return {token:key,shape,existing:plan.existing};
 if(a.token!==key||await activeSite()!==a.siteId)throw Error('重新预检');
 const snapshotId=save(a.siteId,a.pageId,'repeater',{src,plan});
 let created;
 try{
 const result=await execute('clone',{...a,confirm:true,expectedChildren:plan.existing});
 created=result.created;
 const nodes=await inventory(created);
 const verified=profile(nodes).fingerprint===shape.fingerprint;
 return {created,snapshotId,verified,bindings:verified?nodes.filter(n=>n.role).map(n=>({id:n.id,key:n.key,field:a.fields[n.key]||null})):[],connected:false,layoutRequired:true};
 }catch(e){throw Error('请核实复制结果，勿重放 '+snapshotId+' '+(created||'')+' '+e.message)}
 });
}
