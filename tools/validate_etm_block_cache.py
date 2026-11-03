"""Check experimental memo against unmodified main and truncated inputs, offline."""
import argparse, hashlib, json, os, subprocess, time
from pathlib import Path

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--campaign',type=Path,required=True)
    p.add_argument('--candidate',type=Path,required=True)
    p.add_argument('--reference',type=Path,required=True)
    a=p.parse_args();out=a.campaign.resolve()/'validation';out.mkdir(exist_ok=True)
    report={'binaries':{},'datasets':{}}
    for name,binary in [('candidate',a.candidate),('main',a.reference)]:
        report['binaries'][name]={'path':str(binary.resolve()),'sha256':hashlib.sha256(binary.read_bytes()).hexdigest()}
    for dataset in ['h743-1s','h743-2s','f103-1s']:
        folder=a.campaign/dataset
        rows=json.loads((folder/'results.json').read_text(encoding='utf8'))['rows']
        record=folder/'records'/rows[0]['record']
        checks=[]
        for suffix,raw in [('full',record/'capture.bin'),('tail-minus-2',out/(dataset+'-truncated.bin'))]:
            if suffix!='full':raw.write_bytes((record/'capture.bin').read_bytes()[:-2])
            results={}
            for label,binary,mode in [('main',a.reference,'0'),('off',a.candidate,'0'),('on',a.candidate,'1')]:
                target=out/(dataset+'-'+suffix+'-'+label+'.json')
                env=dict(os.environ,ETM_EXPERIMENT_IMMUTABLE_BLOCK_CACHE=mode)
                command=[str(binary.resolve()),'prescan','--etm',str(raw.resolve()),'--config',str((record/'native-config.txt').resolve())]
                started=time.perf_counter()
                child=subprocess.run(command,env=env,capture_output=True,timeout=120)
                wall=time.perf_counter()-started
                assert child.returncode==0,child.stderr.decode('utf8','replace')
                value=json.loads(child.stdout.decode('utf8'))
                target.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
                results[label]={'result':value,'wallSeconds':wall,'stderr':child.stderr.decode('utf8','replace')}
            # Prescan contains measured times / producer identity in addition to semantic counters.
            def semantic(value):
                return {k:v for k,v in value.items() if k not in ['seconds','bytesPerSecond','rssBytes']}
            base=semantic(results['main']['result'])
            assert semantic(results['off']['result'])==base,(dataset,suffix,'off',results)
            assert semantic(results['on']['result'])==base,(dataset,suffix,'on',results)
            checks.append({'input':suffix,'sha256':hashlib.sha256(raw.read_bytes()).hexdigest(),'samePrescan':True,'runs':results})
        report['datasets'][dataset]=checks
        print(dataset,'main/off/on full and truncated prescan PASS',flush=True)
    (out/'result.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')

if __name__=='__main__':main()
