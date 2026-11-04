const $ = id => document.getElementById(id);
const labels = {
  writing: {tag:'WRITE WITH CONFIDENCE', name:'写作练习', title:'把想法，写得更好。', intro:'写下你的观点，让每一次修改都有方向。', source:'写作题目 / 要求（可选）', sourceHint:'粘贴题目、字数要求或写作主题，AI 可以更准确地判断是否切题。', answer:'我的英文作文', answerHint:'在这里写下你的作文，或者上传手写图片识别文字…', badge:'01 / WRITING', tips:['先表达清楚，再追求精彩','让每一段都有一个明确的中心','用具体例子支持自己的观点']},
  translation: {tag:'BRIDGE TWO LANGUAGES', name:'翻译练习', title:'让原意，准确抵达。', intro:'对照中文原文，练习准确、自然的英文表达。', source:'中文原文（必填）', sourceHint:'粘贴需要翻译的中文段落，也可以通过图片识别填入。', answer:'我的英文译文', answerHint:'先独立完成你的翻译，再让 AI 对照原文分析…', badge:'02 / TRANSLATION', tips:['先理清句子主干与逻辑关系','检查关键信息是否完整传达','修改后再读一遍，看表达是否自然']}
};
async function request(path, body) {
  const res = await fetch('/api/cet6/practice/'+path, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data = await res.json();
  if (!res.ok) throw Error(data.error || '请求失败，请稍后重试');
  return data;
}
export function wordCount(value) { return (value.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length; }
export function sameDraft(a, b) { return a.source === b.source && a.answer === b.answer; }
function template(kind) {
  const l = labels[kind], id = name => `${kind}-${name}`;
  return `<section id="${kind}" class="practice-view" hidden aria-labelledby="${id('title')}">
    <div class="practice-heading"><div><span class="eyebrow">${l.tag}</span><h1 id="${id('title')}">${l.title}</h1><p>${l.intro}</p></div><span class="practice-number">${l.badge}</span></div>
    <div class="practice-layout"><div class="practice-editor card">
      <div class="practice-card-head"><h2>${l.name}</h2><span id="${id('saved')}" class="draft-status" role="status">草稿自动保存到此浏览器</span></div>
      <label for="${id('source')}">${l.source}</label><textarea id="${id('source')}" class="practice-source" maxlength="8000" rows="3" placeholder="${l.sourceHint}"></textarea>
      <div class="practice-label-row"><label for="${id('answer')}">${l.answer}</label><span id="${id('count')}">0 words</span></div>
      <textarea id="${id('answer')}" class="practice-answer" maxlength="15000" rows="12" spellcheck="true" lang="en" placeholder="${l.answerHint}"></textarea>
      <details class="image-import" id="${id('import')}"><summary>↥ 上传手写图片，识别文字 <span>JPG / PNG / WebP</span></summary><div class="image-import-body">
        <p>先选图，再点击识别。识别结果可以校对后填入正文，多张图片可逐张追加。</p>
        <label class="image-file-label" for="${id('image')}">选择图片<input id="${id('image')}" type="file" accept="image/jpeg,image/png,image/webp"></label>
        <div id="${id('imageBox')}" class="image-preview" hidden><img id="${id('preview')}" alt="待识别的手写图片"><button id="${id('removeImage')}" class="small-btn" type="button">移除图片</button></div>
        <div class="ocr-actions"><button id="${id('ocr')}" class="small-btn" disabled>✦ 识别文字</button><small>只在点击识别时，将图片发送至你配置的 AI。</small></div>
        <p id="${id('ocrStatus')}" class="practice-status" role="status"></p>
        <div id="${id('ocrResult')}" hidden><label for="${id('recognized')}">识别结果 · 请先核对，再填入</label><textarea id="${id('recognized')}" rows="7" maxlength="15000"></textarea>
          <div class="ocr-apply"><label for="${id('target')}">填入位置</label><select id="${id('target')}"><option value="answer">${l.answer}</option><option value="source">${kind === 'writing' ? '写作题目 / 要求' : '中文原文'}</option></select><button id="${id('append')}" class="small-btn">追加填入</button><button id="${id('replace')}" class="text-btn">替换该栏内容</button></div>
        </div>
      </div></details>
      <div class="practice-submit"><button id="${id('review')}" class="primary-btn">✦ AI 点评${kind === 'writing' ? '作文' : '翻译'} ↗</button><button id="${id('export')}" class="text-btn">导出草稿与点评</button><button id="${id('clear')}" class="text-btn">清空练习</button></div>
      <p id="${id('status')}" class="practice-status" role="status"></p>
      <small class="practice-privacy">点评会将本页题目与英文正文发送至已配置的 AI。原文保留，建议仅供练习参考。清理浏览器数据会删除草稿，请及时导出。</small>
    </div><aside class="practice-feedback" aria-label="${l.name}点评">
      <div class="feedback-heading"><span class="eyebrow">YOUR NEXT STEP</span><h2>每一稿，都向前一步。</h2><p>原文有依据，修改有理由。</p></div>
      <div class="feedback-guide" id="${id('guide')}"><span class="feedback-symbol">✎</span><h3>你的专属反馈，等你落笔</h3><p>完成左侧练习后，点击 AI 点评。</p><ul>${l.tips.map(t=>`<li>${t}</li>`).join('')}</ul><div class="feedback-tags"><span>整体评价</span><span>逐句修改</span><span>提升建议</span><span>参考改写</span></div><button class="small-btn practice-settings">配置 AI 助教</button></div>
      <div id="${id('reportBox')}" hidden><p id="${id('reportMeta')}" class="report-meta"></p><p id="${id('stale')}" class="report-stale" hidden>正文或题目已修改，以下为上一稿的点评。可以重新提交。</p><div id="${id('report')}" class="practice-report" tabindex="0"></div><details class="review-original"><summary>查看这次点评对应的原文</summary><pre id="${id('original')}"></pre></details></div>
    </aside></div>
  </section>`;
}
async function imageData(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw Error('请选择 JPG、PNG 或 WebP 图片');
  if (file.size > 20 * 1024 * 1024) throw Error('图片超过 20 MB，请先裁剪或缩小');
  const bitmap = await createImageBitmap(file);
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 80_000_000) throw Error('图片尺寸过大，请先裁剪');
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d'); ctx.fillStyle='#fff'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    const data = canvas.toDataURL('image/jpeg',0.9);
    if (data.length > 5_600_000) throw Error('处理后的图片仍然过大，请裁剪后再试');
    return data;
  } finally { bitmap.close(); }
}
function setupPractice(kind) {
  const el = name => $(`${kind}-${name}`), key = 'cet6-practice-v1-'+kind;
  let report = null, revision = 0, imageRevision = 0, picture = null, previewURL = null, busy = false, recognizing = false;
  const draft = () => ({source:el('source').value, answer:el('answer').value});
  function renderReport() {
    el('guide').hidden = !!report; el('reportBox').hidden = !report;
    if (!report) return;
    el('report').textContent = report.text;
    el('reportMeta').textContent = 'AI 练习反馈 · '+new Date(report.createdAt).toLocaleString('zh-CN');
    el('stale').hidden = sameDraft(report, draft());
    el('original').textContent = `${labels[kind].source}\n${report.source || '未填写'}\n\n${labels[kind].answer}\n${report.answer}`;
  }
  function save() {
    try { localStorage.setItem(key,JSON.stringify({...draft(),report})); el('saved').textContent='草稿已自动保存'; }
    catch { el('saved').textContent='保存失败，请导出备份'; }
  }
  function changed() {
    revision++; el('count').textContent=wordCount(el('answer').value)+' words';
    renderReport(); save();
  }
  try {
    const stored = JSON.parse(localStorage.getItem(key) || 'null');
    if (stored) {
      el('source').value = typeof stored.source === 'string' ? stored.source.slice(0,8000) : '';
      el('answer').value = typeof stored.answer === 'string' ? stored.answer.slice(0,15000) : '';
      if (stored.report && ['source','answer','text','createdAt'].every(k=>typeof stored.report[k] === 'string')) report=stored.report;
    }
  } catch { el('saved').textContent='草稿暂时无法读取，请及时导出'; }
  el('count').textContent=wordCount(el('answer').value)+' words'; renderReport();
  el('source').oninput=el('answer').oninput=changed;
  function resetImage() {
    imageRevision++; picture=null;
    if (previewURL) URL.revokeObjectURL(previewURL); previewURL=null;
    el('preview').removeAttribute('src'); el('image').value=''; el('imageBox').hidden=true;
    el('ocr').disabled=true; el('ocrResult').hidden=true; el('recognized').value=''; el('ocrStatus').textContent='';
  }
  el('removeImage').onclick=resetImage;
  el('image').onchange=async () => {
    const file=el('image').files[0]; if (!file) return;
    resetImage(); const token=imageRevision; el('ocrStatus').textContent='正在准备图片…';
    try {
      const data=await imageData(file); if (token !== imageRevision) return;
      picture=data; previewURL=URL.createObjectURL(file); el('preview').src=previewURL; el('imageBox').hidden=false;
      el('ocr').disabled=recognizing; el('ocrStatus').textContent='图片已准备好。点击“识别文字”后再核对结果。';
    } catch(e) { if(token===imageRevision) el('ocrStatus').textContent=e.message || '无法读取图片，请更换文件'; }
  };
  el('ocr').onclick=async () => {
    if (!picture || recognizing) return;
    const token=imageRevision; recognizing=true; el('ocr').disabled=true; el('ocrStatus').textContent='AI 正在识别文字，请稍候…';
    try {
      const data=await request('ocr',{image:picture}); if(token!==imageRevision) return;
      el('recognized').value=data.text; el('ocrResult').hidden=false; el('ocrStatus').textContent='识别完成，请核对拼写和无法辨认处，再填入。';
    } catch(e) { if(token===imageRevision) el('ocrStatus').textContent=e.message; }
    finally { recognizing=false; el('ocr').disabled=!picture; }
  };
  function applyOCR(replace) {
    const target=el(el('target').value), text=el('recognized').value.trim();
    if (!text) { el('ocrStatus').textContent='识别内容为空，请输入或重新识别'; return; }
    const value=replace ? text : [target.value.trim(),text].filter(Boolean).join('\n\n');
    if (value.length > target.maxLength) { el('ocrStatus').textContent=`内容超过该栏 ${target.maxLength} 字符限制，请缩短后填入`; return; }
    if (replace && target.value.trim() && !confirm('替换该栏已有内容？原有文字将被覆盖。')) return;
    target.value=value; changed(); target.focus(); el('ocrStatus').textContent='已填入。请检查正文后点击 AI 点评。';
  }
  el('append').onclick=()=>applyOCR(false); el('replace').onclick=()=>applyOCR(true);
  el('review').onclick=async () => {
    if (busy) return;
    const snapshot=draft(), token=revision;
    if (!snapshot.answer.trim()) { el('status').textContent='请先输入或识别你的英文正文'; el('answer').focus(); return; }
    if (kind==='translation' && !snapshot.source.trim()) { el('status').textContent='请先填写中文原文，便于对照点评'; el('source').focus(); return; }
    busy=true; el('review').disabled=true; el('status').textContent='AI 正在阅读这一稿并整理建议…';
    el('reportBox').setAttribute('aria-busy','true');
    try {
      const data=await request('review',{kind,...snapshot});
      if (token!==revision) { el('status').textContent='等待期间内容已修改，本次结果已忽略。请提交当前稿。'; return; }
      report={...snapshot,text:data.answer,createdAt:new Date().toISOString()}; renderReport(); save(); el('status').textContent='点评已完成，原文已保留。';
    } catch(e) { el('status').textContent=e.message; }
    finally { busy=false; el('review').disabled=false; el('reportBox').setAttribute('aria-busy','false'); }
  };
  el('clear').onclick=()=> {
    if(!confirm('清空本模块的题目、正文和点评？需要保留时请先导出。')) return;
    el('source').value=''; el('answer').value=''; report=null; resetImage(); changed(); el('status').textContent='已清空本次练习';
  };
  el('export').onclick=()=> {
    const d=draft();
    const text=`${labels[kind].name}\n\n${labels[kind].source}\n${d.source}\n\n${labels[kind].answer}\n${d.answer}`+(report ? `\n\nAI 点评（${report.createdAt}）\n${report.text}\n\n点评所依据的题目与正文\n${report.source}\n\n${report.answer}` : '');
    const url=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a'); a.href=url; a.download=labels[kind].name+'-'+new Date().toISOString().slice(0,10)+'.txt'; a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
}
function setupNavigation() {
  function route() {
    const kind=location.hash.slice(1), isPractice=kind==='writing'||kind==='translation', isNotes=kind==='notes';
    document.querySelector('.app-shell').hidden=isPractice||isNotes; $('practiceWorkspace').hidden=!isPractice; $('notes').hidden=!isNotes;
    for (const name of Object.keys(labels)) $(name).hidden=name!==kind;
    document.querySelectorAll('nav a').forEach(a => { if(a.hash===location.hash) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current'); });
    if(isPractice||isNotes) { $('translateBubble').hidden=true; window.scrollTo(0,0); }
  }
  window.addEventListener('hashchange',route); route();
  $('openUpload').addEventListener('click',()=>{ location.hash='reader'; });
}
function init() {
  $('practiceWorkspace').innerHTML=Object.keys(labels).map(template).join('');
  Object.keys(labels).forEach(setupPractice); setupNavigation();
  document.querySelectorAll('.practice-settings').forEach(b=>b.onclick=()=>$('aiSettings').click());
}
init();
