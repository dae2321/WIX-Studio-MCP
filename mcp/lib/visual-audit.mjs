import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright-core';
import {readHTML} from './importer.mjs';
export async function visual({file,channel='chrome',render=false,shots,threshold=35},state){
 const html=readHTML(file),dir=path.resolve(state,'visual',randomUUID());
 fs.mkdirSync(dir,{recursive:true});
 const browser=await chromium.launch({channel,headless:true});
 const results=[];
 try{
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block',acceptDownloads:false});
 await ctx.route('**/*',r=>r.abort());
 const cmp=await ctx.newPage();
 for(const [i,s] of shots.entries()){
 const stat=fs.lstatSync(s.actual);
 if(!path.isAbsolute(s.actual)||/^[/\\]{2}/.test(s.actual)||!/\.(jpe?g|png)$/i.test(s.actual)||!stat.isFile()||stat.size>1e7)throw Error('请输入本地 PNG/JPEG');
 const actual='data:image/'+(/png$/i.test(s.actual)?'png':'jpeg')+';base64,'+fs.readFileSync(s.actual,'base64');
 const {width,height}=await cmp.evaluate(async src=>{const img=new Image();img.src=src;await img.decode();return {width:img.width,height:img.height}},actual);
 if(width<300||height<100||width*height>6e6)throw Error('截图尺寸无效或超过 600 万像素');
 const view=await ctx.newPage();
 await view.setViewportSize({width,height});
 const url='https://offline.invalid/';
 await view.route(url,r=>r.request().isNavigationRequest()&&r.request().frame()===view.mainFrame()?r.fulfill({body:html,contentType:'text/html;charset=utf-8',headers:{'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src "+(render?"'unsafe-inline'":"'none'")+"; base-uri 'none';form-action 'none'"}}):r.abort());
 await view.goto(url+'#'+encodeURIComponent(s.route),{timeout:8000});
 await view.evaluate(y=>window.scrollTo(0,y),s.offset||0);
 const reference=path.join(dir,i+'-reference.png');
 const png=await view.screenshot({path:reference,animations:'disabled',timeout:10000});
 await view.close();
 const metrics=await cmp.evaluate(async({actual,ref,width,height,threshold})=>{
 const c=document.createElement('canvas');c.width=width;c.height=height;const g=c.getContext('2d',{willReadFrequently:true});
 async function decode(src){const img=new Image();img.src=src;await img.decode();g.fillStyle='#fff';g.fillRect(0,0,width,height);g.drawImage(img,0,0);return g.getImageData(0,0,width,height)}
 const a=await decode(actual),b=await decode(ref);let changed=0,error=0;const bands=Array(5).fill(0);
 for(let i=0;i<a.data.length;i+=4){
 const d=Math.max(...[0,1,2].map(j=>Math.abs(a.data[i+j]-b.data[i+j])));
 error+=d;
 if(d>threshold){changed++;bands[Math.floor(i/a.data.length*5)]++;a.data[i]=233;a.data[i+1]=24;a.data[i+2]=82}
 else for(let k=0;k<3;k++)a.data[i+k]=Math.round(210+a.data[i+k]*.17);
 }
 g.putImageData(a,0,0);
 return {changedPercent:+(100*changed/(width*height)).toFixed(2),meanMaxDelta:+(error/(width*height)).toFixed(2),bands,png:c.toDataURL().split(',')[1]};
 },{actual,ref:'data:image/png;base64,'+png.toString('base64'),width,height,threshold});
 const diff=path.join(dir,i+'-diff.png');
 fs.writeFileSync(diff,Buffer.from(metrics.png,'base64'));delete metrics.png;
 results.push({...s,width,height,reference,diff,...metrics});
 }
 fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(results,null,2));
 return {dir,threshold,results};
 }finally{await browser.close()}
}
