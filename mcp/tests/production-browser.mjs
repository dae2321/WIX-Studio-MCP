import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {connectPanel} from '../lib/connect.mjs';
import {native} from '../lib/native.mjs';
const require=createRequire(import.meta.url);
const b=await require('playwright-core').chromium.launch({channel:'chrome'});
try{
const p=await b.newPage();p.setDefaultTimeout(2000);
await p.setContent('<aside data-hook="panel"><span data-hook="component">Title</span><button data-hook="data" onclick="openPicker(this,1)">Select</button><button data-hook="field" onclick="openPicker(this,2)">Select</button></aside>');
await p.evaluate(()=>{window.openPicker=(target,k)=>{const o=document.createElement('div');o.role='option';o.innerText=k===1?'News':'Heading';o.onclick=()=>{target.innerText=o.innerText;o.remove()};document.body.append(o)}});
const a={panelHook:'panel',identityHook:'component',componentLabel:'Title',datasetHook:'data',dataset:'News',fields:[{control:'field',value:'Heading'}],dryRun:true};
const {token}=await connectPanel(p,a,async()=>{});
const result=await connectPanel(p,{...a,token,dryRun:false},async()=>{});
assert.equal(result.verifiedPanel,true);console.log(result);
const r=await p.evaluate(async source=>{
const native=eval('('+source+')'),refs=['p','box','heading','body','photo','button'].map(id=>({id}));
const d={heading:{type:'StyledText',text:'<h2>Old</h2>'},body:{type:'StyledText',text:'<p>Body</p>'},photo:{image:{uri:'old'}},button:{label:'Old'}};
const layouts={box:{containerLayout:{columns:[],rows:[]}}};
refs.slice(2).forEach(r=>layouts[r.id]={componentLayout:{},itemLayout:{gridArea:{}}});
const ds={pages:{getCurrentPageId:()=> 'p',getReference:()=>refs[0]},breakpoints:{get:()=>({pointers:[{id:'desktop'}]})},components:{getType:r=>({button:'Button',photo:'WPhoto'})[r.id]||'Text',getChildren:r=>r===refs[0]?[refs[1]]:r===refs[1]?refs.slice(2):[],data:{get:r=>d[r.id],update:(r,v)=>d[r.id]=v}},responsiveLayout:{get:r=>layouts[r.id],update:(r,l)=>layouts[r.id]=l},waitForChangesAppliedAsync:async()=>{}};
const args={pageId:'p',rootId:'box'};
const inventory=await native(ds,{...args,op:'inventory'});
const changes=inventory.nodes.filter(n=>n.role).map(n=>({...n,value:'A < B',uri:'image.jpg',alt:'Test',url:'https://example.com'}));
const grids=[{variant:'desktop',columns:2,rows:2,gap:16,cells:refs.slice(2).map((r,i)=>({id:r.id,area:{rowStart:1+Math.floor(i/2),rowEnd:2+Math.floor(i/2),columnStart:i%2+1,columnEnd:i%2+2}}))}];
const plan=await native(ds,{...args,changes,grids,op:'prepare'});
const applied=await native(ds,{...args,op:'apply',plan});
const after=JSON.stringify(d);const restored=await native(ds,{...args,op:'apply',plan:plan.map(x=>({...x,before:x.after,after:x.before})).reverse()});
return {after,applied,restored,heading:d.heading.text};
},native.toString());
assert.equal(r.applied.changed,9);assert.equal(r.restored.changed,9);assert.equal(r.heading,'<h2>Old</h2>');assert.match(r.after,/A &lt; B/);console.log(r.applied,r.restored);
}finally{await b.close()}
