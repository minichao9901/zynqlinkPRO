"""Additional offline controls: 100 Hz full-analysis snapshots and slowed ETMv3 replay."""
import argparse,hashlib,json,math,os,subprocess,time
from pathlib import Path
from bench_etm_streaming import DATASETS,compare,save

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source-root',type=Path,required=True);p.add_argument('--binary',type=Path,required=True)
    p.add_argument('--campaign',type=Path,required=True);p.add_argument('--out',type=Path,required=True)
    p.add_argument('--joins-only',action='store_true',help='Independent full BuildVisitor/facts oracle over four-second concatenations')
    a=p.parse_args();out=a.out.resolve();out.mkdir(parents=True,exist_ok=False);binary=a.binary.resolve()
    report={'offline':True,'binarySHA256':hashlib.sha256(binary.read_bytes()).hexdigest(),'scenarios':[]}
    if a.joins_only:
        for name,(relative,seconds) in DATASETS.items():
            record=a.source_root.resolve()/relative;data=(record/'capture.bin').read_bytes()
            concatenated=out/(name+'-four-seconds.bin');concatenated.write_bytes(data*(4//seconds))
            values={}
            for label,command,extra,cache in [('full','stream-full-reference',[],'0'),
                    ('chunked','stream-experiment',['--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'],'1')]:
                argv=[str(binary),command,'--record',str(record),'--etm',str(concatenated),'--out',str(out/(name+'-'+label))]+extra
                process=subprocess.run(argv,capture_output=True,timeout=300,env=dict(os.environ,ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE=cache))
                assert process.returncode==0,process.stderr.decode('utf8','replace')
                values[label]=json.loads((out/(name+'-'+label)/'result.json').read_text(encoding='utf8'))
            row={'label':name+'-four-second-join-oracle','equivalence':compare(values['full'],values['chunked'],True)}
            assert row['equivalence']['ok'],row
            report['scenarios'].append(row);save(out/'summary.json',report)
            print(row['label'],'full BuildVisitor/facts and chunked execution PASS',flush=True)
        return
    for name,seconds,snapshot_ms,label in [('h743-1s',1,10,'h743-100hz'),('f103-1s',3,100,'f103-one-third-rate')]:
        source=a.source_root.resolve()/DATASETS[name][0]
        reference=json.loads((a.campaign/(name+'-continuous-full')/'result.json').read_text(encoding='utf8'))
        original_summary=json.loads((a.campaign/'summary.json').read_text(encoding='utf8'))
        repeat=math.ceil(original_summary['durationRequestSeconds']/DATASETS[name][1])
        chunk=math.ceil((source/'capture.bin').stat().st_size/seconds/1000)
        command=[str(binary),'stream-experiment','--record',str(source),'--out',str(out/label),'--repeat',str(repeat),
                 '--seconds',str(seconds),'--chunk-bytes',str(chunk),'--snapshot-ms',str(snapshot_ms)]
        started=time.perf_counter();process=subprocess.run(command,capture_output=True,timeout=300,
            env=dict(os.environ,ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE='1'))
        result=json.loads((out/label/'result.json').read_text(encoding='utf8'))
        row={'label':label,'command':command,'exitCode':process.returncode,'wallSeconds':time.perf_counter()-started,
             'stderr':process.stderr.decode('utf8','replace'),'complete':result['complete'],'metrics':result['metrics']}
        row['equivalence']=compare(reference,result) if result['complete'] else {'ok':False,'reason':'Queue overrun / incomplete'}
        if result['complete']:assert row['equivalence']['ok'],row
        report['scenarios'].append(row);save(out/'summary.json',report)
        print(label,'complete',row['complete'],'busy',result['metrics']['busyFraction'],'drain',result['metrics']['drainSeconds'],flush=True)

if __name__=='__main__':main()
