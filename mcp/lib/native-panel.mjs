import {digest} from './blueprint.mjs'
import {planNative} from './native-batch.mjs'
import {textStructure,compareTextState,tidyWixAttributes} from './native-first.mjs'
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
const wait=async(fn,reason,ms=3400)=>{
 const until=Date.now()+ms
 do{const value=await fn();if(value)return value
   await new Promise(resolve=>setTimeout(resolve,60))
 }while(Date.now()<until)
 throw Error(reason)
}
const fields=['columnStart','columnEnd','rowStart','rowEnd']
const h=(page,key)=>page.locator('[data-hook="'+key+'"]:visible')
const selection=(page,id)=>page.locator('[data-hook^="edit-box-"][data-hook$="--'+id+'"]:visible')
const numericRect=b=>[b.x,b.y,b.width,b.height].map(n=>Math.round(10*n)/10)
const clean=s=>s.normalize('NFC').replace(/[\s\u200b]+/g,' ').trim()
const selectedRect=async(page,frame,id)=>{
 const frameBox=await page.locator('iframe[name="preview-frame"]:visible').boundingBox()
 const layout=await frame.locator('#'+id).evaluate(e=>{const b=e.getBoundingClientRect();return {x:b.x,y:b.y,w:b.width,h:b.height,iw:innerWidth,ih:innerHeight}})
 const sx=frameBox.width/layout.iw,sy=frameBox.height/layout.ih
 return numericRect({x:frameBox.x+sx*layout.x,y:frameBox.y+sy*layout.y,width:sx*layout.w,height:sy*layout.h})
}
const relativeNeighbors=async(frame,root,id)=>frame.locator('#'+root).evaluate((el,id)=>{
 const b=el.getBoundingClientRect()
 const nodes=[el,...el.querySelectorAll('[id^="comp-"]')].filter(e=>e.id!==id&&e.offsetWidth&&e.offsetHeight)
 return Object.fromEntries(nodes.map(e=>{const r=e.getBoundingClientRect();return [e.id,[r.x-b.x,r.y-b.y,r.width,r.height]]}))
},id)
export const rectClose=(a,b,tol=2)=>Array.isArray(a)&&Array.isArray(b)&&a.length===4&&b.length===4&&a.every((n,i)=>Number.isFinite(n)&&Number.isFinite(b[i])&&Math.abs(n-b[i])<=tol)
const neighboring=(a,b)=>Object.keys(a).length===Object.keys(b).length&&Object.entries(a).every(([k,v])=>rectClose(v,b[k]))
async function activeRte(page){
 const frames=page.locator('iframe[title^="Rich Text Editor"]:visible')
 const indices=await frames.evaluateAll(ns=>ns.map((n,i)=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth?i:-1}).filter(i=>i>=0))
 if(indices.length!==1)return null
 return frames.nth(indices[0])
}
async function openReadClose(page,frame,id,root){
 const target=frame.locator('#'+id)
 const before=clean(await target.innerText({timeout:1400}))
 if(!before||await rte(page)||!await selection(page,id).count())throw Error('未能核实目标 '+id)
 const siblings=await relativeNeighbors(frame,root,id)
 const btn=page.getByText(/^(編輯文字|编辑文字|Edit Text|Edit text)$/).filter({visible:true})
 await btn.click({timeout:2600})
 let visible=await wait(()=>activeRte(page),'原生编辑器未打开 '+id)
 const result={id}
 try{
   const child=await (await visible.elementHandle({timeout:1500})).contentFrame()
   if(!child)throw Error('未读取编辑浮层')
   const matches=await wait(async()=>clean(await child.locator('body').innerText({timeout:1500}))===before,'浮层文字不符 '+id,1750)
   result.text=!!matches
   const measure=async()=>{
     const [field,box]=await Promise.all([selectedRect(page,frame,id),visible.boundingBox({timeout:1500})])
     if(!box)return false
     const overlay=numericRect(box)
     result.offset=overlay.map((v,i)=>Math.round((v-field[i])*10)/10)
     return rectClose(field,overlay)
   }
   result.geometry=!!await wait(measure,'编辑框漂移',1250).catch(()=>false)
   result.neighbors=neighboring(siblings,await relativeNeighbors(frame,root,id))
 }finally{
   if(await rte(page)===1&&await selection(page,id).count())await page.keyboard.press('Escape')
 }
 await wait(async()=>!await rte(page)&&!!clean(await target.innerText({timeout:1200})),'原生编辑器未退出 '+id)
 result.sameAfter=clean(await target.innerText())===before
 result.neighbors&&=neighboring(siblings,await relativeNeighbors(frame,root,id))
 return result
}
const rte=page=>page.locator('iframe[title^="Rich Text Editor"]:visible').evaluateAll(ns=>ns.filter(n=>{const b=n.getBoundingClientRect();return b.width>0&&b.height>0&&b.bottom>0&&b.top<innerHeight&&b.right>0&&b.left<innerWidth}).length)
async function canvas(page){
 const f=page.locator('iframe[name="preview-frame"]:visible')
 if(await f.count()!==1)throw Error('需要一个可见编辑画布')
 const frame=await (await f.elementHandle()).contentFrame()
 if(!frame)throw Error('画布未就绪')
 return frame
}
async function select(page,frame,id,root){
 if(await rte(page))throw Error('已有文字正在编辑，请先安全退出')
 for(let i=0;i<2;i++){
   const item=frame.locator('#'+id)
   if(!await item.isVisible())throw Error('看不到目标 '+id)
   // Wix can restore a previous scroll position shortly after a breakpoint switch.
   // A stale coordinate may select a different component. Do not click until stable.
   let last
   const b=await wait(async()=>{
     const onScreen=await item.evaluate(e=>{
       const b=e.getBoundingClientRect(),mid=b.top+b.height/2
       if(mid<45||mid>innerHeight-45||(b.height<innerHeight-90&&(b.top<45||b.bottom>innerHeight-45))){
         e.scrollIntoView({block:'center',behavior:'instant'})
         return false
       }
       return true
     })
     if(!onScreen){last=null;return false}
     const box=await item.boundingBox()
     if(!box)return false
     const ready=last&&rectClose(numericRect(last),numericRect(box),.6)
     last=box
     return ready&&box
   },'目标尚未稳定 '+id,2500)
   if(await rte(page))throw Error('文字编辑已开始，停止选择')
   if(await selection(page,id).count()===1)return
   const v=await page.evaluate(()=>[innerWidth,innerHeight])
   if(!b||b.height<5||b.width<8)throw Error('不可选 '+id)
   const x=b.x+(id===root?Math.min(7,b.width*.025):b.width*.38),y=b.y+b.height*.5
   if(x<45||y<105||x>v[0]-20||y>v[1]-45)throw Error('画布需要调整 '+id)
   const blocked=await page.evaluate(([x,y])=>!!document.elementFromPoint(x,y)?.closest('button, input, [contenteditable=true], [role=dialog], [data-hook="inspector-sections-scroller"],[data-hook^="gfpp-button"]'),[x,y])
   if(blocked)throw Error('控件遮挡目标 '+id)
   await page.mouse.click(x,y)
   await wait(async()=>await selection(page,id).count()||await selection(page,root).count(),'选择目标失败 '+id,2100)
   if(await selection(page,id).count())return
   if(!await selection(page,root).count()||await rte(page))break
 }
 if(!await selection(page,id).count())throw Error('选择目标不符 '+id)
}
const gridInputs=p=>h(p,'grid-area-inputs').locator('input').evaluateAll(es=>es.map(e=>Number(e.value)))
async function enterNumber(q,from,to){
 if(await q.count()!==1||await q.inputValue()!==String(from))throw Error('面板数值已变化')
 await q.click({timeout:2500})
 await q.press('Control+a')
 await q.pressSequentially(String(to))
 if(await q.inputValue()!==String(to))throw Error('输入值不符，检查选中字段')
 await q.press('Enter')
}
export function numberSteps(from,to){
 const plan=[],cur=[...from]
 if(to[2]!==to[3]||from[2]!==from[3]||to[2]>from[2])throw Error('不支持的行范围')
 for(const i of [3,2,1,0]){
   if(cur[i]===to[i])continue
   const before=[...cur];cur[i]=to[i]
   if(i%2&&cur[i]<cur[i-1])cur[i-1]=cur[i]
   plan.push({i,before,after:[...cur]})
 }
 return plan
}
async function cell(page,frame,guard,root,step){
 const {id,from,to}=step
 await select(page,frame,id,root)
 await wait(async()=>same(await gridInputs(page),from),'原生行列初值不符 '+id)
 for(const {i,before,after} of numberSteps(from,to)){
   await guard()
   if(!await selection(page,id).count()||!same(await gridInputs(page),before))throw Error('选择或网格已变化 '+id)
   await enterNumber(h(page,'grid-area-input-'+fields[i]).locator('input'),before[i],after[i])
   await wait(async()=>same(await gridInputs(page),after),'原生行列回读不符 '+id)
 }
}
async function track(page,frame,guard,root,to){
 await select(page,frame,root,root)
 const mid=h(page,'track-column-1').locator('[data-hook="edit-track"]')
 if(!await h(page,'columns-input-1').count())await mid.click({timeout:2900})
 const col=h(page,'columns-input-1')
 await col.waitFor({state:'visible',timeout:2600})
 if(!/0px,\s*1fr/.test(await col.innerText()))throw Error('非预期轨道')
 await col.click({timeout:2600})
 const pop=col.locator('[data-hook="popover-content"]')
 await pop.waitFor({state:'visible',timeout:2600})
 const values=pop.locator('input')
 if(await values.count()!==2||await values.first().inputValue()!=='0'||!(await pop.innerText()).includes('fr'))throw Error('网格单位不符')
 await guard()
 if(!await selection(page,root).count())throw Error('区段变化')
 await enterNumber(values.nth(1),1,to)
}
const getGrid=async(frame,root)=>frame.locator('#'+root).evaluate(n=>{
 const all=[...n.querySelectorAll('[id^="comp-"]')].filter(e=>getComputedStyle(e).gridColumnStart!=='auto')
 if(all.length!==8||all.some(e=>e.parentElement!==all[0].parentElement))throw Error('需要八个原生网格项')
 const s=getComputedStyle(all[0].parentElement),cols=s.gridTemplateColumns.split(' ').map(parseFloat)
 if(cols.length!==3||cols[0]<10||Math.abs(cols[0]-cols[2])>1||s.gridTemplateRows.split(' ').length!==6)throw Error('需要三列六行，左右对称')
 const cells=all.map(e=>{
   const a=getComputedStyle(e),area=[+a.gridColumnStart,+a.gridColumnEnd-1,+a.gridRowStart,+a.gridRowEnd-1]
   const b=e.getBoundingClientRect()
   if(!b.width||!b.height||area.some(v=>!Number.isInteger(v)||v<1))throw Error('组件未呈现')
   return {id:e.id,area,bottom:parseFloat(a.marginBottom),width:Math.round(b.width),height:Math.round(b.height),tag:e.querySelector('img,h1,h2,h3,p')?.tagName}
 })
 return {width:document.documentElement.clientWidth,canvas:innerWidth,cells,cols}
})
export function verifyMobileLayouts(rows,ranges){
 if(!Array.isArray(ranges)||ranges.length<2||ranges.at(-1)?.max!==750||
    ranges.some((r,i)=>!r.id||!Number.isInteger(r.max)||(i>0&&ranges[i-1].max<=r.max))||
    new Set(ranges.map(r=>r.id)).size!==ranges.length||
    rows.some(row=>!same(row.layouts?.map(x=>x.variant),ranges.map(r=>r.id))))
   throw Error('手机断点或原生布局顺序变化，保留当前设置')
}
export function galleryInput(a,s,rows){
 const ids=[a.title,a.intro,...a.pairs.flat()]
 if(ids.length!==8||new Set([a.rootId,...ids]).size!==9||rows.length!==9||rows[0].id!==a.rootId||new Set(rows.map(n=>n.id)).size!==9||rows.some((n,i)=>i&&!ids.includes(n.id)))throw Error('组件集合变化')
 if(s.canvas!==a.canvasWidth||s.canvas>750||s.width<290)throw Error('手机宽度不符')
 const el=id=>s.cells.find(e=>e.id===id)
 if(!/^H[1-3]$/.test(el(a.title)?.tag)||el(a.intro)?.tag!=='P'||a.pairs.some(([p,c])=>el(p)?.tag!=='IMG'||el(c)?.tag!=='P'))throw Error('图片或文字类型不符')
 const grid=rows[0].layouts.map(l=>l.value?.containerLayout).filter(Boolean)
 const cols=grid.map(g=>g.columns).filter(Boolean).at(-1)
 const tracks=grid.map(g=>g.rows).filter(Boolean).at(-1)
 if(cols?.length!==3||cols.some(c=>c.max?.type!=='fr'||c.min?.value!==0)||tracks?.length!==6||tracks.some(t=>t.type!=='auto'))throw Error('仅支持等分原生自动行')
 const ratio=cols[1].max.value
 if(s.cols.length!==3||s.cols.some((v,i)=>!Number.isFinite(v)||v<=0||Math.abs(v-s.cols[0]*(i===1?ratio:1))>1))throw Error('断点与实际轨道不一致')
 const scope={siteId:a.siteId,pageId:a.pageId,device:'mobile',width:s.width,tabId:'current'}
 const gallery={id:a.rootId,title:a.title,intro:a.intro,pairs:a.pairs,leadId:a.leadId,cells:s.cells,complete:true,autoRows:true,columnsFr:cols.map(c=>c.max.value),spacerFr:a.spacerFr}
 const result=planNative({target:scope,observed:scope,gallery})
 if(result.blocked)throw Error(JSON.stringify(result.problems))
 const caption=a.pairs.find(([p])=>p===a.leadId)[1]
 const b=el(caption).bottom
 if(b!==a.bottom&&b!==44)throw Error('主图注原生间距有自定义值，已保留')
 if(b!==a.bottom){
   const k=result.steps.findIndex(x=>x.id===caption)
   result.steps.splice(k+1,0,{action:'caption-gap',id:caption,from:b,to:a.bottom})
 }
 return result.steps
}
export function registerNativePanel({tool,z,activeSite,dsEval,uiPage,save,execute}){
 const id=z.string().regex(/^comp-[\w-]{1,100}$/),pair=z.tuple([id,id])
 const common={siteId:z.string().uuid(),pageId:z.string().regex(/^[\w-]+$/),rootId:id,canvasWidth:z.number().int().min(320).max(6000)}
 const validate=async a=>{
   if(await activeSite()!==a.siteId)throw Error('站点变更')
   const page=await uiPage(),frame=await canvas(page)
   const guard=async()=>{
     if(await activeSite()!==a.siteId||await uiPage()!==page||frame.isDetached())throw Error('站点或标签已变化')
     const v=await dsEval('return [ds.pages.getCurrentPageId(),innerWidth]')
     if(!same(v,[a.pageId,a.canvasWidth]))throw Error('页面或断点已变化')
   }
   await guard()
   if(await rte(page))throw Error('编辑框正在使用')
   return {page,frame,guard}
 }
 const belongs=async(frame,root,id)=>{
   if(!await frame.locator('#'+root+' #'+id).isVisible())throw Error('目标不在可见区段 '+id)
 }
 tool('wix_native_select','在当前画布以 Wix 原生方式选中指定区段中的元素，核对编辑框与目标身份，不改内容。',{...common,componentId:id},async a=>{
   const {page,frame,guard}=await validate(a)
   if(a.componentId!==a.rootId)await belongs(frame,a.rootId,a.componentId)
   await select(page,frame,a.componentId,a.rootId)
   await guard()
   return {id:a.componentId,verified:!!await selection(page,a.componentId).count(),canvas:await frame.evaluate(()=>innerWidth)}
 })
 tool('wix_edit_roundtrip','Edge 原生文字实测。只选中、编辑、退出，不输入。每项两轮，核对浮层、正文、相邻布局和全页文字样式。先给 verifyUI:true 才会实际操作。',{
   ...common,ids:z.array(id).min(1).max(12),verifyUI:z.boolean().default(false)
 },async a=>{
   const {page,frame,guard}=await validate(a)
   if(new Set(a.ids).size!==a.ids.length)throw Error('重复目标')
   const status=async()=>{await guard();return {...await execute('textState',{pageId:a.pageId}),siteId:a.siteId,pageId:a.pageId}}
   const base=await status()
   for(const id of a.ids){
     await belongs(frame,a.rootId,id)
     const t=base.items.find(x=>x.id===id)
     if(!t?.visible||!t.html||!textStructure(t.html).nativeReady)throw Error('文字待单独检查 '+id)
   }
   if(!a.verifyUI)return {ready:true,dryRun:true,ids:a.ids,checkedCycles:0}
   const backupId=save(a.siteId,a.pageId,'page',await execute('snapshot',{pageId:a.pageId,ids:[a.rootId,...a.ids]}))
   const result={backupId,canvas:a.canvasWidth,measured:base.items.length,verified:false,cycles:[],changes:[]}
   for(const id of a.ids)for(let cycle=1;cycle<=2;cycle++){
     await guard();await select(page,frame,id,a.rootId)
     await guard()
     const r=await openReadClose(page,frame,id,a.rootId)
     result.cycles.push({...r,cycle})
     await dsEval('await ds.waitForChangesAppliedAsync();return true')
     const now=await status(),check=compareTextState(base,now)
     const changes=check.changes.filter(c=>{
       if(!same(c.fields,['html'])||!a.ids.includes(c.id))return true
       const old=base.items.find(x=>x.id===c.id).html,updated=now.items.find(x=>x.id===c.id).html
       if(tidyWixAttributes(old)!==tidyWixAttributes(updated))return true
       if(!(result.formattingOnly??=[]).includes(c.id))result.formattingOnly.push(c.id)
       return false
     })
     if(changes.length||!r.text||!r.geometry||!r.neighbors||!r.sameAfter)return {...result,changes}
   }
   return {...result,verified:true}
 })
 tool('wix_gallery_reflow','仅用 Wix 原生手机面板放大指定主图，保留三张原图、独立图注和其他断点。三列六个自动行。先预检，回传 token 后执行并验证。',{
   ...common,title:id,intro:id,pairs:z.tuple([pair,pair,pair]),leadId:id,spacerFr:z.number().min(.01).max(.2).default(.02),bottom:z.number().int().min(10).max(44).default(22),dryRun:z.boolean().default(true),token:z.string().length(64).optional()
 },async a=>{
   if(a.canvasWidth>750)throw Error('仅限移动端')
   const {page,frame,guard}=await validate(a)
   const sel=h(page,'breakpoint-320-750')
   const safe=async()=>{await guard();if(!/selected/.test(await sel.getAttribute('class',{timeout:1600})||'')||await rte(page))throw Error('未激活手机或正在编辑文字')}
   await safe()
   const ids=[a.rootId,a.title,a.intro,...a.pairs.flat()]
   const read=async()=>{
     await safe()
     const all=await execute('snapshot',{pageId:a.pageId,ids})
     const ranges=await dsEval('return ds.breakpoints.get(ds.pages.getReference(ds.pages.getCurrentPageId())).values.map(({id,max})=>({id,max}))')
     verifyMobileLayouts(all,ranges)
     const boxes=await getGrid(frame,a.rootId)
     const steps=galleryInput(a,boxes,all)
     return {all,steps,boxes}
   }
   const {all,steps,boxes}=await read()
   const token=digest([a.siteId,a.pageId,a.canvasWidth,steps,all,boxes])
   if(a.dryRun||!steps.length)return {token,steps,dryRun:a.dryRun,needed:steps.length,verified:!steps.length,boxes}
   if(a.token!==token)throw Error('重新预检，画布或内容有更新')
   const backupId=save(a.siteId,a.pageId,'page',all)
   const unmodified=rows=>rows.map(r=>[r.id,r.data,r.layouts.slice(0,-1)])
   let current=await read()
   const done=[]
   try{
     for(const step of steps){
       await safe()
       if(!same(current.steps[0],step)||!same(unmodified(all),unmodified(current.all)))throw Error('现场已变更')
       if(step.action==='grid-cell')await cell(page,frame,safe,a.rootId,step)
       else if(step.action==='column-track')await track(page,frame,safe,a.rootId,step.toFr)
       else if(step.action==='caption-gap'){
         await select(page,frame,step.id,a.rootId)
         if(!same(await gridInputs(page),[1,3,4,4]))throw Error('图注位置变化')
         await safe()
         const bottom=h(page,'bottom-direction')
         if(!/px/.test(await bottom.innerText({timeout:1600})))throw Error('非像素边距')
         await enterNumber(bottom.locator('input'),step.from,step.to)
       }else throw Error('未支持的操作')
       await dsEval('await ds.waitForChangesAppliedAsync();return true')
       await wait(async()=>{const g=await getGrid(frame,a.rootId),c=g.cells.find(x=>x.id===step.id)
         return step.action==='column-track'?Math.abs(g.cols[1]-g.cols[0]*step.toFr)<1:step.action==='caption-gap'?c.bottom===step.to:same(c?.area,step.to)},'回读布局不符')
       done.push(step.id)
       current=await read()
     }
     if(current.steps.length||!same(unmodified(all),unmodified(current.all)))throw Error('需人工核实其他断点或内容')
     if(!await rte(page))await page.keyboard.press('Escape')
     return {backupId,done,verified:true,boxes:current.boxes}
   }catch(e){throw Error('原生网格暂停 '+JSON.stringify(done)+' 备份 '+backupId+' 请重读现状 '+e.message)}
 })
}
