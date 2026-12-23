import {patch} from './cms-patch.mjs';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

export function client(official,siteId){
  function parse(res){
    const raw=res.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
    if(raw.includes('WDE0110')&&/failed|error/i.test(raw.slice(0,100)))throw Error('WDE0110: 请先在目标站点安装 Wix CMS');
    if(!res.isError){
      let j;try{j=JSON.parse(raw.replace(/^Wix Site API call successful:\s*/,''))}catch{}
      if(j&&typeof j==='object'){
        // 2026-12-21: 官方 CallWixSiteAPI 返回外层包了 {ok,status,data}
        if(j.ok===true&&j.data&&typeof j.data==='object')return j.data;
        if(j.ok===false||j.error)throw Error('Wix CMS API error: '+JSON.stringify(j.error||j.status||j).slice(0,200));
        return j;
      }
    }
    const wde=raw.match(/WDE\d+/)?.[0];
    const status=raw.match(/\b[45]\d\d\b/)?.[0]||'unknown';
    const err=Error('Wix CMS response invalid: '+(wde||status)+(wde?'':' '+raw.replace(/\s+/g,' ').slice(0,160)));
    err.code=wde||status;err.sortUnsupported=/WDE0080|Invalid sorting field/i.test(raw);
    throw err;
  }
  async function api(endpoint,doc,body){
    const res=await official.officialCall('CallWixSiteAPI',{
      siteId,method:body?'POST':'GET',url:'https://www.wixapis.com/wix-data/v2/'+endpoint,
      reason:'Inspect and maintain the selected Wix CMS collection',
      sourceDocUrl:'https://dev.wix.com/docs/api-reference/business-solutions/cms/'+doc,
      ...(body?{body}:{})
    });
    return parse(res);
  }
  // 一次 CallWixSiteAPI 并行执行多条独立查询（官方 requests 最多 10 条），返回同序结果；单条失败只影响该条。
  api.batch=async(endpoint,doc,bodies)=>{
    if(!Array.isArray(bodies)||bodies.length<2||bodies.length>10)throw Error('批量查询需要 2–10 条');
    const res=await official.officialCall('CallWixSiteAPI',{
      siteId,reason:'Inspect and maintain the selected Wix CMS collection',
      sourceDocUrl:'https://dev.wix.com/docs/api-reference/business-solutions/cms/'+doc,
      requests:bodies.map(body=>({method:'POST',url:'https://www.wixapis.com/wix-data/v2/'+endpoint,body}))
    });
    const raw=res.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
    if(res.isError)throw Error('Wix CMS batch invalid: '+raw.replace(/\s+/g,' ').slice(0,160));
    let j;try{j=JSON.parse(raw)}catch{throw Error('Wix CMS batch invalid: 无法解析响应')}
    if(!j||!Array.isArray(j.results)||j.results.length!==bodies.length)throw Error('Wix CMS batch invalid: 结果数量不符');
    return j.results.map(r=>{
      if(r?.ok===true&&r.data&&typeof r.data==='object')return r.data;
      const msg=String(r?.error||'');const err=Error('Wix CMS API error: '+JSON.stringify(r?.status||msg).slice(0,200));
      err.sortUnsupported=/WDE0080|Invalid sorting field/i.test(msg);throw err;
    });
  };
  return api;
}
// 有些集合（如 Members/PublicData、Members/FullData）拒绝按 _id 排序（WDE0080）。
// 记下这些集合，之后直接走默认顺序，避免每次请求都先吃一次 400。
// 记忆跨进程持久化：MCP 每次调用都可能换进程，内存 Set 保不住，所以在 .state 里落一条。
const SORT_MEMORY='cms-no-id-sort.json';
function sortMemory(state){
  if(!state)return {has:()=>false,add:()=>{},clear:()=>{}};
  const file=path.join(state,SORT_MEMORY);
  const read=()=>{try{const j=JSON.parse(fs.readFileSync(file,'utf8'));return new Map((j.entries||[]).map(([k,v])=>[k,v]))}catch{return new Map()}};
  const cache=read();
  const save=()=>{try{fs.mkdirSync(state,{recursive:true});fs.writeFileSync(file,JSON.stringify({entries:[...cache]}))}catch{}};
  return {
    has:id=>cache.has(id),
    add:id=>{cache.set(id,new Date().toISOString());save()},
    clear:id=>{if(cache.delete(id))save()}
  };
}
export async function scan(api,id,max=2000,state){
  const memory=sortMemory(state),rows=[],seen=new Set();
  const page=(offset,limit,sorted)=>api('items/query','data-items/query-data-items',{dataCollectionId:id,query:{paging:{offset,limit},...(sorted?{sort:[{fieldName:'_id',order:'ASC'}]}:{})},returnTotalCount:true});
  let sorted=!memory.has(id),total,limit=100;
  for(;;){
    const offset=rows.length;
    if(offset>=max)throw Error('超过扫描上限，停止写入。请提高 maxItems');
    limit=Math.min(limit,max-offset);
    if(limit<=0)throw Error('超过扫描上限，停止写入。请提高 maxItems');
    let r;
    try{
      r=await page(offset,limit,sorted);
    }catch(e){
      if(sorted&&e.sortUnsupported){
        sorted=false;memory.add(id);
        r=await page(offset,limit,false);
      }else throw e;
    }
    if(!Array.isArray(r.dataItems))throw Error('CMS 未返回 dataItems');
    const count=r.pagingMetadata?.total;
    if(count!==undefined){
      if(!Number.isSafeInteger(count)||count<0||count>max||total!==undefined&&total!==count)throw Error('CMS 总数不稳定、缺失或超过 maxItems');
      total=count;
    }
    for(const item of r.dataItems){
      if(!item?.id||seen.has(item.id)||!item.data)throw Error('CMS 分页不完整或 ID 重复');
      seen.add(item.id);rows.push(item);
    }
    if(total!==undefined){
      if(rows.length===total)return rows;
      if(rows.length>total)throw Error('CMS 分页提前结束');
      if(!r.dataItems.length)throw Error('CMS 分页提前结束');
      // 剩余量还够时一次并行取多页（官方 requests 最多 10 条），大集合按 100/页仍是 1 次往返。
      const remain=total-rows.length,want=Math.min(10,Math.ceil(remain/limit));
      if(want>1&&typeof api.batch==='function'&&total<=max){
        const bodies=[];
        for(let k=0;k<want;k++){
          const off=rows.length+k*limit;
          if(off>=total)break;
          bodies.push({dataCollectionId:id,query:{paging:{offset:off,limit:Math.min(limit,total-off)},...(sorted?{sort:[{fieldName:'_id',order:'ASC'}]}:{})},returnTotalCount:true});
        }
        if(bodies.length>1){
          let rs;
          try{rs=await api.batch('items/query','data-items/query-data-items',bodies)}
          catch(e){
            if(sorted&&e.sortUnsupported){sorted=false;memory.add(id);continue}
            throw e;
          }
          for(const rr of rs){
            const c2=rr.pagingMetadata?.total;
            if(c2!==undefined&&c2!==total)throw Error('CMS 总数不稳定、缺失或超过 maxItems');
            for(const item of rr.dataItems||[]){
              if(!item?.id||seen.has(item.id)||!item.data)throw Error('CMS 分页不完整或 ID 重复');
              seen.add(item.id);rows.push(item);
            }
          }
          if(rows.length>=total){
            if(rows.length>total)throw Error('CMS 分页提前结束');
            return rows;
          }
          continue;
        }
      }
    }else{
      // 集合不返回 total（如部分 Wix 应用集合）：以 hasNext / 空页判断结束，仍受 max 限制。
      if(!r.dataItems.length||r.pagingMetadata?.hasNext===false)return rows;
    }
  }
}
export function compare(rows,requested){
  const byId=new Map(rows.map(x=>[x.id,x.data])),seen=new Set();
  const missing=[],changed=[],same=[];
  for(const {id,data} of requested){
    if(seen.has(id)||!Object.keys(data).length)throw Error('重复 ID 或空记录 '+id);
    seen.add(id);
    const old=byId.get(id);
    if(!old){missing.push(id);continue}
    const fields=Object.keys(data).filter(k=>!isDeepStrictEqual(old[k],data[k]));
    if(fields.length)changed.push({id,fields});else same.push(id);
  }
  return {missing,changed,same};
}
export async function insertMissing(api,args,backup,state){
  const {collectionId:id,items,dryRun,maxItems}=args;
  const rows=await scan(api,id,maxItems,state),plan=compare(rows,items);
  if(dryRun||!plan.missing.length)return {dryRun,plan,written:false};
  if(rows.length+plan.missing.length>maxItems)throw Error('写入后将超过核验上限');
  const backupFile=backup(rows);
  let uncertain=false;
  try{
    await api('bulk/items/insert','data-items/bulk-insert-data-items',{dataCollectionId:id,dataItems:items.filter(x=>plan.missing.includes(x.id)),returnEntity:false});
  }catch{uncertain=true}
  try{
    const after=compare(await scan(api,id,maxItems,state),items);
    return {plan,after,backupFile,uncertain,verified:plan.missing.every(k=>after.same.includes(k)),replayed:false};
  }catch{throw Error('写入状态未知，请只读回查，切勿直接重试。备份 '+backupFile)}
}
export function registerCMS({tool,z,official,state,site}){
  const base={siteId:z.string().uuid()},collectionId=z.string().regex(/^[\w/-]{1,100}$/);
  const list={...base,collectionId,maxItems:z.number().int().min(1).max(20000).default(2000)};
  // 不绑定站点：每个调用自带 siteId，可同时维护多个站点（模板复制出的站点各自独立）。
  const api=a=>client(official,a.siteId);
  const hash=z.string().regex(/^[a-f0-9]{64}$/);
  const common={...list,dryRun:z.boolean().default(true),planHash:hash.optional()};
  const change=z.object({id:z.string().min(1).max(100),fields:z.record(z.union([z.string(),z.number().finite(),z.boolean()]))}).strict();
  const apply=a=>patch({api:api(a),scan:(c,id,max)=>scan(c,id,max,state),state},a);
  tool('wix_cms_patch_items','仅修改已有标量字段，按旧值附加服务端条件。预检获取 planHash 后才可执行。',{...common,changes:z.array(change).min(1).max(20)},apply);
  tool('wix_cms_restore_patch','按备份恢复局部字段，拒绝覆盖客户后续改动，默认仅预检。',{...common,restoreId:hash},apply);
  tool('wix_cms_binding_audit','只读核对页面所需记录和字段，报告缺失项及空值。',{...list,bindings:z.array(z.object({id:z.string().min(1),fields:z.array(z.string().min(1)).min(1)})).min(1).max(500)},async a=>{
    const rows=await scan(api(a),a.collectionId,a.maxItems,state);
    const index=new Map(rows.map(x=>[x.id,x.data]));
    const missing=[],empty=[];
    for(const b of a.bindings){
      const data=index.get(b.id);
      if(!data){missing.push(b.id);continue}
      for(const key of b.fields)if(!Object.hasOwn(data,key)||data[key]==null||String(data[key]).trim()==='')empty.push({id:b.id,key});
    }
    return {total:rows.length,checked:a.bindings.length,missing,empty,ok:!missing.length&&!empty.length};
  });
  const backup=(a,rows)=>{
    const dir=path.join(state,'cms-backups');fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,randomUUID()+'.json');
    fs.writeFileSync(file,JSON.stringify({siteId:a.siteId,collectionId:a.collectionId,at:new Date(),rows},null,2),{flag:'wx',mode:0o600});
    return file;
  };
  tool('wix_cms_create_collection','建立新集合，现有同名 ID 不覆盖。默认只预检，默认仅管理员可读取。',{
    ...base,collectionId:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/),displayName:z.string().min(1),
    fields:z.array(z.object({key:z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),displayName:z.string().min(1),type:z.enum(['TEXT','NUMBER','BOOLEAN','IMAGE','VIDEO','URL','DATE'])})).min(1).max(100),
    displayField:z.string(),publicRead:z.boolean().default(false),dryRun:z.boolean().default(true)
  },async a=>{
    if(new Set(a.fields.map(f=>f.key)).size!==a.fields.length||!a.fields.some(f=>f.key===a.displayField&&f.type==='TEXT'))throw Error('字段重复或显示字段不是文本');
    const request=api(a),collection={id:a.collectionId,displayName:a.displayName,displayField:a.displayField,fields:a.fields,permissions:{read:a.publicRead?'ANYONE':'ADMIN',insert:'ADMIN',update:'ADMIN',remove:'ADMIN'}};
    const get=async()=>{const r=await request('collections','collection-management/data-collections/list-data-collections');
      if(!Array.isArray(r.collections)||r.pagingMetadata?.hasNext||r.pagingMetadata?.total>r.collections.length)throw Error('无法确认集合列表完整');
      return r.collections.find(c=>c.id===a.collectionId)};
    if(await get())return {exists:true,written:false};
    if(a.dryRun)return {dryRun:true,collection};
    let uncertain=false;
    try{await request('collections','collection-management/data-collections/create-data-collection',{collection})}catch{uncertain=true}
    const saved=await get().catch(()=>null);
    return {uncertain,verified:!!saved&&a.fields.every(f=>saved.fields?.some(s=>s.key===f.key&&s.type===f.type))&&Object.entries(collection.permissions).every(([k,v])=>saved.permissions?.[k]===v),id:collection.id,replayed:false};
  });
  tool('wix_cms_list_collections','读取 Wix CMS 集合和字段概览，返回本次接口分页信息。',base,async a=>{
    const r=await api(a)('collections','collection-management/data-collections/list-data-collections');
    return {collections:r.collections.map(c=>({id:c.id,name:c.displayName,fields:c.fields?.map(f=>f.key)})),paging:r.pagingMetadata};
  });
  tool('wix_cms_get_collection','读取目标集合字段及权限。',{...base,collectionId},a=>api(a)('collections/'+encodeURIComponent(a.collectionId),'collection-management/data-collections/get-data-collection'));
  tool('wix_cms_query_items','按 ID 排序读取一页内容（集合不支持 _id 排序时自动改用默认顺序）。默认只返回 ID，按需列出 fields。',{...base,collectionId,limit:z.number().int().min(1).max(100).default(25),offset:z.number().int().nonnegative().default(0),fields:z.array(z.string()).default([])},async a=>{
    const request=(sort)=>api(a)('items/query','data-items/query-data-items',{dataCollectionId:a.collectionId,query:{paging:{offset:a.offset,limit:a.limit},...(sort?{sort:[{fieldName:'_id',order:'ASC'}]}:{})},returnTotalCount:true});
    let r;
    try{r=await request(true)}
    catch(e){if(!e.sortUnsupported)throw e;r=await request(false)}
    return {paging:{offset:a.offset,count:r.dataItems.length,total:r.pagingMetadata?.total,hasNext:r.pagingMetadata?.hasNext},items:r.dataItems.map(x=>({id:x.id,data:Object.fromEntries(a.fields.filter(k=>Object.hasOwn(x.data,k)).map(k=>[k,x.data[k]]))}))};
  });
  tool('wix_cms_backup','分页导出集合内容，保存本地 JSON，返回文件和校验值。',list,async a=>{
    const rows=await scan(api(a),a.collectionId,a.maxItems,state),file=backup(a,rows);
    return {file,count:rows.length,sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
  });
  tool('wix_cms_insert_missing','按稳定 ID 仅补缺失项，已有字段差异只报告。默认预检，实际写入前备份并回查。',{...list,items:z.array(z.object({id:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),data:z.record(z.unknown())})).min(1).max(100),dryRun:z.boolean().default(true)},a=>insertMissing(api(a),a,rows=>backup(a,rows),state));
}
