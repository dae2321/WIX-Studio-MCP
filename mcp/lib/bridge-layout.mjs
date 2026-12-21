import {wixAudit} from './codex-iab.mjs'
import {randomUUID} from 'node:crypto'
const snapshots=new Map()
export function readCanvas(site){
 const u=new URL(location.href)
 if(u.protocol!=='https:'||!u.hostname.endsWith('.editor.wix.com')||u.searchParams.get('metaSiteId')!==site)throw Error('站点不匹配')
 const frames=document.querySelectorAll('iframe[name="preview-frame"]')
 if(frames.length!==1)throw Error('无法唯一确定画布')
 const doc=frames[0].contentDocument
 const width=doc?.documentElement.clientWidth
 if(!width)throw Error('画布尚未就绪或不可读取')
 const rows=Array.from(doc.querySelectorAll('h1,h2,h3,p')).flatMap(n=>{
  const r=n.getBoundingClientRect()
  return r.width&&r.height?[[n.tagName,n.innerText.trim().slice(0,50),...[r.x,r.y,r.width,r.height].map(Math.round),n.scrollWidth>n.clientWidth+2]]:[]
 })
 return {width,rows,page:doc.location.pathname,scroll:[doc.defaultView.scrollX,doc.defaultView.scrollY]}
}
export async function bridgeLayout({siteId,compareTo},health,exec){
 const clients=(await health(800))?.clients?.filter(c=>c.site===siteId)||[]
 if(clients.length!==1)throw Error('目标站点必须有一个在线桥客户端，请核对豆包标签')
 const clientId=clients[0].id
 const result=await exec('('+readCanvas.toString()+')('+JSON.stringify(siteId)+')',12000,{mode:'top',site:siteId,clientId})
 const {rows,width,page,scroll}=JSON.parse(result.ok)
 if(!rows?.length||!width)throw Error('画布没有可检查的文字')
 const key=JSON.stringify([siteId,clientId,page,width,scroll])
 const now=Date.now()
 for(const [id,s] of snapshots)if(now-s.time>900000)snapshots.delete(id)
 const prev=snapshots.get(compareTo)
 if(compareTo&&prev?.key!==key)throw Error('基线失效或页面、标签、宽度、滚动位置变化，请重新采集')
 const report=wixAudit(rows,width,prev?.rows)
 const snapshotId=randomUUID()
 if(snapshots.size>=24)snapshots.delete(snapshots.keys().next().value)
 snapshots.set(snapshotId,{key,rows,time:now})
 return {snapshotId,width,...report}
}
