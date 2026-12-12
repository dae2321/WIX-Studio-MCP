import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const scalar=v=>typeof v==='string'||typeof v==='boolean'||Number.isFinite(v);
export function planRows(rows,changes){
 const byId=new Map(rows.map(x=>[x.id,x.data])),seen=new Set(),plan=[];
 for(const {id,fields} of changes){
   if(!byId.has(id)||seen.has(id))throw Error('缺少记录或 ID 重复 '+id);
   seen.add(id);
   const data=byId.get(id),delta=[];
   if(!Object.keys(fields).length||Object.keys(fields).length>20)throw Error('每项指定 1 至 20 个字段');
   for(const [key,value] of Object.entries(fields).sort(([a],[b])=>a.localeCompare(b))){
     if(!/^[a-zA-Z][a-zA-Z0-9_]{0,99}$/.test(key)||Object.hasOwn(Object.prototype,key)||!Object.hasOwn(data,key)||!scalar(value)||!scalar(data[key])||typeof value!==typeof data[key])throw Error('仅更新已存在且同类型的普通字段 '+key);
     if(data[key]!==value)delta.push({key,before:data[key],after:value});
   }
   if(delta.length)plan.push({id,delta});
 }
 return plan;
}
export function reverse(rows,plan){
 const byId=new Map(rows.map(x=>[x.id,x.data])),changes=[];
 for(const {id,delta} of plan){
   const data=byId.get(id),fields={};
   if(!data)throw Error('记录不存在 '+id);
   for(const {key,before,after} of delta){
     if(data[key]===before)continue;
     if(data[key]!==after)throw Error('检测到后续改动，停止恢复 '+id+' '+key);
     fields[key]=before;
   }
   if(Object.keys(fields).length)changes.push({id,fields});
 }
 return planRows(rows,changes);
}
export function requestBody(collectionId,plan){
 const filters=plan.map(({id,delta})=>({_id:{$eq:id},...Object.fromEntries(delta.map(x=>[x.key,{$eq:x.before}]))}));
 return {dataCollectionId:collectionId,patches:plan.map(({id,delta})=>({dataItemId:id,fieldModifications:delta.map(x=>({fieldPath:x.key,action:'SET_FIELD',setFieldOptions:{value:x.after}}))})),condition:{filter:filters.length===1?filters[0]:{$or:filters}},returnEntity:false};
}
export async function patch({api,scan,state},args){
 const {siteId,collectionId,maxItems,changes,restoreId,dryRun,planHash}=args;
 const dir=path.join(state,'cms-patches');
 const file=id=>path.join(dir,id+'.json');
 const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
 let saved;
 if(restoreId){
   saved=JSON.parse(fs.readFileSync(file(restoreId),'utf8'));
   if(hash(saved)!==restoreId||saved.siteId!==siteId||saved.collectionId!==collectionId)throw Error('备份校验未通过或目标不符');
 }
 const read=()=>scan(api,collectionId,maxItems);
 const rows=await read();
 const plan=saved?reverse(rows,saved.plan):planRows(rows,changes);
 const record={siteId,collectionId,plan},token=hash(record);
 const result={dryRun,planHash:token,count:plan.length,affected:plan.map(x=>({id:x.id,keys:x.delta.map(d=>d.key)}))};
 if(!plan.length||dryRun)return {...result,written:false};
 if(planHash!==token)throw Error('请先预检，当前数据或更新计划已变化');
 fs.mkdirSync(dir,{recursive:true});
 if(!fs.existsSync(file(token)))fs.writeFileSync(file(token),JSON.stringify(record),{flag:'wx',mode:0o600});
 if(hash(JSON.parse(fs.readFileSync(file(token),'utf8')))!==token)throw Error('备份损坏，停止写入');
 let uncertain=false;
 try{await api('bulk/items/patch','data-items/bulk-patch-data-items',requestBody(collectionId,plan))}
 catch{uncertain=true}
 let pending=plan.map(x=>x.id);
 for(const delay of [0,1200,2800]){
   if(delay)await new Promise(r=>setTimeout(r,delay));
   try{
     const after=new Map((await read()).map(x=>[x.id,x.data]));
     pending=plan.filter(x=>x.delta.some(d=>after.get(x.id)?.[d.key]!==d.after)).map(x=>x.id);
     if(!pending.length)break;
   }catch{uncertain=true;break}
 }
 return {...result,backupId:token,uncertain,verified:!pending.length,pending,replayed:false};
}
