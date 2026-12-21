// Pure analysis of rendered, section-local boxes. No tab, credentials or DOM access.
import {validateRichText} from './guard.mjs'
import {textStructure} from './native-first.mjs'

const HOST_AGENTS=['codex','workbuddy']
export function useHostRoute(adapter,opts={}){
  const explicitDirect=adapter.source==='env'&&['edge','cdp'].includes(adapter.mode)
  return opts.browser==='iab'||(opts.browser==null&&HOST_AGENTS.includes(adapter.agent)&&!opts.startEdge&&adapter.mode!=='embedded'&&!explicitDirect)
}
export function offlineTool(name,args,adapter){
  return ['wix_codex_iab','wix_workbuddy_iab','wix_iab_snapshot','wix_iab_actions','wix_native_batch','wix_responsive_review','wix_validate_rich_text','wix_browser_status'].includes(name) ||
    (name==='wix_start_here'&&useHostRoute(adapter,args))
}

const media = a=>a[1]==='IMG'||a[1]==='VIDEO'
const lines = a=>a[7]>0?Math.round(a[5]/a[7]):0
function unique(rows,key,what){
  const ids=new Set(rows.map(key))
  if(ids.size!==rows.length)throw Error('Duplicate '+what+' identifier')
  return ids
}

function inspect(section,limit){
  const {width,height,id,items,blankMedia=[]}=section
  const used=unique(items,a=>a[0],'element')
  const blank=new Set(blankMedia)
  for(const k of blank){
    if(!used.has(k)||!items.some(a=>a[0]===k&&media(a)))throw Error('Unknown media in '+id)
  }
  const flags=[], desktop=width>=960, phone=width<=limit
  const issue=(code,...ids)=>flags.push({code,ids})
  const content=items.filter(a=>!blank.has(a[0]))
  if(!content.length)issue('no-visible-content',id)
  if(blank.size)issue('blank-media',...blank)
  for(const a of content){
    const [key,kind,x,y,w,h,font,,count,overflow]=a
    if(overflow||x< -2||x+w>width+2||y< -2||y+h>height+2)issue('overflow',key)
    if(!media(a)&&count&&font>0&&font<14&&phone)issue('small-text',key)
    if(kind==='P'&&phone&&w<140&&lines(a)>=3)issue('narrow-copy',key)
  }
  const sorted=content.slice().sort((a,b)=>a[3]-b[3])
  for(let i=0;i<sorted.length;i++){
    const a=sorted[i]
    for(let j=i+1;j<sorted.length;j++){
      const b=sorted[j]
      if(b[3]>=a[3]+a[5]-2)break
      const ix=Math.min(a[2]+a[4],b[2]+b[4])-Math.max(a[2],b[2])
      const iy=Math.min(a[3]+a[5],b[3]+b[5])-b[3]
      if(ix>2&&iy>2&&(!media(a)||!media(b))){
        issue(media(a)||media(b)?'check-text-on-media':'overlap',a[0],b[0])
      }
    }
  }
  const text=content.filter(a=>!media(a))
  const chars=text.reduce((sum,a)=>sum+a[8],0)
  if(desktop&&text.length>=3&&content.length&&
      (Math.max(...content.map(a=>a[2]+a[4]))<=width*.58||Math.min(...content.map(a=>a[2]))>=width*.42))issue('single-sided',id)
  const prose=text.filter(a=>a[1]==='P'&&a[8]>=95)
  if(prose.length>=3&&chars>=460)issue('dense-copy',...prose.map(a=>a[0]))
  const groups=[]
  for(const a of content.filter(a=>a[1]==='IMG').sort((a,b)=>a[3]-b[3])){
    const group=groups.find(g=>Math.abs(g[0][3]-a[3])<9)
    if(group)group.push(a)
    else groups.push([a])
  }
  const pairs=[]
  for(const group of groups){
    if(!phone||group.length<3||group.some(a=>a[4]>=144))continue
    group.sort((a,b)=>a[2]-b[2])
    const match=group.map(a=>{
      const below=text.filter(b=>b[1]==='P'&&b[3]>=a[3]+a[5]-2&&b[3]-a[3]-a[5]<=38&&
        b[4]<=a[4]*1.4&&Math.abs(b[2]+b[4]/2-a[2]-a[4]/2)<a[4]*.33)
      return below.length===1?[a[0],below[0][0]]:null
    })
    // A row of icons without captions is not evidence of a broken gallery.
    if(!match.some(Boolean))continue
    issue('tight-gallery',...group.map(a=>a[0]))
    if(match.every(Boolean)&&new Set(match.map(p=>p[1])).size===match.length)pairs.push(match)
  }
  return {id,width,height,chars,count:items.length,issueCount:flags.length,flags:flags.slice(0,35),pairs}
}

export function reviewNative({sections=[],changes=[],phoneMax=750}){
  if(!sections.length&&!changes.length)throw Error('Supply sections or native text changes')
  unique(sections,s=>s.id,'section')
  unique(changes,c=>c.id,'change')
  const results=sections.map(s=>inspect(s,phoneMax))
  const all=sections.flatMap(s=>s.items)
  const ids=new Set(all.map(a=>a[0]))
  const images=new Set(all.filter(media).map(a=>a[0]))
  const bad=[]
  for(const {id,html} of changes){
    const issues=validateRichText(html)
    const {blocks}=textStructure(html)
    if(sections.length&&!ids.has(id))issues.push('Missing component')
    if(images.has(id))issues.push('Expected text component')
    if(blocks.length!==1||!html.replace(/<[^>]+>|&nbsp;/gi,'').trim())issues.push('Expected one non-empty heading or paragraph')
    if(issues.length)bad.push({id,issues:[...new Set(issues)]})
  }
  return {mode:'offline',written:false,sections:results,issueCount:results.reduce((a,s)=>a+s.issueCount,0),
    checkedText:changes.length,rejected:bad,textReady:changes.length?bad.length===0:null}
}

export function reviewSchema(z){
  const id=z.string().regex(/^[a-z0-9_.:-]{1,128}$/i)
  const pos=z.number().finite(),size=pos.positive().max(1000000),nonneg=pos.nonnegative()
  const row=z.tuple([id,z.enum(['H1','H2','H3','H4','H5','H6','P','IMG','VIDEO']),pos,pos,size,size,nonneg,nonneg,nonneg.int(),z.boolean()])
  return {
    phoneMax:size.optional(),
    sections:z.array(z.object({id,width:size,height:size,items:z.array(row).max(300),blankMedia:z.array(id).max(120).optional()}).strict()).max(64).optional(),
    changes:z.array(z.object({id,html:z.string().min(1).max(12000)}).strict()).max(120).optional()
  }
}
