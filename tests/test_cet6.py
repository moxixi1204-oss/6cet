import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import cet6_server as app


class StudyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.patch = patch.object(app, 'CONFIG', Path(self.temp.name) / 'config.json')
        self.patch.start(); app.TRANSLATIONS.clear()
    def tearDown(self):
        self.patch.stop(); self.temp.cleanup(); app.TRANSLATIONS.clear()
    def test_key_never_returned_and_bound_to_destination(self):
        result = app.save_config({'base_url':'https://provider.example/v1','model':'test-model','api_key':'test-secret'})
        self.assertNotIn('test-secret', json.dumps(result))
        self.assertEqual(app.CONFIG.stat().st_mode & 0o777, 0o600)
        app.save_config({'base_url':'https://provider.example/v1/','model':'new-model','api_key':''})
        self.assertEqual(app.read_config()['api_key'], 'test-secret')
        app.save_config({'base_url':'https://different.example/v1','model':'test-model','api_key':''})
        self.assertEqual(app.read_config()['api_key'], '')
    def test_invalid_config_does_not_overwrite(self):
        app.save_config({'base_url':'https://provider.example/v1','model':'m','api_key':'test-secret'})
        for base in ['http://remote.example/v1','file:///etc/passwd','https://user:pass@provider.example/v1','https://provider.example/v1?key=secret']:
            with self.assertRaises(ValueError): app.save_config({'base_url':base,'model':'m'})
        self.assertEqual(app.read_config()['api_key'], 'test-secret')
    def test_local_models_supported(self):
        app.save_config({'base_url':'http://127.0.0.1:11434/v1','model':'local','api_key':''})
        self.assertTrue(app.config_status()['configured'])
    def test_ai_payload_and_translation(self):
        app.save_config({'base_url':'https://provider.example/v1','model':'model','api_key':'test-secret'})
        with patch.object(app, 'fetch_json', return_value={'choices':[{'message':{'content':'测试译文'}}]}) as fetch:
            result = app.translate('This is a test paragraph.')
            self.assertEqual(result['translation'],'测试译文')
            args, kwargs = fetch.call_args
            self.assertEqual(args[0],'https://provider.example/v1/chat/completions')
            self.assertEqual(kwargs['body']['messages'][1]['content'],'This is a test paragraph.')
            self.assertEqual(kwargs['headers']['Authorization'],'Bearer test-secret')
    def test_explain_requires_config(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError,'AI 设置'): app.ask_ai('test','question')
    def test_no_placeholder_when_provider_fails(self):
        with patch.dict(os.environ, {}, clear=True), patch.object(app,'fetch_json',return_value={'responseStatus':429}):
            with self.assertRaisesRegex(ValueError,'额度'): app.translate('A paragraph to be translated.')
    def test_utf8_chunk_limit(self):
        pieces = app.split_text(('This is a sentence. ' * 100) + '超'*500)
        self.assertTrue(all(len(p.encode()) <= 450 for p in pieces))
        self.assertIn('sentence',pieces[0])
    def test_catalog_date_and_source_validation(self):
        good='https://downloads.lazynote.cn/cet6/2023-03-1/英语六级2023年3月第1套真题（整卷）.pdf'
        raw=''.join(f'<a href="{url}">PDF</a>' for url in [good,good,'https://bad.example/英语六级2024年6月.pdf','https://downloads.lazynote.cn/英语六级2026年12月.pdf','https://downloads.lazynote.cn/英语六级2021年6月.pdf'])
        found=app.parse_catalog(raw)
        self.assertEqual(len(found),1)
        self.assertEqual((found[0]['year'],found[0]['month'],found[0]['kind']),(2023,3,'whole'))

if __name__ == '__main__': unittest.main()
