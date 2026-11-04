import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import cet6_server as app


class AnswerResourceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=Path(self.temp.name)
        self.original={'id':'a'*16,'kind':'whole','title':'英语六级2025年6月第1套真题（整卷）.pdf','year':2025,'month':6,'url':'https://downloads.lazynote.cn/questions.pdf'}
        self.combined={**self.original,'id':'b'*16,'title':'英语六级2025年6月第1套真题及答案解析（整卷）.pdf','url':'https://downloads.lazynote.cn/combined.pdf'}
        self.answer={**self.original,'id':'c'*16,'kind':'answer','title':'英语六级2025年6月第1套参考答案（纯答案）.pdf','source_pdf_id':'b'*16,'url':'/api/cet6/papers/'+('c'*16)}
        self.data={'items':[self.original,self.combined],'checked_at':'2026-11-04'}
        self.patches=[patch.object(app,'WEB',self.root),patch.object(app,'CATALOG',self.root/'resources.json'),patch.object(app,'ANSWER_CATALOG',self.root/'answers.json')]
        for p in self.patches:p.start()
        app.CATALOG.write_text(json.dumps(self.data))
        app.ANSWER_CATALOG.write_text(json.dumps({'items':[self.answer]}))

    def tearDown(self):
        for p in reversed(self.patches):p.stop()
        self.temp.cleanup()

    def test_public_catalog_keeps_questions_and_replaces_combined_pdf(self):
        public=app.public_catalog()
        self.assertEqual([i['id'] for i in public['items']],['a'*16,'c'*16])
        self.assertEqual(public['pending_answers'],0)
        self.assertEqual(app.catalog(),self.data)

    def test_refresh_preserves_answer_replacement(self):
        with patch.object(app,'fetch',return_value=b'html'),patch.object(app,'parse_catalog',return_value=[self.original,self.combined]):
            refreshed=app.refresh_catalog()
        self.assertEqual(refreshed['items'][1]['kind'],'answer')
        self.assertEqual(app.catalog()['items'][1]['id'],'b'*16)
        self.assertEqual(app.public_catalog()['items'][1]['id'],'c'*16)

    def test_answer_file_is_served_locally_and_missing_file_is_explicit(self):
        with patch.object(app,'fetch') as fetch:
            with self.assertRaisesRegex(ValueError,'答案文件缺失'):app.paper('c'*16)
            (self.root/'answers').mkdir()
            pdf=self.root/'answers'/(('c'*16)+'.pdf');pdf.write_bytes(b'%PDF-test')
            self.assertEqual(app.paper('c'*16),pdf)
            fetch.assert_not_called()

    def test_unprepared_new_answers_do_not_restore_combined_download(self):
        app.ANSWER_CATALOG.unlink()
        self.assertEqual(app.public_catalog()['items'],[self.original])
        self.assertEqual(app.public_catalog()['pending_answers'],1)

if __name__=='__main__':unittest.main()
