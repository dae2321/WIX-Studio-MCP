import {budget} from './gateway.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from './log.mjs';
import { serial } from './guard.mjs';
const ctx=new AsyncLocalStorage();
export function ok(data) {
  return {content:[{type:'text',text:JSON.stringify(data,null,2)??'null'}]};
}
export function fail(error) {
  return {isError:true,content:[{type:'text',text:'ERROR: '+String(error?.message??error)}]};
}
export function wrapTools(server, lease, acquire) {
  const orig=server.tool.bind(server),queue=serial(),registered=new Set();
  server.tool=function(name,...rest){
    const handler=rest.at(-1);
    if(typeof handler!=='function')return orig(name,...rest);
    registered.add(name);
    rest[rest.length-1]=async(...args)=>queue(()=>ctx.run({tool:name},async()=>{
      await lease?.begin();
      const start=Date.now();
      let success=false,unlock;
      try{
        if(args.at(-1)?.signal?.aborted)throw Error('任务排队时已取消');
        if(!/^wix_(auth_|official_|browser_status$)/.test(name))unlock=await acquire?.();
        const out=await budget(args.at(-1)?.signal,()=>handler(...args));
        success=!out.isError;
        return out;
      }catch(e){return fail(e)}
      finally{
        unlock?.();
        lease?.end();
        const fields={...ctx.getStore(),ms:Date.now()-start};
        if(success)log.info('tool.ok',fields);else log.warn('tool.fail',fields);
      }
    }));
    return orig(name,...rest);
  };
  return registered;
}
