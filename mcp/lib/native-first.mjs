// Policy, not an HTML sanitizer. Parse the supported Wix text subset offline.
// Standalone so that the same check can run in the editor frame if needed.
export function textStructure(html=''){
  const blocks=[],issues=new Set(),stack=[];
  if(/<(script|iframe|style|object|embed)\b|\son[a-z]+\s*=|javascript\s*:/i.test(html))issues.add('活动内容或嵌入脚本');
  let outside=false, depth=0, last=0;
  const content=s=>{if(!depth&&s.trim())outside=true};
  const tokens=/<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/gi;
  for(const m of html.matchAll(tokens)){
    content(html.slice(last,m.index));last=m.index+m[0].length;
    if(!m[2])continue;
    const tag=m[2].toLowerCase(),attr=m[3];
    if(/^(?:p|h[1-6])$/.test(tag)){
      if(m[1]){
        if(stack.pop()!==tag)issues.add('标题或段落未正确闭合');
        depth=stack.length;
      }else{
        blocks.push(tag);stack.push(tag);depth++;
      }
    }else if(/^(?:div|section|article|header|footer|aside|nav|main|figure|figcaption|address|table|tbody|thead|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|blockquote|pre|hr|img|video|audio|canvas|svg|form|button|input|iframe|object|embed)$/.test(tag)){
      issues.add('布局、媒体或列表请使用独立的原生组件');
    }else if(!depth&&tag==='br')outside=true;
    if(/\bstyle\s*=\s*["'][^"']*(?:display\s*:\s*(?:inline-)?(?:flex|grid|table)|(?:position|float)\s*:\s*(?:absolute|fixed|sticky|left|right)|(?:grid-template[-\w]*|gap|row-gap|column-gap|justify-content|flex-wrap|align-items|transform)\s*:)/i.test(attr))
      issues.add('请将文字定位和间距移到 Wix 原生网格或堆栈');
  }
  content(html.slice(last));
  // A single paragraph can still be a fake table. Ordinary line breaks are fine.
  const lines=html.split(/<br\b[^>]*>/i).map(line=>line.replace(/<[^>]*>/g,'').replace(/&nbsp;/gi,' ').trim());
  if(lines.length>=4 && lines.length%2===0 && lines.every((line,i)=>line.length>0 && (i%2 ? !/^\d/.test(line) : /\d/.test(line))))
    issues.add('多组参数用换行模拟了表格，请把数值和说明分成独立文字组件并使用原生网格');
  if(stack.length)issues.add('标题或段落未正确闭合');
  if(blocks.length>1||blocks.length&&outside)issues.add('文字混排可能在退出编辑时合并段落、重置样式');
  return {blocks,issues:[...issues],nativeReady:issues.size===0};
}

export const nativeAdvice='优先 Wix 原生组件、网格或堆栈、自动行高及动画面板。每个可独立编辑的标题、段落或单元格各用一个文字组件。先预检再写，原生编辑进入退出两次并核对断点。';
export const limitationHelp='仅在原生面板和组件确实无法实现时填写。说明尝试过的原生能力和具体限制，不能以方便或工具缺失代替。';
export function requireLimitation(reason,context){
  const why=reason?.trim()||'';
  if(why.length<8||/^(?:test|override|force|bypass|unknown|placeholder|skip|none|示例|测试|强制|方便|省事)[\s.!。]*$/i.test(why))
    throw Error('[WIX_NATIVE_FIRST] '+context+'。'+nativeAdvice+' nativeLimitation '+limitationHelp);
}

export function checkTextWrites(items,reason){
  const rejected=[];
  for(const row of items){
    const html=row.html??row.text;
    if(typeof html!=='string')continue;
    const {issues,blocks}=textStructure(html);
    if(issues.includes('活动内容或嵌入脚本'))throw Error('富文本含活动内容，不能写入 '+(row.id||row.componentId));
    if(issues.length)rejected.push((row.id||row.componentId)+' ['+blocks.slice(0,8).join(',')+'] '+issues.join('，'));
  }
  if(rejected.length)requireLimitation(reason,rejected.slice(0,8).join(' / ')+'。先用 wix_page_snapshot 备份，再用 wix_clone_native 拆分并设置各断点行列');
}

// Keep pure line removals possible when retiring old CSS or Velo effects.
export function checkVisualCode(path,before,after,reason){
  const css=/\.css$/i.test(path);
  if(!css&&!/\.[cm]?[jt]sx?$/i.test(path))return;
  const lines=s=>(s||'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const existing=new Map();
  for(const line of lines(before))existing.set(line,(existing.get(line)||0)+1);
  for(const line of lines(after)){
    if(existing.get(line)){existing.set(line,existing.get(line)-1);continue}
    if(css||/\b(?:wix-animations(?:-frontend)?|onViewportEnter|onViewportLeave|IntersectionObserver|requestAnimationFrame|customClassList|animate|keyframes)\b|\.(?:show|hide)\s*\(\s*['"]/i.test(line)){
      requireLimitation(reason,css?'新增自定义 CSS 前请核实原生布局、主题、设计面板能力':'请先用原生进场、悬停或循环效果');
      break;
    }
  }
}

// Wix reserialises simple inline declarations on blur. Never trim content,
// rewrite link targets, or discard actual declarations when checking drift.
export function tidyWixAttributes(html){
  return html.replace(/(<(?:span|h[1-6]|p)\b[^<>]*?\sstyle=")([a-zA-Z0-9:,\. #;%-]+)(")/gi,
    (all,prefix,style,q)=>prefix+style.replace(/;\s*/g,';').replace(/;$/,'')+q)
    .replace(/(<\/span><br \/>)\r?\n(?=<span class="wixui-rich-text__text")/g,'$1')
    // Only convert punctuation within text runs. A change in an attribute
    // (including a link), a space or a literal escaped entity must stay visible.
    .replace(/>[^<]*(?=<)/g,run=>run.replace(/&(middot|ndash|rsquo|lsquo|mdash);/g,
      (_,name)=>({middot:'·',ndash:'–',rsquo:'’',lsquo:'‘',mdash:'—'})[name]))
}
export function compareTextState(before,now){
  if(before.siteId!==now.siteId||before.pageId!==now.pageId||before.width!==now.width)
    throw Error('请在同一站点、页面和画布宽度下复查');
  const old=new Map(before.items.map(i=>[i.id,i])),changes=[];
  for(const item of now.items){
    const prev=old.get(item.id);old.delete(item.id);
    if(!prev){changes.push({id:item.id,fields:['added']});continue}
    const fields=Object.keys(item).filter(k=>typeof item[k]==='number'?Math.abs(prev[k]-item[k])>1:JSON.stringify(prev[k])!==JSON.stringify(item[k]));
    if(fields.length)changes.push({id:item.id,fields});
  }
  for(const id of old.keys())changes.push({id,fields:['removed']});
  return {unchanged:changes.length===0,changes};
}
