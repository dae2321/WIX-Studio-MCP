import {budget} from './gateway.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { log } from './log.mjs';
import { serial } from './guard.mjs';
import { describeTool } from './tool-docs.mjs';
const ctx=new AsyncLocalStorage();
export function ok(data) {
  return {content:[{type:'text',text:JSON.stringify(data,null,2)??'null'}]};
}
export function fail(error) {
  let msg=String(error?.message??error);
  if(/Cannot read properties of (null|undefined) \(reading '(screenshot|context|frames|locator|getByRole|mouse|keyboard|waitForTimeout)'\)/.test(msg))
    msg='当前没有 Playwright 页面对象（多半是内置浏览器桥模式，桥只覆盖 dsEval 类工具）。这个工具需要 CDP/Edge 通道；截图/点击/断点切换请改用 omni_device_use 的 tab.evaluate / tab.screenshot。原始错误：'+msg;
  return {isError:true,content:[{type:'text',text:'ERROR: '+msg}]};
}
export function wrapTools(server, lease, acquire, parallel=async()=>false) {
  const orig=server.tool.bind(server),queue=serial(),registered=new Set();
  server.tool=function(name,...rest){
    // 统一增强工具描述：原描述后追加【影响】【风险】【通道】（见 lib/tool-docs.mjs），
    // 让模型不用翻源码/反复试错就知道每个工具干嘛、有什么后果、桥模式能不能用。
    if(typeof rest[0]==='string')rest[0]=describeTool(name,rest[0]);
    const handler=rest.at(-1);
    if(typeof handler!=='function')return orig(name,...rest);
    registered.add(name);
    rest[rest.length-1]=async(...args)=>ctx.run({tool:name},async()=>{
      // 桥模式（parallel 返回 true）下不走进程内串行队列、不拿跨进程的命名管道锁，
      // 多个请求可以同时在页面里跑（页面端 WORKERS 个 worker 并发执行）。
      // 只读工具才放行并行；写工具仍走串行+跨进程锁（见 server.js 的 inappParallel(name, args)）。
      let canParallel=false;
      // SDK 调 handler(args, extra)：args[0] 是工具参数，args.at(-1) 是 extra（带 signal）。
      try{canParallel=!!(await parallel(name, args[0]));}catch{}
      const run=async()=>{
        await lease?.begin();
        const start=Date.now();
        let success=false,unlock;
        try{
          if(args.at(-1)?.signal?.aborted)throw Error('任务排队时已取消');
          if(!canParallel && !/^wix_(auth_|official_|codex_iab$|workbuddy_iab$|iab_snapshot$|iab_actions$|browser_status$)/.test(name))unlock=await acquire?.();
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
      };
      return canParallel?run():queue(run);
    });
    return orig(name,...rest);
  };
  return registered;
}
