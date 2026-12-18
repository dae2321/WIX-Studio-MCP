// Serialized to the editor frame. All writes are conditional on the full preflight value.
export async function native(ds,a){
 const current=()=>{if(ds.pages.getCurrentPageId()!==a.pageId)throw Error('页面变化')};
 current();
 const root=ds.pages.getReference(a.pageId),bp=ds.breakpoints.get(root).pointers;
 const refs=new Map(),children=r=>ds.components.getChildren(r)||[];
 const walk=r=>{if(!refs.has(r.id)){refs.set(r.id,r);children(r).forEach(walk)}};
 walk(root);
 const ref=id=>{const r=refs.get(id);if(!r)throw Error('组件不属于当前页面 '+id);return r};
 const start=ref(a.rootId||a.pageId);
 const eq=(x,y)=>JSON.stringify(x)===JSON.stringify(y);
 const ptr=(r,v)=>{
 const i=bp.findIndex(b=>b.id===v);
 if(i<0)throw Error('断点不存在: '+v+'。有效 variant 为 '+bp.map(b=>b.id).join(' / ')+'（来自 wix_page_audit 的 grid[].levels[].variant 或 wix_get_breakpoint_layout，不要传页面 id 或组件 id）');
 return i?ds.variants.getPointerWithVariants(r,bp[i]):r;
 };
 const data=r=>ds.components.data.get(r);
 if(a.op==='checkpoint'){
  const values=a.ids.map(id=>{
   const r=ref(id);
   let d;
   try{d=data(r)}catch(e){throw Error('组件读取失败 '+id)}
   return {id,text:d?.text??null,image:d?.image??null,links:d?.linkList??null,children:children(r).map(x=>x.id),
     layouts:bp.map(v=>{const l=ds.responsiveLayout.get(ptr(r,v.id));return [v.id,l?.itemLayout,l?.containerLayout,l?.componentLayout]})};
  });
  return {documentAt:performance.timeOrigin,values};
 }
 if(a.op==='layoutInfo'){
 const direct=children(start);
 if(a.ids.some(id=>!direct.some(r=>r.id===id)))throw Error('对齐仅限直接子组件');
 return [start,...a.ids.map(ref)].map(r=>({id:r.id,layouts:bp.map(v=>({variant:v.id,value:ds.responsiveLayout.get(ptr(r,v.id))||null}))}));
 }
 const nodes=[];
 function collect(r,key){
 let d={};try{d=data(r)||{}}catch{}
 const type=r.id===root.id?'Page':ds.components.getType(r);
 const role=d.type==='StyledText'?(/<h[1-6]\b/i.test(d.text)?'heading':'body'):d.image&&/Photo|Image/i.test(type)?'image':typeof d.label==='string'&&/Button/i.test(type)?'button':null;
 nodes.push({key,id:r.id,type,role,label:role?String(d.label||d.image?.alt||d.text||'').replace(/<[^>]+>/g,'').slice(0,1200):''});
 children(r).forEach((c,i)=>collect(c,key+'.'+i));
 }
 collect(start,'r');
 if(a.op==='inventory')return {nodes,variants:bp.map(b=>b.id)};
 if(a.op==='prepare'){
 const plan=[];
 for(const x of a.changes||[]){
  const n=nodes.find(n=>n.key===x.key&&n.role===x.role);
  if(!n)throw Error('模板结构改变 '+x.key);
  const before=data(ref(n.id)),after=structuredClone(before);
  if(x.role==='image')after.image={...before.image,uri:x.uri,alt:x.alt};
  else if(x.role==='button'){
   after.label=x.value;after.link={type:'ExternalLink',url:x.url,target:'_blank',rel:['noopener']};
  }else{
   const t=document.createElement('template');t.innerHTML=before.text;
   if(t.content.querySelector('a,script,style,iframe,img')||before.linkList?.length)throw Error('复杂文字内容需单独处理 '+n.id);
   const w=document.createTreeWalker(t.content,NodeFilter.SHOW_TEXT),texts=[];
   while(w.nextNode())if(w.currentNode.textContent.trim())texts.push(w.currentNode);
   if(texts.length!==1)throw Error('只自动替换单一文本节点 '+n.id);
   texts[0].textContent=x.value;after.text=t.innerHTML;
  }
  if(!eq(before,after))plan.push({id:n.id,before,after});
 }
 for(const g of a.grids||[]){
  const ids=children(start).map(r=>r.id);
  if(!ids.length||ids.length!==g.cells.length||ids.some(id=>!g.cells.some(c=>c.id===id)))throw Error('必须指定容器全部直接子项');
  // 拒绝把"重叠布局"压平：若两个子项的 gridArea 有交集（叠在同一格），
  // 或某子项跨多行（在垂直方向与其他子项并排叠加），强制按 cells 重排会撑高区块并产生溢出，
  // 且快照只存布局不存组件树，删改后无法复原。实测事故：首页 The Problem 372→772。
  const areas=children(start).map(r=>{
   const l=ds.responsiveLayout.get(ptr(r,g.variant));
   const a=l?.itemLayout?.gridArea;
   if(!a)return null;
   return {id:r.id, rs:a.rowStart, re:a.rowEnd??a.rowStart+1, cs:a.columnStart, ce:a.columnEnd??a.columnStart+1};
  }).filter(Boolean);
  const overlap=new Set();
  for(let i=0;i<areas.length;i++)for(let j=i+1;j<areas.length;j++){
   const x=areas[i],y=areas[j];
   const hit=x.rs<y.re&&y.rs<x.re&&x.cs<y.ce&&y.cs<x.ce;
   if(hit){overlap.add(x.id);overlap.add(y.id)}
  }
  if(overlap.size)throw Error('容器内子项 gridArea 互相重叠（叠层布局），wix_card_grid 会把它压平成单格并撑高区块，已拒绝：'+[...overlap].join(', ')+'。这类容器请用 wix_update_responsive_layout 调 margin/justifySelf/宽度，或用 wix_set_layout 微调。');
  for(const r of [start,...children(start)]){
   const before=ds.responsiveLayout.get(ptr(r,g.variant));
   if(!before)throw Error('断点缺少显式布局 '+r.id);
   const after=structuredClone(before);
   if(r===start){
    const c=after.containerLayout;
    if(!Array.isArray(c?.columns)||!Array.isArray(c.rows))throw Error('仅支持原生 Grid 容器');
    const px=value=>({type:'px',value});
    c.columns=Array.from({length:g.columns},()=>({type:'MinMaxSize',min:px(0),max:{type:'fr',value:1}}));
    c.rows=Array.from({length:g.rows},()=>({type:'MinMaxSize',min:{type:'maxContent'},max:{type:'auto'}}));
    c.columnGap=px(g.gap);c.rowGap=px(g.gap);
   }else{
    if(!after.itemLayout?.gridArea)throw Error('非网格子项 '+r.id);
    after.itemLayout.gridArea=g.cells.find(c=>c.id===r.id).area;
    after.itemLayout.justifySelf='stretch';
    if(after.componentLayout?.width)after.componentLayout.width={type:'percentage',value:100};
   }
   if(!eq(before,after))plan.push({id:r.id,variant:g.variant,before,after});
  }
 }
 return plan;
 }
 if(a.op!=='apply')throw Error('未知操作');
 const jobs=a.plan.map(x=>{
 const r=ref(x.id),v=x.variant&&ptr(r,x.variant);
 return {...x,get:()=>v?ds.responsiveLayout.get(v):data(r),set:y=>v?ds.responsiveLayout.update(v,structuredClone(y)):ds.components.data.update(r,structuredClone(y))};
 });
 const todo=jobs.filter(j=>!eq(j.get(),j.after));
 if(todo.some(j=>!eq(j.get(),j.before)))throw Error('现场已改变');
 const done=[];
 try{
 for(const j of todo){current();if(!eq(j.get(),j.before))throw Error('并发冲突 '+j.id);done.push(j);await j.set(j.after)}
 await ds.waitForChangesAppliedAsync();current();
 if(jobs.some(j=>!eq(j.get(),j.after)))throw Error('回读不一致');
 return {verified:true,changed:done.length};
 }catch(e){
 for(const j of done.reverse())try{current();if(eq(j.get(),j.after))await j.set(j.before)}catch{}
 await ds.waitForChangesAppliedAsync();
 throw Error(e.message+' 未确认恢复 '+done.filter(j=>!eq(j.get(),j.before)).map(j=>j.id).join(','));
 }
}
