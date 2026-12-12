import {AsyncLocalStorage} from 'node:async_hooks';
import {setTimeout as pause} from 'node:timers/promises';

const storage=new AsyncLocalStorage();
const limit=(v,fallback,low,high)=>Math.min(high,Math.max(low,Math.trunc(Number(v))||fallback));
export function budget(signal,fn,ms=limit(process.env.WIX_GATEWAY_BUDGET_MS,150000,5000,540000)){
  return storage.run({signal,end:Date.now()+ms},fn);
}
export function readOnly(name,args){
  if(name==='CallWixSiteAPI')return args?.method==='GET'||(args?.method==='POST'&&/^https:\/\/www\.wixapis\.com\/(?:wix-)?data\/v2\/items\/query(?:\?|$)/.test(args.url));
  return /^(?:Search|ReadFullDocs|ListWixSites|GetSiteContext|BrowseWixRESTDocsMenu|WixREADME|listTools)/.test(name);
}
export function remaining(){
  const ctx=storage.getStore();
  if(ctx?.signal?.aborted)throw Object.assign(Error('Wix 请求已取消'),{code:'CANCELLED'});
  const ms=ctx?ctx.end-Date.now():150000;
  if(ms<=0)throw Object.assign(Error('Wix 官方请求已超过总时限'),{code:'BUDGET'});
  return ms;
}
export async function stage(label,max,fn){
  const timeout=Math.min(max,remaining()),controller=new AbortController();
  const outer=storage.getStore()?.signal;
  let timer,cancel;
  const stop=new Promise((_,reject)=>{
    function abort(code){
      const err=Object.assign(Error(label+' '+code+' ('+timeout+' ms)'),{code});
      reject(err);controller.abort(err);
    }
    cancel=()=>abort('CANCELLED');
    timer=setTimeout(()=>abort('TIMEOUT'),timeout);
    outer?.addEventListener('abort',cancel,{once:true});
  });
  try{return await Promise.race([stop,fn({timeout,signal:controller.signal})])}
  finally{clearTimeout(timer);outer?.removeEventListener('abort',cancel)}
}
export async function gateway(name,args,{connect,discard,log,retryable,attempts,delay}){
  if(!storage.getStore())return budget(null,()=>gateway(name,args,{connect,discard,log,retryable,attempts,delay}));
  const safe=readOnly(name,args);
  const max=safe?limit(attempts??process.env.WIX_RETRY_MAX,2,1,5):1;
  const timeout=limit(process.env.WIX_OFFICIAL_TIMEOUT_MS,45000,1000,300000);
  for(let attempt=1;attempt<=max;attempt++){
    const started=Date.now();let phase='connect';
    try{
      remaining();
      const client=await connect();
      phase='request';
      const result=await stage(phase,timeout,options=>name==='listTools'?client.listTools(undefined,options):client.callTool({name,arguments:args||{}},undefined,options));
      log.info('official.done',{name,attempt,ms:Date.now()-started,isError:!!result.isError});
      return result;
    }catch(e){
      const code=e?.code||e?.cause?.code||e?.name||'unknown';
      const transient=retryable(e)||[-32001,'TIMEOUT','ETIMEDOUT','ECONNRESET','UND_ERR_CONNECT_TIMEOUT'].includes(code);
      discard();
      const retry=attempt<max&&transient&&code!=='CANCELLED';
      log.warn('official.attempt',{name,phase,code,attempt,ms:Date.now()-started,retry});
      if(!retry)throw Object.assign(Error('Wix '+phase+' '+code+'，第 '+attempt+' 次。'+(!safe&&phase==='request'?'写入状态未知，请按 ID 回查，勿重复提交。':'请检查授权、网络或官方服务。')),{code});
      const wait=delay??Math.min(4000,750*2**(attempt-1));
      if(remaining()<=wait+1000)throw Error('剩余时间不足，停止重试 '+phase+' '+code);
      await pause(wait,undefined,{signal:storage.getStore()?.signal??undefined});
    }
  }
}

