import * as pdfjs from '/static/vendor/pdfjs/pdf.min.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = '/static/vendor/pdfjs/pdf.worker.min.mjs';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const state = { files: [], current: null, pdf: null, page: 1, zoom: 1, tool: 'select', ready: false, rendering: false, openRevision: 0, renderRevision: 0, pages: new Map(), redo: {}, catalog: null, year: 'all', busy: false };
let db, audioUrl, toastTimer, liveStroke, drawingPointer, drawingPage, scrollFrame, positionTimer, assistantRevision = 0;
function toast(message) { $('toast').textContent = message; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 4500); }
function handle(fn) { return async (...args) => { try { await fn(...args); } catch (e) { toast(e.message || '操作失败，请重试'); } }; }
async function api(path, body) {
  const controller=new AbortController();
  const longRequest=['explain','translate','config/check','practice/ocr','practice/review'].includes(path);
  const timeout=setTimeout(()=>controller.abort(),longRequest?255000:50000);
  try{
    const response=await fetch('/api/cet6/'+path,{...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),signal:controller.signal});
    let data;
    try{data=await response.json();}catch(e){if(controller.signal.aborted)throw e;throw Error(`本地服务返回了无法读取的响应（HTTP ${response.status}），请刷新页面；若仍失败，请重新启动六级学习台。`);}
    if(!response.ok)throw Error(data.error||`请求失败（HTTP ${response.status}）`);
    return data;
  }catch(e){
    if(controller.signal.aborted)throw Error('等待响应超时，请稍后重试，或在 AI 设置中选择响应更快的模型。');
    if(e instanceof TypeError)throw Error('无法连接本机学习台服务，请确认启动窗口仍在运行，然后刷新页面。');
    throw e;
  }finally{clearTimeout(timeout);}
}
function startAIWaiting(id, mode, isCurrent) {
  const start=Date.now(),label=mode==='translate'?'正在翻译':'AI 正在讲解';
  const update=()=>{
    if(!isCurrent())return;
    const seconds=Math.floor((Date.now()-start)/1000);
    $(id).textContent=`${label}…已等待 ${seconds} 秒。`+(seconds>=20?'当前模型响应较慢，请勿重复提交；最多等待 4 分钟。':'');
  };
  update();const timer=setInterval(update,1000);return()=>clearInterval(timer);
}
function initDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('cet6-desk', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('papers', {keyPath:'id'});
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(Error('浏览器存储不可用，请允许此网站使用本地存储。'));
  });
}
function dbAction(method, value) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('papers', method === 'getAll' ? 'readonly' : 'readwrite');
    const request = transaction.objectStore('papers')[method](value);
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(Error('本地保存失败，可能是空间不足。请导出批注 PDF 备份。'));
    transaction.onabort = () => reject(Error('保存中断，请重试。'));
  });
}
async function savePaper(paper = state.current) {
  if (!paper) return;
  $('inkStatus').textContent = '正在保存…';
  await dbAction('put', paper);
  $('inkStatus').textContent = '笔迹已保存在此浏览器';
}
const bytes = n => (n / 1024 / 1024).toFixed(1) + ' MB';
function renderFiles() {
  renderNotesContext();
  $('fileCount').textContent = state.files.length;
  $('fileList').innerHTML = state.files.length ? state.files.map(f => `<div class="file-item ${state.current?.id === f.id ? 'active' : ''}"><button class="file-open" data-id="${f.id}" title="${esc(f.name)}"><span class="pdf-badge">PDF</span><span class="file-copy"><strong>${esc(f.name)}</strong><small>${f.pages || '—'} 页 · ${bytes(f.size)}</small></span></button><button class="file-remove" data-remove="${f.id}" aria-label="移除 ${esc(f.name)}">×</button></div>`).join('') : '<div class="empty-state"><span>⌁</span><p>你的第一份试卷，等你来打开</p><small>文件与笔迹保存在此浏览器</small></div>';
  $('fileList').querySelectorAll('[data-id]').forEach(button => button.onclick = handle(() => openPaper(state.files.find(f => f.id === button.dataset.id))));
  $('fileList').querySelectorAll('[data-remove]').forEach(button => button.onclick = handle(async () => {
    const paper = state.files.find(f => f.id === button.dataset.remove);
    if (!confirm(`移除「${paper.name}」及其本地笔迹、笔记和音频？请先导出需要的批注。`)) return;
    await dbAction('delete', paper.id); state.files = state.files.filter(f => f.id !== paper.id);
    if (state.current?.id === paper.id) {
      ++state.openRevision; resetPages();
      await state.pdf?.destroy(); state.pdf = null; state.current = null; state.ready = false;
      $('pageStack').hidden = true; $('pdfEmpty').hidden = false; $('currentTitle').textContent = '给专注，留一张桌面';
      $('notesInput').value = ''; $('notesInput').disabled = true; $('fileMeta').textContent = 'PDF 在本机浏览器内解析';
      $('readerMessage').hidden = true; localStorage.removeItem('cet6-last'); loadAudio(null);
      if (state.files.length) await openPaper(state.files[0]);
    }
    renderFiles(); updateControls();
  }));
}
async function addFiles(files) {
  if (!db) throw Error('本地存储尚未就绪，请稍后重试');
  let last;
  for (const file of files) {
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { toast('已跳过非 PDF 文件：' + file.name); continue; }
    if (file.size > 50 * 1024 * 1024) { toast('文件不能超过 50 MB：' + file.name); continue; }
    const data = await file.arrayBuffer();
    if (!new TextDecoder().decode(data.slice(0, 1024)).includes('%PDF-')) { toast('无效 PDF：' + file.name); continue; }
    const hash = await crypto.subtle.digest('SHA-256', data);
    const id = [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, '0')).join('');
    last = state.files.find(f => f.id === id);
    if (!last) {
      last = {id, name: file.name, size: file.size, blob: file, notes:'', strokes:{}, page:1, createdAt:Date.now()};
      await dbAction('put', last); state.files.unshift(last);
    }
  }
  renderFiles(); if (last) await openPaper(last);
}
async function openPaper(paper) {
  if (!paper) return;
  finishStroke();
  const revision = ++state.openRevision; resetPages();
  state.ready = false;
  const old = state.pdf; state.pdf = null; if (old) await old.destroy();
  if (revision !== state.openRevision) return;
  state.current = paper; state.page = paper.page || 1; state.redo = {}; state.zoom = 1;
  $('currentTitle').textContent = paper.name.replace(/\.pdf$/i, ''); $('pageStack').hidden = true; $('pdfEmpty').hidden = true;
  $('readerMessage').hidden = false; $('readerMessage').textContent = '正在解析 PDF…';
  $('notesInput').disabled = false; $('notesInput').value = paper.notes || ''; $('noteState').textContent = '本地已保存';
  $('selectedText').value = ''; $('translationResult').textContent = '准备好后，选一段读读看。'; ++assistantRevision;
  $('fileMeta').textContent = bytes(paper.size); renderFiles(); updateControls(); loadAudio(paper);
  try {
    const task = pdfjs.getDocument({data:new Uint8Array(await paper.blob.arrayBuffer()), cMapUrl:'/static/vendor/pdfjs/cmaps/', cMapPacked:true, standardFontDataUrl:'/static/vendor/pdfjs/standard_fonts/', wasmUrl:'/static/vendor/pdfjs/wasm/', isEvalSupported:false});
    task.onPassword = (submit, reason) => {
      const password = prompt(reason === 2 ? '密码错误，请重新输入 PDF 密码' : '这份 PDF 需要密码');
      if (password === null) task.destroy(); else submit(password);
    };
    const pdf = await task.promise;
    if (revision !== state.openRevision) { await pdf.destroy(); return; }
    state.pdf = pdf; paper.pages = pdf.numPages; state.page = Math.min(state.page, pdf.numPages);
    localStorage.setItem('cet6-last', paper.id); void savePaper(paper).catch(e => toast(e.message)); renderFiles();
    $('sessionStatus').textContent = '本地阅读 · 自动保存'; await buildPages();
  } catch (error) {
    if (revision !== state.openRevision) return;
    $('readerMessage').hidden = false; $('readerMessage').textContent = '无法打开这份 PDF：' + error.message; updateControls();
  }
}
function resetPages() {
  ++state.renderRevision; clearTimeout(positionTimer);
  for (const entry of state.pages.values()) {
    entry.renderTask?.cancel(); entry.textTask?.cancel();
  }
  state.pages = new Map(); state.rendering = false;
  $('pageStack').replaceChildren();
}
function readingPosition() {
  const entry = state.pages.get(state.page);
  return {page:state.page, offset:entry ? Math.max(0, ($('readerViewport').scrollTop-entry.shell.offsetTop)/entry.shell.offsetHeight) : (state.current?.pageOffset || 0)};
}
async function buildPages(anchor = {page:state.page, offset:state.current?.pageOffset || 0}) {
  if (!state.pdf) return;
  finishStroke(); resetPages();
  const revision = state.renderRevision, pdf = state.pdf;
  state.ready = false; state.rendering = true; updateControls();
  $('translateBubble').hidden = true;
  try {
    // Reserve every page's actual size before rendering, so scrolling stays stable.
    const pages = await Promise.all(Array.from({length:pdf.numPages}, (_, i) => pdf.getPage(i+1).catch(() => null)));
    if (revision !== state.renderRevision) return;
    const view = $('readerViewport'), padding = parseFloat(getComputedStyle(view).paddingLeft)*2;
    const available = Math.max(200, view.clientWidth-padding-2);
    const fallback = pages.find(Boolean)?.getViewport({scale:1}) || {width:595,height:842};
    for (let i=0; i<pages.length; i++) {
      const page = pages[i], number = i+1, base = page?.getViewport({scale:1}) || fallback;
      const scale = Math.min(available/base.width, 1.5)*state.zoom;
      const viewport = page?.getViewport({scale}) || {width:base.width*scale,height:base.height*scale};
      const shell = document.createElement('section'); shell.className = 'page-shell'; shell.dataset.page = number;
      shell.setAttribute('aria-label', `第 ${number} 页`);
      shell.innerHTML = `<div class="page-label">第 ${number} 页 / 共 ${pdf.numPages} 页</div><div class="pdf-page"><canvas class="pdf-canvas" aria-label="第 ${number} 页试卷"></canvas><div class="textLayer"></div><canvas class="ink-canvas" aria-label="第 ${number} 页手写批注"></canvas><div class="page-loading" role="status">正在加载第 ${number} 页…</div></div><p class="page-warning" hidden></p>`;
      const wrap = shell.querySelector('.pdf-page');
      wrap.style.width = viewport.width+'px'; wrap.style.height = viewport.height+'px'; wrap.style.setProperty('--total-scale-factor', scale);
      wrap.classList.toggle('writing', state.tool !== 'select');
      const entry = {number, page, viewport, shell, wrap, canvas:shell.querySelector('.pdf-canvas'), layer:shell.querySelector('.textLayer'), ink:shell.querySelector('.ink-canvas'), loading:shell.querySelector('.page-loading'), warning:shell.querySelector('.page-warning'), status:'empty', revision};
      entry.canvas.width=entry.canvas.height=entry.ink.width=entry.ink.height=0;
      state.pages.set(number, entry); $('pageStack').append(shell); bindPageInk(entry);
    }
    $('pageStack').hidden = false; $('readerMessage').hidden = true;
    state.ready = true; state.rendering = false;
    const target = state.pages.get(anchor.page) || state.pages.get(1);
    view.scrollTop = Math.max(0, target.shell.offsetTop + target.shell.offsetHeight*anchor.offset);
    $('zoomValue').textContent = Math.round(state.zoom*100)+'%';
    $('fileMeta').textContent = `${bytes(state.current.size)} · ${pdf.numPages} 页`;
    updateVisiblePages();
  } catch (error) {
    if (revision !== state.renderRevision) return;
    state.rendering = false; $('readerMessage').hidden = false; $('readerMessage').textContent = '试卷加载失败：'+error.message;
  }
  updateControls();
}
function releasePage(entry) {
  entry.textTask?.cancel(); entry.layer.replaceChildren();
  entry.canvas.width = entry.canvas.height = entry.ink.width = entry.ink.height = 0;
  entry.status = 'empty'; entry.loading.hidden = false;
}
async function renderEntry(entry) {
  const revision = entry.revision;
  entry.status = 'loading';
  try {
    const page = entry.page || await state.pdf.getPage(entry.number);
    if (revision !== state.renderRevision) return;
    const {canvas, ink, viewport} = entry, ratio = Math.min(devicePixelRatio || 1, 2);
    for (const surface of [canvas,ink]) {
      surface.width = Math.floor(viewport.width*ratio); surface.height = Math.floor(viewport.height*ratio);
      surface.style.width = viewport.width+'px'; surface.style.height = viewport.height+'px';
    }
    entry.renderTask = page.render({canvasContext:canvas.getContext('2d'),viewport,transform:ratio===1 ? null : [ratio,0,0,ratio,0,0]});
    await entry.renderTask.promise;
    if (revision !== state.renderRevision) return;
    try {
      const content = await page.getTextContent();
      if (revision !== state.renderRevision) return;
      entry.textTask = new pdfjs.TextLayer({textContentSource:content,container:entry.layer,viewport});
      await entry.textTask.render();
      entry.warning.hidden = content.items.some(item => item.str?.trim());
      entry.warning.textContent = '此页没有文字层，仍可手写；翻译请在右侧粘贴文字。';
    } catch (error) {
      if (revision !== state.renderRevision) return;
      entry.layer.replaceChildren(); entry.warning.hidden = false;
      entry.warning.textContent = '此页文字层加载失败，仍可阅读、手写和上下滚动。';
    }
    if (revision !== state.renderRevision) return;
    entry.status = 'ready'; entry.loading.hidden = true; paintInk(entry.number);
  } catch (error) {
    if (revision !== state.renderRevision) return;
    entry.status = 'error'; entry.loading.replaceChildren();
    const retry = document.createElement('button'); retry.className = 'small-btn'; retry.textContent = `第 ${entry.number} 页加载失败，点击重试`;
    retry.onclick = () => { entry.status='empty'; entry.loading.textContent=`正在加载第 ${entry.number} 页…`; updateVisiblePages(); };
    entry.loading.append(retry);
  } finally {
    if (revision === state.renderRevision) { updateControls(); updateVisiblePages(); }
  }
}
function updateVisiblePages() {
  if (!state.ready || state.rendering) return;
  const view = $('readerViewport'), top = view.scrollTop, bottom = top+view.clientHeight;
  const entries = [...state.pages.values()];
  const focus = top+Math.min(view.clientHeight*.35,180);
  const active = entries.find(e => e.shell.offsetTop+e.shell.offsetHeight > focus) || entries.at(-1);
  if (active && !liveStroke && state.page !== active.number) { state.page=active.number; updateControls(); }
  const selection = getSelection();
  for (const entry of entries) {
    const start=entry.shell.offsetTop, end=start+entry.shell.offsetHeight;
    const selected = selection?.rangeCount && !selection.isCollapsed && (entry.wrap.contains(selection.anchorNode)||entry.wrap.contains(selection.focusNode));
    if (entry.status==='ready' && !selected && drawingPage!==entry.number && (end<top-1600 || start>bottom+1600)) releasePage(entry);
  }
  let slots = 2-entries.filter(e => e.status==='loading').length;
  const nearby = entries.filter(e => e.status==='empty' && e.shell.offsetTop<bottom+800 && e.shell.offsetTop+e.shell.offsetHeight>top-800)
    .sort((a,b)=>Math.abs(a.shell.offsetTop-top)-Math.abs(b.shell.offsetTop-top));
  for (const entry of nearby) { if (slots--<=0) break; void renderEntry(entry); }
}
function recordReadingPosition() {
  if (!state.current || !state.ready) return;
  const position = readingPosition(); state.current.page=position.page; state.current.pageOffset=position.offset;
  const paper = state.current;
  clearTimeout(positionTimer); positionTimer=setTimeout(()=>void savePaper(paper).catch(e=>toast(e.message)),400);
}
function updateControls() {
  const total = state.pdf?.numPages || 0;
  $('pageNavigation').hidden = !total;
  $('pageInfo').textContent = total ? `第 ${state.page} / ${total} 页` : '— / —';
  $('pageHint').textContent = total===1 ? '这份 PDF 本身只有 1 页。' : '整卷连续阅读 · 上下滚动浏览所有页';
  ['zoomIn','zoomOut','fitPage','exportPdf','audioUpload'].forEach(id => $(id).disabled=!state.ready);
  const pageReady = state.pages.get(state.page)?.status==='ready';
  $('undoInk').disabled = !pageReady || !strokes().length;
  $('redoInk').disabled = !pageReady || !(state.redo[state.page]?.length);
}
async function setZoom(value) {
  if (!state.ready) return;
  const anchor=readingPosition(); state.zoom=Math.max(.5,Math.min(2.5,value)); await buildPages(anchor);
}
function strokes(number=state.page) { return state.current?.strokes?.[number] || []; }
function drawStrokes(context, all, width, height) {
  context.clearRect(0,0,width,height);
  for (const stroke of all) {
    context.globalCompositeOperation = stroke.tool === 'eraser' ? 'destination-out' : 'source-over';
    context.strokeStyle = stroke.color; context.fillStyle = stroke.color; context.lineCap = 'round'; context.lineJoin = 'round';
    const points = stroke.points; if (!points.length) continue;
    if (points.length === 1) {
      context.beginPath(); context.arc(points[0].x * width, points[0].y * height, stroke.width * width * (points[0].p || 1) / 2, 0, Math.PI*2); context.fill();
    }
    for (let i=1; i<points.length; i++) {
      const a = points[i-1], b = points[i]; context.lineWidth = stroke.width * width * ((a.p+b.p)/2 || 1);
      context.beginPath(); context.moveTo(a.x*width,a.y*height); context.lineTo(b.x*width,b.y*height); context.stroke();
    }
  }
  context.globalCompositeOperation = 'source-over';
}
function paintInk(number=state.page) {
  const entry=state.pages.get(number); if (!entry || !entry.ink.width) return;
  const canvas=entry.ink;
  drawStrokes(canvas.getContext('2d'), [...strokes(number), ...(liveStroke && drawingPage===number ? [liveStroke] : [])],canvas.width,canvas.height);
}
function finishStroke() {
  if (!liveStroke || !state.current) return;
  const number=drawingPage;
  state.current.strokes[number] ||= []; state.current.strokes[number].push(liveStroke); state.redo[number]=[];
  liveStroke=null; drawingPointer=null; drawingPage=null; paintInk(number); updateControls(); void savePaper().catch(e=>toast(e.message));
}
function bindPageInk(entry) {
  const canvas=entry.ink;
  const point=event=>{const r=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(event.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(event.clientY-r.top)/r.height)),p:event.pointerType==='pen' ? Math.max(.2,event.pressure)*1.7 : 1};};
  canvas.onpointerdown=event=>{
    if (entry.status!=='ready' || state.tool==='select' || event.button!==0 || liveStroke) return;
    event.preventDefault(); state.page=entry.number; drawingPage=entry.number; drawingPointer=event.pointerId; canvas.setPointerCapture(event.pointerId);
    liveStroke={tool:state.tool,color:$('penColor').value,width:(state.tool==='eraser' ? 22 : Number($('penWidth').value))/700,points:[point(event)]}; paintInk(entry.number); updateControls();
  };
  canvas.onpointermove=event=>{
    if (!liveStroke || drawingPage!==entry.number || drawingPointer!==event.pointerId) return;
    event.preventDefault(); for(const sample of event.getCoalescedEvents?.() || [event]) liveStroke.points.push(point(sample)); paintInk(entry.number);
  };
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=event=>{if(drawingPointer===event.pointerId && drawingPage===entry.number) finishStroke();};
}
function setupInk() {
  document.querySelectorAll('[data-tool]').forEach(button=>button.onclick=()=>{
    finishStroke(); state.tool=button.dataset.tool;
    for(const entry of state.pages.values()) entry.wrap.classList.toggle('writing',state.tool!=='select');
    $('translateBubble').hidden=true;
    document.querySelectorAll('[data-tool]').forEach(b=>{b.classList.toggle('active',b===button);b.setAttribute('aria-pressed',String(b===button));});
  });
  $('undoInk').onclick=handle(async()=>{finishStroke();const stroke=strokes().pop();if(!stroke)return;(state.redo[state.page] ||= []).push(stroke);paintInk();updateControls();await savePaper();});
  $('redoInk').onclick=handle(async()=>{const stroke=state.redo[state.page]?.pop();if(!stroke)return;(state.current.strokes[state.page] ||= []).push(stroke);paintInk();updateControls();await savePaper();});
}
function download(blob, name) { const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000); }
async function exportAnnotated() {
  if (!state.current || !state.ready) return; finishStroke(); await savePaper();
  const paper = state.current, sourcePdf = state.pdf; $('exportPdf').disabled = true; toast('正在合并笔迹，生成 PDF…');
  try {
    const doc = await PDFLib.PDFDocument.load(await paper.blob.arrayBuffer());
    for (const [num, ink] of Object.entries(paper.strokes)) {
      if (!ink.length) continue;
      const index = Number(num)-1, original = await sourcePdf.getPage(index+1), viewport = original.getViewport({scale:2});
      const canvas = document.createElement('canvas'); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      drawStrokes(canvas.getContext('2d'), ink, canvas.width, canvas.height);
      const png = await doc.embedPng(canvas.toDataURL('image/png'));
      const page = doc.getPage(index), [a,b,c,d,e,f] = original.getViewport({scale:1}).transform;
      // Invert the PDF.js viewport transform, including crop boxes and page rotation.
      const det = a*d-b*c, w = viewport.width/2, h = viewport.height/2;
      const m = [d/det*w, -b/det*w, c/det*h, -a/det*h, (-d*e-c*(h-f))/det, (b*e+a*(h-f))/det];
      const key = page.node.newXObject('Ink', png.ref);
      page.pushOperators(PDFLib.pushGraphicsState(), PDFLib.concatTransformationMatrix(...m), PDFLib.drawObject(key), PDFLib.popGraphicsState());
    }
    download(new Blob([await doc.save()], {type:'application/pdf'}), paper.name.replace(/\.pdf$/i,'')+'-批注.pdf'); toast('批注 PDF 已导出');
  } catch (e) { throw Error('导出失败（加密 PDF 可能不支持）：' + e.message); }
  finally { updateControls(); }
}
function setupSelection() {
  let timer;
  document.addEventListener('selectionchange', () => {
    clearTimeout(timer); timer = setTimeout(() => {
      const selection = getSelection();
      if (state.tool !== 'select' || !selection.rangeCount || selection.isCollapsed || !selection.anchorNode?.parentElement?.closest('.textLayer') || !selection.focusNode?.parentElement?.closest('.textLayer') || !$('pageStack').contains(selection.anchorNode) || !$('pageStack').contains(selection.focusNode)) { $('translateBubble').hidden = true; return; }
      const text = selection.toString().replace(/\s+/g,' ').trim(); if (!text) return;
      $('selectedText').value = text.slice(0,5000); ++assistantRevision;
      $('translationResult').textContent = '已选中内容，点击翻译或 AI 讲解。'; $('translationProvider').textContent = '';
      const rect = selection.getRangeAt(0).getBoundingClientRect();
      $('translateBubble').style.left = Math.max(8,Math.min(innerWidth-170,rect.left))+'px';
      $('translateBubble').style.top = Math.max(8,Math.min(innerHeight-55,rect.bottom+8))+'px'; $('translateBubble').hidden = false;
      setTranslationLink();
    }, 150);
  });
  ['bubbleTranslate','bubbleExplain'].forEach(id => $(id).onpointerdown = e => e.preventDefault());
  $('readerViewport').addEventListener('scroll', () => {
    $('translateBubble').hidden=true;
    cancelAnimationFrame(scrollFrame); scrollFrame=requestAnimationFrame(()=>{updateVisiblePages();recordReadingPosition();});
  }, {passive:true});
  window.addEventListener('scroll', () => { $('translateBubble').hidden = true; }, {passive:true});
  $('selectedText').oninput = () => { ++assistantRevision; setTranslationLink(); };
  $('translateSelection').onclick = $('bubbleTranslate').onclick = handle(() => ask('translate'));
  $('explainSelection').onclick = $('bubbleExplain').onclick = handle(() => ask('explain'));
  $('askAi').onclick = handle(() => ask('explain', $('questionInput').value.trim()));
}
function setTranslationLink() { $('moreTranslate').href = 'https://www.deepl.com/translator#en/zh/' + encodeURIComponent($('selectedText').value); }
async function ask(mode, question='') {
  const text = $('selectedText').value.trim(); if (!text && !question) throw Error('先选中或粘贴英文，也可以直接输入问题。');
  if (state.busy) return;
  const revision = ++assistantRevision; state.busy = true; $('translateBubble').hidden = true;
  const stopWaiting=startAIWaiting('translationResult',mode,()=>revision===assistantRevision);
  $('translationResult').classList.remove('error');
  for (const id of ['translateSelection','explainSelection','askAi']) $(id).disabled = true;
  try {
    const result = await api(mode, {text, question});
    if (revision !== assistantRevision) return;
    $('translationResult').textContent = result.translation || result.answer;
    $('translationProvider').textContent = result.provider || '你配置的 AI · 讲解供学习参考';
  } catch (e) {
    if (revision === assistantRevision) { $('translationResult').textContent = e.message; $('translationResult').classList.add('error'); $('translationProvider').textContent = '未生成译文 / 回答'; }
  } finally { stopWaiting(); state.busy = false; for (const id of ['translateSelection','explainSelection','askAi']) $(id).disabled = false; }
}
const time = seconds => { const n = Number.isFinite(seconds) ? seconds : 0; return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(Math.floor(n%60)).padStart(2,'0')}`; };
let hlsPlayer=null, activeAudioIdentity='', audioMode='online', audioSourceRevision=0;
function clearAudioSource(){
  ++audioSourceRevision;
  const audio=$('audio');audio.pause();
  if(hlsPlayer){hlsPlayer.destroy();hlsPlayer=null;}
  audio.removeAttribute('src');audio.load();
  if(audioUrl)URL.revokeObjectURL(audioUrl);audioUrl=null;activeAudioIdentity='';resetAudioLoop();
  $('audioPlay').textContent='▶';$('audioSeek').value=0;$('audioTime').textContent='00:00 / 00:00';
}
function onlineAudioDocument(){return transcriptDocument?.key===transcriptSelected?transcriptDocument:null;}
function syncListeningAudio(){
  const paper=state.current,doc=onlineAudioDocument(),online=doc?.audio;
  const useLocal=audioMode==='local'&&!!paper?.audio;
  $('audioOnline').disabled=!online;$('audioLocal').disabled=!paper?.audio;
  $('audioOnline').setAttribute('aria-pressed',String(!useLocal));$('audioLocal').setAttribute('aria-pressed',String(useLocal));
  const piece=online?.pieces?.[transcriptSegment];
  $('audioPlaySection').disabled=useLocal||!piece;
  $('audioPlaySection').textContent=piece&&!useLocal?`播放本段 ${time(piece.start)}–${time(piece.end)}`:'播放本段';
  $('removeAudio').hidden=!useLocal;
  const identity=useLocal?'local:'+paper.id:online?'online:'+transcriptSelected:'';
  $('audioEmpty').hidden=!!identity;$('audioPlayer').hidden=!identity;
  $('audioRetry').hidden=!identity;
  if(!identity){
    if(activeAudioIdentity)clearAudioSource();
    $('audioStatus').textContent=transcriptLoading===transcriptSelected&&transcriptSelected?'正在查找这套试卷的音频…':'选择套卷后自动加载在线音频，也可以上传自己的音频。';
    $('audioEmptyTitle').textContent='等待这套试卷的听力';
    $('audioEmptyHint').textContent=transcriptLoadErrorKey===transcriptSelected&&transcriptLoadError?'原文加载失败，请点击下方“重新加载”或上传本地音频。':transcriptDocument&&!online?'这份原文暂无在线音频，可上传 MP3 / M4A / WAV。':'在线音频需联网；点击播放后才会出声。';
    return;
  }
  if(identity===activeAudioIdentity)return;
  clearAudioSource();activeAudioIdentity=identity;
  const audio=$('audio'),revision=audioSourceRevision;
  $('audioName').textContent=useLocal?paper.audioName:`${doc.title||transcriptSelected} · 在线听力`;
  $('audioStatus').textContent=useLocal?'正在使用你上传的音频，A–B 循环可用。':'来源：懒笔记 · 正在准备在线音频…';
  if(useLocal){audioUrl=URL.createObjectURL(paper.audio);audio.src=audioUrl;}
  else if(audio.canPlayType('application/vnd.apple.mpegurl'))audio.src=online.url;
  else if(window.Hls?.isSupported()){
    const player=new window.Hls({maxBufferLength:30,maxMaxBufferLength:60,backBufferLength:30});hlsPlayer=player;
    player.on(window.Hls.Events.ERROR,(_event,data)=>{
      if(revision!==audioSourceRevision||!data.fatal)return;
      $('audioStatus').textContent='在线音频加载失败，请重新连接，或上传本地音频。';
      player.destroy();if(hlsPlayer===player)hlsPlayer=null;
    });
    player.loadSource(online.url);player.attachMedia(audio);
  }else $('audioStatus').textContent='当前浏览器不支持这类在线音频，请更新浏览器或上传本地音频。';
  audio.playbackRate=Number($('audioSpeed').value);
}
function loadAudio(paper){
  clearAudioSource();audioMode=paper?.audio?'local':'online';syncListeningAudio();
}
function waitForAudioMetadata(audio){
  if(audio.readyState>=1&&Number.isFinite(audio.duration))return Promise.resolve();
  return new Promise((resolve,reject)=>{
    const ready=()=>{cleanup();resolve();},failed=()=>{cleanup();reject(Error('音频尚未就绪，请重新连接后再试'));};
    const timer=setTimeout(failed,35000);
    const cleanup=()=>{clearTimeout(timer);audio.removeEventListener('loadedmetadata',ready);audio.removeEventListener('error',failed);};
    audio.addEventListener('loadedmetadata',ready,{once:true});audio.addEventListener('error',failed,{once:true});
  });
}
async function playCurrentAudio(){
  const revision=audioSourceRevision;
  try{await $('audio').play();}
  catch(e){
    if(e.name==='AbortError'||revision!==audioSourceRevision)return;
    throw Error(activeAudioIdentity.startsWith('online:')?'在线音频未能开始播放，请重新连接后重试。':'音频未能开始播放，请检查格式后重试。');
  }
}
async function playListeningSection(){
  const doc=onlineAudioDocument(),piece=doc?.audio?.pieces?.[transcriptSegment];
  if(!piece||audioMode==='local')throw Error('本段时间点只适用于对应的在线原声音频');
  const audio=$('audio'),identity=activeAudioIdentity,revision=audioSourceRevision,anchor=transcriptSegment;
  try{await waitForAudioMetadata(audio);}catch(e){if(identity!==activeAudioIdentity||revision!==audioSourceRevision)return;throw e;}
  if(identity!==activeAudioIdentity||revision!==audioSourceRevision||anchor!==transcriptSegment)return;
  if(piece.start>=audio.duration)throw Error('来源时间点超出音频长度，请手动定位');
  resetAudioLoop();audio.currentTime=piece.start;await playCurrentAudio();
}
function setupAudio(){
  setupAudioLoop();
  const audio=$('audio');$('audioUpload').onclick=()=>$('audioInput').click();
  $('audioInput').onchange=handle(async event=>{
    const file=event.target.files[0],paper=state.current;event.target.value='';if(!file||!paper)return;
    if(file.size>100*1024*1024)throw Error('音频请小于 100 MB');
    if(!file.type.startsWith('audio/')&&!/\.(mp3|m4a|wav|ogg|aac|flac)$/i.test(file.name))throw Error('请选择音频文件');
    paper.audio=file;paper.audioName=file.name;await savePaper(paper);if(paper===state.current)loadAudio(paper);toast('听力已与这份试卷一起保存');
  });
  $('audioOnline').onclick=()=>{audioMode='online';syncListeningAudio();};
  $('audioLocal').onclick=()=>{audioMode='local';syncListeningAudio();};
  $('audioRetry').onclick=()=>{clearAudioSource();syncListeningAudio();};
  $('audioPlaySection').onclick=handle(playListeningSection);
  $('audioPlay').onclick=handle(()=>audio.paused?playCurrentAudio():audio.pause());
  audio.onplay=()=>{$('audioPlay').textContent='Ⅱ';$('audioPlay').setAttribute('aria-label','暂停听力');};
  audio.onpause=()=>{$('audioPlay').textContent='▶';$('audioPlay').setAttribute('aria-label','播放听力');};
  audio.ontimeupdate=()=>{$('audioSeek').value=audio.duration?audio.currentTime/audio.duration*1000:0;$('audioTime').textContent=time(audio.currentTime)+' / '+time(audio.duration);};
  audio.onloadedmetadata=()=>{audio.ontimeupdate();$('audioStatus').textContent=activeAudioIdentity.startsWith('online:')?'来源：懒笔记 · 在线音频已就绪，可播放本段、调速或 A–B 循环。':'本地音频已就绪。';};
  audio.onerror=()=>{if(activeAudioIdentity)$('audioStatus').textContent=activeAudioIdentity.startsWith('online:')?'在线音频暂不可用，请重新连接或上传本地音频。':'音频无法解码，请尝试 MP3 或 WAV 格式。';};
  $('audioSeek').oninput=()=>{if(Number.isFinite(audio.duration))audio.currentTime=Number($('audioSeek').value)/1000*audio.duration;};
  $('audioBack').onclick=()=>{audio.currentTime=Math.max(0,audio.currentTime-10);};
  $('audioForward').onclick=()=>{if(Number.isFinite(audio.duration))audio.currentTime=Math.min(audio.duration,audio.currentTime+10);};
  $('audioSpeed').onchange=()=>{audio.playbackRate=Number($('audioSpeed').value);};
  $('removeAudio').onclick=handle(async()=>{const paper=state.current;if(!paper)return;delete paper.audio;delete paper.audioName;await savePaper(paper);if(paper===state.current)loadAudio(paper);});
  $('audioMute').onclick=()=>{audio.muted=!audio.muted;$('audioMute').textContent=audio.muted?'取消静音':'静音';};
}

let transcriptData=null, transcriptError='', transcriptSelected='', transcriptSegment='', transcriptHidden=false, transcriptContext=null;
let transcriptDocument=null, transcriptLoading='', transcriptLoadError='', transcriptLoadErrorKey='', transcriptRequest=0, listeningRevision=0;
const transcriptMemory=new Map();
function matchTranscriptKey(name, items) {
  const match=String(name||'').match(/(202[2-6])年\s*(\d{1,2})月.*?第\s*([123一二三])\s*套/);
  if(!match)return '';
  const number=({一:1,二:2,三:3})[match[3]]||Number(match[3]);
  const key=`${match[1]}-${match[2].padStart(2,'0')}-${number}`;
  return items.some(item=>item.key===key)?key:'';
}
function safeTranscriptItem(item) {
  try {
    const url=new URL(item.url);
    return /^202[2-6]-(0[369]|12)-[123]$/.test(item.key) && url.origin==='https://english-exam.lazynote.cn'
      && url.pathname===`/cet6/sections/listening/${item.key}/` && !url.search && !url.hash
      && typeof item.title==='string' && Array.isArray(item.segments) && item.segments.length>0
      && item.segments.every(s=>/^lt-\d+$/.test(s.anchor)&&typeof s.label==='string');
  } catch{return false;}
}
function parseLocalTranscript(text) {
  const clean=String(text).replace(/^\uFEFF/,'').replace(/\r/g,'').trim();
  if(!clean || clean.length>100000)throw Error('请输入原文，最多 100,000 字符');
  const paragraphs=clean.split(/\n\s*\n/).map(block=>block.split('\n').filter(line=>!/^\s*\d+\s*$/.test(line)&&!/^\s*\d{1,2}:\d{2}:\d{2}[,.]\d+\s*-->/.test(line)).join('\n').trim()).filter(Boolean).map(en=>({en,zh:''}));
  if(!paragraphs.length)throw Error('没有可读取的正文，请检查文件内容');
  return [{anchor:'local-text',label:'我的原文',paragraphs}];
}
function transcriptIdentity(){return `${state.current?.id||''}:${transcriptSelected}`;}
function clearListeningSelection(){++listeningRevision;$('listeningSelection').value='';$('listeningResult').textContent='';}
async function loadTranscripts() {
  $('transcriptRetry').disabled=true;
  try {
    const response=await fetch('/static/listening-sources.json');
    if(!response.ok)throw Error('听力原文目录暂不可用，请重新加载');
    const data=await response.json();
    if(!Array.isArray(data.items)||!data.items.every(safeTranscriptItem))throw Error('听力原文目录格式无效');
    transcriptData=data;transcriptError='';transcriptContext=null;
  } catch(e){transcriptError=e.message;}
  finally{$('transcriptRetry').disabled=false;renderTranscriptContext();}
}
function renderTranscriptContext() {
  const items=transcriptData?.items||[],paper=state.current;
  $('transcriptCatalogStatus').textContent=transcriptError||(transcriptData?`${items.length} 套在线原文 · 来源：懒笔记 · 也可导入自己的 TXT / SRT`:'正在读取听力原文目录…');
  const context=`${paper?.id||''}:${paper?.transcriptKey||''}`;
  if(context!==transcriptContext){
    const previousContext=transcriptContext;
    transcriptContext=context;
    transcriptSelected=paper?(paper.transcriptKey==='local'&&paper.listeningText?'local':items.some(i=>i.key===paper.transcriptKey)?paper.transcriptKey:matchTranscriptKey(paper.name,items)):(items.some(i=>i.key===transcriptSelected)?transcriptSelected:'');
    transcriptSegment='';if(previousContext!==null&&previousContext!==':')clearListeningSelection();
  }
  const select=$('transcriptSelect');
  select.innerHTML='<option value="">请选择对应的听力原文</option>'+(paper?.listeningText?'<option value="local">我的原文（本地保存）</option>':'')+items.map(i=>`<option value="${esc(i.key)}">${esc(i.title)}</option>`).join('');
  select.value=transcriptSelected;select.disabled=!items.length&&!paper?.listeningText;
  $('transcriptAuto').disabled=!paper||!items.length;
  $('transcriptImport').disabled=!paper;
  const selected=items.find(i=>i.key===transcriptSelected);
  $('transcriptMatch').textContent=transcriptSelected==='local'?'正在阅读你的原文 · 随当前试卷保存在浏览器':selected?`${paper?.transcriptKey?'已手动关联':paper?'已自动匹配':'当前浏览'}：${selected.title}`:paper?'未找到对应原文。可手动选择套卷，或导入自己的原文。':'选择套卷即可阅读；导入和保存笔记需要先打开一份试卷。';
  renderTranscriptViewer();
}
async function requestTranscript(item) {
  const revision=++transcriptRequest,key=item.key;
  transcriptLoading=key;transcriptLoadError='';transcriptLoadErrorKey='';
  renderTranscriptViewer();
  try {
    const data=await api('listening/'+encodeURIComponent(key));
    if(data.key!==key||!Array.isArray(data.sections)||!data.sections.length||!data.sections.every(s=>typeof s.anchor==='string'&&typeof s.label==='string'&&Array.isArray(s.paragraphs)&&s.paragraphs.length&&s.paragraphs.every(p=>typeof p.en==='string'&&typeof p.zh==='string')))throw Error('原文内容格式无效，请重试或导入本地原文');
    if(data.audio){
      if(data.audio.url!==`/api/cet6/audio/${key}/index.m3u8`||!data.audio.pieces||typeof data.audio.pieces!=='object')throw Error('在线音频信息格式无效');
      if(!Object.entries(data.audio.pieces).every(([anchor,p])=>data.sections.some(s=>s.anchor===anchor)&&Number.isFinite(p.start)&&Number.isFinite(p.end)&&p.start>=0&&p.end>p.start&&p.end<=7200))throw Error('音频时间点格式无效');
    }
    transcriptMemory.set(key,data);
  } catch(e){if(revision===transcriptRequest){transcriptLoadError=e.message;transcriptLoadErrorKey=key;}}
  finally{if(revision===transcriptRequest){transcriptLoading='';renderTranscriptViewer();}}
}
function renderTranscriptViewer() {
  const item=transcriptData?.items.find(i=>i.key===transcriptSelected),paper=state.current;
  const local=transcriptSelected==='local'&&paper?.listeningText;
  transcriptDocument=local?{key:'local',sections:parseLocalTranscript(paper.listeningText)}:transcriptMemory.get(transcriptSelected)||null;
  const sections=transcriptDocument?.sections||item?.segments||[];
  if(!sections.some(s=>s.anchor===transcriptSegment))transcriptSegment=sections[0]?.anchor||'';
  $('transcriptSegments').innerHTML=sections.map(s=>`<button class="${s.anchor===transcriptSegment?'active':''}" data-anchor="${esc(s.anchor)}" aria-pressed="${s.anchor===transcriptSegment}">${esc(s.label)}</button>`).join('');
  $('transcriptSegments').querySelectorAll('button').forEach(b=>b.onclick=()=>{transcriptSegment=b.dataset.anchor;transcriptHidden=false;clearListeningSelection();renderTranscriptViewer();$('transcriptText').scrollTop=0;});
  $('transcriptToggle').disabled=!sections.length;$('transcriptToggle').textContent=transcriptHidden?'显示原文':'隐藏原文';
  $('transcriptToggle').setAttribute('aria-expanded',String(!transcriptHidden));$('transcriptViewer').hidden=transcriptHidden;
  const link=$('transcriptSource');link.hidden=!item;if(item)link.href=item.url+'#'+transcriptSegment;else link.removeAttribute('href');
  const current=transcriptDocument?.sections.find(s=>s.anchor===transcriptSegment);
  const status=$('transcriptReadStatus');
  status.textContent=current?`${current.label} · ${current.paragraphs.length} 段 · 选中英文可翻译、讲解或加入笔记`:transcriptLoadError&&transcriptLoadErrorKey===transcriptSelected?transcriptLoadError:transcriptLoading===transcriptSelected&&item?'正在读取这套原文…':'选择一套听力原文，或导入自己的文字。';
  status.classList.toggle('error',!!transcriptLoadError&&transcriptLoadErrorKey===transcriptSelected);
  const text=$('transcriptText');text.setAttribute('aria-busy',String(!!item&&!current&&transcriptLoading===item.key));
  text.innerHTML=current?current.paragraphs.map((p,i)=>`<div class="listening-paragraph"><span class="paragraph-number">${String(i+1).padStart(2,'0')}</span><div><p class="listening-en" lang="en">${esc(p.en)}</p>${p.zh?`<p class="listening-zh" lang="zh-CN" ${$('transcriptChinese').checked?'':'hidden'}>${esc(p.zh)}</p>`:''}</div></div>`).join(''):'';
  $('transcriptChinese').disabled=!current?.paragraphs.some(p=>p.zh);
  syncListeningAudio();
  if(location.hash==='#notes'&&item&&!current&&transcriptLoading!==item.key&&transcriptLoadErrorKey!==item.key)void requestTranscript(item);
}
let listeningBusy=false;
async function listeningAsk(mode) {
  if(listeningBusy)return;
  const text=$('listeningSelection').value.trim();if(!text)throw Error('请先在原文中选中英文，或输入要查询的内容');
  if(text.length>5000)throw Error('单次最多查询 5,000 字符，请缩小选择范围');
  const revision=++listeningRevision,identity=transcriptIdentity();
  listeningBusy=true;
  for(const id of ['listeningTranslate','listeningExplain'])$(id).disabled=true;
  $('listeningResult').classList.remove('error');$('listeningResult').setAttribute('aria-busy','true');
  const stopWaiting=startAIWaiting('listeningResult',mode,()=>revision===listeningRevision&&identity===transcriptIdentity());
  try{
    const result=await api(mode,{text,question:''});
    if(revision===listeningRevision&&identity===transcriptIdentity())$('listeningResult').textContent=result.translation||result.answer;
  }catch(e){if(revision===listeningRevision&&identity===transcriptIdentity()){$('listeningResult').textContent=e.message;$('listeningResult').classList.add('error');}}
  finally{stopWaiting();listeningBusy=false;$('listeningResult').setAttribute('aria-busy','false');for(const id of ['listeningTranslate','listeningExplain'])$(id).disabled=false;}
}
function setupTranscripts() {
  $('transcriptSelect').onchange=handle(async event=>{
    const key=event.target.value,paper=state.current;
    if(key==='local'?!paper?.listeningText:key&&!transcriptData?.items.some(i=>i.key===key))return;
    transcriptSelected=key;transcriptSegment='';clearListeningSelection();
    if(paper){paper.transcriptKey=key;transcriptContext=`${paper.id}:${key}`;}
    renderTranscriptContext();if(paper)await savePaper(paper);
  });
  $('transcriptAuto').onclick=handle(async()=>{const paper=state.current;if(!paper)return;delete paper.transcriptKey;transcriptContext=null;clearListeningSelection();renderTranscriptContext();await savePaper(paper);});
  $('transcriptToggle').onclick=()=>{transcriptHidden=!transcriptHidden;renderTranscriptViewer();};
  $('transcriptChinese').onchange=()=>{$('transcriptText').querySelectorAll('.listening-zh').forEach(p=>p.hidden=!$('transcriptChinese').checked);};
  $('transcriptRetry').onclick=()=>{if(transcriptSelected&&transcriptSelected!=='local'){transcriptMemory.delete(transcriptSelected);transcriptLoadErrorKey='';transcriptLoading='';++transcriptRequest;}if(!transcriptData)void loadTranscripts();else renderTranscriptViewer();};
  const selectText=()=>{
    const selection=getSelection();if(!selection||selection.isCollapsed||!selection.rangeCount)return;
    const range=selection.getRangeAt(0),reader=$('transcriptText');
    if(!reader.contains(range.startContainer)||!reader.contains(range.endContainer))return;
    const text=selection.toString().trim();if(text){clearListeningSelection();$('listeningSelection').value=text.slice(0,5000);}
  };
  $('transcriptText').addEventListener('mouseup',selectText);$('transcriptText').addEventListener('keyup',selectText);$('transcriptText').addEventListener('touchend',()=>setTimeout(selectText,100),{passive:true});
  $('listeningSelection').oninput=()=>{++listeningRevision;$('listeningResult').textContent='';};
  $('listeningTranslate').onclick=handle(()=>listeningAsk('translate'));$('listeningExplain').onclick=handle(()=>listeningAsk('explain'));
  $('listeningToNotes').onclick=handle(async()=>{
    const paper=state.current,text=$('listeningSelection').value.trim();if(!paper)throw Error('请先打开一份试卷，再保存笔记');if(!text)throw Error('请先选择原文中的句子');
    const label=transcriptDocument?.sections.find(s=>s.anchor===transcriptSegment)?.label||'听力原文';
    paper.notes=[paper.notes||'',`【${label}】\n${text}`].filter(Boolean).join('\n\n');$('notesInput').value=paper.notes;
    await savePaper(paper);$('noteState').textContent='刚刚保存';toast('已加入当前试卷笔记');
  });
  let importPaper=null;
  $('transcriptImport').onclick=()=>{importPaper=state.current;if(!importPaper)return;$('transcriptImportText').value=importPaper.listeningText||'';$('transcriptImportStatus').textContent='按空行分段；SRT 文件会自动去除时间码。';$('transcriptImportDialog').showModal();};
  $('transcriptImportClose').onclick=()=>$('transcriptImportDialog').close();
  $('transcriptImportFile').onchange=handle(async event=>{
    const file=event.target.files[0];event.target.value='';if(!file)return;if(file.size>400000||!/\.(txt|srt)$/i.test(file.name))throw Error('请选择 400 KB 以内的 TXT 或 SRT 文件');
    const text=await file.text();parseLocalTranscript(text);$('transcriptImportText').value=text;$('transcriptImportStatus').textContent='已读取 '+file.name+'，检查后保存。';
  });
  $('transcriptImportSave').onclick=async()=>{
    try{
      if(!importPaper||importPaper!==state.current)throw Error('当前试卷已变化，请重新打开导入窗口');
      const text=$('transcriptImportText').value;parseLocalTranscript(text);
      const updated={...importPaper,listeningText:text,transcriptKey:'local'};await savePaper(updated);Object.assign(importPaper,updated);
      transcriptContext=null;transcriptSegment='';transcriptHidden=false;clearListeningSelection();renderTranscriptContext();$('transcriptImportDialog').close();toast('原文已随当前试卷保存');
    }catch(e){$('transcriptImportStatus').textContent=e.message;}
  };
  window.addEventListener('hashchange',renderTranscriptViewer);void loadTranscripts();
}
let audioLoopStart=null,audioLoopEnd=null,audioLoopEnabled=false;
function renderAudioLoop(){
  $('audioLoopStatus').textContent=`A ${audioLoopStart===null?'未标记':time(audioLoopStart)} · B ${audioLoopEnd===null?'未标记':time(audioLoopEnd)}`;
  $('audioLoopToggle').disabled=audioLoopStart===null||audioLoopEnd===null;
  $('audioLoopToggle').textContent=audioLoopEnabled?'停止循环':'A–B 循环';$('audioLoopToggle').setAttribute('aria-pressed',String(audioLoopEnabled));
}
function resetAudioLoop(){audioLoopStart=null;audioLoopEnd=null;audioLoopEnabled=false;renderAudioLoop();}
function setupAudioLoop(){
  const audio=$('audio');
  $('audioMarkA').onclick=()=>{audioLoopStart=audio.currentTime;audioLoopEnd=null;audioLoopEnabled=false;renderAudioLoop();};
  $('audioMarkB').onclick=handle(()=>{if(audioLoopStart===null||audio.currentTime<audioLoopStart+.5)throw Error('先标记 A，再在至少半秒后的地方标记 B');audioLoopEnd=audio.currentTime;renderAudioLoop();});
  $('audioLoopToggle').onclick=handle(async()=>{audioLoopEnabled=!audioLoopEnabled;renderAudioLoop();if(audioLoopEnabled){audio.currentTime=audioLoopStart;try{await playCurrentAudio();}catch(e){audioLoopEnabled=false;renderAudioLoop();throw e;}}});
  $('audioLoopClear').onclick=resetAudioLoop;
  audio.addEventListener('timeupdate',()=>{if(audioLoopEnabled&&!audio.paused&&audio.currentTime>=audioLoopEnd)audio.currentTime=audioLoopStart;});
  audio.addEventListener('ended',()=>{if(audioLoopEnabled){audio.currentTime=audioLoopStart;void audio.play().catch(()=>{audioLoopEnabled=false;renderAudioLoop();});}});
  resetAudioLoop();
}

function renderNotesContext() {
  const select = $('notesPaperSelect');
  select.innerHTML = state.files.length
    ? state.files.map(paper => `<option value="${esc(paper.id)}">${esc(paper.name.replace(/\.pdf$/i, ''))}</option>`).join('')
    : '<option value="">还没有试卷，请先上传 PDF 或打开一份真题</option>';
  select.disabled = !state.files.length;
  select.value = state.current?.id || '';
  $('notesPaperHint').textContent = state.current
    ? '正在使用这份试卷的音频和笔记，修改会自动保存。'
    : '先上传 PDF 或从真题资源中打开一份试卷，再添加听力和笔记。';
  $('exportNotes').disabled = !state.current;
  renderTranscriptContext();
}
function setupNotes() {
  setupTranscripts();
  renderNotesContext();
  $('notesPaperSelect').onchange = handle(async event => {
    const paper = state.files.find(file => file.id === event.target.value);
    if (paper && paper.id !== state.current?.id) await openPaper(paper);
  });
  $('notesInput').disabled = true;
  $('notesInput').oninput = handle(async () => { if (!state.current) return; state.current.notes = $('notesInput').value; await savePaper(); $('noteState').textContent = '刚刚保存'; });
  $('exportNotes').onclick = () => { if (!state.current) return toast('请先打开一份试卷'); download(new Blob([state.current.notes || ''], {type:'text/plain;charset=utf-8'}), state.current.name.replace(/\.pdf$/i,'')+'-笔记.txt'); };
}
async function loadCatalog(refresh=false) {
  const button = $('refreshResources'); button.disabled = true; button.textContent = refresh ? '正在更新…' : '读取目录…';
  try { state.catalog = await api(refresh ? 'resources/refresh' : 'resources', refresh ? {} : undefined); renderResources(); if (refresh) toast('资源目录已更新'); }
  catch (e) { $('resourceNote').textContent = e.message; }
  finally { button.disabled = false; button.textContent = '↻ 更新资源目录'; }
}
function renderResources() {
  const catalog = state.catalog; if (!catalog) return;
  const years = [2026,2025,2024,2023,2022];
  $('yearFilters').innerHTML = ['all',...years].map(year => `<button data-year="${year}" class="${String(year) === String(state.year) ? 'active' : ''}" aria-pressed="${String(year) === String(state.year)}">${year === 'all' ? '全部年份' : year}</button>`).join('');
  $('yearFilters').querySelectorAll('button').forEach(b => b.onclick = () => { state.year = b.dataset.year; renderResources(); });
  const items = catalog.items || [], whole = items.filter(i => i.kind === 'whole'), answers = items.filter(i => i.kind === 'answer');
  $('resourceSummary').textContent = `${whole.length} 套真题 · ${answers.length} 份纯答案 · 更新于 ${(catalog.checked_at || '未知').slice(0,10)}`;
  const partial = new Set(whole.filter(i => i.content_note).map(i => i.url.split('/').at(-2))).size;
  $('resourceNote').textContent = `2022—2026 年，含 2022 年 9 月及 2023 年 3 月场次；2026 年 12 月尚未举行。${partial ? partial+' 套资料存在缺题，已逐项标出。' : ''}答案已整理为独立 PDF，保留答案、范文及参考译文。${catalog.pending_answers ? catalog.pending_answers+' 份新增答案待整理。' : ''}第三方参考答案。`;
  const query = $('resourceSearch').value.trim().toLowerCase(), kind = $('resourceKind').value;
  const selected = items.filter(i => (state.year === 'all' || i.year === Number(state.year)) && (kind === 'all' || (kind === 'whole' ? ['whole','answer'].includes(i.kind) : kind === 'paper' ? i.kind === 'whole' : i.kind === kind)) && i.title.toLowerCase().includes(query));
  $('resourceGrid').innerHTML = selected.length ? selected.map(item => `<article class="resource-card"><div class="resource-top"><span class="year">${item.year}<small>${item.month ? item.month+' 月' : '汇编'}</small></span><span class="resource-tag ${item.status === 'verified' ? 'verified' : ''}">${item.kind === 'answer' ? '纯答案 PDF' : item.status === 'verified' ? 'PDF 可读' : item.status === 'unavailable' ? '链接暂不可用' : '目录已收录'}</span></div><h3>${esc(item.title.replace(/\.pdf$/i,'').replace(/^英语六级\d{4}年\d+月/,''))}</h3><p>${item.pages ? item.pages+' 页 · ' : ''}${item.kind === 'answer' ? (item.answer_count ? '选择题答案 / 写作范文 / 参考译文' : '写作范文 / 参考译文') : '学习资料 · 来源：懒笔记'}${item.content_note ? '<br><span class="missing-note">'+esc(item.content_note)+'</span>' : ''}</p><div class="resource-actions"><button data-open="${item.id}" class="small-btn">${item.kind === 'answer' ? '查看答案' : '打开练习'}</button><a ${item.kind === 'answer' ? 'download="'+esc(item.title)+'" ' : ''}href="${esc(item.url)}" target="_blank" rel="noreferrer">下载 ↗</a></div></article>`).join('') : '<p class="resource-empty">没有匹配资源，换个年份或关键词试试。</p>';
  $('resourceGrid').querySelectorAll('[data-open]').forEach(button => button.onclick = handle(async () => {
    const item = items.find(i => i.id === button.dataset.open); button.disabled = true; button.textContent = '正在载入…';
    try {
      const response = await fetch('/api/cet6/papers/'+item.id);
      if (!response.ok) { const data = await response.json(); throw Error(data.error); }
      const blob = await response.blob(); await addFiles([new File([blob],item.title,{type:'application/pdf'})]); $('reader').scrollIntoView({behavior:'smooth'});
    } finally { button.disabled = false; button.textContent = item.kind === 'answer' ? '查看答案' : '打开练习'; }
  }));
  $('extraSearch').href = 'https://www.bing.com/search?q='+encodeURIComponent(`${state.year === 'all' ? '2022 2023 2024 2025 2026' : state.year} 大学英语六级 真题 PDF`);
}
async function updateAIStatus() { const cfg = await api('config'); $('aiBadge').textContent = cfg.configured ? 'AI 已配置' : '词典模式'; return cfg; }
async function showSettings() {
  const config = await updateAIStatus(); $('apiBase').value = config.base_url; $('apiModel').value = config.model; $('apiVisionModel').value = config.vision_model || ''; $('apiKey').value = '';
  $('keyHint').textContent = config.has_key ? '已保存密钥；地址不变时留空表示保留。更换服务商地址需重新输入密钥。' : '本机模型无需密钥时可留空。';
  $('settingsStatus').textContent = ''; $('settingsDialog').showModal();
}
function setupSettings() {
  $('aiSettings').onclick = $('assistantSettings').onclick = handle(showSettings);
  $('closeSettings').onclick = () => { $('apiKey').value = ''; $('settingsDialog').close(); };
  $('settingsDialog').addEventListener('close', () => { $('apiKey').value = ''; });
  $('settingsForm').onsubmit = async event => {
    event.preventDefault();
    try { await api('config', {base_url:$('apiBase').value, model:$('apiModel').value, vision_model:$('apiVisionModel').value.trim(), api_key:$('apiKey').value}); $('apiKey').value = ''; await updateAIStatus(); $('settingsStatus').textContent = '配置已保存在本机。可以测试连接，或关闭窗口开始翻译与讲解。'; }
    catch (e) { $('settingsStatus').textContent = e.message; }
  };
  $('checkConfig').onclick = async () => { $('checkConfig').disabled = true; $('settingsStatus').textContent = '正在用已保存的配置发送一条简短测试消息…'; try { await api('config/check',{}); $('settingsStatus').textContent = '连接成功，AI 已返回响应。'; } catch(e) { $('settingsStatus').textContent = e.message; } finally { $('checkConfig').disabled = false; } };
  $('deleteConfig').onclick = handle(async () => { if (!confirm('移除本机保存的 AI 地址、模型和密钥？')) return; await api('config/delete',{}); await updateAIStatus(); $('apiBase').value=''; $('apiModel').value=''; $('apiVisionModel').value=''; $('apiKey').value=''; $('settingsStatus').textContent='本机配置已移除'; });
}
function setup() {
  ['openUpload','emptyUpload','dropZone'].forEach(id => $(id).onclick = () => $('pdfInput').click());
  $('pdfInput').onchange = handle(async event => { const files = [...event.target.files]; event.target.value=''; await addFiles(files); });
  $('dropZone').ondragover = e => { e.preventDefault(); $('dropZone').classList.add('drag'); };
  $('dropZone').ondragleave = () => $('dropZone').classList.remove('drag');
  $('dropZone').ondrop = handle(async e => { e.preventDefault(); $('dropZone').classList.remove('drag'); await addFiles([...e.dataTransfer.files]); });
  $('zoomOut').onclick = handle(() => setZoom(state.zoom-.1)); $('zoomIn').onclick = handle(() => setZoom(state.zoom+.1)); $('fitPage').onclick = handle(() => setZoom(1));
  $('exportPdf').onclick = handle(exportAnnotated); $('refreshResources').onclick = () => loadCatalog(true);
  $('resourceKind').onchange = $('resourceSearch').oninput = renderResources;
  $('exportCatalog').onclick = () => { if (state.catalog) download(new Blob([JSON.stringify(state.catalog,null,2)],{type:'application/json'}),'六级真题资源-2022-2026.json'); };
  setupInk(); setupSelection(); setupAudio(); setupNotes(); setupSettings(); updateControls();
  let timer, lastWidth = 0;
  new ResizeObserver(entries => { const width = entries[0].contentRect.width; if (Math.abs(width-lastWidth)<1) return; lastWidth = width; clearTimeout(timer); timer = setTimeout(() => { if (state.pdf && state.ready) void buildPages(readingPosition()); },250); }).observe($('readerViewport'));
  document.addEventListener('keydown', handle(async event => {
    if ((event.metaKey||event.ctrlKey) && event.key.toLowerCase()==='s') { event.preventDefault(); await savePaper(); toast('已保存到此浏览器'); }
  }));
}
setup();
try {
  db = await initDB(); state.files = (await dbAction('getAll')).sort((a,b)=>b.createdAt-a.createdAt); renderFiles();
  $('sessionStatus').textContent = '本地阅读模式';
  const last = localStorage.getItem('cet6-last'), paper = state.files.find(f=>f.id===last) || state.files[0]; if (paper) await openPaper(paper);
} catch (e) { $('sessionStatus').textContent = '存储不可用'; toast(e.message); }
void loadCatalog(); void updateAIStatus().catch(() => { $('aiBadge').textContent = '服务未连接'; });
