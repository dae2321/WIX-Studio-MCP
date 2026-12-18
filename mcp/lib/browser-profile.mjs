import net from 'node:net';
import {createHash} from 'node:crypto';
import {localEndpoint} from './session.mjs';

const loopback=url=>/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/?$/.test(url||'');

// 默认通道是 Agent 内置浏览器：客户端授权了 WIX_EMBEDDED_CDP_URL 就直接用，
// 不必再额外设置 WIX_BROWSER_MODE。Edge 只在显式指定时启用。
export function profile(env, fallback){
 const agent=env.WIX_AGENT||'generic';
 const explicit=env.WIX_BROWSER_MODE;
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
export async function reserve(key){
 if(process.platform!=='win32')return ()=>{};
 const name='\\\\.\\pipe\\wix-studio-'+createHash('sha256').update(key).digest('hex').slice(0,24);
 const lock=net.createServer(socket=>socket.destroy());
 await new Promise((resolve,reject)=>{
   lock.once('error',e=>reject(Error(e.code==='EADDRINUSE'?'另一 MCP 正在操作同一浏览器，请等待后重新核对页面':e.code)));
   lock.listen(name,resolve);
 });
 lock.unref();
 return ()=>lock.close();
}