import {createHash} from 'node:crypto';
export const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const kinds={
 news:['author','publishedAt'],product:['price','sku'],case:['client','result'],team:['role','bio'],editorial:[]
};
export function classify(text){
 for(const [kind,re] of [['team',/\b(team|staff|members?)\b|团队/i],['product',/\b(products?|shop|sku|price)\b|产品|商品/i],['case',/\b(case stud(y|ies)|portfolio|cases?)\b|案例/i],['news',/\b(news|blog|articles?|opinion|feature)\b|新闻|文章/i]])if(re.test(text))return kind;
 return 'editorial';
}
export function schema(collectionId,types){
 const names={title:'TEXT',page:'TEXT',kind:'TEXT',position:'NUMBER',heading:'TEXT',body:'TEXT',image:'IMAGE',alt:'TEXT',link:'URL',label:'TEXT',slug:'TEXT',seoTitle:'TEXT',seoDescription:'TEXT',publishedAt:'DATE'};
 for(const k of types)for(const f of kinds[k])names[f]??='TEXT';
 return {collectionId,displayName:collectionId,displayField:'title',publicRead:false,fields:Object.entries(names).map(([key,type])=>({key,type,displayName:key})),dryRun:true};
}
export function compile(pages,{collectionId,pageIds={},categories={}}){
 const items=[],routes=[],types=new Set(),keys=new Set();
 for(const page of pages){
  const p=page.source||page;
  const route=p.hash||'Home';
  if(keys.has(route))throw Error('重复路由 '+route);keys.add(route);
  let group,section='',n=0;
  const tasks=[];
  for(const [index,b] of p.blocks.entries()){
   if(!/^(h[1-6]|p|li|blockquote|figcaption|img|a|button|video|iframe|div|span)$/.test(b.tag))continue;
   if(!group||/^h[1-6]$/.test(b.tag)||(['img','a','button'].includes(b.tag)&&group.parts.some(x=>x.tag===b.tag))){
    if(/^h[12]$/.test(b.tag))section=b.text;
    const kind=Object.hasOwn(categories,route)?categories[route]:classify(route+' '+section);
    types.add(kind);
    const id='slot-'+digest([route,++n]).slice(0,20);
    group={id,kind,parts:[]};tasks.push(group);
   }
   group.parts.push({index,...b});
  }
  for(const [i,t] of tasks.entries()){
   const h=t.parts.find(b=>/^h/.test(b.tag)),img=t.parts.find(b=>b.tag==='img'),link=t.parts.find(b=>b.tag==='a'||b.tag==='button');
   const body=t.parts.filter(b=>!/^h|^(a|button|img|video|iframe)$/.test(b.tag)).map(b=>b.text).filter(Boolean).join('\n');
   const heading=h?.text||'',title=(heading||body||link?.text||img?.alt||route).slice(0,140);
   const data={title,page:route,kind:t.kind,position:i+1,heading,body,slug:t.id,seoTitle:title,seoDescription:body.slice(0,155)};
   if(img?.alt)data.alt=img.alt;
   if(link?.text)data.label=link.text;
   if(/^https:\/\//i.test(link?.url))data.link=link.url;
   t.slots=[heading&&'heading',body&&'body',img&&'image',link&&'button'].filter(Boolean);
   if(img)t.asset=img.url;
   if(link?.url?.startsWith('#'))t.destination=link.url.slice(1);
   if(t.parts.some(b=>['video','iframe'].includes(b.tag)))t.needsPlayer=true;
   t.indices=t.parts.map(b=>b.index);delete t.parts;
   items.push({id:t.id,data});
  }
  routes.push({route,pageId:Object.hasOwn(pageIds,route)?pageIds[route]:undefined,tasks});
 }
 if(!items.length||items.length>2000)throw Error('内容为空或超过 2000 个区块');
 return {version:1,collection:schema(collectionId,types),items,routes};
}
export function profile(nodes){
 const shape=nodes.map(({key,type,role})=>({key,type,role}));
 const roles={};
 for(const n of nodes)if(n.role)(roles[n.role]??=[]).push(n.key);
 return {shape,roles,fingerprint:digest(shape)};
}
export function fill(nodes,record,fields={},media={}){
 const p=profile(nodes),changes=[],missing=[];
 for(const [role,keys] of Object.entries(p.roles)){
  for(const key of keys){
   const field=Object.hasOwn(fields,key)?fields[key]:keys.length===1?({heading:'heading',body:'body',image:'image',button:'label'})[role]:null;
   if(!field||!Object.hasOwn(record,field)||typeof record[field]!=='string'||!record[field].trim()){missing.push(key);continue}
   const value=record[field];
   if(role==='image'){
    const uri=media[field]||value.match(/^wix:image:\/\/v1\/([\w~.-]+)\//)?.[1]||value.match(/^https:\/\/static\.wixstatic\.com\/media\/([\w~.-]+)/)?.[1];
    if(typeof uri!=='string'||!/^[\w~.-]+$/.test(uri)){missing.push(key);continue}
    changes.push({key,role,uri,alt:String(record.alt??record.title??'')});
   }else if(role==='button'){
    if(!/^https:\/\/[^\s]+$/i.test(record.link||'')){missing.push(key);continue}
    changes.push({key,role,value,url:new URL(record.link).href});
   }else changes.push({key,role,value});
  }
 }
 return {changes,missing};
}
export function layout(items,columns,rows){
 if(!Number.isInteger(columns)||!Number.isInteger(rows)||columns<1||rows<1||items.length>columns*rows||new Set(items).size!==items.length)throw Error('网格空间不足或组件重复');
 return items.map((id,i)=>{const rowStart=Math.floor(i/columns)+1,columnStart=i%columns+1;
 return {id,area:{rowStart,rowEnd:rowStart+1,columnStart,columnEnd:columnStart+1}}});
}
export function mapExisting(plan,inventories,rows=[]){
 const normal=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]/gu,'');
 const items=new Map(plan.items.map(r=>[r.id,r.data]));
 const candidates=(values,key)=>{
 const exact=values.filter(v=>v.text===key);
 return (exact.length?exact:values.filter(v=>key.length>=8&&v.text.includes(key))).map(v=>v.id);
 };
 for(const r of plan.routes){
 const inv=inventories.find(x=>x.pageId===r.pageId);
 if(inv&&inv.siteId!==plan.collection.siteId)throw Error('组件索引站点不符');
 const nodes=(inv?.nodes||[]).filter(n=>n.role).map(n=>({id:n.id,text:normal(n.label)}));
 const entries=rows.filter(x=>normal(x.data.page)===normal(r.route)).flatMap(x=>[x.data.heading,x.data.body].map(text=>({id:x.id,text:normal(text)})));
 for(const t of r.tasks){
 const d=items.get(t.id);
 const probes=[d.heading,d.body?.split('\n')[0],d.label].map(normal).filter(x=>x.length>2);
 const matches=list=>[...new Set(probes.flatMap(key=>candidates(list,key)))];
 t.existing={components:matches(nodes),records:matches(entries)};
 }
 }
}
