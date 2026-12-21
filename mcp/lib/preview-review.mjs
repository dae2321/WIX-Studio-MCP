import path from 'node:path'
import fs from 'node:fs'
import {mediaReady} from './render-check.mjs'

// Coordinates returned by a Playwright frame locator are already in top-page
// pixels. Do not add the iframe offset or include Wix controls in the capture.
export function previewClip(box,frame,view){
 if(![box,frame,view].every(r=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0))return null
 const x=Math.ceil(Math.max(box.x,frame.x,view.x)-.01)
 const y=Math.ceil(Math.max(box.y,frame.y,view.y)-.01)
 const width=Math.floor(Math.min(...[box,frame,view].map(b=>b.x+b.width))+.01)-x
 const height=Math.floor(Math.min(...[box,frame,view].map(b=>b.y+b.height))+.01)-y
 if(width<4||height<4)return null
 return {clip:{x,y,width,height},complete:Math.abs(box.width-width)<2.5&&Math.abs(box.height-height)<2.5}
}
export function outsideTextBackground(text,background){
 return text.top<background.top-2||text.bottom>background.bottom+2||
   text.left<background.left-2||text.right>background.right+2
}
export function tileInView(top,offset,height,header,available){
 const start=top+offset
 const end=start+Math.min(available,height-offset)
 return start>=header-2&&end<=header+available+2
}
export function previewOffsets(height,available){
 if(!Number.isFinite(height)||!Number.isFinite(available)||height<=0||available<120)throw Error('预览可用高度不足')
 const tail=Math.max(0,Math.ceil(height-available))
 if(tail<2)return [0]
 const steps=Math.ceil(tail/(available-30))
 if(steps>32)throw Error('区段过长，请调整预览高度')
 return Array.from({length:steps+1},(_,i)=>Math.round(i*tail/steps))
}
// Wix can display the preview toolbar before it has pinned the header.
// Sample once per viewport, before deciding how much of a tall section fits.
export async function waitForPreviewGeometry(sample,pause){
 let last=null,count=0
 for(let i=0;i<36;i++){
   const value=await sample()
   if(value!==null&&value===last)count++
   else count=0
   if(count>=3)return
   last=value
   if(i<35)await pause(100)
 }
 throw Error('预览首段或页眉还未稳定，未开始滚动或截图')
}
export async function waitForStudioMode(page,hook,timeout){
 const mode=hook==='main-bar-item-PREVIEW'?'preview':hook==='back-to-editor-button'?'editor':null
 if(!mode)return null
 try{
   await page.frameLocator('iframe[name="preview-frame"]:visible')
     .locator('body[data-view-mode="'+mode+'"]').waitFor({state:'attached',timeout})
   return {viewMode:mode,verified:true}
 }catch{
   return {expectedMode:mode,verified:false,warning:'已经点击，尚未确认画布模式。请先回读，不要重复点击。'}
 }
}
export function registerPreviewReview({tool,z,activeSite,dsEval,uiPage,state}){
 const id=z.string().regex(/^comp-[\w-]{1,100}$/)
 tool('wix_preview_review','在 Wix 预览模式使用原生宽度输入框，滚动复查区段的实际宽度、图片加载和可见性。可选截图，超出视口的截图标为不完整。保留预览模式，不改站点或发布。',{
  siteId:z.string().uuid(),pageId:z.string().regex(/^[\w-]{1,100}$/),
  canvasWidth:z.number().int().min(320).max(2200),ids:z.array(id).min(1).max(24),
  canvasHeight:z.number().int().min(480).max(1400).optional(),screenshots:z.boolean().default(false)
 },async a=>{
   if(new Set(a.ids).size!==a.ids.length)throw Error('重复区段')
   const page=await uiPage()
   const preview=page.locator('[data-hook="back-to-editor-button"]:visible')
   const frameEl=page.locator('iframe[name="preview-frame"]:visible')
   const check=async()=>{
     if(await activeSite()!==a.siteId||await uiPage()!==page||await preview.count()!==1||await frameEl.count()!==1||
        await dsEval('return ds.pages.getCurrentPageId()')!==a.pageId)throw Error('须在指定站点和页面的 Wix 预览模式中复查')
   }
   await check()
   // The outer toolbar changes while the frame may still have editor-only
   // styles. Wait for the frame's own signal before changing any viewport.
   const frame=await (await frameEl.elementHandle()).contentFrame()
   if(!frame)throw Error('Wix 预览画布还未就绪')
   await frame.locator('body[data-view-mode="preview"]').waitFor({state:'attached',timeout:9500})
   await check()
   const dims=page.locator('[data-hook="preview-size-controls"] [data-aid="input-with-drop-down-PREVIEW-SIZE-CONTROLS-WIDTH"]:visible')
   const input=dims.locator('input[data-hook="text-input-tag"]:visible')
   if(await input.count()!==1||(await dims.innerText()).trim()!=='px')throw Error('未定位唯一的预览宽度像素输入框')
   const width=()=>dsEval('return innerWidth')
   if(await width()!==a.canvasWidth){
     await check()
     await input.fill(String(a.canvasWidth),{timeout:2300})
     await input.press('Enter',{timeout:2300})
     for(let n=0;n<24&&await width()!==a.canvasWidth;n++)await page.waitForTimeout(100)
   }
   if(a.canvasHeight&&await dsEval('return innerHeight')!==a.canvasHeight){
     const heightBox=page.locator('[data-hook="preview-size-controls"] [data-aid="input-with-drop-down-PREVIEW-SIZE-CONTROLS-HEIGHT"]:visible')
     const field=heightBox.locator('input[data-hook="text-input-tag"]:visible')
     if(await field.count()!==1||(await heightBox.innerText()).trim()!=='px')throw Error('预览高度单位不符')
     await check()
     await field.fill(String(a.canvasHeight),{timeout:2300})
     await field.press('Enter',{timeout:2300})
     for(let n=0;n<24&&await dsEval('return innerHeight')!==a.canvasHeight;n++)await page.waitForTimeout(100)
   }
   const stable=async()=>{
     await check()
     if(frame.isDetached()||!await frame.evaluate(({w,h})=>document.body?.dataset.viewMode==='preview'&&
        innerWidth===w&&(!h||innerHeight===h),{w:a.canvasWidth,h:a.canvasHeight}))throw Error('预览模式、尺寸或画布已变化')
   }
   await stable()
   await waitForPreviewGeometry(()=>frame.evaluate(id=>{
     const el=document.getElementById(id)
     if(!el||!el.offsetHeight||!el.offsetWidth||document.fonts?.status==='loading')return null
     const b=el.getBoundingClientRect()
     const header=[...document.querySelectorAll('header,[id="WIX_ADS"]')].filter(h=>h.offsetWidth)
       .map(h=>[getComputedStyle(h).position,Math.round(h.getBoundingClientRect().bottom)])
     return JSON.stringify([innerWidth,innerHeight,Math.round(b.top),Math.round(b.height),header])
   },a.ids[0]),ms=>page.waitForTimeout(ms))
   await stable()
   const view=await page.evaluate(()=>({x:0,y:0,width:innerWidth,height:innerHeight}))
   const results=[]
   for(const id of a.ids){
     await stable()
     const q=frame.locator('section#'+id)
     if(await q.count()!==1||!await q.isVisible())throw Error('预览中区段不可见 '+id)
     const {header,initialHeight,available}=await q.evaluate(el=>{
       const top=Math.ceil(Math.max(0,...[...document.querySelectorAll('header,[id="WIX_ADS"]')]
         .filter(n=>['fixed','sticky'].includes(getComputedStyle(n).position)&&n.offsetWidth).map(n=>n.getBoundingClientRect().bottom)))
       const b=el.getBoundingClientRect()
       const y=top+Math.max(0,(innerHeight-top-b.height)/2)
       window.scrollBy({top:b.top-y,behavior:'instant'})
       return {header:top,initialHeight:b.height,available:innerHeight-top}
     })
     const offsets=previewOffsets(initialHeight,available)
     const tiles=[]
     let repositions=0
     for(let index=0,retry=false;index<offsets.length;){
       const offset=offsets[index]
       await stable()
       if(offset||retry)await q.evaluate((e,{header,offset})=>{
         const b=e.getBoundingClientRect()
         window.scrollBy({top:b.top-header+offset-Math.max(0,(innerHeight-header-b.height)/2),behavior:'instant'})
       },{header,offset})
       const readiness=await frame.evaluate(mediaReady,{componentId:id,timeoutMs:6500})
       const measured=await q.evaluate(async (el,header)=>{
         const animations=el.getAnimations({subtree:true}).filter(x=>x.playState==='running'&&x.effect?.getTiming().iterations!==Infinity)
         if(animations.length)await Promise.race([Promise.allSettled(animations.map(x=>x.finished)),new Promise(r=>setTimeout(r,1250))])
         const b=el.getBoundingClientRect(),w=document.documentElement.clientWidth
         const images=[...el.querySelectorAll('img')].filter(i=>i.offsetWidth>0)
         const texts=[...el.querySelectorAll('h1,h2,h3,h4,p')].filter(t=>t.offsetWidth>0)
         const key=n=>n.closest('[id^="comp-"]')?.id
         const out=nodes=>nodes.filter(n=>{
           const r=n.getBoundingClientRect()
           return r.left < -2 || r.right>w+2 || r.top<b.top-2 || r.bottom>b.bottom+2 || n.scrollWidth>n.clientWidth+2
         }).map(key)
         const inView=n=>{const r=n.getBoundingClientRect();return r.bottom>header&&r.top<innerHeight}
         const hidden=nodes=>nodes.filter(inView).filter(n=>{
           for(let p=n;p&&p!==el.parentElement;p=p.parentElement){
             const s=getComputedStyle(p)
             if(s.visibility==='hidden'||Number(s.opacity)<.05)return true
           }
           return false
         }).map(key)
         const coords=e=>{const {top,left,right,bottom}=e.getBoundingClientRect();return {top,left,right,bottom}}
         const backgrounds=texts.flatMap(t=>{
           const owner=t.closest('[data-testid="richTextElement"],.rich-text')
           if(!owner||owner===t)return []
           const style=getComputedStyle(owner)
           if(style.backgroundImage==='none'&&style.backgroundColor==='rgba(0, 0, 0, 0)')return []
           return [[key(t),coords(t),coords(owner)]]
         })
         return {top:b.top,width:w,viewportHeight:innerHeight,scrollWidth:document.documentElement.scrollWidth,height:Math.round(b.height),images:images.length,texts:texts.length,backgrounds,
           missing:images.filter(inView).filter(i=>i.complete&&!i.naturalWidth&&(i.currentSrc||i.getAttribute('src')?.trim())).map(key),
           pending:images.filter(inView).filter(i=>!i.complete||!(i.currentSrc||i.getAttribute('src')?.trim())).map(key),
           overflow:out(texts),invisible:hidden([...texts,...images]),observedAnimations:animations.length}
       },header)
       await stable()
       // Wix sometimes restores its old scroll position after the first paint.
       // Re-measure the very same tile once. A second miss fails coverage.
       if(!retry&&!tileInView(measured.top,offset,initialHeight,header,available)){
         retry=true
         repositions++
         continue
       }
       delete measured.top
       measured.backgroundCount=measured.backgrounds.length
       measured.textOutsideBackground=measured.backgrounds.filter(([,t,r])=>outsideTextBackground(t,r)).map(([key])=>key)
       delete measured.backgrounds
       const bounds=await frameEl.boundingBox()
       if(!bounds)throw Error('预览画布已关闭')
       const sticky=header*bounds.height/measured.viewportHeight
       const box=await q.boundingBox()
       const capture=previewClip(box,{...bounds,y:bounds.y+sticky,height:bounds.height-sticky},view)
       const item={id,...measured,slowImages:readiness.slowImages,settled:readiness.settled,complete:!!capture?.complete}
       if(capture)item.coverage=[capture.clip.y-box.y,capture.clip.y-box.y+capture.clip.height,Math.abs(capture.clip.width-box.width)<2.5,box.height]
       if(a.screenshots&&capture){
         const dir=path.join(state,'shots')
         fs.mkdirSync(dir,{recursive:true})
         item.file=path.join(dir,'preview-'+Date.now()+'-'+a.canvasWidth+'-'+id+'.png')
         await page.screenshot({path:item.file,clip:capture.clip,scale:'css',timeout:5000})
       }
       await stable()
       tiles.push(item)
       index++
       retry=false
     }
     const item={...tiles[0],settled:tiles.every(t=>t.settled),tiles:tiles.length,repositions,observedAnimations:tiles.reduce((n,t)=>n+t.observedAnimations,0)}
     for(const key of ['overflow','invisible','missing','pending','slowImages','textOutsideBackground'])item[key]=[...new Set(tiles.flatMap(t=>t[key]))]
     if(a.screenshots)item.files=tiles.map(t=>t.file).filter(Boolean)
     let edge=0
     item.covered=tiles.every(t=>{
       if(!t.coverage||!t.coverage[2]||t.coverage[0]>edge+2.5||Math.abs(t.height-initialHeight)>2)return false
       edge=Math.max(edge,t.coverage[1])
       return true
     })&&edge>=item.coverage[3]-2.5
     delete item.coverage
     results.push(item)
   }
   return {pageId:a.pageId,canvasWidth:a.canvasWidth,results,
     verified:results.every(r=>r.settled&&r.covered&&r.scrollWidth<=r.width+1&&!r.missing.length&&!r.pending.length&&!r.overflow.length&&!r.invisible.length&&!r.textOutsideBackground.length&&(!a.screenshots||r.files.length===r.tiles))}
 })
}
