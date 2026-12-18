import {textStructure} from './native-first.mjs';
export function identity(url) {
  try {
    const u=new URL(url);
    if(u.protocol!=='https:' || !u.hostname.endsWith('.editor.wix.com') || !/^\/studio\/[^/]+\/?$/.test(u.pathname) || u.username || u.password) return null;
    return {origin:u.origin,editor:u.pathname.replace(/\/$/,''),siteId:u.searchParams.get('metaSiteId')};
  } catch {return null}
}
export function matches(url,target){
  const u=identity(url),t=identity(target);
  return !!u && (!target || (!!t && u.origin===t.origin && u.editor===t.editor && (!t.siteId||u.siteId===t.siteId)));
}
export function choose(pages,siteId,target){
  const candidates=pages.filter(p=>matches(p.url(),target)&&(!siteId||identity(p.url()).siteId===siteId));
  if(candidates.length>1)throw Error('多个匹配编辑器。请指定站点并保留唯一目标标签。');
  return candidates[0]||null;
}
export function serial(){
  let tail=Promise.resolve();
  return fn=>{const next=tail.then(fn);tail=next.catch(()=>{});return next};
}
export function validateRichText(html){
  const issues=[];
  if(/<(script|iframe|style|object|embed)\b|\son[a-z]+\s*=|javascript\s*:/i.test(html))issues.push('活动内容或嵌入脚本');
  if(/(?:grid-template(?:-columns|-rows)?|gap|justify-content|flex-wrap|align-items)\s*:/i.test(html))issues.push('布局属性可能被过滤，请用原生网格');
  if(/(?:^|[;"'\s])(?:min-)?width\s*:\s*(?:[3-9]\d\d|\d{4,})px/i.test(html))issues.push('固定宽度可能导致窄屏溢出');
  for(const a of html.match(/<a\b[^>]*>/gi)||[])if(!/\s(?:href|dataquery)\s*=\s*["'][^"']+["']/i.test(a))issues.push('空链接');
  return [...new Set([...issues,...textStructure(html).issues.filter(i=>!i.startsWith('请将文字定位')||!issues.some(j=>j.startsWith('布局属性')))])];
}
// Runs in the renderer. A route change can precede the actual view by seconds.
export async function waitForPage(ds,pid,timeout=25000){
  if(!ds.pages.getPagesList().some(p=>p.id===pid))throw Error('Unknown page '+pid);
  if(ds.pages.getCurrentPageId()!==pid)await ds.pages.navigateTo(pid);
  const end=Date.now()+timeout;
  let stable=0,previous='';
  while(Date.now()<end){
    await new Promise(r=>setTimeout(r,200));
    const root=document.getElementById('PAGE_SECTIONS'+pid)||document.getElementById(pid);
    if(ds.pages.getCurrentPageId()!==pid||!root||!root.isConnected){stable=0;continue}
    const signature=[...root.querySelectorAll('section')].filter(x=>x.offsetWidth).map(x=>x.id+':'+x.offsetHeight).join(',');
    if(!signature&&!root.getClientRects().length){stable=0;continue}
    stable=previous===signature?stable+1:0;previous=signature;
    if(stable>=3){await ds.waitForChangesAppliedAsync();if(ds.pages.getCurrentPageId()===pid&&root.isConnected)return}
  }
  throw Error('页面未稳定，未继续操作 '+pid);
}
