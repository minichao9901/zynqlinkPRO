"""Offline streamed ETM replay: exact short oracle, long full-input oracle, paced queue tests."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import time

ROOT=Path(__file__).resolve().parents[1]
DATASETS={
    'h743-1s':('docs/validation/h743-comprehensive-20261101/raw/etm20-4ms-matrix/1000ms-1',1),
    'h743-2s':('docs/validation/h743-flame-20261102/raw/corrected/record',2),
    'f103-1s':('docs/validation/zl006-cpp-stage1-20261102/f103-large-input',1),
}
COMPARE=('totals','analysis','pcStatistics')

def save(path,value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

def compare(expected,actual,transcripts=False):
    fields=list(COMPARE)+(list(('callbackSHA256','executionSHA256')) if transcripts else [])
    result={key:expected[key]==actual[key] for key in fields}
    result['ok']=all(result.values())
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-root',type=Path,required=True)
    parser.add_argument('--binary',type=Path,required=True)
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--duration',type=float,default=20)
    parser.add_argument('--datasets',default=','.join(DATASETS))
    args=parser.parse_args()
    selected=args.datasets.split(',')
    if any(x not in DATASETS for x in selected) or not 2<=args.duration<=120:parser.error('invalid datasets/duration')
    output=args.out.resolve();output.mkdir(parents=True,exist_ok=False)
    binary=args.binary.resolve();source=args.source_root.resolve()
    report={'offline':True,'binary':str(binary),'binarySHA256':hashlib.sha256(binary.read_bytes()).hexdigest(),
            'durationRequestSeconds':args.duration,'records':{},'runs':[],'failures':[]}
    def run(label,name,command,extra,cache='1'):
        record=source/DATASETS[name][0]
        out=output/label
        argv=[str(binary),command,'--record',str(record),'--out',str(out)]+[str(x) for x in extra]
        started=time.perf_counter()
        process=subprocess.run(argv,env=dict(os.environ,ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE=cache),
                               capture_output=True,timeout=600)
        wall=time.perf_counter()-started
        log={'command':argv,'returncode':process.returncode,'wallSeconds':wall,
             'stdout':process.stdout.decode('utf8','replace'),'stderr':process.stderr.decode('utf8','replace')}
        save(output/(label+'-command.json'),log)
        result=json.loads((out/'result.json').read_text(encoding='utf8')) if (out/'result.json').exists() else None
        row={'label':label,'record':name,'returncode':process.returncode,'result':str(out/'result.json'),'wallSeconds':wall}
        report['runs'].append(row);save(output/'summary.json',report)
        if result is None:raise RuntimeError(log)
        print(label,'exit',process.returncode,'seconds',round(wall,3),flush=True)
        return result,row
    references={}
    for name in selected:
        record=source/DATASETS[name][0]
        report['records'][name]={'source':str(record),'duration':DATASETS[name][1],
            'sha256':{f:hashlib.sha256((record/f).read_bytes()).hexdigest() for f in ('capture.bin','firmware.elf','sources.json')}}
        ref,row=run(name+'-full',name,'stream-full-reference',[],cache='0')
        # Compare the independent BuildVisitor/facts oracle with the existing complete store's analysis.
        old=json.loads((record/'decoded.json').read_text(encoding='utf8'))
        row['retainedAnalysisMatches']=ref['analysis']==old['analysis']
        assert row['retainedAnalysisMatches'],(name,'retained analysis')
        actual,row=run(name+'-chunked',name,'stream-experiment',['--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'])
        row['equivalence']=compare(ref,actual,True);assert row['equivalence']['ok'],(name,row)
        # A real prefix split at every byte covers half packets / synchronization bytes without resetting the decoder.
        if name!='h743-2s':
            prefix=output/(name+'-prefix.bin');prefix.write_bytes((record/'capture.bin').read_bytes()[:16384])
            prefix_ref,_=run(name+'-prefix-full',name,'stream-full-reference',['--etm',prefix],cache='0')
            prefix_actual,prefix_row=run(name+'-one-byte',name,'stream-experiment',['--etm',prefix,'--chunk-bytes','1','--digest','--snapshot-ms','0'])
            prefix_row['equivalence']=compare(prefix_ref,prefix_actual,True);assert prefix_row['equivalence']['ok'],prefix_row
        repeat=math.ceil(args.duration/DATASETS[name][1])
        concatenated=output/(name+'-continuous.bin')
        data=(record/'capture.bin').read_bytes()
        with concatenated.open('wb') as handle:
            for _ in range(repeat):handle.write(data)
        long_ref,row=run(name+'-continuous-full',name,'stream-full-reference',['--etm',concatenated,'--aggregate-reference'],cache='0')
        references[name]=(ref,long_ref,repeat)
        row['referenceScope']='Full unchunked OpenCSD input; compact reducer checked against independent BuildVisitor/facts on original input'
        save(output/'summary.json',report)
    # Timed paced tests are serial, with no builds or equivalence scans running concurrently.
    for name in selected:
        record=source/DATASETS[name][0];raw_bytes=(record/'capture.bin').stat().st_size
        ref,long_ref,repeat=references[name]
        for chunk_ms,snapshot_ms in [(1,100),(10,100)]:
            chunk=math.ceil(raw_bytes/DATASETS[name][1]*chunk_ms/1000)
            actual,row=run(name+'-paced-'+str(chunk_ms)+'ms',name,'stream-experiment',
                ['--repeat',repeat,'--chunk-bytes',chunk,'--seconds',DATASETS[name][1],'--snapshot-ms',snapshot_ms])
            row['metrics']=actual['metrics'];row['complete']=actual['complete']
            if actual['complete']:
                row['equivalence']=compare(long_ref,actual)
                assert row['equivalence']['ok'],row
            else:
                row['equivalence']={'ok':False,'reason':'Queue overrun; partial result cannot match full input'}
                report['failures'].append({'label':row['label'],'reason':'Queue overrun / incomplete input'})
            print(' ',row['label'],'complete',row['complete'],'busy',round(actual['metrics']['busyFraction'],3),
                  'maxlag',round(actual['metrics']['maxLatencySeconds'],4),flush=True)
            save(output/'summary.json',report)
    for name in selected:
        record=source/DATASETS[name][0];_,long_ref,repeat=references[name]
        # Long exact transcript check is outside paced timing and includes all repeat joins, one EOT at the end.
        actual,row=run(name+'-continuous-chunked-digest',name,'stream-experiment',
                      ['--repeat',repeat,'--chunk-bytes','4093','--irregular','--digest','--snapshot-ms','0'])
        row['equivalence']=compare(long_ref,actual,True);assert row['equivalence']['ok'],row
        assert all(hashlib.sha256((record/f).read_bytes()).hexdigest()==h for f,h in report['records'][name]['sha256'].items())
    report['inputsUnchanged']=True;report['allChildrenExited']=True
    report['allCompletedResultsEquivalent']=all(r.get('equivalence',{'ok':True})['ok'] for r in report['runs'] if r.get('complete',True))
    save(output/'summary.json',report)
    print('CAMPAIGN_COMPLETE',len(report['failures']),'throughput failures (preserved)',flush=True)

if __name__=='__main__':main()
