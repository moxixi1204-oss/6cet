#!/usr/bin/env python3
"""Build compact answer PDFs from the downloaded source PDFs, without AI rewriting.
Requires pypdf and reportlab; ordinary website startup does not require these packages.
"""
import argparse, hashlib, html, json, re
from pathlib import Path
from pypdf import PdfReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib import colors
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak, KeepTogether

GROUPS={'listening':(1,25),'part3-section-a':(26,35),'part3-section-b':(36,45),'part3-section-c':(46,50),'part3-section-c-2':(51,55)}

def footer(text):
 matches=re.findall(r'https://english-exam\.lazynote\.cn/cet6/sections/([^\s?]+)',text)
 if not matches:return None
 parts=matches[-1].strip('/').split('/')
 return 'listening' if parts[0]=='listening' else parts[-1]

def clean(text):
 return '\n'.join(line for line in text.splitlines() if not ('懒笔记' in line and 'https://' in line))

def extract_all(ROOT, OUT):
 ITEMS=[i for i in json.loads((ROOT/'web/resources.json').read_text())['items'] if i['kind']=='whole' and '答案解析' in i['title']]
 (OUT/'text').mkdir(parents=True,exist_ok=True)
 records=[]
 for item in ITEMS:
  cache=OUT/'text'/f"{item['id']}.json"
  if cache.exists():pages=json.loads(cache.read_text())
  else:
   reader=PdfReader(ROOT/'.cet6-cache'/f"{item['id']}.pdf")
   pages=[]
   for idx,p in enumerate(reader.pages):
    raw=p.extract_text() or ''; section=footer(raw)
    layout=p.extract_text(extraction_mode='layout') if '【答案】' in raw else ''
    pages.append({'page':idx+1,'section':section,'text':clean(raw),'layout':clean(layout)})
   cache.write_text(json.dumps(pages,ensure_ascii=False))
  answers={}; evidence={};issues=[]; counts={}
  for section,(low,high) in GROUPS.items():
   relevant=[p for p in pages if p['section']==section or (section=='part3-section-c' and p['section']=='part3-section-c-1')]
   text='\n'.join(p['layout'] or p['text'] for p in relevant)
   pattern=r'(?m)^\s*(\d{1,2})\.\s*(?=A\))' if section=='listening' else r'(?m)^\s*(\d{1,2})\.\s*(?=\S)'
   events=[(m.start(),'q',int(m[1])) for m in re.finditer(pattern,text) if low<=int(m[1])<=high]
   events += [(m.start(),'a',m[1]) for m in re.finditer(r'【答案】\s*([A-Z])(?=[^A-Za-z]|$)',text)]
   current=None; found={}
   for pos,typ,value in sorted(events):
    if typ=='q':current=value
    elif current is not None:
     if current in found and found[current]!=value:issues.append(f'conflicting {current}')
     found[current]=value
   raw_values=re.findall(r'【答案】\s*([A-Z])', '\n'.join(p['text'] for p in relevant))
   if raw_values != [found[n] for n in sorted(found)]:issues.append(section+' answer order mismatch')
   counts[section]={'markers':len(re.findall(r'【答案】',text)),'mapped':len(found),'pages':len(relevant)}
   for n,value in found.items():answers[str(n)]=value
   evidence[section]=[p['page'] for p in relevant if '【答案】' in p['text']]
  # Extract only the English model answer, before translations/explanations.
  writing='\n'.join(p['text'] for p in pages if p['section']=='part1')
  essay=re.search(r'【参考范文[^】]*】[^\n]*\n(.*?)【参考译文】',writing,re.S)
  essay=essay[1].strip() if essay else ''
  translation='\n'.join(p['text'] for p in pages if p['section']=='part-iv')
  tr=re.search(r'(?m)^参考译文\s*\n(.*?)(?=【衔接】|逐句解析|【主旨】|【译法】|【时态】)',translation,re.S)
  translation_answer=''
  if tr:
   lines=tr[1].splitlines();start=next((i for i,line in enumerate(lines) if re.match(r'^[A-Za-z“"\']',line.strip()) and not re.search(r'[\u4e00-\u9fff]',line)),None)
   if start is not None:translation_answer='\n'.join(lines[start:]).strip()
  result={'source':item,'answers':answers,'essay':essay,'translation':translation_answer,'counts':counts,'evidence':evidence,'issues':issues}
  (OUT/'text'/f"{item['id']}-answers.json").write_text(json.dumps(result,ensure_ascii=False,indent=2))
  records.append(result)
 return records

def validate(record):
    assert not record['issues'], record['issues']
    for count in record['counts'].values():
        assert count['markers'] == count['mapped'], 'Answer count mismatch'
    assert record['essay'] and record['translation'], 'Missing model answer'
    assert not re.search(r'[\u4e00-\u9fff]', record['essay'] + record['translation']), 'Explanation leaked into English answer'
    for number, letter in record['answers'].items():
        n=int(number)
        allowed='ABCD' if n<=25 or n>=46 else 'ABCDEFGHIJKLMNO' if n<=35 else 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
        assert letter in allowed, (n, letter)


def build_pdf(record, output):
    validate(record)
    item=record['source']; rid=hashlib.sha256(('pure-answer-v1:'+item['id']).encode()).hexdigest()[:16]
    title=item['title'].replace('真题及答案解析（整卷）','参考答案（纯答案）')
    path=output/(rid+'.pdf')
    paper_key=item['url'].split('/')[-2]
    source='https://english-exam.lazynote.cn/cet6/paper/'+paper_key+'/'
    green=colors.HexColor('#256b58'); muted=colors.HexColor('#667b70')
    styles={
        'title':ParagraphStyle('title',fontName='CET6CJK',fontSize=19,leading=28,textColor=green,spaceAfter=12),
        'heading':ParagraphStyle('heading',fontName='CET6CJK',fontSize=13,leading=21,textColor=green,spaceBefore=10,spaceAfter=8,keepWithNext=True),
        'note':ParagraphStyle('note',fontName='CET6CJK',fontSize=9,leading=15,textColor=muted,spaceAfter=9),
        'english':ParagraphStyle('english',fontName='Times-Roman',fontSize=11,leading=16,spaceAfter=10),
        'cell':ParagraphStyle('cell',fontName='Helvetica',fontSize=12,leading=18,alignment=TA_CENTER),
    }
    story=[]
    def para(text,style):return Paragraph(html.escape(text),styles[style])
    short=title.removesuffix('.pdf').replace('英语六级','')
    story += [para('英语六级 · 参考答案','title'), para(short,'note'),
              para('仅含答案及参考范文、译文。按原资料摘录，未重新作答；第三方参考内容，不代表官方评分标准。','note')]
    sections=[('听力 · 1-25 题',1,25),('选词填空 · 26-35 题',26,35),('长篇阅读 · 36-45 题',36,45),('仔细阅读 · 46-55 题',46,55)]
    missing=[]
    if record['answers']:
        for label,low,high in sections:
            story.append(para(label,'heading'))
            if not any(str(n) in record['answers'] for n in range(low,high+1)):
                story.append(para('原资料未提供本部分答案。','note'));missing.append(label.split(' · ')[0]);continue
            rows=[]
            for start in range(low,high+1,5):
                rows.append([para(f'{n:02d}.  '+record['answers'].get(str(n),'--'),'cell') for n in range(start,min(start+5,high+1))])
            table=Table(rows,colWidths=[101]*5,rowHeights=29)
            table.setStyle(TableStyle([('BACKGROUND',(0,0),(-1,-1),colors.HexColor('#f2f6ef')),('GRID',(0,0),(-1,-1),0.5,colors.HexColor('#d8e3d6')),('VALIGN',(0,0),(-1,-1),'MIDDLE')]))
            story.extend([table,Spacer(1,8)])
        story.append(PageBreak())
    else:
        missing=['听力','阅读']
        story.append(para('原资料仅含写作与翻译，未提供听力、阅读答案。','note'))
    for label,text in [('写作 · 参考范文',record['essay']),('翻译 · 参考译文',record['translation'])]:
        story.append(para(label,'heading'))
        # Original PDF wraps text at the page width; join those soft line breaks.
        paragraphs=re.split(r'(?<=[.!?])\n(?=[A-Z])',text.strip())
        for paragraph in paragraphs:
            story.append(para(re.sub(r'\s+',' ',paragraph).strip(),'english'))
    story.append(para('写作与翻译没有唯一答案，以上为原资料提供的参考表达。','note'))
    story.append(Paragraph('资料来源：<link href="'+source+'" color="#256b58">懒笔记 · 本套试卷来源页</link>',styles['note']))
    def footer(canvas,doc):
        canvas.saveState();canvas.setStrokeColor(colors.HexColor('#d8e3d6'));canvas.line(45,45,A4[0]-45,45)
        canvas.setFont('CET6CJK',8);canvas.setFillColor(muted);canvas.drawString(45,30,'CET-6 DESK · 纯答案')
        canvas.drawRightString(A4[0]-45,30,str(doc.page));canvas.restoreState()
    SimpleDocTemplate(str(path),pagesize=A4,rightMargin=45,leftMargin=45,topMargin=42,bottomMargin=60,title=title,author='CET-6 Desk / source: lazynote.cn').build(story,onFirstPage=footer,onLaterPages=footer)
    pdf=PdfReader(path);texts='\n'.join(p.extract_text() or '' for p in pdf.pages)
    assert len(pdf.pages)<=3,(title,len(pdf.pages))
    assert '【定位】' not in texts and 'Directions:' not in texts
    for n,letter in record['answers'].items():assert re.search(rf'{int(n):02d}\.\s*{letter}\b',texts),(title,n)
    return {'id':rid,'title':title,'year':item['year'],'month':item['month'],'url':'/api/cet6/papers/'+rid,
            'source':source,'source_pdf_id':item['id'],'source_pdf_url':item['url'],'status':'verified','kind':'answer',
            'pages':len(pdf.pages),'size':path.stat().st_size,'answer_count':len(record['answers']),
            **({'content_note':'原资料未含'+ '、'.join(missing)+'答案。'} if missing else {})}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root',type=Path,default=Path(__file__).resolve().parents[1])
    parser.add_argument('--work',type=Path,required=True,help='Temporary text extraction directory')
    parser.add_argument('--output',type=Path,help='PDF output directory, defaults to web/answers')
    parser.add_argument('--manifest',type=Path,help='Manifest output path, defaults to web/answers.json')
    parser.add_argument('--font',type=Path,default=Path('/System/Library/Fonts/Supplemental/Arial Unicode.ttf'),help='Embeddable Unicode TTF font with Chinese glyphs')
    args=parser.parse_args()
    if not args.font.is_file():parser.error('Please provide a Chinese TTF font using --font')
    pdfmetrics.registerFont(TTFont('CET6CJK',str(args.font)))
    out=args.output or args.root/'web/answers';out.mkdir(parents=True,exist_ok=True)
    records=extract_all(args.root,args.work)
    items=[build_pdf(record,out) for record in records]
    manifest=args.manifest or args.root/'web/answers.json'
    manifest.write_text(json.dumps({'format':1,'items':items},ensure_ascii=False,indent=2))
    print(f'Generated {len(items)} answer PDFs. Page counts: '+str(sorted(set(i['pages'] for i in items))))

if __name__=='__main__':main()
