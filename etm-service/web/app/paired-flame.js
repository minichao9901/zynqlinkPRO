(async()=>{
  'use strict';
  const $=id=>document.getElementById(id);
  const {info,bundles}=JSON.parse($('paired-data').textContent);
  const canvas=$('overview'), ctx=canvas.getContext('2d');
  const colors=['#65b8ed','#c396e8','#53cbb4','#edb361','#f08290'];
  const labels=['Host','Device'], trackColors=['#75b9f5','#75dcc9'];
  const fmt=n=>n.toLocaleString('zh-CN');
  const stages=$('stages'), status=$('selected-stage');
  let active=-1, viewers=[];
  const buttons=[];
  const left=58, right=14;
  const full={label:'全程',description:'从固件入口到双向传输校验',bytes:[0,info.traceBytes],
    windows:bundles.map(bundle=>bundle.views.timeline.domain)};
  const phases=[full,...info.phases];
  $('capture-info').textContent=fmt(info.traceBytes)+' 字节 · Cortex-A9 Host / Device 同源采集';
  const peaks=info.density.map(bins=>Math.max(1,...bins.map(Math.sqrt)));

  function draw(){
    const width=canvas.clientWidth, height=canvas.clientHeight, dpr=devicePixelRatio||1;
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const span=width-left-right, x=offset=>left+span*offset/info.traceBytes;
    if(span<=0)return;
    for(let i=0;i<info.phases.length;i++){
      const [lo,hi]=info.phases[i].bytes;
      ctx.fillStyle=colors[i];ctx.fillRect(x(lo),10,x(hi)-x(lo),9);
    }
    for(let core=0;core<2;core++){
      const base=47+core*28,bins=info.density[core],step=span/bins.length;
      ctx.font='11px "Segoe UI",sans-serif';
      ctx.fillStyle=trackColors[core];ctx.textAlign='left';ctx.fillText(labels[core],8,base-5);
      for(let i=0;i<bins.length;i++){
        const h=20*Math.sqrt(bins[i])/peaks[core];
        if(h)ctx.fillRect(left+i*step,base-h,Math.max(1,step),h);
      }
      ctx.fillStyle='#38516e';ctx.fillRect(left,base,span,1);
    }
    ctx.strokeStyle='#c1d1e1';
    ctx.setLineDash([2,3]);
    for(const mark of info.markers){
      ctx.beginPath();ctx.moveTo(x(mark.offset),21);ctx.lineTo(x(mark.offset),76);ctx.stroke();
    }
    ctx.setLineDash([]);
    if(active>0){
      const [lo,hi]=phases[active].bytes;
      ctx.fillStyle='#030a158c';
      ctx.fillRect(left,9,x(lo)-left,68);
      ctx.fillRect(x(hi),9,x(info.traceBytes)-x(hi),68);
      ctx.strokeStyle='#e6f0fc';ctx.strokeRect(x(lo),8,Math.max(1,x(hi)-x(lo)),69);
    }
    ctx.fillStyle='#9cb2cb';ctx.font='11px "Segoe UI",sans-serif';
    for(let i=0;i<=4;i++){
      ctx.textAlign=i===0?'left':i===4?'right':'center';
      const pos=info.traceBytes*i/4;
      ctx.fillText(i===0?'0 B':(pos/1048576).toFixed(2)+' MiB',x(pos),98);
    }
  }

  function select(index){
    if(viewers.length!==2)return;
    const phase=phases[index];
    active=index;
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(i===index)));
    viewers.forEach((viewer,i)=>viewer.jumpTo(...phase.windows[i],phase.label));
    status.textContent=phase.label+' · '+phase.description+' · trace 字节 '+fmt(phase.bytes[0])+' ～ '+fmt(phase.bytes[1]-1);
    draw();
  }

  phases.forEach((phase,i)=>{
    const button=document.createElement('button');
    button.type='button';button.textContent=phase.label;button.disabled=true;
    if(i)button.style.borderLeftColor=colors[i-1];
    button.onclick=()=>select(i);
    stages.append(button);buttons.push(button);
  });
  canvas.addEventListener('click',event=>{
    const rect=canvas.getBoundingClientRect(),span=rect.width-left-right;
    const ratio=(event.clientX-rect.left-left)/span;
    if(ratio<0||ratio>1)return;
    const offset=Math.min(info.traceBytes-1,Math.floor(ratio*info.traceBytes));
    const index=info.phases.findIndex(phase=>offset<phase.bytes[1]);
    if(index>=0)select(index+1);
  });
  new ResizeObserver(draw).observe(canvas);

  try{
    viewers=await Promise.all(['host','device'].map((id,i)=>{
      const root=$(id).attachShadow({mode:'open'});
      root.append($('core-view').content.cloneNode(true));
      return mountFlameViewer(root,bundles[i],labels[i]+' · Cortex-A9 #'+i);
    }));
    buttons.forEach(button=>{button.disabled=false;});
    select(0);
    document.documentElement.dataset.flameReady='true';
  }catch(error){
    status.textContent='双核时间线加载失败 · '+error.message;
    document.documentElement.dataset.flameError='true';
  }
})();
