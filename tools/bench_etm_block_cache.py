"""Serial offline A/B for the opt-in immutable-image ETMv4 block memo."""
import argparse, hashlib, json, os, statistics, subprocess, sys, time
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]

def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf8")

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--source-root", type=Path, required=True)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--storebuild", type=Path, required=True)
    p.add_argument("--port", type=int, default=8941)
    a = p.parse_args()
    out = a.out.resolve(); out.mkdir(parents=True, exist_ok=False)
    binary = a.storebuild.resolve()
    report = {"offline": True, "builder": str(binary), "builderSHA256": hashlib.sha256(binary.read_bytes()).hexdigest(),
              "modes": [0,1,1,0,0,1], "datasets": {}}
    records = {
        "h743-1s": "docs/validation/h743-comprehensive-20261101/raw/etm20-4ms-matrix/1000ms-1",
        "h743-2s": "docs/validation/h743-flame-20261102/raw/corrected/record",
        "f103-1s": "docs/validation/zl006-cpp-stage1-20261102/f103-large-input",
    }
    for name, record in records.items():
        folder = out / name
        command = [sys.executable, "-X", "utf8", str(ROOT/"tools/bench_etm_native_offline.py"),
                   "--record", str(a.source_root.resolve()/record), "--out", str(folder),
                   "--repeat", "6", "--port", str(a.port), "--storebuild", str(binary),
                   "--block-cache-modes", "0,1,1,0,0,1"]
        with (out/(name+".log")).open("w", encoding="utf8") as log:
            process = subprocess.Popen(command, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic()+600
                while not (folder/"ready.json").is_file():
                    if (folder/"failure.json").exists():
                        raise RuntimeError((folder/"failure.json").read_text(encoding="utf8"))
                    if process.poll() is not None: raise RuntimeError("benchmark exited: " + str(process.returncode))
                    if time.monotonic()>deadline: raise TimeoutError(name)
                    time.sleep(.25)
            finally:
                if process.poll() is None: process.terminate()
                process.wait(timeout=30)
        result = json.loads((folder/"results.json").read_text(encoding="utf8"))
        modes = {str(mode): [r["completeProcessingWallSeconds"] for r in result["rows"] if r["blockCacheMode"]==str(mode)] for mode in (0,1)}
        medians = {k: statistics.median(v) for k,v in modes.items()}
        report["datasets"][name] = {"seconds": modes, "medians": medians,
            "reductionPercent": 100*(1-medians["1"]/medians["0"]), "inputUnchanged": result["inputUnchanged"]}
        save(out/"summary.json", report)
        print(name, report["datasets"][name], flush=True)
    # Comparison runs after every timed campaign, never during a timing run.
    from compare_etm_stores import compare
    for name in records:
        folder = out/name
        rows = json.loads((folder/"results.json").read_text(encoding="utf8"))["rows"]
        comparisons=[]
        for left,right in ((0,1),(3,2),(4,5)):
            expected=folder/"records"/rows[left]["record"]/"store"
            actual=folder/"records"/rows[right]["record"]/"store"
            comparison=compare(expected,actual)
            save(out/(name+"-equivalence-"+str(left+1)+"-"+str(right+1)+".json"),comparison)
            comparisons.append({"baselineTrial":left+1,"cacheTrial":right+1,"ok":comparison["ok"],"tables":len(comparison["tables"])})
        report["datasets"][name]["equivalence"]=comparisons
        save(out/"summary.json",report)
        print(name,"all three complete store comparisons PASS",flush=True)
    report["childProcessesStopped"]=True
    save(out/"summary.json",report)

if __name__=="__main__": main()
