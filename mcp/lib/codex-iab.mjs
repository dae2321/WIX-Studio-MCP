// The host owns the tab. Never give the bridge a session URL or a browser token.
// Accept only a category reported by the host, never an exception trace,
// browser profile, credential or authorization-bearing URL.
const recoveryHints={
 'origin-denied':'宿主拒绝站点访问。仅核对对应站点的浏览权限和适用策略，不能断言用户设了阻止规则。得到权限变更确认后在同一通道只读核实。',
 'prompt-unavailable':'宿主无法弹出审批。请用户在允许交互审批的会话中完成授权，若客户端提供「请求审批」可由用户选择。保留已确认的单站规则，再在同一内置浏览器只读核实。不自动修改安全策略。',
 'rule-still-denied':'已确认单站允许仍被拒绝。保留草稿和当前会话进度，核对生效策略或客户端故障，不重复要求修改同一设置。',
 'managed-deny':'宿主明确提示受管理策略限制。需由管理员核对有效策略，不能自动改用其他入口。'
};
export function iabAccessFields(z){
 return {hostAccess:z.enum(['unknown','allowed','blocked']).optional(),
   accessIssue:z.enum(Object.keys(recoveryHints)).optional()};
}
export function iabStatus(version){
 return {version,agent:'codex',mode:'iab',source:'env',channel:'codex-iab',preferredChannel:'codex-iab',
   hostBrowser:{tool:'wix_codex_iab',browser:'iab',transport:'cua_repl',directMcp:false,
     preferred:true,access:'check-with-host',start:'wix_start_here'},
   connectionScope:'independent-cdp-or-bridge',connected:false,independentBrowserEnabled:false,
   siteId:null,editorAttached:false,hostAccess:'unknown',login:'unknown',
   offlineReview:'wix_responsive_review',nativeBatch:'wix_native_batch',
   inappHint:'由内置浏览器管理标签。connected 只表示独立连接。传入当前宿主授权状态和已脱敏的标签清单进行匹配。'};
}
export function routeIab({siteId,tabs,tabId,hostAccess='unknown',accessIssue}={}){
 const base={channel:'codex-iab',browser:'iab',transport:'cua_repl',directMcp:false,hostAccess,siteId};
 const result=(action,more={})=>({...base,action,...more});
 if(hostAccess==='blocked'||accessIssue){
   const issue=accessIssue||'origin-denied';
   if(!Object.hasOwn(recoveryHints,issue))throw Error('Unknown host access issue');
   return result('requestHostAccess',{blocked:true,hostAccess:'blocked',login:'unknown',
     recovery:{issue,automatedRetry:false,otherBrowser:false,next:recoveryHints[issue]}});
 }
 if(!tabs)return result('listTabs');
 if(!siteId)return result('needSiteId');
 const editors=[],login=[];
 for(const t of tabs){
  if(tabId&&t.id!==tabId)continue;
  let u;try{u=new URL(t.url)}catch{continue}
  if(u.protocol!=='https:'||u.port||u.username||u.password)continue;
  if(u.hostname==='users.wix.com'&&u.pathname.startsWith('/signin'))login.push(t.id);
  if((u.hostname==='manage.wix.com'&&u.pathname.replace(/\/$/,'')==='/editor/'+siteId)||
    (u.hostname.endsWith('.editor.wix.com')&&/^\/studio\/[^/]+\/?$/.test(u.pathname)&&u.searchParams.get('metaSiteId')===siteId))editors.push(t.id);
 }
 if(editors.length>1)return result('selectTab',{ids:editors});
 if(editors.length)return result('inspectEditor',{tabId:editors[0],verify:'核对 Wix 画布和站点后使用内置浏览器的可见控件'});
 if(tabId)return login.includes(tabId)?result('authentication',{tabId}):result('refreshInventory');
 if(login.length)return result('checkLoginTab',{ids:login});
 return result('openEditor',{url:'https://manage.wix.com/editor/'+siteId});
}

export function wixAudit(rows,width,baseline){
 const flags=[], moved=[], headings=[]
 const sorted=rows.map((r,i)=>[...r,i]).sort((a,b)=>a[3]-b[3])
 for(let j=0;j<sorted.length;j++){
  const [tag,label,x,y,w,h,overflow,i]=sorted[j]
  if(tag!=='P')headings.push([i,label,y])
  if(overflow||x < -2||x+w>width+2)flags.push(['overflow',i])
  if(baseline){
   const b=baseline[i]
   if(!b||tag!==b[0]||label!==b[1])moved.push([i,'content/order'])
   else if([x,y,w,h].some((v,k)=>Math.abs(v-b[k+2])>2))moved.push([i,'geometry'])
  }
  for(let k=j+1;k<sorted.length&&sorted[k][3]<y+h-2;k++){
   const [,,u,v,a,b,,idx]=sorted[k]
   if(Math.min(x+w,u+a)-Math.max(x,u)>2&&b>2)flags.push(['intersection',i,idx])
  }
 }
 return {count:rows.length,headings,flagCount:flags.length,flags:flags.slice(0,30),changes:moved.length,examples:moved.slice(0,15),countDelta:baseline?rows.length-baseline.length:null}
}
