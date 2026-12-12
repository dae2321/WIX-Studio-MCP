// Generate reviewable Velo code; never write to an editor implicitly.
export function bindings({collectionId,repeaterId,fields,sort,limit=100}){
  const used=new Set();
  for(const f of fields){
    const key=f.selector+'.'+f.property;
    if(used.has(key))throw Error('重复目标 '+key);
    used.add(key);
  }
  const q=JSON.stringify;
  const assignments=fields.map(f=>{
    const expr='row['+q(f.field)+']';
    const target='$item('+q('#'+f.selector)+')';
    if(f.property==='src')return '    if ('+expr+') '+target+'.src = '+expr+'; else '+target+'.collapse();';
    if(f.property==='link')return '    if (typeof '+expr+' === "string" && '+expr+'.startsWith("https://")) '+target+'.link = '+expr+'; else '+target+'.collapse();';
    return '    '+target+'.'+f.property+' = String('+expr+' ?? "");';
  }).join('\n');
  return {writes:false,code:`import wixData from 'wix-data';

$w.onReady(async function () {
  const repeater = $w(${q('#'+repeaterId)});
  const render = ($item, row) => {
${assignments}
  };
  repeater.onItemReady(render);
  const result = await wixData.query(${q(collectionId)}).ascending(${q(sort)}).limit(${limit}).find();
  repeater.data = result.items;
  repeater.forEachItem(render);
});
`,limit,notes:['仅生成首批数据的 Velo 示例，需已有原生重复器及子组件。','使用前检查读取权限、字段类型、现有页面代码和分页需求。']};
}
