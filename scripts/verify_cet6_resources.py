"""Verify discovered PDF resources, cache valid downloads, record per-file failures."""
from pathlib import Path
import concurrent.futures
import io
import json
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from cet6_server import CATALOG, CACHE, paper
from pypdf import PdfReader

catalog=json.loads(CATALOG.read_text())
def verify(item):
    try:
        path=paper(item['id'])
        reader=PdfReader(path)
        if not reader.pages: raise ValueError('PDF contains no pages')
        item.update(status='verified',pages=len(reader.pages),size=path.stat().st_size)
        item.pop('error',None)
        print('OK',item['title'],len(reader.pages),flush=True)
    except Exception as error:
        item.update(status='unavailable',error=str(error))
        print('FAILED',item['title'],str(error),flush=True)
    return item
with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
    catalog['items']=list(pool.map(verify,catalog['items']))
partial = {i['url'].split('/')[-2] for i in catalog['items'] if i.get('kind') == 'whole' and '解析' not in i['title'] and i.get('pages') == 1}
for item in catalog['items']:
    if item.get('kind') == 'whole' and item['url'].split('/')[-2] in partial:
        item['content_note'] = '来源套卷内容不完整：对应真题仅有 1 页，请结合来源和同场次其他套卷核对。'
catalog['checked_at']='2026-11-04'
CATALOG.write_text(json.dumps(catalog,ensure_ascii=False,indent=2))
print('VERIFIED',sum(i['status']=='verified' for i in catalog['items']),'/',len(catalog['items']),flush=True)
