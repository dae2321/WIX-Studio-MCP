import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
const [cmd='list',name,arg]=process.argv.slice(2);
const client=new Client({name:'studio-local',version:'2.3.0'});
// 参数既可以是文件路径，也可以是内联 JSON：省掉每次 call 都要新建临时文件。
// 以 { 或 [ 开头即当作内联 JSON 解析。
const readArgs=(raw)=>{
  if(!raw)return {};
  const s=raw.trim();
  if(s.startsWith('{')||s.startsWith('['))return JSON.parse(s.replace(/^\uFEFF/,''));
  return JSON.parse(fs.readFileSync(raw,'utf8').replace(/^\uFEFF/,''));
};
try{
 await client.connect(new StdioClientTransport({command:process.execPath,args:[fileURLToPath(new URL('server.js',import.meta.url))],env:process.env,stderr:'inherit'}));
 const {tools}=await client.listTools();
 if(cmd==='list')console.log(JSON.stringify({count:tools.length,tools:tools.map(t=>t.name)},null,2));
 else if(cmd==='batch'){
   const input=readArgs(name);
   if(!Array.isArray(input)||!input.length||input.length>100)throw Error('需要 1–100 个操作');
   for(const x of input){
     if(!tools.some(t=>t.name===x.name)||!/^wix_/.test(x.name)||/publish|delete|remove|official_call|eval|set_config|restore/.test(x.name))throw Error('批处理不支持 '+x.name);
   }
   for(const [i,x] of input.entries()){
     const r=await client.callTool({name:x.name,arguments:x.args||{}},undefined,{timeout:600000});
     const content=r.content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
     let result;try{result=JSON.parse(content)}catch{result=content}
     const stopped=!!(r.isError||result?.blocked||result?.verified===false&&!result?.dryRun||result?.verifiedPanel===false&&!x.args?.dryRun||result?.failed?.length||result?.unresolved?.length);
     console.log(JSON.stringify({index:i,name:x.name,stopped,result}));
     if(stopped){process.exitCode=1;break}
   }
 }
 else {
   const tool=tools.find(t=>t.name===name);
   if(!tool)throw Error('未知工具 '+name);
   if(cmd==='schema')console.log(JSON.stringify(tool,null,2));
   else if(cmd==='call'){
     const args=readArgs(arg);
     const result=await client.callTool({name,arguments:args},undefined,{timeout:600000});
     console.log(result.content.map(c=>c.text).join('\n'));
     if(result.isError)process.exitCode=1;
   }else throw Error('list | schema <tool> | call <tool> [input.json|inline-json] | batch <jobs.json|inline-json>');
 }
}finally{await client.close()}
