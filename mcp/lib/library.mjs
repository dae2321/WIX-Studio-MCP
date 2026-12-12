import {registerReview} from './review.mjs';
import {extract,media} from './importer.mjs';
import {bindings} from './bindings.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export const types={heading:/RichText|Heading/i,text:/RichText|TextComponent/i,image:/Image/i,button:/Button/i,repeater:/Repeater/i,container:/Container|Box/i};
export const templates={
 news:['title','publishedAt','cover','summary','body'],
 product:['title','cover','priceLabel','description','buyUrl'],
 case:['title','client','cover','challenge','solution','result']
};
export function detail({kind,collectionId,datasetId,locales,defaultLocale}){
 if(!locales.includes(defaultLocale)||new Set(locales).size!==locales.length)throw Error('语言配置错误');
 const names=templates[kind],suffix=l=>l===defaultLocale?'':'_'+l.replaceAll('-','_');
 const fields=['slug',...locales.flatMap(l=>[...names,'seoTitle','seoDescription'].map(n=>n+suffix(l)))].map(key=>({key,type:/^cover(_|$)/.test(key)?'IMAGE':/^buyUrl(_|$)/.test(key)?'URL':'TEXT'}));
 const elements=names.map(field=>({field,selector:kind+field[0].toUpperCase()+field.slice(1),component:field==='cover'?'image':field==='buyUrl'?'button':'text'}));
 const code=`import wixWindowFrontend from 'wix-window-frontend';
import wixSeoFrontend from 'wix-seo-frontend';
$w.onReady(function () {
 const ds=$w('#${datasetId}');
 ds.onReady(async function () {
  const row=ds.getCurrentItem();
  if(!row || !row._id) return;
  const suffix=${JSON.stringify(Object.fromEntries(locales.map(l=>[l,suffix(l)])))}[wixWindowFrontend.multilingual.currentLanguage] || '';
  const value=k=>row[k+suffix] || row[k] || '';
  for(const {field,selector,component} of ${JSON.stringify(elements)}) {
   const el=$w('#'+selector), v=value(field);
   if(!v || (component==='button' && !/^https:\\/\\//i.test(v))) { el.collapse(); continue; }
   if(component==='image') { el.src=v; el.alt=String(value('title')); }
   else if(component==='button') el.link=v;
   else el.text=String(v);
   el.expand();
  }
  await wixSeoFrontend.setTitle(String(value('seoTitle')||value('title')));
  if(value('seoDescription')) await wixSeoFrontend.setMetaTags([{name:'description',content:String(value('seoDescription'))}]);
 });
});`;
 return {kind,collectionId,route:'/'+kind+'/{slug}',datasetId,fields,elements,code,writes:false,requires:['Wix CMS dynamic item page + dataset','Unique slug','Wix Multilingual enabled for translated fields','Check SEO and preview per locale']};
}
export function registerLibrary({tool,z,state,official,site,activeSite,execute,uiPage,ensureFrame,save,dsEval,FS_HELPERS}){
 registerReview({tool,z,site,state,official});
 const id=z.string().min(1).max(150),selector=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),siteId=z.string().uuid(),dryRun=z.boolean().default(true),pageId=id;
 const locale=z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/);
 tool('wix_extract_html','离线解析本地 HTML，可信文件可开启 render 执行内联脚本，routes 传 hash 名。',{file:z.string(),render:z.boolean().default(false),routes:z.array(z.string().max(100)).min(1).max(30).default(['']),channel:z.enum(['chrome','msedge']).default('chrome')},extract);
 tool('wix_media_batch','批量上传 JPG PNG WebP，先预检，再传 expectedHashes。省略 files 查看本站本地上传索引。',{siteId,files:z.array(z.string()).min(1).max(30).optional(),expectedHashes:z.array(z.string()).optional(),dryRun},a=>{
 if(site()&&site()!==a.siteId)throw Error('站点不符');
 return media(a,state,official);
 });
 tool('wix_detail_template','新闻、产品、案例的动态页字段、组件与多语言 SEO Velo 代码，不写站点。',{kind:z.enum(['news','product','case']),collectionId:selector,datasetId:selector,locales:z.array(locale).min(1).max(20),defaultLocale:locale},detail);
 tool('wix_seo_patch','当前页面 SEO 条件更新，先预检，传回 token 后写入。',{pageId,siteId,title:z.string().trim().min(1).max(200),description:z.string().trim().min(1).max(500),token:id.optional(),dryRun},async a=>{
 if(await activeSite()!==a.siteId)throw Error('站点不符');
 const before=await execute('seoRead',a),after={pageTitleSEO:a.title,descriptionSEO:a.description};
 const token=hash([a.siteId,a.pageId,before,after]);
 if(a.dryRun)return {before,after,token};
 if(a.token!==token)throw Error('SEO 预检已失效');
 const backupId=save(a.siteId,a.pageId,'seo',before);
 try{return {backupId,...await execute('seoWrite',{...a,before,after})}}catch(e){throw Error(e.message+' backupId '+backupId)}
 });
 const dir=path.join(state,'native-templates');
 tool('wix_native_template','将当前页面原生区块或组件登记为可复用模板，或在原页面复制模板。',{pageId,siteId,name:selector,action:z.enum(['capture','inspect','instantiate']),sourceId:id.optional(),parentId:id.optional(),token:id.optional(),dryRun},async a=>{
 if(await activeSite()!==a.siteId)throw Error('站点不符');
 const file=path.join(dir,hash([a.siteId,a.pageId,a.name])+'.json');
 if(a.action==='capture'){
 const tree=await execute('tree',a);
 const src=tree.find(t=>t.id===a.sourceId);
 if(!src||!/Section|Container|Text|Button|Image|Repeater|Stack|Gallery/i.test(src.type))throw Error('无效模板');
 fs.mkdirSync(dir,{recursive:true});
 const record={name:a.name,pageId:a.pageId,siteId:a.siteId,src};
 if(!a.dryRun)fs.writeFileSync(file,JSON.stringify(record),{flag:'wx'});
 return {...record,dryRun:a.dryRun};
 }
 const record=JSON.parse(fs.readFileSync(file));
 if(a.action==='inspect')return record;
 const request={pageId:a.pageId,sourceId:record.src.id,parentId:a.parentId};
 const plan=await execute('clone',request);
 if(plan.type!==record.src.type)throw Error('模板类型已变更');
 const token=hash([record,request,plan]);
 if(a.dryRun)return {...plan,token};
 if(token!==a.token)throw Error('先重新预检');
 if(await activeSite()!==a.siteId)throw Error('站点不符');
 return execute('clone',{...request,confirm:true,expectedChildren:plan.existing});
 });
 const mapping=z.object({collectionId:selector,repeaterId:selector,sort:selector.default('title'),limit:z.number().int().min(1).max(1000).default(100),fields:z.array(z.object({selector,field:selector,property:z.enum(['text','alt','label','link','src'])})).min(1)});
 tool('wix_binding_apply','在现有页面文件安装 Repeater 或动态详情 Velo，保留其他代码，预检后核对 token。',{
 siteId,pageId:selector,dryRun,token:id.optional(),binding:mapping.optional(),
 detail:z.object({kind:z.enum(['news','product','case']),collectionId:selector,datasetId:selector,locales:z.array(locale).min(1).max(20),defaultLocale:locale}).optional()
 },async a=>{
 if(!!a.binding===!!a.detail||await activeSite()!==a.siteId)throw Error('需指定本站一个绑定方案');
 const file='pages/'+a.pageId+'.js';
 const code=a.binding?bindings(a.binding).code:detail(a.detail).code;
 const key=a.binding?'repeater-'+a.binding.repeaterId:'detail';
 const prefix=FS_HELPERS+'\nconst file='+JSON.stringify(file)+';const current=()=>{if(ds.pages.getCurrentPageId()!=='+JSON.stringify(a.pageId)+')throw Error("页面已改变")};current();const d=await __resolve(file);const text=String(await __fs.readFile(d));';
 const before=await dsEval(prefix+'return text;');
 const after=mergeCode(before,key,code);
 const token=hash([a.siteId,file,before,after]);
 if(a.dryRun||before===after)return {file,code,changed:before!==after,token,dryRun:a.dryRun};
 if(a.token!==token||await activeSite()!==a.siteId)throw Error('代码预检已失效');
 const backupId=save(a.siteId,a.pageId,'binding',{path:file,content:before});
 try{
 const verified=await dsEval(prefix+'if(text!=='+JSON.stringify(before)+')throw Error("代码已变更");current();const next='+JSON.stringify(after)+';await __fs.writeFile(__fs.getVirtualDescriptor(file),next);await __fs.flush();current();return String(await __fs.readFile(await __resolve(file)))===next;');
 return {file,verified,backupId,previewRequired:true};
 }catch(e){throw Error(e.message+' backupId '+backupId)}
 });
 tool('wix_native_insert','从已打开的 Wix 添加面板拖入原生组件。传唯一 data-hook 和当前窗口落点，回读新增组件。Repeater 可附带 Velo 映射。',{
 pageId,siteId,kind:z.enum(Object.keys(types)),hook:z.string().regex(/^[a-zA-Z0-9_.:-]+$/),x:z.number().int().positive(),y:z.number().int().positive(),dryRun,token:id.optional(),
 binding:mapping.optional()
 },async a=>{
 if(await activeSite()!==a.siteId)throw Error('站点不符');
 if(a.binding&&a.kind!=='repeater')throw Error('仅重复器支持映射');
 const binding=a.binding?bindings(a.binding):undefined;
 const page=await uiPage(),item=page.locator('[data-hook="'+a.hook+'"]:visible');
 if(await item.count()!==1)throw Error('请先打开添加面板并确认唯一组件卡片');
 const frame=await (await ensureFrame()).frameElement(); const box=await item.boundingBox(),target=await frame.evaluate((el,{x,y})=>document.elementFromPoint(x,y)===el?el.tagName:null,{x:a.x,y:a.y});
 if(!box||target!=='IFRAME')throw Error('落点必须位于可见画布 iframe');
 const before=await execute('tree',a);
 const token=hash([{...a,dryRun:true,token:null},box,before]);
 if(a.dryRun)return {box,target,token,binding};
 if(token!==a.token||await activeSite()!==a.siteId)throw Error('重新预检');
 const snapshotId=save(a.siteId,a.pageId,'tree',before);
 try{
 const mouse=page.mouse;
 await mouse.move(box.x+box.width/2,box.y+box.height/2);
 await mouse.down();
 try{await mouse.move(a.x,a.y,{steps:30});await page.waitForTimeout(350)}finally{await mouse.up()}
 const ids=new Set(before.map(x=>x.id));
 let added=[];
 for(let n=0;n<12;n++){
 await page.waitForTimeout(400);
 added=(await execute('tree',a)).filter(t=>!ids.has(t.id));
 if(added.some(t=>types[a.kind].test(t.type)))break;
 }
 const matches=added.filter(t=>types[a.kind].test(t.type));
 return {snapshotId,added,verified:matches.length===1,created:matches.length===1?matches[0].id:null,binding,bindingApplied:false,saved:false};
 }catch(e){throw Error('先检查画布，勿直接重试 '+snapshotId+' '+e.message)}
 });
}
export function mergeCode(before,key,code){
 const start='// WixStudio '+key+' begin',end='// WixStudio '+key+' end';
 const a=before.indexOf(start),b=before.indexOf(end);
 if(a!==before.lastIndexOf(start)||b!==before.lastIndexOf(end)||(a<0)!==(b<0)||a>=0&&b<a)throw Error('绑定标记不完整或重复');
 const rest=a<0?before:before.slice(0,a)+before.slice(b+end.length);
 const name='wixStudio'+hash(key).slice(0,10);
 if(rest.includes(name))throw Error('绑定变量冲突');
 const body=code.replace(/\b(wixData|wixSeoFrontend|wixWindowFrontend)\b(?= from |\.)/g,m=>name+m);
 const block=[start,body.trim(),end].join('\n');
 return a<0?before+'\n'+block+'\n':before.slice(0,a)+block+before.slice(b+end.length);
}
