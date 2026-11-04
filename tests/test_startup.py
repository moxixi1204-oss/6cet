import errno
import io
import json
import os
import unittest
from contextlib import redirect_stdout
from unittest.mock import Mock, patch
import cet6_server as app

class StartupTests(unittest.TestCase):
    def setUp(self):
        self.env = patch.dict(os.environ, {'CET6_PORT':'8788'})
        self.env.start()
        self.output = io.StringIO()
        self.stdout = redirect_stdout(self.output)
        self.stdout.__enter__()
    def tearDown(self):
        self.stdout.__exit__(None, None, None)
        self.env.stop()
    def test_repeated_launch_reuses_own_instance_and_opens_browser(self):
        with patch.object(app,'ThreadingHTTPServer',side_effect=OSError(errno.EADDRINUSE,'busy')), patch.object(app,'instance_running',return_value=True) as probe, patch.object(app,'open_site') as browser:
            self.assertEqual(app.main(['--open-browser']),0)
        probe.assert_called_once_with(8788)
        browser.assert_called_once_with('http://127.0.0.1:8788/')
        self.assertIn('已在运行',self.output.getvalue())
    def test_foreign_service_is_not_reused(self):
        with patch.object(app,'ThreadingHTTPServer',side_effect=OSError(errno.EADDRINUSE,'busy')), patch.object(app,'instance_running',return_value=False), patch.object(app,'open_site') as browser:
            self.assertEqual(app.main(['--open-browser']),1)
            browser.assert_not_called()
        self.assertIn('被其他程序',self.output.getvalue())
    def test_first_launch_serves_and_closes_cleanly(self):
        server=Mock();server.serve_forever.side_effect=KeyboardInterrupt
        with patch.object(app,'ThreadingHTTPServer',return_value=server) as factory,patch.object(app.threading,'Timer') as timer:
            self.assertEqual(app.main(['--open-browser']),0)
        factory.assert_called_once_with(('127.0.0.1',8788),app.Handler)
        timer.return_value.start.assert_called_once()
        timer.return_value.cancel.assert_called_once()
        server.server_close.assert_called_once()
    def test_bad_port_and_bind_error_are_friendly(self):
        for value in ['bad','0','65536']:
            with patch.dict(os.environ,{'CET6_PORT':value}),patch.object(app,'ThreadingHTTPServer') as server:
                self.assertEqual(app.main([]),1);server.assert_not_called()
        with patch.object(app,'ThreadingHTTPServer',side_effect=OSError(errno.EACCES,'denied')):
            self.assertEqual(app.main([]),1)
        self.assertIn('启动失败',self.output.getvalue())
    def test_probe_checks_project_identity_and_closes_connection(self):
        for data,expected in [({'service':'cet6-desk','instance':app.INSTANCE_ID},True),({'service':'cet6-desk','instance':'different-project'},False),({'service':'other'},False),([],False)]:
            conn=Mock();conn.getresponse.return_value.status=200;conn.getresponse.return_value.read.return_value=json.dumps(data).encode()
            with patch.object(app.http.client,'HTTPConnection',return_value=conn):
                self.assertEqual(app.instance_running(8788),expected)
            conn.close.assert_called_once()
        conn=Mock();conn.request.side_effect=OSError('offline')
        with patch.object(app.http.client,'HTTPConnection',return_value=conn):self.assertFalse(app.instance_running(8788))
        conn.close.assert_called_once()
    def test_browser_failure_keeps_manual_address_available(self):
        with patch.object(app.webbrowser,'open',side_effect=OSError('no browser')):
            app.open_site('http://127.0.0.1:8788/')
        self.assertIn('请在浏览器打开',self.output.getvalue())

if __name__ == '__main__':unittest.main()
