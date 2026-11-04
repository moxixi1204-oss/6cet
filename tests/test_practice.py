import base64
import io
import json
import tempfile
import unittest
from email.message import Message
from pathlib import Path
from unittest.mock import patch
import cet6_server as app


class PracticeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.config = patch.object(app, 'CONFIG', Path(self.temp.name) / 'config.json')
        self.config.start()
        app.save_config({'base_url':'http://127.0.0.1:9900/v1','model':'text-model','api_key':'test-secret','vision_model':'vision-model'})

    def tearDown(self):
        self.config.stop()
        self.temp.cleanup()

    def test_vision_model_selection_and_text_model_unchanged(self):
        with patch.object(app, 'fetch_json', return_value={'choices':[{'message':{'content':'I has a dream.'}}]}) as fetch:
            image = 'data:image/png;base64,' + base64.b64encode(b'\x89PNG\r\n\x1a\n' + bytes(32)).decode()
            self.assertEqual(app.recognize_image({'image':image}), {'text':'I has a dream.'})
            body=fetch.call_args.kwargs['body']
            self.assertEqual(body['model'],'vision-model')
            self.assertEqual(body['messages'][1]['content'][1]['image_url']['url'],image)
            self.assertIn('拼写错误',body['messages'][0]['content'])
            app.review_practice({'kind':'writing','answer':'I has a dream.'})
            self.assertEqual(fetch.call_args.kwargs['body']['model'],'text-model')

    def test_vision_falls_back_and_config_preserves_key(self):
        app.save_config({'base_url':'http://127.0.0.1:9900/v1','model':'both','vision_model':'','api_key':''})
        self.assertEqual(app.read_config()['api_key'],'test-secret')
        self.assertNotIn('test-secret',json.dumps(app.config_status()))
        with patch.object(app,'fetch_json',return_value={'choices':[{'message':{'content':'ok'}}]}) as fetch:
            app.ask_ai('s',[],vision=True)
            self.assertEqual(fetch.call_args.kwargs['body']['model'],'both')
        for value in [[],123,'model\nheader','x'*151]:
            with self.assertRaises(ValueError):
                app.save_config({'base_url':'http://127.0.0.1:9900/v1','model':'both','vision_model':value})
        self.assertEqual(app.read_config()['vision_model'],'')

    def test_invalid_images_never_reach_provider(self):
        invalid=[None,{},'https://example.com/image.png','data:image/svg+xml;base64,AAAA',
                 'data:image/png;base64,!!!!','data:image/png;base64,AAA',
                 'data:image/png;base64,'+base64.b64encode(b'not an image').decode(),
                 'data:image/png;base64,'+'A'*5_600_000]
        with patch.object(app,'ask_ai') as ai:
            for data in invalid:
                with self.subTest(data=str(data)[:40]), self.assertRaises(ValueError):
                    app.recognize_image({'image':data})
            ai.assert_not_called()

    def test_vision_failure_is_actionable(self):
        image='data:image/jpeg;base64,'+base64.b64encode(b'\xff\xd8\xfftest').decode()
        with patch.object(app,'ask_ai',side_effect=ValueError('unsupported image')):
            with self.assertRaisesRegex(ValueError,'识图模型'):
                app.recognize_image({'image':image})

    def test_review_prompt_preserves_errors_and_requires_original_for_translation(self):
        with patch.object(app,'ask_ai',return_value='评语') as ai:
            result=app.review_practice({'kind':'translation','source':'我喜欢读书。','answer':'I likes read books.'})
            self.assertEqual(result['answer'],'评语')
            self.assertIn('漏译误译',ai.call_args.args[0])
            self.assertEqual(json.loads(ai.call_args.args[1])['学生英文正文'],'I likes read books.')
            app.review_practice({'kind':'writing','answer':'I likes read books.'})
            self.assertIn('无法判断切题程度',ai.call_args.args[0])
            self.assertEqual(json.loads(ai.call_args.args[1])['题目或中文原文'],'未提供题目')
            for body in [{'kind':'translation','answer':'hello'}, {'kind':'other','answer':'x'},
                         {'kind':'writing','answer':'  '}, {'kind':'writing','source':[],'answer':'x'},
                         {'kind':'writing','answer':'x'*15001}]:
                with self.assertRaises(ValueError): app.review_practice(body)

    def post(self,path,body,origin=None):
        handler=object.__new__(app.Handler)
        handler.path=path
        raw=json.dumps(body).encode()
        handler.headers=Message()
        for k,v in {'Host':'127.0.0.1:8788','Content-Type':'application/json','Content-Length':str(len(raw))}.items():
            handler.headers[k]=v
        if origin: handler.headers['Origin']=origin
        handler.rfile=io.BytesIO(raw)
        response=[]
        handler.send_json=lambda data,status=200: response.append((data,status))
        handler.do_POST()
        return response[0]

    def test_request_limits_and_origin_checks(self):
        with patch.object(app,'recognize_image',return_value={'text':'recognized'}) as ocr:
            self.assertEqual(self.post('/api/cet6/practice/ocr',{'image':'x'*40000})[1],200)
            self.assertEqual(self.post('/api/cet6/practice/ocr',{'image':'x'*5_600_200})[1],400)
            self.assertEqual(self.post('/api/cet6/practice/ocr',{'image':'x'},'https://unrelated.example')[1],400)
            self.assertEqual(ocr.call_count,1)
        self.assertEqual(self.post('/api/cet6/translate',{'text':'x'*40000})[1],400)
        with patch.object(app,'review_practice',return_value={'answer':'评语'}):
            self.assertEqual(self.post('/api/cet6/practice/review',{'kind':'writing','source':'中'*8000,'answer':'x'*15000})[1],200)

if __name__=='__main__': unittest.main()
