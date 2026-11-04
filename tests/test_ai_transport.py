import subprocess
import unittest
from unittest.mock import patch
import cet6_server as app

class AITransportTests(unittest.TestCase):
    def result(self,code,status,raw=b''):
        return subprocess.CompletedProcess(['curl'],code,raw+b'\n'+str(status).zfill(3).encode(),b'private upstream data')
    def test_http_status_is_removed_without_changing_binary_or_json_data(self):
        for raw in [b'{"answer":"ok"}',b'\x47audio\x00\n200\n',b'%PDF-1.7\n']:
            with patch.object(app.subprocess,'run',return_value=self.result(0,200,raw)):
                self.assertEqual(app.fetch('https://example.com'),raw)
    def test_status_diagnostics_are_specific_and_do_not_include_secrets(self):
        for code,hint in [(401,'密钥'),(403,'权限'),(404,'模型'),(429,'额度'),(502,'暂时异常'),(400,'拒绝了请求')]:
            with patch.object(app.subprocess,'run',return_value=self.result(22,code,b'secret response')):
                with self.assertRaises(ValueError) as error:app.fetch('https://example.com',error_context='AI 服务')
            self.assertIn(str(code),str(error.exception));self.assertIn(hint,str(error.exception))
            self.assertNotIn('secret',str(error.exception));self.assertNotIn('private',str(error.exception))
    def test_transport_timeout_and_dns_failure_are_distinct(self):
        for code,hint in [(28,'超时'),(6,'解析'),(7,'无法连接'),(60,'证书')]:
            with patch.object(app.subprocess,'run',return_value=self.result(code,0)):
                with self.assertRaisesRegex(ValueError,hint):app.fetch('https://example.com',timeout=240,error_context='AI 服务')
        with patch.object(app.subprocess,'run',side_effect=subprocess.TimeoutExpired(['curl'],245)):
            with self.assertRaisesRegex(ValueError,'240 秒'):app.fetch('https://example.com',timeout=240)
    def test_ai_keeps_current_model_and_uses_extended_timeout(self):
        cfg={'base_url':'https://example.com/v1','model':'same-model','api_key':'secret','vision_model':''}
        with patch.object(app,'read_config',return_value=cfg),patch.object(app,'fetch_json',return_value={'choices':[{'message':{'content':'Done'}}]}) as call:
            self.assertEqual(app.ask_ai('system','synthetic example'),'Done')
        self.assertEqual(call.call_args.kwargs['timeout'],240)
        self.assertEqual(call.call_args.kwargs['body']['model'],'same-model')
