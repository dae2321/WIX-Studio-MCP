import net from 'node:net';
import {createHash} from 'node:crypto';
import {localEndpoint} from './session.mjs';

const loopback=url=>/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/?$/.test(url||'');

// 通道由 WIX_AGENT 决定：WorkBuddy → 宿主内置浏览器（mcp__browser__*）；豆包 → 内置浏览器桥；
// 其它（含未设置）→ 默认专用 Edge（显式 WIX_BROWSER_MODE 仍可指定 edge/cdp/embedded）。
// 遗留配置里残留的 WIX_BROWSER_MODE=edge 不会把 WorkBuddy / 豆包会话切到 Edge 或别人的桥。
export function profile(env, fallback){
 const rawAgent=env.WIX_AGENT||'generic';
 const agent=/^(workbuddy|workbuddy-ai|workbuddyai)$/i.test(rawAgent)?'workbuddy'
  :/^(doubao|doubao-work|doubaowork)$/i.test(rawAgent)?'doubao':'generic';
 const explicit=env.WIX_BROWSER_MODE;
 // 显式指定别的通道（edge/cdp/embedded/iab/doubao）与 agent 冲突时直接拒绝，不静默忽略
 if(agent==='workbuddy'){
   if(explicit&&!['iab','edge','cdp','embedded'].includes(explicit))throw Error('WorkBuddy 会话不能使用 WIX_BROWSER_MODE='+explicit+'；宿主内置浏览器固定走 mcp__browser__*');
   return {agent,mode:'iab',url:null,dedicated:false,source:'agent',key:'workbuddy-iab'};
 }
 if(agent==='doubao'){
   if(explicit&&!['doubao','inapp','edge','cdp','embedded'].includes(explicit))throw Error('豆包会话不能使用 WIX_BROWSER_MODE='+explicit+'；豆包内置浏览器桥固定走 inapp-bridge');
   return {agent,mode:'inapp',url:null,dedicated:false,source:'agent',key:'doubao-inapp'};
 }
 if(explicit==='iab')throw Error('WIX_BROWSER_MODE=iab 仅用于 WIX_AGENT=workbuddy 的宿主内置浏览器');
 if(explicit==='doubao'||explicit==='inapp')throw Error('WIX_BROWSER_MODE='+explicit+' 仅用于 WIX_AGENT=doubao 的内置浏览器桥');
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
