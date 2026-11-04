const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../web/practice.js'),'utf8').replaceAll('export function','function').replace(/\ninit\(\);\s*$/,'');
function harness(storage=new Map()){
  const elements=new Map();
  const el=id=>{
    if(!elements.has(id))elements.set(id,{value:id.endsWith('-target')?'answer':'',textContent:'',hidden:false,disabled:false,maxLength:id.endsWith('-source')?8000:15000,
      focus(){},setAttribute(){},removeAttribute(){},files:[]});
    return elements.get(id);
  };
  const pending=[];
  const ctx=vm.createContext({document:{getElementById:el},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    confirm:()=>true,URL:{revokeObjectURL(){}},setTimeout,Date,
    fetch:async(url,opts)=>new Promise(resolve=>pending.push({url,body:JSON.parse(opts.body),resolve:data=>resolve({ok:true,json:async()=>data})}))});
  vm.runInContext(source,ctx);
  vm.runInContext("setupPractice('writing'); setupPractice('translation');",ctx);
  return {el,storage,pending,ctx};
}
const input=(h,id,value)=>{h.el(id).value=value;h.el(id).oninput();};
test('drafts and feedback persist separately and preserve original errors',async()=>{
  const h=harness();input(h,'writing-answer','It help us.');input(h,'translation-source','它帮助我们。');input(h,'translation-answer','It helps us.');
  const p=h.el('writing-review').onclick();
  assert.equal(h.pending[0].body.answer,'It help us.');
  h.pending[0].resolve({answer:'<script>not executed</script> feedback'});await p;
  assert.equal(h.el('writing-answer').value,'It help us.');
  assert.equal(h.el('writing-report').textContent,'<script>not executed</script> feedback');
  const restored=harness(h.storage);
  assert.equal(restored.el('writing-answer').value,'It help us.');
  assert.equal(restored.el('translation-answer').value,'It helps us.');
  assert.equal(restored.el('writing-reportBox').hidden,false);
  assert.equal(restored.el('translation-reportBox').hidden,true);
});
test('editing during an AI request discards the stale result',async()=>{
  const h=harness();input(h,'writing-answer','First draft.');
  const p=h.el('writing-review').onclick();input(h,'writing-answer','Second draft.');
  h.pending[0].resolve({answer:'First draft feedback'});await p;
  assert.match(h.el('writing-status').textContent,/忽略/);
  assert.equal(h.el('writing-reportBox').hidden,true);
  assert.equal(h.el('writing-review').disabled,false);
  assert.equal(h.el('writing-answer').value,'Second draft.');
});
test('review remains linked to its original after edits',async()=>{
  const h=harness();input(h,'writing-answer','First draft.');const p=h.el('writing-review').onclick();
  h.pending[0].resolve({answer:'Feedback'});await p;
  input(h,'writing-answer','New draft.');
  assert.equal(h.el('writing-stale').hidden,false);
  assert.match(h.el('writing-original').textContent,/First draft/);
  input(h,'writing-answer','First draft.');assert.equal(h.el('writing-stale').hidden,true);
});
test('translation cannot be reviewed without a source, and errors preserve the draft',async()=>{
  const h=harness();input(h,'translation-answer','My translation.');await h.el('translation-review').onclick();
  assert.equal(h.pending.length,0);assert.match(h.el('translation-status').textContent,/中文原文/);
  input(h,'translation-source','原文。');
  vm.runInContext("request=async()=>{throw Error('服务不可用');};",h.ctx);
  await h.el('translation-review').onclick();
  assert.equal(h.el('translation-answer').value,'My translation.');
  assert.match(h.el('translation-status').textContent,/服务不可用/);
  assert.equal(h.el('translation-review').disabled,false);
});
test('OCR requires an explicit apply and appends to the selected field without truncation',()=>{
  const h=harness();input(h,'translation-answer','Existing.');
  h.el('translation-recognized').value='Original OCR.';
  assert.equal(h.el('translation-answer').value,'Existing.');
  h.el('translation-append').onclick();assert.equal(h.el('translation-answer').value,'Existing.\n\nOriginal OCR.');
  h.el('translation-target').value='source';h.el('translation-recognized').value='中文原文。';h.el('translation-append').onclick();
  assert.equal(h.el('translation-source').value,'中文原文。');
  h.el('translation-recognized').value='x'.repeat(8001);h.el('translation-append').onclick();
  assert.equal(h.el('translation-source').value,'中文原文。');assert.match(h.el('translation-ocrStatus').textContent,/超过/);
});
test('saving failure is visible while editing and word counts still work',()=>{
  const h=harness();vm.runInContext("localStorage.setItem=()=>{throw Error('quota');};",h.ctx);
  input(h,'writing-answer',"It's a well-known idea.");
  assert.equal(h.el('writing-count').textContent,'4 words');assert.match(h.el('writing-saved').textContent,/保存失败/);
});
