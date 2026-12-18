// This function is serialized into the Wix renderer. Keep dependencies local.
export async function editor(ds,args){
  const {pageId,op}=args,ref=id=>({id,type:'DESKTOP'});
  const current=()=>{if(ds.pages.getCurrentPageId()!==pageId)throw Error('当前页面与指定 pageId 不符')};
  // 入口处按需切页：每个 CLI 进程都从默认页开始，调用方已明确指定 pageId 时
  // 自动导航过去比直接报「页面不符」更省一轮往返。写操作里仍用严格 current()。
  if(ds.pages.getCurrentPageId()!==pageId){
    const known=ds.pages.getPagesList().some(p=>p.id===pageId);
    if(known){
      await ds.pages.navigateTo(pageId);
      const end=Date.now()+25000;
      let stable=0,prev='';
      while(Date.now()<end){
        await new Promise(r=>setTimeout(r,200));
        if(ds.pages.getCurrentPageId()!==pageId){stable=0;continue}
        const root=document.getElementById('PAGE_SECTIONS'+pageId)||document.getElementById(pageId);
        if(!root||!root.isConnected){stable=0;continue}
        const sig=[...root.querySelectorAll('section')].filter(x=>x.offsetWidth).map(x=>x.id+':'+x.offsetHeight).join(',');
        if(!sig&&!root.getClientRects().length){stable=0;continue}
        stable=prev===sig?stable+1:0;prev=sig;
        if(stable>=3){try{await ds.waitForChangesAppliedAsync()}catch{}break}
      }
      if(ds.pages.getCurrentPageId()!==pageId)throw Error('已请求切页但仍未就绪 '+pageId);
    }
  }
  current();
  if(op==='seoRead'||op==='seoWrite'){
    const get=()=>ds.pages.data.get(pageId);
    const readSEO=()=>{const {pageTitleSEO='',descriptionSEO=''}=get();return {pageTitleSEO,descriptionSEO}};
    if(op==='seoRead')return readSEO();
    if(JSON.stringify(readSEO())!==JSON.stringify(args.before))throw Error('SEO 已变化');
    ds.pages.data.update(pageId,{...get(),...args.after});
    await ds.waitForChangesAppliedAsync();current();
    return {verified:JSON.stringify(readSEO())===JSON.stringify(args.after),actual:readSEO()};
  }
  const root=ds.pages.getReference(pageId),bp=ds.breakpoints.get(root),all=new Map();
  function visit(r){
    if(all.has(r.id))return;
    all.set(r.id,r);
    for(const x of ds.components.getChildren(r)||[])visit(x);
  }
  visit(root);
  if(op==='tree')return [...all.values()].filter(r=>r.id!==root.id).map(r=>({id:r.id,type:ds.components.getType(r)}));
  const pick=id=>{if(!all.has(id))throw Error('组件不在当前页面 '+id);return all.get(id)};
  const layout=(r,i)=>i?ds.variants.getPointerWithVariants(r,bp.pointers[i]):r;
  const read=(r,i)=>ds.responsiveLayout.get(layout(r,i));
  const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
  if(op==='textState'){
    const items=[];
    const round=x=>Math.round(x*10)/10;
    for(const r of all.values()){
      if(r.id===pageId)continue;
      const d=ds.components.data.get(r);
      const html=d?.text??d?.richText?.text;
      if(typeof html!=='string'&&!d?.image)continue;
      const el=document.getElementById(r.id),b=el?.getBoundingClientRect();
      const item={id:r.id,html:html??'',visible:!!(b?.width&&b?.height&&getComputedStyle(el).visibility!=='hidden')};
      if(item.visible){
        Object.assign(item,{x:round(b.left+scrollX),y:round(b.top+scrollY),w:round(b.width),h:round(b.height)});
        item.typography=[...el.querySelectorAll('h1,h2,h3,h4,h5,h6,p,span')].map(n=>{
          const s=getComputedStyle(n);
          return [n.tagName,s.fontFamily,s.fontSize,s.fontWeight,s.color,s.lineHeight,s.textAlign,s.letterSpacing].join('|');
        });
      }
      items.push(item);
    }
    current();
    return {width:innerWidth,items};
  }
  if(op==='inspect'){
    const parent=document.getElementById('PAGE_SECTIONS'+pageId)||document.getElementById(pageId);
    if(!parent)throw Error('页面尚未渲染');
    const boxes=[],overflow=[],links=[],overlaps=[],pendingImages=[],missingImages=[];
    const width=document.documentElement.clientWidth;
    for(const x of document.querySelectorAll('header,footer,main [data-testid="richTextElement"],main img,main a')){
      const {left,right,top,bottom,height,width:w}=x.getBoundingClientRect();
      if(!w||!height)continue;
      const id=x.closest('[id^="comp-"]')?.id||x.tagName;
      if(left< -2||right>width+2||x.scrollWidth>x.clientWidth+2&&x.clientWidth>0)overflow.push(id);
      if(x.matches('img')){if(!x.complete||!(x.currentSrc||x.getAttribute('src')?.trim()))pendingImages.push(id);else if(!x.naturalWidth)missingImages.push(id)}
      if(x.matches('a'))continue;
      if(!x.matches('img')){
        for(const b of boxes)if(Math.min(right,b.right)-Math.max(left,b.left)>3&&Math.min(bottom,b.bottom)-Math.max(top,b.top)>3)overlaps.push([b.id,id]);
        boxes.push({id,left,right,top,bottom});
      }
    }
    for(const a of document.querySelectorAll('header a,main a,footer a')){
      if(!a.offsetWidth)continue;
      links.push({label:a.innerText.trim().slice(0,100),hasHref:!!a.getAttribute('href'),target:a.target});
    }
    const grid=[],collisions=[];
    for(const r of ds.components.getChildren(root)){
      const levels=bp.pointers.map((v,i)=>{
        const l=read(r,i);
        return {variant:v.id,max:bp.values[i].max,area:l?.itemLayout?.gridArea,hidden:l?.componentLayout?.hidden};
      });
      grid.push({id:r.id,levels});
    }
    for(let i=0;i<bp.pointers.length;i++){
      const seen=new Map();
      for(const g of grid){
        let area,hidden=false;
        for(const level of g.levels.slice(0,i+1)){area=level.area??area;hidden=level.hidden??hidden}
        if(!area||hidden)continue;
        const key=[area.rowStart,area.rowEnd,area.columnStart,area.columnEnd].join('/');
        if(seen.has(key))collisions.push([i,seen.get(key),g.id]);else seen.set(key,g.id);
      }
    }
    return {pageId,canvas:innerWidth,width,scrollWidth:document.documentElement.scrollWidth,overflow:[...new Set(overflow)],overlaps,missingImages,pendingImages,links,grid,collisions,
      missingText:(args.expected||[]).filter(t=>!document.body.innerText.replace(/\s+/g,' ').toLowerCase().includes(t.replace(/\s+/g,' ').toLowerCase()))};
  }
  if(op==='snapshot'){
    const ids=args.ids||[...all.keys()].filter(id=>id!==pageId);
    return ids.map(id=>{
      const r=pick(id),d=ds.components.data.get(r);
      return {id,type:ds.components.getType(r),data:d,layouts:bp.pointers.map((v,i)=>({variant:v.id,value:read(r,i)}))};
    });
  }
  if(op==='plan'){
    const ids=new Set();
    return args.changes.map(({id,text,links})=>{
      if(ids.has(id))throw Error('组件重复 '+id);ids.add(id);
      const d=ds.components.data.get(pick(id));
      if(d?.type!=='StyledText')throw Error('仅支持原生 StyledText '+id);
      let html=text??d.text,list=d.linkList||[];
      if(text!==undefined){
       const images=Array.from(d.text.matchAll(/<img\b[^>]*?\bsrc=["']([^"']+)["']/gi),m=>m[1]);
       if(images.some(src=>!html.includes(src)))throw Error('已有图片受保护，请单独处理媒体 '+id);
      }
      if(links){
        const pages=new Set(ds.pages.getPagesList().map(p=>p.id));
        let n=0;
        list=links.map((target,i)=>{
          const key='textLink_'+id.replace(/[^\w]/g,'')+'slot'+i;
          if(target.pageId&&pages.has(target.pageId))return {id:key,type:'PageLink',target:'_self',pageId:'#'+target.pageId,rel:[]};
          if(target.url&&new URL(target.url).protocol==='https:')return {id:key,type:'ExternalLink',target:'_blank',url:target.url,rel:['noopener']};
          throw Error('无效页面或外链');
        });
        html=html.replace(/<a\b([^>]*)>/gi,(_,attrs)=>{
          if(!list[n])throw Error('链接数量不足');
          const clean=attrs.replace(/\s+(?:href|dataquery|target)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi,'');
          return '<a dataquery="#'+list[n++].id+'"'+clean+'>';
        });
        if(n!==list.length)throw Error('链接数量过多');
      }else if((html.match(/<a\b/gi)||[]).length||list.length)throw Error('有链接的组件请显式提供 links');
      return {id,before:{text:d.text,linkList:d.linkList||[]},after:{text:html,linkList:list}};
    });
  }
  if(op==='clone'){
    const parent=pick(args.parentId),src=pick(args.sourceId);
    const type=ds.components.getType(src);
    if(!/Text|Image|Button|Video|Gallery|Container|Stack|Section|Repeater/i.test(type))throw Error('不支持的模板 '+type);
    const children=()=>ds.components.getChildren(parent).map(r=>r.id);
    if(!args.confirm)return {type,existing:children()};
    if(!eq(children(),args.expectedChildren))throw Error('父容器已发生变化');
    const clone=ds.components.duplicate(src,parent);
    await ds.waitForChangesAppliedAsync();current();
    if(!clone?.id||!children().includes(clone.id)||ds.components.getType(clone)!==type)throw Error('复制未核实，先检查组件树，勿重复调用');
    return {created:clone.id,type,layoutRequired:true};
  }
  if(op==='apply'){
    const resolve=x=>{
      const r=pick(x.id);
      if(x.variant){
        const i=bp.pointers.findIndex(v=>v.id===x.variant);
        if(i<0)throw Error('断点变化');
        const t=layout(r,i);
        return {get:()=>ds.responsiveLayout.get(t)?.itemLayout?.gridArea,set:area=>{
          const l=structuredClone(ds.responsiveLayout.get(t));l.itemLayout.gridArea=area;return ds.responsiveLayout.update(t,l)
        }};
      }
      const get=()=>ds.components.data.get(r);
      return {get:()=>({text:get().text,linkList:get().linkList||[]}),set:value=>ds.components.data.update(r,{...get(),...value})};
    };
    const jobs=args.plan.map(x=>({...x,...resolve(x)}));
    const norm=x=>x?.text!==undefined?[x.text,x.linkList.map(l=>[l.type,l.id,l.pageId,l.url,l.target])]:[x?.rowStart,x?.rowEnd,x?.columnStart,x?.columnEnd];
    const same=(a,b)=>eq(norm(a),norm(b));
    const restored=[];
    for(const [i,j] of jobs.entries()){
      const value=j.get();
      if(args.checkOnly&&same(j.after,value)){restored.push(i);continue}
      if(!same(j.before,value))throw Error('内容已变化，拒绝覆盖 '+j.id);
    }
    if(args.checkOnly)return {checked:jobs.length,restored};
    const done=[];
    try{
      for(const j of jobs){current();if(!same(j.before,j.get()))throw Error('写入冲突 '+j.id);done.push(j);await j.set(j.after)}
      await ds.waitForChangesAppliedAsync();current();
      for(const j of jobs)if(!same(j.after,j.get()))throw Error('回读不一致 '+j.id);
      return {verified:true,count:jobs.length};
    }catch(e){
      const unresolved=[];
      for(const j of done.reverse()){
        try{current();if(same(j.after,j.get()))await j.set(j.before);if(!same(j.before,j.get()))unresolved.push(j.id)}
        catch{unresolved.push(j.id)}
      }
      throw Error(e.message+'；未确认恢复的组件 '+JSON.stringify(unresolved));
    }
  }
  throw Error('Unknown operation');
}
