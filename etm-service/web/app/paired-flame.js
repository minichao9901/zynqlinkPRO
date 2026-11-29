(async()=>{
  'use strict';
  const $=id=>document.getElementById(id);
  const {info,bundles,source}=JSON.parse($('paired-data').textContent);
  const code=mountPairedSources(source);
  const canvas=$('overview'), ctx=canvas.getContext('2d');
  const colors=['#65b8ed','#c396e8','#53cbb4','#edb361','#f08290'];
  const labels=['Host','Device'], trackColors=['#75b9f5','#75dcc9'];
  const fmt=n=>n.toLocaleString('zh-CN');
  const stages=$('stages'), status=$('selected-stage');
  let viewers=[], indexes=null, brush=null, panOrigin=null, cursor=null;
  const buttons=[];
  const left=58, right=14;
  const full={label:'全程',description:'从固件入口到双向传输校验',bytes:[0,info.traceBytes],
    windows:bundles.map(bundle=>bundle.views.timeline.domain)};
  const phases=[full,...info.phases], history=[];
  let selection=full.bytes, resetTo=full.bytes;
  const same=(a,b)=>a[0]===b[0]&&a[1]===b[1];
  $('capture-info').textContent=fmt(info.traceBytes)+' 字节 · Cortex-A9 Host / Device 同源采集';
  const peaks=info.density.map(bins=>Math.max(1,...bins.map(Math.sqrt)));

  function draw(){
    const width=canvas.clientWidth, height=canvas.clientHeight, dpr=devicePixelRatio||1;
    const nw=Math.round(width*dpr),nh=Math.round(height*dpr);
    if(canvas.width!==nw||canvas.height!==nh){canvas.width=nw;canvas.height=nh;}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,width,height);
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
    const visible=brush?.moved ? normalizedBrush(brush) : selection;
    if(!same(visible,full.bytes)){
      const [lo,hi]=visible;
      ctx.fillStyle='#030a158c';
      ctx.fillRect(left,9,x(lo)-left,68);
      ctx.fillRect(x(hi),9,x(info.traceBytes)-x(hi),68);
      ctx.strokeStyle=brush?.moved?'#79d1ff':'#e6f0fc';ctx.strokeRect(x(lo),8,Math.max(1,x(hi)-x(lo)),69);
    }
    if(cursor)drawTraceCursor(ctx,x(cursor.offset),7,80);
    ctx.fillStyle='#9cb2cb';ctx.font='11px "Segoe UI",sans-serif';
    for(let i=0;i<=4;i++){
      ctx.textAlign=i===0?'left':i===4?'right':'center';
      const pos=info.traceBytes*i/4;
      ctx.fillText(i===0?'0 B':(pos/1048576).toFixed(2)+' MiB',x(pos),98);
    }
  }

  function drawCursor(){
    const readout=$('overview-cursor');
    readout.hidden=cursor===null;
    if(cursor){
      const missing=labels.filter((_,i)=>cursor.sequences[i]===null);
      readout.textContent='光标 · trace 字节 '+fmt(cursor.offset)+
        (missing.length?' · '+missing.join('、')+' 在此位置无指令记录':'');
      readout.title=readout.textContent;
    }
    viewers.forEach((viewer,i)=>{
      if(!cursor){viewer.setTraceCursor(null);return;}
      const seq=cursor.sequences[i];
      viewer.setTraceCursor({offset:cursor.offset,recorded:seq!==null,
                             seq:seq??indexes[i].sequences([cursor.offset,cursor.offset])[0]});
    });
  }

  function inspect(core,seq){
    const offset=indexes[core].offsetAt(seq);
    const sequences=indexes.map((index,i)=>i===core?seq:index.sequenceAtOffset(offset));
    cursor={offset,sequences};
    if(code)sequences.forEach((value,i)=>code.inspect(i,value,offset));
    drawCursor();
    draw();
  }

  function refresh(clearSelection=false){
    const i=phases.findIndex(phase=>same(phase.bytes,selection));
    const phase=phases[i];
    buttons.forEach((button,index)=>button.setAttribute('aria-pressed',String(index===i)));
    if(cursor&&(cursor.offset<selection[0]||cursor.offset>=selection[1]))cursor=null;
    if(indexes){
      const label=phase?.label||'联动区间';
      viewers.forEach((viewer,core)=>{
        const [start,end]=indexes[core].sequences(selection);
        viewer.showLinkedRange(start,end,label,history.length>0,clearSelection);
        if(code&&!cursor)code.inspect(core,start===end?null:start);
      });
    }else viewers.forEach((viewer,core)=>viewer.jumpTo(...phase.windows[core],phase.label));
    const label=phase?phase.label+' · '+phase.description:'联动区间';
    status.textContent=label+' · trace 字节 '+fmt(selection[0])+' ～ '+fmt(selection[1]-1);
    drawCursor();
    draw();
  }

  function remember(snapshot){
    if(history.length>=500)history.shift();
    history.push(snapshot);
  }

  function setRange(bytes,{anchor=false,save=true,clear=false}={}){
    if(!same(bytes,selection)&&save)remember({selection,resetTo});
    selection=bytes;
    if(anchor)resetTo=bytes;
    refresh(clear);
  }

  function select(index){
    if(viewers.length!==2)return;
    setRange(phases[index].bytes,{anchor:true,clear:true});
  }

  function moveBy(fraction,origin,save){
    const width=origin[1]-origin[0];
    const lo=Math.max(0,Math.min(info.traceBytes-width,Math.round(origin[0]+fraction*width)));
    setRange([lo,lo+width],{save});
  }

  function linkFor(core){
    return {
      range(lo,hi,save){setRange(indexes[core].bytes(lo,hi),{save});},
      inspect:seq=>inspect(core,seq),
      openSource:code?()=>code.open(core):undefined,
      zoom(factor,seq){
        const width=selection[1]-selection[0];
        const target=Math.max(1,Math.min(info.traceBytes,Math.round(width*factor)));
        const anchor=Math.max(selection[0],Math.min(selection[1]-1,indexes[core].offsetAt(seq)));
        const fraction=(anchor-selection[0])/width;
        const wanted=Math.max(anchor-target+1,Math.round(anchor-fraction*target));
        const lo=Math.max(0,Math.min(info.traceBytes-target,wanted));
        setRange([lo,lo+target]);
      },
      canZoomIn(){return selection[1]-selection[0]>1;},
      canZoomOut(){return !same(selection,full.bytes);},
      pan(fraction){if(panOrigin)moveBy(-fraction,panOrigin.selection,false);},
      shift(fraction){moveBy(fraction,selection,true);},

      reset(){setRange(resetTo,{clear:true});},
      back(){
        const before=history.pop();
        if(!before)return;
        ({selection,resetTo}=before);
        refresh(true);
      },
      beginPan(){panOrigin={selection,resetTo};},
      finishPan(keep){
        if(!panOrigin)return;
        if(keep){if(!same(panOrigin.selection,selection))remember(panOrigin);}
        else ({selection,resetTo}=panOrigin);
        panOrigin=null;
        refresh();
      },
    };
  }

  phases.forEach((phase,i)=>{
    const button=document.createElement('button');
    button.type='button';button.textContent=phase.label;button.disabled=true;
    if(i)button.style.borderLeftColor=colors[i-1];
    button.onclick=()=>select(i);
    stages.append(button);buttons.push(button);
  });
  function offsetAt(event,clamp){
    const rect=canvas.getBoundingClientRect(),span=rect.width-left-right;
    const ratio=(event.clientX-rect.left-left)/span;
    if(!clamp&&(ratio<0||ratio>1))return null;
    return Math.max(0,Math.min(1,ratio))*info.traceBytes;
  }
  function normalizedBrush({start,end}){
    return [Math.floor(Math.min(start,end)),Math.ceil(Math.max(start,end))];
  }
  function updateBrush(event){
    brush.end=offsetAt(event,true);
    if(Math.abs(event.clientX-brush.x)>3)brush.moved=true;
  }
  canvas.addEventListener('contextmenu',event=>{if(indexes)event.preventDefault();});
  canvas.addEventListener('pointerdown',event=>{
    if(viewers.length!==2||brush||(event.button!==0&&!(indexes&&event.button===2)))return;
    if(event.button===2)event.preventDefault();
    const offset=offsetAt(event,false);
    if(offset===null)return;
    brush={id:event.pointerId,button:event.button,x:event.clientX,start:offset,end:offset,moved:false};
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove',event=>{
    if(!brush||brush.id!==event.pointerId)return;
    updateBrush(event);
    if(indexes&&brush.moved)draw();
  });
  canvas.addEventListener('pointerup',event=>{
    if(!brush||brush.id!==event.pointerId)return;
    if(event.button!==brush.button){cancelBrush(event);return;}
    updateBrush(event);
    const finished=brush;
    brush=null;
    canvas.releasePointerCapture(event.pointerId);
    if(indexes&&finished.moved){
      setRange(normalizedBrush(finished),{anchor:true,clear:true});
      return;
    }
    if(finished.button!==0){draw();return;}
    const offset=Math.min(info.traceBytes-1,Math.floor(finished.start));
    const index=info.phases.findIndex(phase=>offset<phase.bytes[1]);
    if(index>=0)select(index+1);
  });
  function cancelBrush(event){
    if(!brush||brush.id!==event.pointerId)return;
    brush=null;
    draw();
  }
  canvas.addEventListener('pointercancel',cancelBrush);
  canvas.addEventListener('lostpointercapture',cancelBrush);
  new ResizeObserver(draw).observe(canvas);

  try{
    if(info.offsetIndexes){
      indexes=await Promise.all(info.offsetIndexes.map(loadTraceRangeIndex));
      canvas.classList.add('brushable');
      document.querySelector('.basis').textContent+=' 拖选总览可定位任意区间。窗格内滚轮缩放、拖动平移，Shift＋拖动框选，两核同步。';
    }else document.querySelector('.basis').textContent+=' 点击阶段可同时定位两核。';
    viewers=await Promise.all(['host','device'].map((id,i)=>{
      const root=$(id).attachShadow({mode:'open'});
      root.append($('core-view').content.cloneNode(true));
      return mountFlameViewer(root,bundles[i],labels[i]+' · Cortex-A9 #'+i,indexes?linkFor(i):null);
    }));
    buttons.forEach(button=>{button.disabled=false;});
    select(0);
    document.documentElement.dataset.flameReady='true';
  }catch(error){
    status.textContent='双核时间线加载失败 · '+error.message;
    document.documentElement.dataset.flameError='true';
  }
})();
