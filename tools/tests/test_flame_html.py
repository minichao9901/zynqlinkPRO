from copy import deepcopy
import base64
import gzip
import hashlib
import json
from pathlib import Path
import re
from struct import pack
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'etm-service/tools'))
from flame_html import build_data, export_compact_html, export_html
from flame_svg import make_frames
from paired_flame_html import check_pair, load_offset_index, load_paired_source


class View:
    def __init__(self):
        self.closed=False
        self.rows=[dict(kind='instruction',seq=0,function='a',callPath=['a']),
                   dict(kind='instruction',seq=1,function='b',callPath=['a','b']),
                   dict(kind='event',seq=2,text='exception <boundary>'),
                   dict(kind='instruction',seq=3,function='a',callPath=['a']),
                   dict(kind='instruction',seq=4,function='a',callPath=['a'])]
        self.analysis=dict(timing={'timeFlameAvailable':True},flame={'name':'root','value':10,'valueCycles':20,'children':[
            {'name':'a','value':6,'valueCycles':12,'children':[]},
            {'name':'b','value':4,'valueCycles':8,'children':[]}]})

    def overview(self):return dict(eventCount=5,name='test trace',elf={'sha256':'1'*64},analysis=self.analysis)
    def window(self,*args):return {'analysis':self.analysis}
    def iter_events(self,low,high):
        try:yield from (r for r in self.rows if low<=r['seq']<=high)
        finally:self.closed=True


def payload(text):
    return json.loads(re.search(r'<script type="application/json" id="flame-data">(.*?)</script>',text,re.S)[1])


class FlameHtmlTests(unittest.TestCase):
    def test_timeline_matches_exact_svg_frames_and_event_gaps(self):
        view=View();data=build_data(view,0,4);original,_,_=make_frames(view.rows)
        actual=[(data['names'][f[0]],f[1],f[2],f[3]-1,f[4]) for f in data['frames']]
        self.assertEqual(actual,[(f['name'],f['depth'],f['start'],f['end'],f['parent']) for f in original])
        self.assertEqual(data['events'],[[2,'exception <boundary>']]);self.assertTrue(view.closed)
        self.assertEqual([f[2] for f in data['frames'] if f[1]==0],[0,3])

    def test_range_and_aggregate_weight_root_are_preserved(self):
        data=build_data(View(),3,4);self.assertEqual(data['domain'],[3,5])
        self.assertTrue(all(3<=f[2]<f[3]<=5 for f in data['frames']))
        data=build_data(View(),0,4,'aggregate','cycles','0')
        self.assertEqual(data['domain'],[0,12]);self.assertEqual(data['names'],['a'])
        with self.assertRaises(ValueError):build_data(View(),0,4,'aggregate','cycles','0.0')
        view=View();view.analysis['timing']['timeFlameAvailable']=False
        with self.assertRaises(ValueError):build_data(view,0,4,'aggregate','cycles')

    def test_invalid_ranges_and_timeline_cycle_axis_are_rejected(self):
        for low,high in [(0,None),(-1,2),(4,2),(0,5)]:
            with self.assertRaises(ValueError):build_data(View(),low,high)
        with self.assertRaises(ValueError):build_data(View(),0,4,'timeline','cycles')

    def test_full_depth_and_limit_failure_close_the_event_iterator(self):
        view=View();view.rows=[dict(kind='instruction',seq=0,callPath=['f'+str(i) for i in range(1500)])]
        self.assertEqual(build_data(view,0,0)['depth'],1500)
        view=View()
        with patch('flame_svg.MAX_FRAMES',1):
            with self.assertRaisesRegex(ValueError,'200000'):build_data(view)
        self.assertTrue(view.closed)

    def test_html_is_self_contained_and_script_names_are_data(self):
        view=View();name='</script><img src=x onerror="alert(1)"> & \u2028'
        view.rows[0]['callPath']=[name]
        with tempfile.TemporaryDirectory() as directory:
            out=Path(directory)/'flame.html';info=export_html(view,out)
            text=out.read_text(encoding='utf-8');data=payload(text)
        self.assertIn(name,data['names']);self.assertNotIn('<img src=x',text)
        self.assertNotIn('<script src=',text);self.assertNotIn('<link ',text)
        self.assertIn("connect-src 'none'",text);self.assertTrue(info['selfContained'])
        self.assertIn('id="zoom-in"',text);self.assertIn('id="reset"',text)

    def test_compact_timeline_preserves_order_and_rejects_an_invalid_parent(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            manifest = dict(schema='etm-compact-timeline/1', name='PTM test', domain=[0, 20],
                            rows=[1, 2], names=['main', 'poll'], elfSha256='1'*64,
                            traceSha256='2'*64, events=[],
                            milestones=[dict(seq=2, label='poll', pc='0x100', offset=12)])
            frames = pack('<15I', 0, 0, 0, 20, 0xffffffff, 1, 1, 2, 4, 0, 1, 1, 8, 9, 0)
            out = folder/'timeline.html'
            for raw, valid in ((frames, True), (frames[:-4] + pack('<I', 1), False)):
                compressed = gzip.compress(raw)
                (folder/'timeline-frames.gz').write_bytes(compressed)
                manifest['framesSha256'] = hashlib.sha256(compressed).hexdigest()
                (folder/'ptm-timeline.json').write_text(json.dumps(manifest), encoding='utf-8')
                if valid:
                    self.assertEqual(export_compact_html(folder, out)['frames'], 3)
                    data = payload(out.read_text(encoding='utf-8'))['views']['timeline']
                    self.assertEqual(gzip.decompress(base64.b64decode(data['compactFrames'])), frames)
                    self.assertEqual(data['milestones'], manifest['milestones'])
                else:
                    with self.assertRaisesRegex(ValueError, '父层索引'):
                        export_compact_html(folder, out)

    def test_paired_timeline_validates_shared_capture_and_contiguous_windows(self):
        pair = dict(schema='etm-paired-timeline/1', traceSha256='1'*64, traceBytes=100,
                    density=[[6, 14], [4, 5]], markers=[],
                    phases=[dict(bytes=[0, 40], windows=[[0, 8], [0, 4]]),
                            dict(bytes=[40, 100], windows=[[8, 20], [4, 9]])])
        streams = [dict(traceSha256='1'*64, domain=[0, 20]),
                   dict(traceSha256='1'*64, domain=[0, 9])]
        check_pair(pair, streams)
        bad = deepcopy(pair)
        bad['phases'][1]['windows'][1][0] = 5
        with self.assertRaisesRegex(ValueError, '指令序号范围必须连续'):
            check_pair(bad, streams)
        streams[1]['traceSha256'] = '2'*64
        with self.assertRaisesRegex(ValueError, '同一份原始 trace'):
            check_pair(pair, streams)

    def test_shared_offset_index_rejects_unordered_or_incomplete_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            entry = dict(file='cpu-offsets.gz', entries=3)
            # The first core instruction appears at byte 4, and several share byte 9.
            valid = pack('<6I', 4, 0, 5, 6, 11, 14)
            cases = [(valid, None), (pack('<6I', 4, 0, 0, 6, 16, 14), '必须递增'),
                     (pack('<6I', 4, 0, 5, 6, 11, 13), '覆盖到')]
            for raw, message in cases:
                payload = gzip.compress(raw)
                (folder/entry['file']).write_bytes(payload)
                entry['sha256'] = hashlib.sha256(payload).hexdigest()
                if message:
                    with self.assertRaisesRegex(ValueError, message):
                        load_offset_index(folder, entry, 20, 20)
                else:
                    actual = base64.b64decode(load_offset_index(folder, entry, 20, 20))
                    self.assertEqual(gzip.decompress(actual), valid)

    def test_embedded_source_binds_both_elfs_and_covers_each_sequence(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            info = dict(schema='etm-paired-timeline/2', traceSha256='a'*64)
            streams = [dict(elfSha256=letter*64, domain=[0, 4]) for letter in ('b','c')]
            self.assertIsNone(load_paired_source(folder, info, streams))
            archive = gzip.compress(pack('<3I', 4, 0x1000, 0x1010))
            cores = []
            for i, stream in enumerate(streams):
                file = f'cpu{i}.bin'
                (folder/file).write_bytes(archive)
                cores.append(dict(file=file, elfSha256=stream['elfSha256'], sha256=hashlib.sha256(archive).hexdigest(),
                                  chunks=[[0, 4, 0, len(archive), 1]]))
            manifest = dict(schema='etm-paired-source/1', traceSha256='a'*64, files=[], cores=cores)
            path = folder/'paired-source.json'
            path.write_text(json.dumps(manifest), encoding='utf-8')
            source = load_paired_source(folder, info, streams)
            self.assertEqual(base64.b64decode(source['cores'][1]['archive']), archive)
            cores[1]['chunks'][0][1] = 3
            path.write_text(json.dumps(manifest), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, '没有覆盖完整'):
                load_paired_source(folder, info, streams)
            cores[1]['elfSha256'] = 'd'*64
            path.write_text(json.dumps(manifest), encoding='utf-8')
            with self.assertRaisesRegex(ValueError, 'ELF 与时间线不一致'):
                load_paired_source(folder, info, streams)

    def test_two_tabs_share_range_preserve_cycles_and_default_to_timeline(self):
        with tempfile.TemporaryDirectory() as directory:
            out=Path(directory)/'flame.html'
            for mode, weight, root in [('timeline','records',''), ('aggregate','cycles','0'), ('aggregate','records','')]:
                info=export_html(View(),out,1,3,mode,weight,root)
                data=payload(out.read_text(encoding='utf-8'))
                self.assertEqual(data['defaultTab'],'timeline')
                self.assertEqual(data['mode'],'timeline')
                self.assertEqual(data['views']['timeline'],build_data(View(),1,3))
                cycles=data['views']['cycles']
                expected=build_data(View(),1,3,'aggregate','cycles',root)
                self.assertEqual(cycles['frames'],expected['frames'])
                self.assertEqual(cycles['domain'],[0,12 if root else 20])
                self.assertEqual(cycles['range'],[1,3])
                self.assertTrue(info['cyclesAvailable'])

    def test_missing_cycles_remain_explicit_without_losing_timeline(self):
        view=View();view.analysis['timing']['timeFlameAvailable']=False
        with tempfile.TemporaryDirectory() as directory:
            out=Path(directory)/'flame.html';info=export_html(view,out)
            data=payload(out.read_text(encoding='utf-8'))
        self.assertFalse(info['cyclesAvailable'])
        self.assertIsNone(data['views']['cycles'])
        self.assertIn('不能用指令记录数代替周期',data['cycleUnavailableReason'])
        self.assertEqual(data['views']['timeline'],build_data(View()))

    def test_offline_web_download_equals_cli_generator_and_cleans_temp_file(self):
        sys.path.insert(0,str(ROOT))
        from tools.zynq_bridge import application,locations
        from werkzeug.test import Client
        from werkzeug.wrappers import Response
        with tempfile.TemporaryDirectory(dir=ROOT/'build') as directory,patch.dict('os.environ'):
            data=Path(directory);token=data/'token';token.write_text('a'*64)
            _,backend,web,service,helpers=locations();app=application(backend,web,service,helpers,data,token,offline=True)
            module=sys.modules['etm_toolbox_backend'];folder=data/'records/capture-test';folder.mkdir(parents=True)
            page=Client(app,Response).get('/',environ_overrides={'REMOTE_ADDR':'127.0.0.1'})
            self.assertIn('data-native-offline="1"',page.get_data(as_text=True));page.close()
            with patch.object(module,'browse_store',return_value=View()):
                client=Client(app,Response)
                with client.get('/etm/api/download/capture-test/flame-html?fromSeq=0&toSeq=4',environ_overrides={'REMOTE_ADDR':'127.0.0.1'}) as response:
                    self.assertEqual(response.status_code,200,response.get_data())
                    actual=response.get_data();self.assertIn('attachment',response.headers['Content-Disposition'])
                    self.assertNotIn('离线验收：硬件访问已禁用',actual.decode())
                self.assertFalse(list(folder.glob('export-*.html')))
            expected=data/'expected.html';export_html(View(),expected,0,4)
            self.assertEqual(actual,expected.read_bytes())

    def test_portable_cli_rejects_hardware_before_loading_application(self):
        sys.path.insert(0,str(ROOT))
        from tools.zynq_bridge import main
        with patch('tools.zynq_bridge.application',side_effect=AssertionError('service forbidden')):
            self.assertEqual(main(['--trace-cli','capture']),2)
            self.assertEqual(main(['--trace-cli','target']),2)
            self.assertEqual(main(['--trace-cli','--help']),0)


if __name__=='__main__':unittest.main()
