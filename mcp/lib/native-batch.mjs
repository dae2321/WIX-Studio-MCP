// Offline companion for an authorised, host-controlled Wix editor.
// Never opens tabs, replays browser commands, or returns customer copy.
const byId=(rows,field)=>{
 const out=new Map()
 for(const row of rows){
   if(out.has(row.id))throw Error('Duplicate '+field+' identifier')
   out.set(row.id,row)
 }
 return out
}
const same=(a,b)=>a.length===b.length&&a.every((v,i)=>v===b[i])
const graphemes=new Intl.Segmenter('en',{granularity:'grapheme'})
const last=s=>[...graphemes.segment(s)].at(-1)?.segment
const tidy=s=>s.normalize('NFC').replaceAll('\u200b','').trim()
const compareScope=(expected,observed)=>['siteId','pageId','tabId','device','width'].filter(k=>expected[k]!==observed[k])
function styleConflict(before,current){
 return before[0]!==current[0]||before[1]!==current[1]||
   Math.abs(before[2]-current[2])>.25||before[3]!==current[3]||before[4]!==current[4]
}
const compareBox=(a,b)=>a.some((v,i)=>Math.abs(v-b[i])>2)
export function planNative({target,observed,changes=[],texts=[],gallery,cycles=[],editor}){
 const problems=[],steps=[],skipped=[]
 const issue=(code,id)=>problems.push(id?{code,id}:{code})
 const mismatch=compareScope(target,observed)
 const base={mode:'offline',written:false,directMcp:false}
 if(mismatch.length)return {...base,blocked:true,problems:[{code:'scope-mismatch',fields:mismatch}],steps:[]}
 if(!changes.length&&!gallery&&!cycles.length)throw Error('Provide native edits, a gallery, or edit cycles')
 const current=byId(texts,'observed text')
 const requested=byId(changes,'change')
 // Wix may hide the canvas text while its separate native editor is visible.
 // Require the host to prove live selection, contents and geometry. A stale
 // canvas or an unfocused editor must never trigger a second replace-all.
 if(editor){
   const {id,value,field,overlay,focused,visibleCount,selectedId}=editor
   const change=requested.get(id)
   const source=current.get(id)
   if(cycles.length)return {...base,blocked:true,problems:[{code:'exit-before-verification',id}],steps:[]}
   if(!change||!source||selectedId!==id||visibleCount!==1)issue('editor-target-unconfirmed',id)
   else if(!source.singleStyle||styleConflict(change.style,source.style))issue('editor-style-changed',id)
   else if(compareBox(field,overlay))issue('editor-drift',id)
   else if(tidy(source.value)&&![tidy(value),tidy(change.before)].includes(tidy(source.value)))issue('stale-editor',id)
   else if(![tidy(change.before),tidy(change.after)].includes(tidy(value)))issue('inspect-open-editor',id)
   else if(!focused||tidy(value)===tidy(change.after)){
     return {...base,blocked:false,problems:[],skipped:[],readyForReview:false,checkedCycles:0,
       steps:[{action:focused?'exit-and-read-back':'focus-and-recheck',id}]}
   }else current.set(id,{...source,value})
   if(problems.length)return {...base,blocked:true,problems,steps:[]}
 }
 for(const {id,before,after,style} of changes){
   const actual=current.get(id)
   if(!actual){issue('missing-text',id);continue}
   if(!actual.singleStyle){issue('inspect-rich-text',id);continue}
   if(styleConflict(style,actual.style)){issue('style-changed',id);continue}
   const old=tidy(before), value=tidy(actual.value), desired=tidy(after)
   if(!value){issue('check-native-editor',id);continue}
   if(!old||!desired||old!==before.normalize('NFC')||desired!==after.normalize('NFC')){
     issue('inspect-spacing',id);continue
   }
   if(value===desired){skipped.push(id);continue}
   const tail=last(old)
   if(value!==old){
     issue(value===desired+tail?'inspect-trailing-character':'content-changed',id);continue
   }
   // Preserve one styled character only for a uniform, single-block text component.
   // Do not truncate combining marks, ligatures or emoji with a backspace.
   if(!/^[\x21-\x7e]$/.test(tail)){issue('inspect-ending',id);continue}
   const matched=tail===last(desired)
   steps.push({id,action:'replace-text',select:old.length===1?'insert-at-start':'keep-last',
      paste:matched?'without-last':'all',removeOriginalLastAfterReadback:!matched})
 }
 if(editor){
   const active=steps.find(s=>s.id===editor.id)
   if(!active)issue('inspect-open-editor',editor.id)
   if(problems.length)return {...base,blocked:true,problems,steps:[]}
   return {...base,blocked:false,problems:[],skipped,readyForReview:false,checkedCycles:0,
     steps:[{...active,action:'continue-active-editor'}]}
 }
 if(gallery)planGallery(gallery,target,issue,steps,skipped)
 if(cycles.length&&cycles.length!==2)issue('need-two-edit-cycles')
 if(cycles.length===2){
   const ids=cycles.map(c=>byId(c,'cycle'))
   if(ids[0].size!==ids[1].size)issue('cycle-targets-changed')
   for(const [id,c] of ids[0]){
     if(!ids[1].has(id)){issue('missing-cycle',id);continue}
     const d=ids[1].get(id)
     if(c.section!==d.section)issue('section-changed',id)
     if(compareBox(c.before,d.before)||compareBox(c.before,c.after)||compareBox(c.before,d.after))issue('edit-drift',id)
     if([c,d].some(e=>e.during&&compareBox(e.before,e.during)))issue('editor-drift',id)
     if([c,d].some(e=>e.neighbors===false||e.areaSame===false))issue('section-drift',id)
     if(!c.sameText||!d.sameText)issue('copy-drift',id)
     if(!c.sameStyle||!d.sameStyle)issue('style-drift',id)
   }
 }
 if(steps.length&&cycles.length)issue('pending-edits')
 return {...base,blocked:problems.length>0,problems,skipped,steps:problems.length?[]:steps,
   readyForReview:!problems.length&&!steps.length,checkedCycles:cycles.length}
}
// A common native Studio grid has a title, two redundant descriptions, a paragraph,
// then a row of three equally sized images and another of captions. Reflow only
// after a human has checked and cleared the redundant rows, with every cell observed.
function planGallery(g,target,issue,steps,skipped){
 if(target.device!=='mobile'||!g.autoRows||!g.complete){issue('inspect-grid',g.id);return}
 const grid=byId(g.cells,'grid cell')
 const primary=g.leadId===undefined?1:g.pairs.findIndex(([img])=>img===g.leadId)
 if(primary<0){issue('unknown-lead-image',g.id);return}
 const [photo,caption]=g.pairs[primary],col=primary+1
 const change=[
  [g.title,[1,3,1,1]], [g.intro,[1,3,3,3],[1,3,2,2]],
  [caption,[col,col,6,6],[1,3,4,4]], [photo,[col,col,5,5],[1,3,3,3]]
 ]
 // Vacate the lead pair before moving its neighbour. Keep the other two in
 // their original reading order and never shrink a track while it holds media.
 let dest=1
 for(const [j,[pic,cap]] of g.pairs.entries()){
   if(j===primary)continue
   const x=j+1
   for(const [id,row] of [[pic,5],[cap,6]]){
     change.push([id,[x,x,row,row],x===dest?undefined:[dest,dest,row,row]])
   }
   dest+=2
 }
 if(new Set([g.id,...change.map(e=>e[0])]).size!==change.length+1||grid.size!==change.length){
   issue('inspect-unexpected-cells',g.id);return
 }
 const occupied=new Set()
 for(const {area:[x1,x2,y1,y2]} of grid.values()){
   if(x1>x2||y1>y2||x2>3||y2>6){issue('invalid-grid-area',g.id);return}
   for(let x=x1;x<=x2;x++)for(let y=y1;y<=y2;y++){
     const key=x+','+y
     if(occupied.has(key)){issue('overlapping-cells',g.id);return}
     occupied.add(key)
   }
 }
 const start=steps.length
 for(const [id,from,to] of change){
   const at=grid.get(id)?.area
   if(!at){issue('missing-cell',id);continue}
   if(to&&same(at,to)){skipped.push(id);continue}
   if(!same(at,from)){issue('cell-changed',id);continue}
   if(to)steps.push({action:'grid-cell',id,from,to})
 }
 const [a,b,c]=g.columnsFr
 if(a!==1||c!==1||![1,g.spacerFr].includes(b))issue('inspect-columns',g.id)
 else if(b===1)steps.push({action:'column-track',id:g.id,column:2,fromFr:1,toFr:g.spacerFr})
 else if(steps.length!==start)issue('premature-column-change',g.id)
 else skipped.push(g.id)
}
export function nativeBatchSchema(z){
 const id=z.string().regex(/^[a-z0-9_.:-]{1,128}$/i)
 const size=z.number().finite().positive().max(100000)
 const scope=z.object({siteId:z.string().uuid(),pageId:id,tabId:id,device:z.enum(['desktop','tablet','mobile']),width:size.int()}).strict()
 const style=z.tuple([z.enum(['H1','H2','H3','H4','H5','H6','P']),z.string().min(1).max(180),size,z.string().min(1).max(80),z.string().min(1).max(24)])
 const plain=z.string().min(1).max(3200).regex(/^[^\x00-\x1f\x7f\u2028\u2029<>]+$/u)
 const changes=z.array(z.object({id,before:plain,after:plain,style}).strict()).max(100)
 const texts=z.array(z.object({id,value:z.union([plain,z.literal('')]),style,singleStyle:z.boolean()}).strict()).max(100)
 const pair=z.tuple([id,id]), track=size.int().max(100)
 const cell=z.object({id,area:z.tuple([track,track,track,track])}).strict()
 const gallery=z.object({id,title:id,intro:id,leadId:id.optional(),autoRows:z.boolean(),complete:z.boolean(),
    pairs:z.tuple([pair,pair,pair]),cells:z.array(cell).max(80),columnsFr:z.tuple([size,size,size]),
    spacerFr:z.number().min(.01).max(.2).default(.02)}).strict()
 const pos=z.number().finite(),box=z.tuple([pos,pos,size,size])
 const editor=z.object({id,selectedId:id,value:plain,field:box,overlay:box,focused:z.boolean(),visibleCount:z.number().int().nonnegative()}).strict()
 const cycle=z.array(z.object({id,section:id.optional(),before:box,after:box,during:box.optional(),neighbors:z.boolean().optional(),areaSame:z.boolean().optional(),sameText:z.boolean(),sameStyle:z.boolean()}).strict()).min(1).max(180)
 return {target:scope,observed:scope,changes:changes.optional(),texts:texts.optional(),gallery:gallery.optional(),cycles:z.array(cycle).max(2).optional(),editor:editor.optional()}
}

