import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {extract,readHTML} from './importer.mjs';
import {scan,client} from './cms.mjs';

const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const norm=x=>String(x??'').normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const pending=/\b(?:placeholder|to be added|coming soon|not (?:yet )?uploaded|tbd|lorem ipsum)\b|待补充|占位|待添加/i;
export function review(pages,rows,{pageField='page',fields=['heading','body'],map={}}={}){
 const groups=new Map(),ids=new Set();
 for(const row of rows??[]){
  if(!row?.id||ids.has(row.id)||!row.data)throw Error('CMS 快照存在重复 ID 或缺少 data');
  ids.add(row.id);
  const page=norm(row.data[pageField]);
  if(!groups.has(page))groups.set(page,[]);
  groups.get(page).push(row);
 }
 const seen=new Set(),out=[];
 for(const p of pages){
  const key=norm(Object.hasOwn(map,p.hash)?map[p.hash]:p.hash);
  const items=key?groups.get(key)??[]:[];
  if(key)seen.add(key);
  const values=items.map(r=>({id:r.id,text:fields.map(k=>typeof r.data[k]==='string'?norm(r.data[k]):'').filter(Boolean)}));
  const unresolved=[],matches=[],placeholders=[];
  for(const [index,b] of p.blocks.entries()){
   if(pending.test(b.text))placeholders.push(index);
   if(!rows||!/^h[1-6]$|^(p|blockquote|li|figcaption)$/.test(b.tag)||!norm(b.text))continue;
   const text=norm(b.text);
   const exact=values.filter(r=>r.text.includes(text));
   const hits=(exact.length?exact:values.filter(r=>r.text.some(s=>text.length>=12&&s.includes(text)))).map(r=>r.id);
   if(hits.length===1)matches.push({index,id:hits[0]});
   else unresolved.push({index,reason:hits.length?'ambiguous':'no-match',ids:hits.slice(0,5),text:b.text.slice(0,120)});
  }
  const placeholderRows=items.filter(r=>Object.values(r.data).some(v=>typeof v==='string'&&pending.test(v))).map(r=>r.id);
  const overflow=(p.viewports||[]).filter(v=>v.scrollWidth>v.width+1||v.overflow.length).map(v=>v.width);
  const summary={page:p.hash,blocks:p.blocks.length,overflow,sourcePlaceholders:placeholders.length};
  if(rows)Object.assign(summary,{records:items.length,matched:matches.length,review:unresolved.length,placeholderRows});
  out.push({summary,placeholders,matches,unresolved,source:p});
 }
 return {pages:out,unmapped:rows?[...groups].filter(([k])=>!seen.has(k)).map(([page,v])=>({page,records:v.length})):[]};
}
function write(file,data){
 const tmp=file+'.'+randomUUID()+'.tmp';
 fs.writeFileSync(tmp,JSON.stringify(data),{flag:'wx',mode:0o600});
 fs.renameSync(tmp,file);
}
export async function runReview(a,{site,state,official,renderHTML=extract}){
 if(a.snapshot&&a.cms)throw Error('请选择快照或官方 CMS 一种来源');
 if(a.cms&&site()&&a.cms.siteId!==site())throw Error('CMS 站点不符');
 const source=readHTML(a.file);
 const options={render:a.render,channel:a.channel,widths:[...new Set(a.widths)],routes:a.routes??[''],discover:!a.routes&&a.render};
 const key=hash([1,options,source]);
 const dir=path.resolve(state,'reviews');
 fs.mkdirSync(dir,{recursive:true});
 const cache=path.join(dir,key+'.source.json');
 let pages,cacheHit=false;
 if(!a.refresh&&fs.existsSync(cache)){
  try{
   const c=JSON.parse(fs.readFileSync(cache,'utf8'));
   if(Array.isArray(c.pages)&&c.digest===hash(c.pages)){pages=c.pages;cacheHit=true}
  }catch{}
 }
 if(!pages){
  pages=await renderHTML(options,source);
  if(options.discover&&pages.length>1){
   const root=hash(pages[0].blocks);
   if(pages.slice(1).some(p=>hash(p.blocks)===root))pages.shift();
  }
  write(cache,{digest:hash(pages),pages});
 }
 let rows;
 if(a.snapshot){
  const f=a.snapshot;
  if(!path.isAbsolute(f)||/^[/\\]{2}/.test(f)||!f.endsWith('.json')||!fs.lstatSync(f).isFile()||fs.statSync(f).size>16000000)throw Error('请传本地 CMS JSON 快照绝对路径');
  const data=JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
  rows=Array.isArray(data)?data:data?.rows;
  if(!Array.isArray(rows)||rows.length>5000)throw Error('快照格式错误或超过 5000 条');
 }else if(a.cms)rows=await scan(client(official,a.cms.siteId),a.cms.collectionId,a.cms.maxItems);
 const report=review(pages,rows,a);
 const sourceType=a.cms?'official':a.snapshot?'snapshot':'none';
 const summary={sourceType,records:rows?.length,blocks:pages.reduce((n,p)=>n+p.blocks.length,0),pages:report.pages.map(p=>p.summary),unmapped:report.unmapped};
 const file=path.join(dir,hash([key,a.cms,sourceType,report])+'.report.json');
 write(file,{sourceType,cms:a.cms,checkedAt:new Date(),...report});
 return {...summary,cacheHit,report:file};
}
export function registerReview({tool,z,site,state,official}){
 const name=z.string().min(1).max(100);
 tool('wix_project_review','一次离线渲染参考 HTML、检查断点、按页比对 CMS 快照或官方记录。返回摘要及详细报告路径，不写站点。',{
 file:z.string(),render:z.boolean().default(false),refresh:z.boolean().default(false),channel:z.enum(['chrome','msedge']).default('chrome'),
 widths:z.array(z.number().int().min(320).max(2560)).min(1).max(6).default([1440,768,390]),routes:z.array(z.string().max(100)).min(1).max(30).optional(),
 snapshot:z.string().optional(),cms:z.object({siteId:z.string().uuid(),collectionId:z.string().regex(/^[\w/-]{1,100}$/),maxItems:z.number().int().min(1).max(5000).default(2000)}).optional(),
 pageField:name.default('page'),fields:z.array(name).min(1).max(10).default(['heading','body']),map:z.record(name).optional()
 },a=>runReview(a,{site,state,official}));
}
