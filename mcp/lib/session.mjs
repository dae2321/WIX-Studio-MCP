import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

export function canonical(p){
 const s=String(p||'').replace(/\\/g,'/').replace(/^\.?\//,'').replace(/^src\//,'');
 if(!s||s.split('/').some(k=>k==='..'||k==='.')||s.includes('\0'))throw Error('无效 Wix 文件路径');
 return /^pages\/[^/]+\.js$/i.test(s)?'public/'+s:s;
}
export async function checkedWrite(w,resolve,p,before,next){
 const read=async()=>{
  let d;
  try{d=await resolve(p)}catch(e){if(String(e.message).startsWith('路径不存在:'))return null;throw e}
  if(d.directory)throw Error('目标是目录');
  return String(await w.readFile(d));
 };
 const current=await read();
 if(current===next)return {verified:true,unchanged:true};
 if(current!==before)throw Error('写入前内容已变化，已停止');
 let failure;
 try{await w.writeFile(w.getVirtualDescriptor(p),next);await w.flush?.()}catch(e){failure=e}
 for(let i=0;i<4;i++){
  if(i)await new Promise(r=>setTimeout(r,250));
  if(await read()===next)return {verified:true,unchanged:false,recovered:!!failure};
 }
 throw Error('代码回读不一致，禁止直接重试 '+p+' '+(failure?.message||''));
}
export function localEndpoint(url){
 return /^http:\/\/(localhost|127\.0\.0\.1):9222\/?$/.test(url);
}
export async function startDedicated(url){
 if(process.platform!=='win32'||!localEndpoint(url))throw Error('仅支持本机 9222 专用 Edge');
 const profile=path.join(process.env.USERPROFILE,'.wix-studio-mcp','edge-profile','User Data');
 const exe='C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
 if(!fs.existsSync(exe)||!fs.existsSync(path.join(profile,'Default')))throw Error('未找到专用 Edge 或已有配置');
 const child=spawn(exe,['--user-data-dir='+profile,'--remote-debugging-port=9222','--remote-debugging-address=127.0.0.1','--no-first-run','--no-default-browser-check','--start-minimized'],{detached:true,stdio:'ignore',windowsHide:true});
 await new Promise((ok,fail)=>{child.once('spawn',ok);child.once('error',fail)});
 child.unref();
 for(let i=0;i<30;i++){
  await delay(500);
  try{const r=await fetch(new URL('/json/version',url),{redirect:'error',signal:AbortSignal.timeout(600)});if(/^Edg\//.test((await r.json()).Browser))return}catch{}
 }
 throw Error('专用 Edge 启动后未就绪，请检查专用配置是否被占用');
}
export async function attach(url,dial,allow,start=startDedicated){
 try{return await dial(url)}catch(e){
 if(!allow||!localEndpoint(url)||!/ECONNREFUSED/.test(e.message))throw e;
 await start(url);
 return dial(url);
 }
}

// Track inactivity between serialized tool calls, never during one.
export function idleLease(release, ms, timer=setTimeout) {
 let handle, pending=Promise.resolve();
 return {
  async begin(){ clearTimeout(handle); await pending },
  end(){
   clearTimeout(handle);
   if(Number.isFinite(ms)&&ms>0&&ms<=2147483647){
    handle=timer(()=>{pending=Promise.resolve().then(release).catch(()=>{})},ms);
    handle.unref?.();
   }
  }
 };
}
export function mayStart(explicit, prior, policy){
 return explicit ?? (policy==='1'||(prior && policy!=='0'));
}
