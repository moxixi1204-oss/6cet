const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8').replace(/^import .*\n/,'').split('\nsetup();')[0];
function reader() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {hidden:false,textContent:'',disabled:false,clientHeight:600,scrollTop:0,width:100,height:100,
      style:{},replaceChildren(){this.cleared=true;},contains(){return false;},getContext:()=>({clearRect(){}})});
    return elements.get(id);
  };
  const context=vm.createContext({document:{getElementById:element},pdfjs:{GlobalWorkerOptions:{}},devicePixelRatio:1,
    getSelection:()=>({rangeCount:0}),clearTimeout(){},setTimeout:()=>0});
  vm.runInContext(source+'\nthis.readerState=state;',context);
  const state=context.readerState;
  state.current={size:100,page:1,strokes:{}};state.pdf={numPages:11};state.ready=true;
  for(let i=1;i<=11;i++) state.pages.set(i,{number:i,revision:0,status:'empty',shell:{offsetTop:(i-1)*1000,offsetHeight:1000},wrap:{contains(){return false;}},canvas:{width:0,height:0},ink:{width:0,height:0},layer:{replaceChildren(){}},loading:{hidden:false}});
  return {context,state,element,run:code=>vm.runInContext(code,context)};
}
test('scrolling advances the current page and loads only nearby pages',()=>{
  const r=reader();r.run('this.requests=[];renderEntry=async entry=>{entry.status="loading";requests.push(entry.number);};');
  r.element('readerViewport').scrollTop=2800;r.run('updateVisiblePages()');
  assert.equal(r.state.page,3);
  assert.equal(r.context.requests.length,2);
  assert.ok(r.context.requests.includes(4));
  assert.equal(r.state.pages.size,11);
  r.element('readerViewport').scrollTop=10000;
  for(const e of r.state.pages.values()) if(e.status==='loading')e.status='ready';
  r.run('updateVisiblePages()');assert.equal(r.state.page,11);
  assert.equal(r.state.pages.get(3).status,'empty');
});
test('scrolling away releases canvases but preserves normalized handwriting',()=>{
  const r=reader(),entry=r.state.pages.get(1);entry.status='ready';entry.canvas.width=1200;
  r.state.current.strokes[1]=[{points:[{x:.2,y:.3}]}];
  r.run('renderEntry=async entry=>{entry.status="loading";};');
  r.element('readerViewport').scrollTop=6000;r.run('updateVisiblePages()');
  assert.equal(entry.canvas.width,0);assert.equal(entry.shell.offsetHeight,1000);
  assert.equal(r.state.current.strokes[1][0].points[0].x,.2);
});
test('stroke ownership stays on the page where drawing began',()=>{
  const r=reader();r.state.page=3;
  r.run('savePaper=async()=>{};paintInk=()=>{};drawingPage=2;drawingPointer=1;liveStroke={tool:"pen",points:[{x:.2,y:.3}]};finishStroke();');
  assert.equal(r.state.current.strokes[2].length,1);
  assert.equal(r.state.current.strokes[3],undefined);
});
test('zoom keeps the visible page and relative reading position',async()=>{
  const r=reader();r.state.page=4;r.element('readerViewport').scrollTop=3250;
  r.run('buildPages=async anchor=>{this.anchor=anchor;};');await r.run('setZoom(1.3)');
  assert.equal(r.context.anchor.page,4);assert.equal(r.context.anchor.offset,.25);
});
test('text layer failure does not prevent reading or handwriting',async()=>{
  const r=reader(),entry=r.state.pages.get(1);
  Object.assign(entry,{viewport:{width:595,height:842},canvas:r.element('testCanvas'),ink:r.element('testInk'),warning:{},page:{
    render:()=>({promise:Promise.resolve()}),getTextContent:async()=>{throw Error('broken text');}
  }});
  r.run('updateVisiblePages=()=>{};');await r.run('renderEntry(state.pages.get(1))');
  assert.equal(entry.status,'ready');assert.equal(entry.loading.hidden,true);assert.equal(entry.warning.hidden,false);
});
test('a cancelled document render cannot update the new reader',async()=>{
  const r=reader(),entry=r.state.pages.get(1);let complete;
  Object.assign(entry,{viewport:{width:595,height:842},canvas:r.element('testCanvas'),ink:r.element('testInk'),page:{render:()=>({promise:new Promise(resolve=>complete=resolve)})}});
  const rendering=r.run('renderEntry(state.pages.get(1))');r.state.renderRevision++;complete();await rendering;
  assert.notEqual(entry.status,'ready');assert.equal(entry.loading.hidden,false);
});
