"""Serial offline ETMv3 page/successor cache and composite-statistics experiment."""
import argparse,hashlib,json,math,os,statistics,subprocess,sys,time
from pathlib import Path
from bench_etm_streaming import DATASETS,compare,save
from compare_etm_stores import compare as compare_store
ROOT=Path(__file__).resolve().parents[1]

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--binary',type=Path,required=True);p.add_argument('--source-root',type=Path,required=True)
    p.add_argument('--reference-campaign',type=Path,required=True);p.add_argument('--join-reference',type=Path,required=True)
    p.add_argument('--previous-stores',type=Path,required=True);p.add_argument('--out',type=Path,required=True)
    p.add_argument('--old-binary',type=Path,required=True);p.add_argument('--port',type=int,default=8946)
    a=p.parse_args();out=a.out.resolve();out.mkdir(parents=True,exist_ok=False);binary=a.binary.resolve()
    report={'offline':True,'binarySHA256':hashlib.sha256(binary.read_bytes()).hexdigest(),
            'oldBinarySHA256':hashlib.sha256(a.old_binary.read_bytes()).hexdigest(),'micro':[],'checks':[],'paced':[]}
    def env(page,dense,fuse):return dict(os.environ,ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE='1',
        ETM_EXPERIMENT_ETMV3_PAGE_CACHE=str(page),ETM_EXPERIMENT_STREAM_DENSE_SITES=str(dense),ETM_EXPERIMENT_STREAM_GROUP_PLANS=str(fuse))
    def run(label,name,flags,extra=(),selected=None):
        command=[str((selected or binary).resolve()),'stream-experiment','--record',str(a.source_root.resolve()/DATASETS[name][0]),'--out',str(out/label)]+[str(x) for x in extra]
        t=time.perf_counter();child=subprocess.run(command,env=env(*flags),capture_output=True,timeout=300)
        log={'command':command,'flags':flags,'exitCode':child.returncode,'wallSeconds':time.perf_counter()-t,'stderr':child.stderr.decode('utf8','replace')}
        save(out/(label+'-command.json'),log)
        d=json.loads((out/label/'result.json').read_text(encoding='utf8'))
        return d,log
    full=json.loads((a.reference_campaign/'f103-1s-full/result.json').read_text(encoding='utf8'))
    modes={'old':(0,0,0),'off':(0,0,0),'page':(1,0,0),'stats':(0,1,1),'all':(1,1,1)}
    for trial,order in enumerate([['old','off','page','stats','all'],['all','stats','page','off','old'],['stats','old','all','page','off']]):
        for mode in order:
            d,log=run('micro-'+str(trial)+'-'+mode,'f103-1s',modes[mode],['--chunk-bytes','5893','--snapshot-ms','0'],a.old_binary if mode=='old' else None)
            equivalent=compare(full,d);assert equivalent['ok'],(mode,equivalent)
            report['micro'].append(dict(log,trial=trial,mode=mode,equivalence=equivalent,decodeBusySeconds=d['metrics']['decodeBusySeconds']))
            save(out/'summary.json',report);print('micro',trial,mode,round(log['wallSeconds'],3),flush=True)
    report['microMedians']={mode:statistics.median(r['wallSeconds'] for r in report['micro'] if r['mode']==mode) for mode in modes}
    for name in DATASETS:
        expected=json.loads((a.reference_campaign/(name+'-full')/'result.json').read_text(encoding='utf8'))
        actual,log=run(name+'-short-digest',name,(1,1,1),['--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'])
        check=compare(expected,actual,True);assert check['ok'],(name,check)
        report['checks'].append({'name':name+'-short','equivalence':check})
        expected=json.loads((a.join_reference/(name+'-full')/'result.json').read_text(encoding='utf8'))
        actual,log=run(name+'-join-digest',name,(1,1,1),['--etm',a.join_reference/(name+'-four-seconds.bin'),'--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'])
        check=compare(expected,actual,True);assert check['ok'],(name,check)
        report['checks'].append({'name':name+'-four-second-join','equivalence':check})
        save(out/'summary.json',report);print(name,'full short/join exact transcripts PASS',flush=True)
    for name,chunk_ms,window,label in [('f103-1s',1,1,'f103-1x-1ms'),('f103-1s',10,1,'f103-1x-10ms'),
            ('f103-1s',1,2,'f103-half-rate'),('h743-1s',10,1,'h743-1s-control'),('h743-2s',10,2,'h743-2s-control')]:
        repeat=20//DATASETS[name][1];size=(a.source_root/DATASETS[name][0]/'capture.bin').stat().st_size
        d,log=run(label,name,(1,1,1),['--repeat',repeat,'--seconds',window,'--chunk-bytes',math.ceil(size/window*chunk_ms/1000),'--snapshot-ms','100'])
        expected=json.loads((a.reference_campaign/(name+'-continuous-full')/'result.json').read_text(encoding='utf8'))
        eq=compare(expected,d) if d['complete'] else {'ok':False,'reason':'input queue overflow'}
        if d['complete']:assert eq['ok'],(label,eq)
        report['paced'].append({'name':label,'complete':d['complete'],'equivalence':eq,'metrics':d['metrics'],'command':log})
        save(out/'summary.json',report);print(label,d['complete'],'budget',round(d['metrics']['busyFraction'],3),flush=True)
    # Normal full-store API, explicit page-cache-only A/B. No hardware endpoints.
    api=out/'full-api'
    command=[sys.executable,'-X','utf8',str(ROOT/'tools/bench_etm_native_offline.py'),'--record',str(a.source_root/DATASETS['f103-1s'][0]),
        '--out',str(api),'--storebuild',str(binary),'--repeat','6','--port',str(a.port),'--page-cache-modes','0,1,1,0,0,1']
    with (out/'full-api.log').open('w',encoding='utf8') as log:
        child=subprocess.Popen(command,env=env(0,0,0),cwd=ROOT,stdout=log,stderr=subprocess.STDOUT)
        try:
            deadline=time.monotonic()+300
            while not (api/'ready.json').exists():
                if (api/'failure.json').exists():raise RuntimeError((api/'failure.json').read_text())
                if child.poll() is not None:raise RuntimeError('API benchmark exited')
                if time.monotonic()>deadline:raise TimeoutError('API benchmark')
                time.sleep(.2)
        finally:
            if child.poll() is None:child.terminate()
            child.wait(timeout=30)
    rows=json.loads((api/'results.json').read_text(encoding='utf8'))['rows']
    report['apiMedians']={mode:statistics.median(r['completeProcessingWallSeconds'] for r in rows if r['pageCacheMode']==mode) for mode in ['0','1']}
    # All equivalence work follows timed cases.
    old_rows=json.loads((a.previous_stores/'f103-1s/results.json').read_text(encoding='utf8'))['rows']
    expected_store=a.previous_stores/'f103-1s/records'/old_rows[0]['record']/'store'
    report['apiEquivalence']=[]
    for row in rows:
        result=compare_store(expected_store,api/'records'/row['record']/'store')
        save(out/('api-equivalence-'+str(row['trial'])+'.json'),result)
        report['apiEquivalence'].append({'trial':row['trial'],'ok':result['ok'],'tables':len(result['tables'])})
    actual,log=run('f103-long-digest','f103-1s',(1,1,1),['--repeat','20','--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'])
    expected=json.loads((a.reference_campaign/'f103-1s-continuous-full/result.json').read_text(encoding='utf8'))
    result=compare(expected,actual,True);assert result['ok'],result
    report['checks'].append({'name':'f103-20-second-exact-transcript','equivalence':result})
    report['allChildrenExited']=True
    save(out/'summary.json',report);print('JT3_EXPERIMENT_COMPLETE',report['microMedians'],report['apiMedians'],flush=True)

if __name__=='__main__':main()
