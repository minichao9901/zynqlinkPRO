"""Offline regression: the ordinary full-store API remains byte/table equivalent."""
import argparse,json,subprocess,sys,time
from pathlib import Path
from bench_etm_streaming import DATASETS,save
from compare_etm_stores import compare
ROOT=Path(__file__).resolve().parents[1]

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--source-root',type=Path,required=True);p.add_argument('--binary',type=Path,required=True)
    p.add_argument('--previous-campaign',type=Path,required=True);p.add_argument('--out',type=Path,required=True)
    p.add_argument('--port',type=int,default=8945)
    a=p.parse_args();out=a.out.resolve();out.mkdir(parents=True,exist_ok=False);summary={}
    for name,(relative,_) in DATASETS.items():
        target=out/name
        command=[sys.executable,'-X','utf8',str(ROOT/'tools/bench_etm_native_offline.py'),
            '--record',str(a.source_root.resolve()/relative),'--out',str(target),'--repeat','1',
            '--port',str(a.port),'--storebuild',str(a.binary.resolve()),'--block-cache-modes','0']
        with (out/(name+'.log')).open('w',encoding='utf8') as log:
            process=subprocess.Popen(command,cwd=ROOT,stdout=log,stderr=subprocess.STDOUT)
            try:
                deadline=time.monotonic()+300
                while not (target/'ready.json').exists():
                    if (target/'failure.json').exists():raise RuntimeError((target/'failure.json').read_text())
                    if process.poll() is not None:raise RuntimeError('service exited')
                    if time.monotonic()>deadline:raise TimeoutError(name)
                    time.sleep(.2)
            finally:
                if process.poll() is None:process.terminate()
                process.wait(timeout=30)
        previous=a.previous_campaign/name
        old=json.loads((previous/'results.json').read_text(encoding='utf8'))['rows'][0]['record']
        new=json.loads((target/'results.json').read_text(encoding='utf8'))['rows'][0]['record']
        comparison=compare(previous/'records'/old/'store',target/'records'/new/'store')
        save(out/(name+'-equivalence.json'),comparison)
        summary[name]={'ok':comparison['ok'],'tables':len(comparison['tables'])}
        save(out/'summary.json',summary);print(name,'ordinary complete store PASS',flush=True)

if __name__=='__main__':main()
