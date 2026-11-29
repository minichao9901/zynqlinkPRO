"""The shared overview and linked per-core viewers for one PTM capture."""
import html
import json
from pathlib import Path

from flame_html import VIEWER_MARKUP, compact_bundle, escaped_json, load_compact_timeline
from trace_cli_paths import backend_root


def check_pair(info, data):
    if info.get('schema') != 'etm-paired-timeline/1':
        raise ValueError('双核时间线记录版本不支持')
    if any(core['traceSha256'] != info['traceSha256'] for core in data):
        raise ValueError('两核必须来自同一份原始 trace')
    total_bytes = info['traceBytes']
    domains = [core['domain'][1] for core in data]
    density = info['density']
    if (type(total_bytes) is not int or total_bytes <= 0 or len(density) != 2 or
            not density[0] or len(density[0]) != len(density[1])):
        raise ValueError('双核总览的 trace 长度或密度桶无效')
    for bins, domain in zip(density, domains):
        if any(type(value) is not int or value < 0 for value in bins) or sum(bins) != domain:
            raise ValueError('总览密度与解码指令计数不一致')

    byte_start, starts = 0, [0, 0]
    for phase in info['phases']:
        start, end = phase['bytes']
        if byte_start != start or not start < end <= total_bytes or len(phase['windows']) != 2:
            raise ValueError('阶段的 trace 字节区间必须连续')
        byte_start = end
        for i, (low, high) in enumerate(phase['windows']):
            if starts[i] != low or not low < high <= domains[i]:
                raise ValueError('阶段在各核的指令序号范围必须连续')
            starts[i] = high
    if byte_start != total_bytes or starts != domains:
        raise ValueError('阶段范围必须覆盖完整记录')
    if any(not 0 <= mark['offset'] < total_bytes for mark in info['markers']):
        raise ValueError('总览里程碑偏移超出原始记录')


def export_paired_html(folder, output):
    info = json.loads((folder / 'paired-timeline.json').read_text(encoding='utf-8'))
    cores = info['cores']
    if (len(cores) != 2 or len(set(cores)) != 2 or
            any(Path(core).name != core or core in {'', '.', '..'} for core in cores)):
        raise ValueError('双核记录需要同目录下的两个独立紧凑记录子目录')
    data = [load_compact_timeline(folder / core) for core in cores]
    check_pair(info, data)
    assets = backend_root() / 'web/app'
    viewer_css = (assets / 'standalone-flame.css').read_text(encoding='utf-8')
    viewer_js = (assets / 'standalone-flame.js').read_text(encoding='utf-8')
    pair_css = (assets / 'paired-flame.css').read_text(encoding='utf-8')
    pair_js = (assets / 'paired-flame.js').read_text(encoding='utf-8')
    payload = escaped_json(dict(info=info, bundles=[compact_bundle(core) for core in data]))
    title = html.escape(info['name'])
    document = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>''' + title + '''</title><style>''' + pair_css + '''</style></head><body>
<main class="capture">
<header><h1>''' + title + '''</h1><p id="capture-info"></p></header>
<section class="overview" aria-labelledby="overview-title">
<h2 id="overview-title">采集总览</h2>
<canvas id="overview" aria-label="Host 和 Device 在共同 trace 字节位置上的指令密度"></canvas>
<p class="basis">总览横轴为 TPIU 字节位置，两条密度栏分别缩放。点击阶段可同时定位两核。</p>
<nav id="stages" aria-label="USBSS 阶段跳转"></nav>
<p id="selected-stage" role="status">正在载入两核执行流…</p>
</section>
<div class="cores">
<section id="host" class="core" aria-label="Host · Cortex-A9 #0"></section>
<section id="device" class="core" aria-label="Device · Cortex-A9 #1"></section>
</div>
</main>
<template id="core-view"><style>''' + viewer_css + '''
:host{display:block;min-width:0}header{margin:0 0 12px}.eyebrow,footer span+span{display:none}
h1{font-size:20px;margin:0 0 5px}p{margin:0}main{box-shadow:none;padding:12px;border-radius:9px}
.toolbar{align-items:flex-start;gap:10px}#search{width:170px;max-width:100%}#hint{display:none}
.range{margin:12px 0 8px}#detail{min-height:54px}footer{margin-top:8px}
</style>''' + VIEWER_MARKUP + '''</template>
<script type="application/json" id="paired-data">''' + payload + '''</script>
<script>''' + viewer_js + '</script><script>' + pair_js + '</script></body></html>'
    output.write_text(document, encoding='utf-8')
    return dict(mode='timeline', selfContained=True, paired=True,
                cores=[dict(name=core['recordName'], domain=core['domain'], frames=sum(core['rows']))
                       for core in data], phases=info['phases'])
