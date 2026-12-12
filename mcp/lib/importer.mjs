import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright-core';
const digest=b=>createHash('sha256').update(b).digest('hex');
function local(file,ext,max){
 if(!path.isAbsolute(file)||!ext.test(file)||/^[/\\]{2}/.test(file))throw Error('请输入本地绝对路径');
 const s=fs.lstatSync(file);
 if(!s.isFile()||s.size>max)throw Error('文件类型或大小不符');
 return fs.readFileSync(file);
}
export function readHTML(file){return local(file,/\.html?$/i,4e6).toString('utf8')}
export async function extract({file,render=false,routes=[''],channel='chrome',widths=[],discover=false},source){
 const html=source??readHTML(file);
 const browser=await chromium.launch({channel,headless:true});
 try{
 const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,offline:true});
 await ctx.route('**/*',r=>r.abort());
 const page=await ctx.newPage(),pages=[];
 page.setDefaultTimeout(5000);
 const base='https://offline.invalid/';
 await page.route(base,r=>r.request().isNavigationRequest()&&r.request().frame()===page.mainFrame()?r.fulfill({contentType:'text/html; charset=utf-8',headers:{'Content-Security-Policy':"default-src 'none'; script-src "+(render?"'unsafe-inline'":"'none'")+"; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-src 'none'"},body:html}):r.abort());
 const queue=new Set(routes);
 for(const hash of queue){
 if(widths.length)await page.setViewportSize({width:widths[0],height:900});
 await page.goto('about:blank');
 await page.goto(base+'#'+encodeURIComponent(hash),{waitUntil:'domcontentloaded'});
 const result=await page.evaluate(()=>{
 const root=document.querySelector('main')||document.body;
 const blocks=Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,figcaption,a,img,video,iframe,button,div,span')).filter(e=>!e.matches('div,span')||!e.children.length).map(e=>({
 tag:e.localName,text:(e.innerText||'').trim(),url:e.getAttribute('href')||e.getAttribute('src')||undefined,alt:e.getAttribute('alt')||undefined
 })).filter(b=>b.text||b.url);
 return {title:document.title,lang:document.documentElement.lang,description:document.querySelector('meta[name=description]')?.content,links:[...new Set(Array.from(document.links,a=>a.getAttribute('href')).filter(Boolean))],blocks};
 });
 if(JSON.stringify(result).length>400000)throw Error('页面过大，请分段提取');
 if(discover&&hash===''){
 const nav=await page.evaluate(()=>Array.from(document.querySelectorAll('nav a[href^="#"],header a[href^="#"],#nav a[href^="#"]'),a=>a.hash.slice(1)));
 for(const name of nav){
 if(!name||name.length>100)continue;
 try{queue.add(decodeURIComponent(name))}catch{}
 if(queue.size>31)throw Error('导航超过 30 项，请显式传 routes');
 }
 }
 if(widths.length){
 result.viewports=[];
 for(const width of widths){
 await page.setViewportSize({width,height:900});
 result.viewports.push(await page.evaluate(async()=>{
 await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 const w=document.documentElement.clientWidth;
 const overflow=[...document.querySelectorAll('header,nav,main *,footer')].filter(e=>{
 const r=e.getBoundingClientRect();return r.width>0&&(r.left< -1||r.right>w+1)
 }).slice(0,10).map(e=>({tag:e.localName,text:(e.innerText||'').slice(0,50)}));
 return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,overflow};
 }));
 }
 }
 pages.push({hash,...result});
 }
 return pages;
 }finally{await browser.close()}
}
export function photo(file){
 const bytes=local(file,/\.(jpeg|jpg|png|webp)$/i,20*1024*1024);
 const mimeType=bytes.subarray(0,3).toString('hex')==='ffd8ff'?'image/jpeg':bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'image/png':bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'?'image/webp':null;
 if(!mimeType||mimeType.split('/')[1]!==path.extname(file).slice(1).toLowerCase().replace(/^jpg$/,'jpeg'))throw Error('图片签名不匹配');
 return {bytes,hash:digest(bytes),fileName:path.basename(file),mimeType,sizeInBytes:String(bytes.length)};
}
export async function media({siteId,files,dryRun=true,expectedHashes},state,official,put=fetch){
 const dir=path.join(state,'media-index',siteId);
 const read=h=>{const p=path.join(dir,h+'.json');return fs.existsSync(p)?JSON.parse(fs.readFileSync(p)):null};
 if(!files)return fs.existsSync(dir)?fs.readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)).map(n=>read(n.slice(0,-5))):[];
 const plan=files.map(f=>{const {bytes,...meta}=photo(f);return meta});
 const hashes=plan.map(m=>m.hash);
 if(!dryRun&&JSON.stringify(hashes)!==JSON.stringify(expectedHashes))throw Error('先预检并核对文件哈希');
 const results=[];
 for(const [i,m] of plan.entries()){
 const existing=read(m.hash);
 if(existing||hashes.indexOf(m.hash)!==i){results.push({...m,existing,duplicateOf:hashes.indexOf(m.hash)});continue}
 if(dryRun){results.push(m);continue}
 fs.mkdirSync(dir,{recursive:true});
 const dest=path.join(dir,m.hash+'.json');
 fs.writeFileSync(dest,JSON.stringify({...m,status:'pending'}),{flag:'wx'});
 let sent=false;
 try{
 const {bytes,hash,...body}=photo(files[i]);
 if(hash!==m.hash)throw Error();
 const response=await official.officialCall('CallWixSiteAPI',{siteId,method:'POST',url:'https://www.wixapis.com/site-media/v1/files/generate-upload-url',body,reason:'Upload selected local image to Wix Media Manager',sourceDocUrl:'https://dev.wix.com/docs/api-reference/assets/media/media-manager/files/generate-file-upload-url'});
 if(response.isError)throw Error();
 const url=new URL(JSON.parse(response.content[0].text.replace(/^Wix Site API call successful:\s*/,'')).uploadUrl);
 if(url.protocol!=='https:'||!/(^|\.)(wixapis\.com|wix\.com|wixmp\.com|wixstatic\.com)$/i.test(url.hostname))throw Error();
 sent=true;
 const r=await put(url,{method:'PUT',body:bytes,headers:{'Content-Type':m.mimeType},redirect:'error',signal:AbortSignal.timeout(60000)});
 if(!r.ok)throw Error();
 const {file}=await r.json();
 if(!file?.id)throw Error();
 const record={...m,id:file.id,status:'uploaded',url:file.url?.startsWith('https://static.wixstatic.com/')?file.url.split('?')[0]:undefined};
 fs.writeFileSync(dest,JSON.stringify(record));results.push(record);
 }catch{
 if(!sent)fs.unlinkSync(dest);
 results.push({...m,status:sent?'pending-check-media-manager':'preflight-failed'});break;
 }
 }
 return {dryRun,hashes,results,processed:results.length,total:files.length};
}
