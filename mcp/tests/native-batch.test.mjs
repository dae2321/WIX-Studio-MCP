import test from 'node:test'
import assert from 'node:assert/strict'
import {z} from 'zod'
import {planNative,nativeBatchSchema} from '../lib/native-batch.mjs'
import {offlineTool} from '../lib/responsive-review.mjs'
import {galleryInput,numberSteps,rectClose,verifyMobileLayouts} from '../lib/native-panel.mjs'
import {tidyWixAttributes} from '../lib/native-first.mjs'
import {previewClip,outsideTextBackground,previewOffsets,waitForPreviewGeometry,tileInView,waitForStudioMode} from '../lib/preview-review.mjs'
test('only mode switches wait for the preview frame, ambiguous switches never re-click',async()=>{
 const observed=[]
 const page={frameLocator:frame=>({locator:selector=>({waitFor:async opts=>{observed.push([frame,selector,opts.timeout])}})})}
 assert.equal(await waitForStudioMode(page,'other',12000),null)
 for(const [hook,mode] of [['main-bar-item-PREVIEW','preview'],['back-to-editor-button','editor']]){
   assert.deepEqual(await waitForStudioMode(page,hook,12000),{viewMode:mode,verified:true})
   assert.deepEqual(observed.at(-1),['iframe[name="preview-frame"]:visible','body[data-view-mode="'+mode+'"]',12000])
 }
 assert.equal(observed.length,2)
 const uncertain=await waitForStudioMode({frameLocator(){throw Error('detached')}},'back-to-editor-button',1000)
 assert.equal(uncertain.verified,false)
 assert.equal(uncertain.expectedMode,'editor')
})
test('a late scroll reset needs a new measurement, centered and final tiles stay put',()=>{
 assert.equal(tileInView(559,0,404,120,619),false)
 assert.equal(tileInView(228,0,404,120,619),true)
 assert.equal(tileInView(2,0,404,120,619),false)
 assert.equal(tileInView(-32.25,151,770,120,619),true)
 assert.equal(tileInView(120,151,770,120,619),false)
})
test('preview waits until fonts, section and pinned header finish changing once per viewport',async()=>{
 const values=[null,null,null,null,'relative','relative','relative','fixed','fixed','fixed','fixed']
 let waited=0
 await waitForPreviewGeometry(()=>values.shift(),ms=>{waited+=ms})
 assert.equal(waited,1000)
 assert.equal(values.length,0)
})
test('missing and unstable first sections never count as a successful preview',async()=>{
 let i=0
 for(const read of [()=>null,()=>String(i++)]){
   await assert.rejects(waitForPreviewGeometry(read,()=>{}),/还未稳定/)
 }
})
test('tall sections and lazy images get overlapping scroll stops, including the last image',()=>{
 assert.deepEqual(previewOffsets(590,600),[0])
 for(const h of [850,1214,1745,3100]){
   const ys=previewOffsets(h,590)
   assert.equal(ys[0],0)
   assert.equal(ys.at(-1)+590,h)
   assert.ok(ys.every((v,i)=>!i||v-ys[i-1]<=560))
 }
 assert.throws(()=>previewOffsets(620,70))
 assert.throws(()=>previewOffsets(Infinity,720))
})
test('a transformed paragraph outside its own dark background is reported',()=>{
 const bg={top:120,bottom:280,left:0,right:320}
 const p={top:175,bottom:224,left:20,right:300}
 assert.equal(outsideTextBackground(p,bg),false)
 assert.equal(outsideTextBackground({...p,top:p.top+75,bottom:p.bottom+75},bg),true)
 assert.equal(outsideTextBackground({...p,left:-9},bg),true)
})
test('preview crops use main frame coordinates and never report partial panels as complete',()=>{
 const frame={x:20.1,y:112,width:390,height:740},view={x:0,y:0,width:1200,height:900}
 const section={x:20.1,y:154.3,width:375,height:600}
 const crop=previewClip(section,frame,view)
 assert.equal(crop.complete,true)
 assert.deepEqual(crop.clip,{x:21,y:155,width:374,height:599})
 assert.equal(previewClip({...section,height:830},frame,view).complete,false)
 assert.equal(previewClip({...section,y:-1500},frame,view),null)
 assert.equal(previewClip({...section,x:Infinity},frame,view),null)
})
test('style delimiters do not hide real body, style, or link changes',()=>{
 const a='<p style="font-size:16px;line-height:1.5em;"><a href="/a">one;  two</a></p>'
 assert.equal(tidyWixAttributes(a),tidyWixAttributes(a.replace('px;','px; ').replace('em;','em')))
 for(const variant of [a.replace('  ',' '),a.replace('16','17'),a.replace('/a','/b')])
   assert.notEqual(tidyWixAttributes(a),tidyWixAttributes(variant))
})
test('Wix text entity changes are distinct from altered links, literal text or spacing',()=>{
 const a='<p><span>Year 3 · costs – what’s next</span></p>'
 const html=a.replace('·','&middot;').replace('–','&ndash;').replace('’','&rsquo;')
 assert.equal(tidyWixAttributes(html),tidyWixAttributes(a))
 const br='<p><span>Title</span><br /><span class="wixui-rich-text__text">Text</span></p>'
 assert.equal(tidyWixAttributes(br),tidyWixAttributes(br.replace('<br />','<br />\n')))
 assert.notEqual(tidyWixAttributes(br),tidyWixAttributes(br.replace('<br />','<br /><br />')))
 for(const v of [html.replace('&middot;','&amp;middot;'),html.replace(' costs','  costs'),html.replace('Year 3','Year 2')])
   assert.notEqual(tidyWixAttributes(v),tidyWixAttributes(a))
 const link='<p><a href="go·to">Year 3 ·</a></p>'
 assert.notEqual(tidyWixAttributes(link),tidyWixAttributes(link.replace('·','&middot;')))
})
test('mobile panel rejects unknown, reordered and mismatched breakpoint snapshots',()=>{
 const ranges=[{id:'desktop',max:9999},{id:'tablet',max:1000},{id:'phone',max:750}]
 const row={layouts:ranges.map(r=>({variant:r.id}))}
 verifyMobileLayouts([row,row],ranges)
 for(const bad of [[],ranges.slice(0,2),[...ranges].reverse(),ranges.map(r=>({...r,max:r.max-1}))])
   assert.throws(()=>verifyMobileLayouts([row],bad))
 assert.throws(()=>verifyMobileLayouts([row,{layouts:row.layouts.slice(1)}],ranges))
})
test('editor rectangle tolerance and native inspector inclusive cell limits',()=>{
 assert.ok(rectClose([0,1,300,40],[1,2,301,40]))
 assert.ok(!rectClose([0,1,300,40],[0,1,1250,40]))
 assert.ok(!rectClose([1,1,3,4],[1,NaN,3,4]))
 assert.deepEqual(numberSteps([2,2,6,6],[1,3,4,4]).map(p=>p.after),[[2,2,4,4],[2,3,4,4],[1,3,4,4]])
 assert.deepEqual(numberSteps([2,2,5,5],[1,1,5,5]).map(p=>p.after),[[1,1,5,5]])
})
const target={siteId:'69d2e411-0efa-497c-800a-634a4f759d98',pageId:'home',tabId:'2',device:'mobile',width:375}
const run=args=>planNative(z.object(nativeBatchSchema(z)).strict().parse({target,observed:target,...args}))
const style=['P','madefor-text',16,'rgb(52, 75, 96)','400']
const edit={id:'description',before:'Detailed copy.',after:'Short copy.',style}
const single={id:edit.id,value:edit.before,style,singleStyle:true}
const job={changes:[edit],texts:[single]}
const editor={id:edit.id,selectedId:edit.id,value:edit.before,focused:false,visibleCount:1,field:[446,368,358,23],overlay:[447,369,359,23]}
test('temporarily empty canvas with a visible unselected editor receives only a focus step',()=>{
 const open={...job,texts:[{...single,value:''}]}
 assert.equal(run(open).problems[0].code,'check-native-editor')
 assert.deepEqual(run({...open,editor}).steps,[{id:edit.id,action:'focus-and-recheck'}])
 assert.equal(run({...open,editor:{...editor,focused:true}}).steps[0].action,'continue-active-editor')
 assert.equal(run({...open,editor:{...editor,focused:true,value:edit.after}}).steps[0].action,'exit-and-read-back')
})
test('stop with no key plan for a stale, ambiguous, moved or altered native overlay',()=>{
 for(const diff of [{visibleCount:2},{selectedId:'wrong'},{overlay:[0,0,1250,600]},{value:'Someone edited this.'}]){
   const result=run({...job,editor:{...editor,...diff}})
   assert.ok(result.blocked)
   assert.deepEqual(result.steps,[])
 }
 assert.equal(run({...job,editor,texts:[{...single,value:'Different'}]}).problems[0].code,'stale-editor')
 assert.ok(run({...job,editor,texts:[{...single,singleStyle:false}]}).blocked)
})
test('catch drift only visible during editing or in a neighbouring panel',()=>{
 const box=editor.field
 const item={id:edit.id,before:box,during:editor.overlay,after:box,sameText:true,sameStyle:true,areaSame:true,neighbors:true}
 assert.ok(run({cycles:[[item],[item]]}).readyForReview)
 for(const diff of [{neighbors:false},{areaSame:false},{during:[0,0,900,60]}]){
    assert.ok(run({cycles:[[item],[{...item,...diff}]]}).blocked)
 }
 assert.ok(run({...job,editor,cycles:[[item],[item]]}).blocked)
})
test('native plan never connects or echoes source copy and is idempotent',()=>{
 assert.ok(offlineTool('wix_native_batch',{},{}))
 const plan=run(job)
 assert.equal(plan.written,false)
 assert.equal(plan.blocked,false)
 assert.equal(plan.steps[0].paste,'without-last')
 assert.equal(plan.steps[0].removeOriginalLastAfterReadback,false)
 assert.ok(!JSON.stringify(plan).includes('copy'))
 const r=run({...job,texts:[{...single,value:edit.after}]})
 assert.deepEqual(r.skipped,[edit.id])
 assert.ok(r.readyForReview)
 assert.equal(r.checkedCycles,0)
 assert.equal(run({...job,changes:[{...edit,after:'Updated'}]}).steps[0].removeOriginalLastAfterReadback,true)
 const one=run({changes:[{...edit,before:'A'}],texts:[{...single,value:'A'}]})
 assert.equal(one.steps[0].select,'insert-at-start')
})
test('any context mismatch blocks all steps, including mobile reassignment',()=>{
 for(const [k,v] of Object.entries({tabId:'3',width:374,siteId:'93bb7b76-6704-4022-b284-9cf22b53f81c',pageId:'other',device:'tablet'})){
   const r=run({...job,observed:{...target,[k]:v}})
   assert.equal(r.blocked,true)
   assert.deepEqual(r.problems[0].fields,[k])
   assert.deepEqual(r.steps,[])
 }
})
test('stale, styled, or unfinished changes cannot be replayed',()=>{
 for(const [field,code] of [
  [{value:'Team revision'},'content-changed'],[{value:edit.after+'.'},'inspect-trailing-character'],
  [{singleStyle:false},'inspect-rich-text'],[{style:[...style.slice(0,4),'600']},'style-changed']
 ]){
   const r=run({changes:[edit,{...edit,id:'other'}],texts:[single,{...single,id:'other',...field}]})
   assert.equal(r.problems[0].code,code)
   assert.equal(r.steps.length,0)
 }
 assert.equal(run({changes:[edit]}).problems[0].code,'missing-text')
 assert.equal(run({changes:[{...edit,before:'Lab 🔬'}],texts:[{...single,value:'Lab 🔬'}]}).problems[0].code,'inspect-ending')
 assert.throws(()=>run({changes:[{...edit,after:'<b>bad</b>'}]}))
 assert.throws(()=>run({changes:[{...edit,after:'multi\nline'}]}))
 assert.throws(()=>run({...job,texts:[single,single]}))
 assert.throws(()=>run({...job,changes:[edit,edit]}))
})
const pairs=[['a','A'],['b','B'],['c','C']]
const gallery={id:'g',title:'h',intro:'p',autoRows:true,complete:true,pairs,columnsFr:[1,1,1],
 cells:[{id:'h',area:[1,3,1,1]},{id:'p',area:[1,3,3,3]},...pairs.flatMap(([img,caption],j)=>[
   {id:img,area:[j+1,j+1,5,5]},{id:caption,area:[j+1,j+1,6,6]}
 ])]}
test('native inspector refuses unexpected heights, image kinds and incorrect widths',()=>{
 const {id:rootId,...other}=gallery
 const a={...other,rootId,canvasWidth:390,leadId:'b',spacerFr:.02,bottom:22}
 const v={columns:[1,1,1].map(value=>({min:{type:'px',value:0},max:{type:'fr',value}})),rows:Array.from({length:6},()=>({type:'auto'}))}
 const rows=[{id:rootId,layouts:[{value:{containerLayout:v}},{}]},...gallery.cells]
 const s={canvas:390,width:375,cols:[125,125,125],cells:gallery.cells.map(c=>({...c,tag:c.id==='h'?'H2':/^[abc]$/.test(c.id)?'IMG':'P',bottom:44}))}
 assert.deepEqual(galleryInput(a,s,rows).map(x=>x.action),['grid-cell','grid-cell','caption-gap','grid-cell','column-track'])
 for(const changes of [{canvas:395},{width:250},{cols:[125,0,125]},{cells:s.cells.map(x=>x.id==='B'?{...x,bottom:35}:x)},{cells:s.cells.map(x=>({...x,tag:'P'}))}])assert.throws(()=>galleryInput(a,{...s,...changes},rows))
 v.rows[0]={type:'px',value:120}
 assert.throws(()=>galleryInput(a,s,rows))
})
test('mobile gallery resumes safely after every field and changes the empty track last',()=>{
 const g=structuredClone(gallery)
 for(const next of ['p','B','b','g']){
   const r=run({gallery:g})
   assert.ok(!r.blocked)
   assert.equal(r.steps[0].id,next)
   if(next==='g')g.columnsFr[1]=r.steps[0].toFr
   else g.cells.find(c=>c.id===next).area=r.steps[0].to
 }
 const clean=run({gallery:g})
 assert.equal(clean.steps.length,0)
 assert.equal(clean.readyForReview,true)
})
test('lead image can be left or right without losing or overlapping captions after a retry',()=>{
 for(const [leadId,order,rest] of [['a','pAabBg',['b','c']],['c','pCcbBg',['a','b']]]){
   const g=structuredClone({...gallery,leadId})
   for(const next of order){
     const r=run({gallery:g})
     assert.deepEqual(r.problems,[])
     assert.equal(r.steps[0].id,next)
     if(next==='g')g.columnsFr[1]=r.steps[0].toFr
     else g.cells.find(c=>c.id===next).area=r.steps[0].to
   }
   const at=id=>g.cells.find(c=>c.id===id).area
   assert.deepEqual(at(leadId),[1,3,3,3])
   assert.deepEqual(at(leadId.toUpperCase()),[1,3,4,4])
   rest.forEach((id,i)=>{
     const x=1+2*i
     assert.deepEqual(at(id),[x,x,5,5])
     assert.deepEqual(at(id.toUpperCase()),[x,x,6,6])
   })
   assert.ok(run({gallery:g}).readyForReview)
 }
})
test('a caption is not a lead photo and a partially occupied destination is unsafe',()=>{
 for(const leadId of ['A','missing'])assert.equal(run({gallery:{...gallery,leadId}}).problems[0].code,'unknown-lead-image')
 const g=structuredClone({...gallery,leadId:'a'})
 g.cells.find(c=>c.id==='b').area=[1,1,5,5]
 assert.equal(run({gallery:g}).problems[0].code,'overlapping-cells')
 g.cells.find(c=>c.id==='b').area=[2,1,5,5]
 assert.equal(run({gallery:g}).problems[0].code,'invalid-grid-area')
})
test('moving a text component to another section invalidates a two-cycle comparison',()=>{
 const c={id:'t',section:'a',before:editor.field,after:editor.field,sameStyle:true,sameText:true}
 assert.equal(run({cycles:[[c],[{...c,section:'b'}]]}).problems[0].code,'section-changed')
})
test('unverified, occupied, unexpected and wrong breakpoint grids require inspection',()=>{
 for(const diff of [{complete:false},{autoRows:false},{columnsFr:[1,.02,1]},{columnsFr:[2,1,1]},
   {cells:[...gallery.cells,{id:'new',area:[1,3,2,2]}]},{pairs:[pairs[1],pairs[0],pairs[2]]},
   {cells:gallery.cells.map((c,j)=>j===1?{...c,area:[1,1,2,2]}:c)}]){
   const r=run({gallery:{...gallery,...diff}})
   assert.ok(r.blocked)
   assert.deepEqual(r.steps,[])
 }
 const tab={...target,device:'tablet',width:900}
 assert.ok(run({target:tab,observed:tab,gallery}).blocked)
})
test('two no-op edit cycles include neighbours, styling and content',()=>{
 const row={id:'frame',before:[0,40,311,30],after:[0,40,311,30],sameText:true,sameStyle:true}
 assert.ok(run({cycles:[[row],[row]]}).readyForReview)
 assert.ok(run({cycles:[[row]]}).blocked)
 for(const diff of [{id:'else'},{after:[0,40,311,47]},{sameStyle:false},{sameText:false}]){
   assert.ok(run({cycles:[[row],[{...row,...diff}]]}).blocked)
 }
 assert.ok(run({...job,cycles:[[row],[row]]}).blocked)
 assert.throws(()=>run({}))
})

