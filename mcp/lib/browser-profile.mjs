import net from 'node:net';
import {createHash} from 'node:crypto';
import {localEndpoint} from './session.mjs';

const loopback=url=>/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/?$/.test(url||'');

// 默认通道是 Agent 内置浏览器：客户端授权了 WIX_EMBEDDED_CDP_URL 就直接用，
// 不必再额外设置 WIX_BROWSER_MODE。Edge 只在显式指定时启用。
export function profile(env, fallback){
 const rawAgent=env.WIX_AGENT||'generic';
 const agent=/^(workbuddy|workbuddy-ai|workbuddyai)$/i.test(rawAgent)?'workbuddy':rawAgent;
 const explicit=env.WIX_BROWSER_MODE;
 if(explicit==='iab'){
   // 宿主内置浏览器只由宿主控制：不要求也不推断任何 CDP 端点。
   if(agent==='codex')return {agent,mode:'iab',url:null,dedicated:false,source:'env',key:'codex-iab'};
   if(agent==='workbuddy')return {agent,mode:'iab',url:null,dedicated:false,source:'env',key:'workbuddy-iab'};
   throw Error('WIX_BROWSER_MODE=iab 仅用于已声明 WIX_AGENT=codex 或 WIX_AGENT=workbuddy 的宿主内置浏览器');
 }
 if(explicit&&!['edge','embedded','cdp'].includes(explicit))throw Error('未知 WIX_BROWSER_MODE');
 const embedded=env.WIX_EMBEDDED_CDP_URL||'';
 const mode=explicit||(embedded?'embedded':localEndpoint(fallback)?'edge':'cdp');
 const url=mode==='embedded'?embedded:fallback;
 if(mode==='embedded'&&!loopback(url))
   throw Error('内置浏览器需要客户端授权的本机 WIX_EMBEDDED_CDP_URL（http://127.0.0.1:<端口>），不回退到 Edge；要用专用 Edge 请显式设 WIX_BROWSER_MODE=edge');
 if(mode==='edge'&&!localEndpoint(url))throw Error('专用 Edge 仅支持本机 9222');
 const u=new URL(url);
 if(mode==='embedded'&&!u.port)throw Error('需要显式端口');
 return {agent,mode,url,dedicated:mode==='edge',source:explicit?'env':embedded?'embedded':'default',key:u.host.replace(/^localhost:/,'127.0.0.1:')};
}

// Windows named pipe is released by the OS on process exit. Never transfer data.
// 拿不到锁时不再立刻报错：默认最多等 waitMs（20s，WIX_LOCK_WAIT_MS 可调）让别人先做完，
// 还是拿不到才抛错——并发写请求排队而不是互相甩失败（准确度优先）。
export async function reserve(key, {waitMs=Number(process.env.WIX_LOCK_WAIT_MS??20000)}={}){
 if(process.platform!=='win32')return ()=>{};
 const name='\\\\.\\pipe\\wix-studio-'+createHash('sha256').update(key).digest('hex').slice(0,24);
 const end=Date.now()+Math.max(0,waitMs);
 for(;;){
  const lock=net.createServer(socket=>socket.destroy());
  try{
   await new Promise((resolve,reject)=>{
    lock.once('error',reject);
    lock.listen(name,resolve);
   });
   lock.unref();
   return ()=>lock.close();
  }catch(e){
   try{lock.close()}catch{}
   if(e.code!=='EADDRINUSE')throw Error(e.code);
   if(Date.now()>=end)throw Error('另一 MCP 正在操作同一浏览器（已排队等待 '+Math.round(waitMs/1000)+'s 仍被占用），请稍后重试并重新核对页面');
   await new Promise(r=>setTimeout(r,120));
  }
 }
}
