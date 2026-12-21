// These functions also run inside the Wix frame. Keep them self-contained.
export async function breakpointEdit(ds,ref,pageId,a,plan=null,restore=false){
  const copy=x=>JSON.parse(JSON.stringify(x));
  const ranges=ds.breakpoints.get(ds.pages.getReference(pageId));
  const levels=ranges.pointers.map((v,i)=>({v,max:ranges.values[i]?.max}))
    .filter(x=>Number.isFinite(x.max)&&x.max<2147483647).sort((x,y)=>y.max-x.max);
  if(!levels.length||new Set(levels.map(x=>x.v.id)).size!==levels.length)throw Error('Invalid breakpoint list');
  let base=ds.responsiveLayout.get(ref), source='desktop';
  const jobs=[];
  for(const {v,max} of levels){
    const ptr=ds.variants.getPointerWithVariants(ref,v);
    if(!ptr||ptr===ref)throw Error('Unsafe variant pointer');
    const before=ds.responsiveLayout.get(ptr)??null;
    const id=v.id;
    const saved=plan?.find(x=>x.variantId===id);
    if(plan?saved:(!a.variantId||id===a.variantId)){
      const effective=before||base;
      if(!effective)throw Error('No inherited layout for '+id);
      const next=copy(effective);
      let error=null;
      if(saved){
        if(saved.max!==max)throw Error('Breakpoint changed: '+id);
        if(!restore&&(JSON.stringify(before)!==JSON.stringify(saved.before)||JSON.stringify(effective)!==JSON.stringify(saved.effectiveBefore)))throw Error('Layout changed since preview: '+id);
      }else{
        if(!before&&!a.createMissing)error='Inherited layout. Specify variantId and createMissing to override.';
        if(!before)delete next.id;
        const rows=next.containerLayout?.rows;
        if(a.rowsAuto||a.rowMinPx){
          if(!rows?.length||(a.rowMinPx&&rows.length!==a.rowMinPx.length))error='Grid row count mismatch';
          else next.containerLayout.rows=rows.map((row,i)=>a.rowMinPx?.[i]===null?row:{
            type:'MinMaxSize',min:a.rowsAuto?{type:'maxContent'}:{type:'px',value:a.rowMinPx[i]},max:{type:'auto'}});
        }
        if(a.minHeightPx!=null)(next.componentLayout??={}).minHeight={type:'px',value:a.minHeightPx};
        if(a.heightAuto)(next.componentLayout??={}).height={type:'auto'};
        if(a.alignSelf)(next.itemLayout??={}).alignSelf=a.alignSelf;
      }
      const proposed=saved?copy(restore?saved.effectiveBefore:saved.proposed):next;
      if(restore&&!saved.before){
        delete proposed.id;
        if(before?.id)proposed.id=before.id;
      }
      jobs.push({ptr,entry:{variantId:id,max,before,effectiveBefore:effective,inheritedFrom:before?null:source,proposed,error,
        ...(restore&&!saved.before?{warning:'Restores effective values only. An explicit override remains.'}:{})}});
    }
    if(before){base=before;source=id}
  }
  if(!jobs.length||(plan&&jobs.length!==plan.length))throw Error('Breakpoint not found');
  const results=jobs.map(j=>j.entry);
  if(plan&&!a.dryRun){
    for(const {ptr,entry} of jobs)await ds.responsiveLayout.update(ptr,copy(entry.proposed));
    await ds.waitForChangesAppliedAsync();
    const matches=(x,y)=>x===y||(x!=null&&y!=null&&typeof x==='object'&&typeof y==='object'&&
      (!Array.isArray(x)||Array.isArray(y)&&x.length===y.length)&&Object.keys(x).every(k=>matches(x[k],y[k])));
    for(const {ptr,entry} of jobs){
      entry.after=ds.responsiveLayout.get(ptr);
      entry.applied=entry.verified=matches(entry.proposed,entry.after);
      if(!entry.verified)entry.error='Stored layout differs from requested layout';
    }
  }
  const box=globalThis.document?.getElementById(ref.id)?.getBoundingClientRect();
  return {id:ref.id,pageId,canvasWidth:globalThis.innerWidth,results,rect:box?{width:Math.round(box.width),height:Math.round(box.height)}:null,
    storedKeys:Object.keys((()=>{try{return ds.components.serialize?.(ref)?.scopedLayouts||{}}catch{return {}}})())};
}

export async function mediaReady({componentId,timeoutMs=3000}){
  const start=Date.now();
  const slowImages=new Set();
  let last,stable=0;
  for(;;){
    const root=document.getElementById(componentId);
    if(!root)throw Error('Section not found: '+componentId);
    const r=root.getBoundingClientRect();
    const pendingImages=[],missingImages=[];
    for(const img of root.querySelectorAll('img')){
      const b=img.getBoundingClientRect();
      if(!b.width||!b.height||b.bottom<=0||b.top>=innerHeight)continue;
      const id=img.closest('[id^="comp-"]')?.id||componentId;
      if(!img.complete||!(img.currentSrc||img.getAttribute('src')?.trim()))pendingImages.push(id);
      else if(!img.naturalWidth)missingImages.push(id);
    }
    const key=JSON.stringify([r.x,r.y,r.width,r.height,pendingImages,missingImages,document.fonts?.status]);
    stable=key===last?stable+1:0;
    last=key;
    const elapsed=Date.now()-start;
    if(elapsed>=3000)for(const id of pendingImages)slowImages.add(id);
    const ready=stable>=3&&!pendingImages.length&&document.fonts?.status!=='loading'&&(!missingImages.length||elapsed>=750);
    if(ready||elapsed>=timeoutMs)return {pendingImages,missingImages,slowImages:[...slowImages],elapsed,settled:ready};
    await new Promise(resolve=>setTimeout(resolve,100));
  }
}

export async function renderedStyle(id,bg){
  const start=Date.now();
  for(;;){
    const el=document.getElementById(id);
    if(!el?.getClientRects().length)return {visible:false,colorMatches:null};
    const own=selector=>Array.from(el.querySelectorAll(selector)).find(x=>x.closest('[id^="comp-"]')===el);
    const layer=own('[data-testid="colorUnderlay"]')||own('a,button')||el;
    const label=own('.wixui-button__label')||own('span')||layer;
    const style=getComputedStyle(label);
    const background=getComputedStyle(layer).backgroundColor;
    const expected=document.createElement('div').style;
    if(/^#[0-9a-f]{3,8}$/i.test(bg))expected.color=bg;
    const colorMatches=expected.color?expected.color===background:null;
    if(colorMatches!==false||Date.now()-start>=700)return {visible:true,background,colorMatches,fontSize:style.fontSize,color:style.color,
      smallText:parseFloat(style.fontSize)<14};
    await new Promise(resolve=>setTimeout(resolve,70));
  }
}
