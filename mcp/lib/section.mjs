// Preserve the existing grid, media and binding data. Only patch requested layout properties.
export function sectionPlan(input,layouts){
 const result=[],seen=new Set();
 for(const s of input){
 if(seen.has(s.variant))throw Error('断点重复');seen.add(s.variant);
 const model=layouts.find(l=>l.variant===s.variant);
 if(!model?.value?.containerLayout)throw Error('缺少显式容器布局 '+s.variant);
 const before=model.value,after=structuredClone(before),c=after.containerLayout;
 const px=value=>({type:'px',value});
 for(const key of ['margin','padding']){
 if(!s[key])continue;
 const parent=key==='margin'?after.itemLayout:c;
 if(!parent)throw Error('无可用边距');
 const prop=key==='margin'?'margins':'padding';
 const dst=parent[prop]??={};
 for(const [side,value] of Object.entries(s[key]))dst[side]=typeof value==='number'?px(value):value;
 }
 if(s.columnGap!==undefined)c.columnGap=px(s.columnGap);
 if(s.rowGap!==undefined)c.rowGap=px(s.rowGap);
 if(s.columns){
 if(c.columns?.length!==s.columns.length)throw Error('列数变化请用 wix_card_grid 处理子项');
 c.columns=s.columns.map(value=>({type:'MinMaxSize',min:px(0),max:{type:'fr',value}}));
 }
 if(JSON.stringify(before)!==JSON.stringify(after))result.push({variant:s.variant,before,after});
 }
 return result;
}
export function registerSection({z,tool,request,apply}){
 const value=z.union([z.number().finite().min(0).max(600),z.object({type:z.enum(['px','spx']),value:z.number().finite().min(0).max(600)}).strict()]);
 const box=z.object({left:value.optional(),right:value.optional(),top:value.optional(),bottom:value.optional()}).strict();
 const id=z.string().min(1).max(150);
 const rule=z.object({variant:id,margin:box.optional(),padding:box.optional(),rowGap:z.number().min(0).max(300).optional(),columnGap:z.number().min(0).max(300).optional(),columns:z.array(z.number().positive().max(100)).min(1).max(12).optional()}).strict();
 tool('wix_section_configure','一次预检多个断点的内外边距、行列间距、列比例与子组件对齐，不写内容。省略 layouts 查询现状。',{siteId:z.string().uuid(),pageId:id,rootId:id,layouts:z.array(rule).max(10).default([]),align:z.array(z.object({id,variant:id,value:z.enum(['start','center','end','stretch'])}).strict()).max(100).default([]),dryRun:z.boolean().default(true),token:z.string().length(64).optional()},async a=>{
 const snap=await request(a,'layoutInfo',{ids:[...new Set(a.align.map(x=>x.id))]});
 const plan=sectionPlan(a.layouts,snap[0].layouts).map(p=>({...p,id:a.rootId}));
 const used=new Set();
 for(const x of a.align){
 const key=JSON.stringify([x.id,x.variant]);
 if(used.has(key)||x.id===a.rootId)throw Error('对齐目标重复或无效');used.add(key);
 const before=snap.find(s=>s.id===x.id)?.layouts.find(l=>l.variant===x.variant)?.value;
 if(!before?.itemLayout)throw Error('子组件缺少显式布局');
 if(before.itemLayout.alignSelf===x.value)continue;
 const after=structuredClone(before);after.itemLayout.alignSelf=x.value;
 plan.push({id:x.id,variant:x.variant,before,after});
 }
 const state=snap[0].layouts.map(({variant,value:v})=>({variant,inherited:!v,margin:v?.itemLayout?.margins,padding:v?.containerLayout?.padding,columnGap:v?.containerLayout?.columnGap,rowGap:v?.containerLayout?.rowGap,columns:v?.containerLayout?.columns?.map(c=>c.max?.value)}));
 return {...await apply(a,plan),stateBefore:state,mediaUntouched:true};
 });
}
