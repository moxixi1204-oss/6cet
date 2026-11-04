import json
import unittest
from unittest.mock import patch
import cet6_server as app

class ListeningTests(unittest.TestCase):
    def test_pairs_paragraphs_without_hidden_numbers_or_question_analysis(self):
        parser=app.ListeningParser([{'anchor':'lt-1','label':'Conversation'}])
        parser.feed('<div id="lt-1"><div><p class="lt-en"><span aria-hidden="true">1</span>Hello <em>world</em> &amp; friends.<script>bad()</script></p><p class="lt-zh">你好。</p><div id="q-1"><p>Answer explanations must not appear.</p></div><p class="lt-en">Next line.<br>More text.</p></div></div><p class="lt-zh">Outside.</p>')
        self.assertEqual(parser.sections[0]['paragraphs'],[{'en':'Hello world & friends.','zh':'你好。'},{'en':'Next line. More text.','zh':''}])
    def test_known_source_only_and_incomplete_page_is_an_error(self):
        for key in ['../../../config','https://bad.example','2025-06-3']:
            with patch.object(app,'fetch') as fetch:
                with self.assertRaises(ValueError):app.listening_transcript(key)
                fetch.assert_not_called()
        with patch.object(app,'fetch',return_value=b'<html>Error page</html>'):
            with self.assertRaisesRegex(ValueError,'结构'):app.listening_transcript('2025-06-1')
    def test_returns_only_structured_sections_from_a_fixed_url(self):
        ids=[1,5,9,12,16,19,22]
        fixture=''.join(f'<div id="lt-{i}"><p class="lt-en">Practice {i}.</p><p class="lt-zh">练习。</p></div>' for i in ids)
        with patch.object(app,'fetch',return_value=fixture.encode()) as fetch:
            result=app.listening_transcript('2025-06-1')
        self.assertEqual(len(result['sections']),7)
        self.assertEqual(fetch.call_args.args[0],'https://english-exam.lazynote.cn/cet6/sections/listening/2025-06-1/')
        self.assertNotIn('<div',json.dumps(result))

class AudioTests(unittest.TestCase):
    def tearDown(self):
        app.AUDIO_SOURCES.clear();app.AUDIO_PLAYLISTS.clear()
    def props(self,src='https://listening.lazynote.cn/cet6/219/index.m3u8'):
        return json.dumps({'src':[0,src],'pieces':[1,[[0,{'anchor':[0,'lt-1'],'start':[0,41.5],'end':[0,210.7]}]]]})
    def test_audio_props_only_allow_known_public_stream_and_valid_times(self):
        self.assertEqual(app.parse_listening_audio(self.props(),{'lt-1'})['pieces']['lt-1']['start'],41.5)
        for url in ['https://other.example/index.m3u8','http://127.0.0.1/private','https://listening.lazynote.cn/cet6/219/index.m3u8?token=secret']:
            self.assertIsNone(app.parse_listening_audio(self.props(url),{'lt-1'}))
        self.assertIsNone(app.parse_listening_audio('invalid json',{'lt-1'}))
        self.assertEqual(app.parse_listening_audio(self.props(),{'lt-5'})['pieces'],{})
    def test_parser_reads_published_audio_props(self):
        import html
        p=app.ListeningParser([{'anchor':'lt-1','label':'Test'}])
        p.feed('<astro-island component-url="/_astro/ListeningAudioBar.hash.js" props="'+html.escape(self.props(),quote=True)+'"></astro-island>')
        self.assertEqual(p.audio['source_url'],'https://listening.lazynote.cn/cet6/219/index.m3u8')
    def test_audio_proxy_serves_only_segments_listed_in_verified_manifest(self):
        app.AUDIO_SOURCES['2025-06-1']='https://listening.lazynote.cn/cet6/219/index.m3u8'
        manifest=b'#EXTM3U\n#EXTINF:10,\ns_000.ts\n#EXT-X-ENDLIST\n'
        with patch.object(app,'fetch',side_effect=[manifest,b'\x47audio bytes']) as fetch:
            raw,mime=app.listening_audio_file('2025-06-1','index.m3u8')
            self.assertEqual(raw,manifest);self.assertIn('mpegurl',mime)
            raw,mime=app.listening_audio_file('2025-06-1','s_000.ts')
            self.assertEqual(raw,b'\x47audio bytes')
            self.assertEqual(fetch.call_args.args[0],'https://listening.lazynote.cn/cet6/219/s_000.ts')
            with self.assertRaises(ValueError):app.listening_audio_file('2025-06-1','s_999.ts')
            self.assertEqual(fetch.call_count,2)
    def test_proxy_rejects_paths_external_playlists_and_protected_streams(self):
        for name in ['../../config','https://bad.example/file.ts','key.bin']:
            with self.assertRaises(ValueError):app.listening_audio_file('2025-06-1',name)
        app.AUDIO_SOURCES['2025-06-1']='https://listening.lazynote.cn/cet6/219/index.m3u8'
        for manifest in [b'#EXTM3U\nhttps://bad.example/file.ts',b'#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\ns_000.ts']:
            with patch.object(app,'fetch',return_value=manifest):
                with self.assertRaisesRegex(ValueError,'格式'):app.listening_audio_file('2025-06-1','index.m3u8')
