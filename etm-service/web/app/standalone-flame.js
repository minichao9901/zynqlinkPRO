/* Standalone export viewer: embedded data only; never connects to the workbench. */
function decodeFlameBase64(encoded){
  const text=atob(encoded),bytes=new Uint8Array(text.length);
  for(let i=0;i<text.length;i++)bytes[i]=text.charCodeAt(i);
  return bytes;
}

async function inflateFlameBytes(bytes){
  const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

function inflateFlameData(encoded){
  return inflateFlameBytes(decodeFlameBase64(encoded));
}

function drawTraceCursor(ctx,x,top,bottom,recorded=true){
  ctx.save();
  x=Math.round(x);
  ctx.lineWidth=4;
  ctx.strokeStyle='#07101a';
  ctx.setLineDash(recorded?[]:[5,4]);
  ctx.beginPath();
  ctx.moveTo(x,top);
  ctx.lineTo(x,bottom);
  ctx.stroke();
  ctx.lineWidth=2;
  ctx.strokeStyle=recorded?'#64e8ff':'#ffc47f';
  ctx.stroke();
  ctx.restore();
}

async function mountFlameViewer(root,bundle,panel,link){
  'use strict';
  const $=id=>root.getElementById(id);
  const views=bundle.views||{timeline:bundle},states=new Map();let active=null,data;
  const compact=views.timeline.compactFrames;
  let packed=null, rowDirectory=[];
  if(compact){
    try{
      const buffer=await inflateFlameData(compact);
      let start=0;
      rowDirectory=views.timeline.rows.map(length=>{const row={start,length};start+=length;return row;});
      if(buffer.byteLength!==start*20)throw new Error('时间线数据长度不匹配');
      packed=new Uint32Array(buffer);
      root.querySelector('.tabs').hidden=true;
    }catch(error){
      $('chart-content').hidden=true;
      $('unavailable').hidden=false;
      $('unavailable').textContent='时间线加载失败 · '+error.message;
      throw error;
    }
  }
  const indexAt=(row,at)=>packed?row.start+at:row[at];
  const frameStart=index=>packed?packed[index*5+2]:frames[index][2];
  function frame(index){
    if(!packed)return frames[index];
    const base=index*5,depth=packed[base+1],parent=packed[base+4];
    return [packed[base],depth,packed[base+2],packed[base+3],
      depth&&parent!==0xffffffff?rowDirectory[depth-1].start+parent:null];
  }
  const canvas=$('chart'),ctx=canvas.getContext('2d'),viewport=$('viewport'),ROW=panel?22:28,PAD=6;
  let timeline,full,frames,names,rows,events,colors,unit;
  let lo,hi,width=1,height=1,pending=false,selected=null,drag=null,history=[],matches=[],matchPosition=-1,query='';
  let resetDomain,empty=false,linkedBack=false,traceCursor=null;
  const cursorLabel=link?document.createElement('output'):null;
  if(cursorLabel){
    const cursorRow=document.createElement('div');
    cursorRow.className='trace-cursor-row';
    cursorLabel.className='trace-cursor';
    cursorLabel.hidden=true;
    cursorRow.append(cursorLabel);
    root.querySelector('header').after(cursorRow);
  }
  const number=n=>timeline?'#'+Math.round(n).toLocaleString('en-US'):Number(n.toFixed(3)).toLocaleString('en-US');
  function activate(key){
    cancelDrag();
    if(data)states.set(active,{lo,hi,selected,history,matches,matchPosition,query,scroll:viewport.scrollTop});
    active=key;data=views[key];$('tooltip').hidden=true;
    for(const name of ['timeline','cycles']){const tab=$('tab-'+name),chosen=name===key;tab.setAttribute('aria-selected',String(chosen));tab.tabIndex=chosen?0:-1;}
    $('flame-panel').setAttribute('aria-labelledby','tab-'+key);
    $('chart-content').hidden=!data;$('unavailable').hidden=!!data;
    $('title').textContent=panel||bundle.recordName||'ETM 火焰图';
    if(!data){$('subtitle').textContent='周期权重火焰图 · 导出区间 #'+bundle.range[0]+'～#'+bundle.range[1];$('unavailable').textContent=bundle.cycleUnavailableReason||'该记录没有可用周期计数。';return;}
    timeline=data.mode==='timeline';full=data.domain;frames=data.frames;names=data.names;events=data.events||[];
    if(packed)rows=rowDirectory;
    else{
      rows=Array.from({length:data.depth},()=>[]);
      frames.forEach((f,i)=>rows[f[1]].push(i));
      rows.forEach(row=>row.sort((a,b)=>frames[a][2]-frames[b][2]));
    }
    resetDomain=full;
    showMilestones(panel?[]:data.milestones||[]);
    colors=names.map(name=>Array.from({length:3},(_,depth)=>color(name,depth)));
    unit=timeline?'执行序号':data.weight==='cycles'?'周期':'路径指令记录数';
    const state=states.get(key)||{lo:full[0],hi:full[1],selected:null,history:[],matches:[],matchPosition:-1,query:'',scroll:0};
    ({lo,hi,selected,history,matches,matchPosition,query}=state);$('search').value=query;
    $('match-count').textContent=query?(matchPosition<0?matches.length+' 处':(matchPosition+1)+' / '+matches.length):'';
    $('detail').textContent=selected===null?'悬停查看完整函数名和区间；点击保留调用详情。':describe(selected);
    $('subtitle').textContent=panel?'横轴为本核的解码指令序号':(timeline?'按执行顺序 · 横轴为执行序号，不是逐指令时间':'按调用路径聚合 · 宽度＝周期计数 · '+(data.timingBasis||'不是逐指令精确时间戳'))+' · 导出区间 #'+data.range[0]+'～#'+data.range[1]+(data.elfSha256?' · ELF '+data.elfSha256.slice(0,12):'');
    $('stats').textContent=(packed?packed.length/5:frames.length).toLocaleString()+' 个完整调用段 · '+data.depth+' 层'+(timeline?' · '+data.counts.instructions.toLocaleString()+' 条指令记录 · '+data.counts.events+' 个事件':' · 合计 '+Number(full[1]-full[0]).toLocaleString()+' 周期');
    layout();viewport.scrollTop=state.scroll;canvas.style.top=viewport.scrollTop+'px';schedule();
  }
  function showMilestones(marks){
    const nav=$('milestones');
    if(!nav)return;
    nav.replaceChildren();
    nav.hidden=!marks.length;
    if(!marks.length)return;
    const scale=document.createElement('div'), controls=document.createElement('div');
    scale.className='phase-scale';
    controls.className='phase-buttons';
    marks.forEach((mark,i)=>{
      const next=marks[i+1]?.seq??full[1];
      const color=colorForPhase(i);
      const jump=()=>{
        const padding=Math.max(16,Math.round((next-mark.seq)*.025));
        bounds(mark.seq-padding,next+padding);
        viewport.scrollTop=0;
        $('detail').textContent=mark.label+' · '+number(mark.seq)+' · PC '+mark.pc+' · trace offset '+mark.offset;
      };
      const stripe=document.createElement('button'), label=document.createElement('button');
      stripe.style.flexGrow=String(next-mark.seq);
      stripe.style.backgroundColor=color;
      stripe.title=mark.label;
      stripe.setAttribute('aria-label',mark.label);
      label.textContent=mark.label;
      label.title=number(mark.seq)+' · PC '+mark.pc;
      label.style.borderLeftColor=color;
      label.onclick=stripe.onclick=jump;
      scale.append(stripe);
      controls.append(label);
    });
    nav.append(scale,controls);
  }
  function colorForPhase(index){return `hsl(${(index*53+170)%360} 65% 59%)`;}
  function color(name,depth){if(/未知|未证实/.test(name))return '#9ba9bb';let h=0;for(const c of name)h=(31*h+c.charCodeAt(0))|0;return `hsl(${25+Math.abs(h)%40} 78% ${58+depth%3*5}%)`;}
  function firstAfter(row,value){let a=0,b=row.length;while(a<b){const m=(a+b)>>>1;if(frameStart(indexAt(row,m))<=value)a=m+1;else b=m;}return a;}
  function describe(index){const f=frame(index),path=[];for(let at=index;at!==null;at=frame(at)[4])path.push(names[frame(at)[0]]);return names[f[0]]+'\n'+(timeline?number(f[2])+' ～ '+number(f[3]-1):unit+' '+number(f[3]-f[2]))+' · 第 '+(f[1]+1)+' 层\n'+path.reverse().join(' → ');}
  function schedule(){if(!pending){pending=true;requestAnimationFrame(draw);}}
  function draw(){pending=false;if(!data||empty)return;ctx.clearRect(0,0,width,height);const scale=(width-2*PAD)/(hi-lo),top=viewport.scrollTop;
    const first=Math.max(0,Math.floor(top/ROW)),last=Math.min(data.depth,Math.ceil((top+height)/ROW));
    for(let depth=first;depth<last;depth++){
      const row=rows[depth],begin=Math.max(0,firstAfter(row,lo)-1),y=depth*ROW-top+2;
      for(let at=begin;at<row.length;){
        const index=indexAt(row,at++),f=frame(index);if(f[2]>=hi)break;if(f[3]<=lo)continue;
        const x=PAD+(f[2]-lo)*scale,right=PAD+(f[3]-lo)*scale,left=Math.max(PAD,x),edge=Math.min(width-PAD,right),w=edge-left;
        if(w<=0)continue;
        ctx.fillStyle=colors[f[0]][depth%3];
        ctx.fillRect(left,y,packed?Math.max(.6,w-.5):Math.max(0,w-.5),ROW-3);
        // At overview scale a single pixel can cover thousands of frames.
        // Skip only within that pixel; hit-testing still searches the original frames.
        if(packed&&w<1){
          const edgeSeq=lo+(Math.floor(edge)+1-PAD)/scale;
          at=Math.max(at,firstAfter(row,edgeSeq)-1);
        }
        if(query&&names[f[0]].toLocaleLowerCase().includes(query)){ctx.strokeStyle='#67c9ff';ctx.lineWidth=1.5;ctx.strokeRect(left+.75,y+.75,Math.max(0,w-2),ROW-4.5);}
        if(index===selected){ctx.strokeStyle='#f5fbff';ctx.lineWidth=2;ctx.strokeRect(left+1,y+1,Math.max(0,w-2.5),ROW-5);}
        if(w>16){ctx.save();ctx.beginPath();ctx.rect(left+3,y,w-6,ROW-3);ctx.clip();ctx.fillStyle='#392918';ctx.font='12px Consolas,"Microsoft YaHei",monospace';ctx.fillText(names[f[0]],left+4,y+17);ctx.restore();}
      }
    }
    if(events.length){const y=data.depth*ROW-top+2;if(y<height&&y+ROW>0){ctx.fillStyle='#f2b85e';for(const e of events){if(e[0]<lo)continue;if(e[0]>=hi)break;ctx.fillRect(PAD+(e[0]-lo)*scale,y,1,ROW-4);}}}
    if(drag&&drag.moved&&!drag.pan){const left=Math.min(drag.x,drag.current),right=Math.max(drag.x,drag.current);ctx.fillStyle='#61baff33';ctx.fillRect(left,0,right-left,height);ctx.strokeStyle='#8accff';ctx.lineWidth=1;ctx.strokeRect(left+.5,.5,right-left,Math.max(0,height-1));}
    if(traceCursor&&lo<=traceCursor.seq&&traceCursor.seq<=hi){
      drawTraceCursor(ctx,PAD+(traceCursor.seq-lo)*scale,0,height,traceCursor.recorded);
    }
    $('range-label').textContent=number(lo)+' → '+number(timeline?hi-1:hi)+' · '+unit;
    $('axis').replaceChildren();for(let i=0;i<=4;i++){const span=document.createElement('span');span.textContent=number(i===4&&timeline?hi-1:lo+(hi-lo)*i/4);span.style.left=(i*25)+'%';span.style.transform=i===4?'translateX(-100%)':i?'translateX(-50%)':'';$('axis').append(span);}
    $('back').disabled=link?!linkedBack:!history.length;$('zoom-out').disabled=link?!link.canZoomOut():hi-lo>=full[1]-full[0];$('zoom-in').disabled=link?!link.canZoomIn():hi-lo<=(timeline?1:(full[1]-full[0])*1e-9);$('focus').disabled=selected===null;
  }
  function bounds(a,b,remember=true){
    const total=full[1]-full[0],minimum=timeline?1:Math.max(total*1e-9,Number.EPSILON);
    const span=Math.min(total,Math.max(minimum,b-a));
    a=Math.max(full[0],Math.min(a,full[1]-span));
    if(link){link.range(a,a+span,remember);return;}
    if(remember&&history.length<500&&(a!==lo||a+span!==hi))history.push([lo,hi]);
    lo=a;hi=a+span;schedule();
  }
  function zoom(factor,ratio=.5){
    cancelDrag();
    const at=lo+ratio*(hi-lo);
    if(link){link.zoom(factor,at);return;}
    const span=(hi-lo)*factor;
    bounds(at-span*ratio,at+span*(1-ratio));
  }
  function reset(){
    cancelDrag();
    if(link)link.reset();
    else bounds(...resetDomain);
    viewport.scrollTop=0;
  }

  function showLinkedRange(start,end,label,canGoBack,clearSelection){
    const wasEmpty=empty;
    empty=start===end;
    linkedBack=canGoBack;
    $('chart-content').hidden=empty;
    $('unavailable').hidden=!empty;
    $('tooltip').hidden=true;
    if(clearSelection){
      selected=null;
      viewport.scrollTop=0;
    }
    if(empty){
      $('unavailable').textContent='所选 trace 区间无本核指令记录';
      return;
    }
    lo=start;hi=end;
    if(clearSelection||selected===null)$('detail').textContent=label+' · '+number(start)+' ～ '+number(end-1);
    if(wasEmpty)layout();
    schedule();
  }
  function setTraceCursor(cursor){
    traceCursor=cursor;
    if(cursorLabel){
      cursorLabel.hidden=cursor===null;
      if(cursor){
        cursorLabel.classList.toggle('no-record',!cursor.recorded);
        const offset=cursor.offset.toLocaleString('zh-CN');
        cursorLabel.textContent='光标 · trace 字节 '+offset+' · '+
          (cursor.recorded?number(cursor.seq):empty?'本核在此位置无指令记录':
            '本核在此位置无指令记录 · 边界 '+number(cursor.seq));
        cursorLabel.title=cursorLabel.textContent;
      }
    }
    schedule();
  }
  function jumpTo(start,end,label){
    cancelDrag();
    resetDomain=[start,end];
    history=[];
    selected=null;
    $('tooltip').hidden=true;
    bounds(start,end,false);
    viewport.scrollTop=0;
    $('detail').textContent=label+' · '+number(start)+' ～ '+number(end-1);
  }
  function focus(index){
    cancelDrag();selected=index;
    const f=frame(index);
    bounds(f[2],f[3]);
    if(!panel)viewport.scrollTop=Math.max(0,(f[1]-2)*ROW);
    $('detail').textContent=describeSelection(index,f[2]);
    link?.inspect?.(f[2]);
  }
  function sequenceAt(event){
    const x=event.clientX-canvas.getBoundingClientRect().left;
    return lo+(x-PAD)/(width-2*PAD)*(hi-lo);
  }
  function frameAt(depth,sequence){
    const row=rows[depth];
    if(!row)return null;
    const at=firstAfter(row,sequence)-1;
    if(at<0)return null;
    const index=indexAt(row,at);
    return sequence<frame(index)[3]?index:null;
  }
  function hit(event){
    const y=event.clientY-canvas.getBoundingClientRect().top;
    return frameAt(Math.floor((y+viewport.scrollTop)/ROW),sequenceAt(event));
  }
  function describeSelection(index,sequence){
    const detail=describe(index);
    if(!link)return detail;
    const selectedDepth=frame(index)[1];
    for(let depth=rows.length-1;depth>selectedDepth;depth--){
      const leaf=frameAt(depth,sequence);
      if(leaf!==null)return detail+'\n光标处指令所在函数 · '+names[frame(leaf)[0]];
    }
    return detail;
  }
  function tooltip(event){const index=hit(event),tip=$('tooltip');if(index===null){tip.hidden=true;return;}tip.textContent=describe(index);tip.hidden=false;tip.style.left=Math.min(window.innerWidth-tip.offsetWidth-12,event.clientX+14)+'px';tip.style.top=Math.max(8,Math.min(window.innerHeight-tip.offsetHeight-12,event.clientY+16))+'px';}
  function layout(){
    if(empty)return;
    const contentHeight=(data.depth+(events.length?1:0))*ROW+8;
    const viewHeight=panel?contentHeight:Math.min(contentHeight,Math.max(240,window.innerHeight-300));
    viewport.style.height=viewHeight+'px';
    $('spacer').style.height=contentHeight+'px';
    height=viewport.clientHeight;
    width=viewport.clientWidth;
    const dpr=window.devicePixelRatio||1;
    canvas.width=Math.ceil(width*dpr);
    canvas.height=Math.ceil(height*dpr);
    canvas.style.width=width+'px';
    canvas.style.height=height+'px';
    canvas.style.top=viewport.scrollTop+'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    schedule();
  }
  $('zoom-in').onclick=()=>zoom(.5);$('zoom-out').onclick=()=>zoom(2);$('reset').onclick=reset;$('back').onclick=()=>{
    if(link)link.back();
    else{const previous=history.pop();if(previous)bounds(...previous,false);}
  };$('focus').onclick=()=>{if(selected!==null)focus(selected);};
  canvas.addEventListener('wheel',event=>{event.preventDefault();const x=event.clientX-canvas.getBoundingClientRect().left;zoom(Math.exp(Math.max(-1,Math.min(1,event.deltaY*.002))),Math.max(0,Math.min(1,(x-PAD)/(width-2*PAD))));},{passive:false});
  const localX=event=>Math.max(PAD,Math.min(width-PAD,event.clientX-canvas.getBoundingClientRect().left));
  function cancelDrag(){
    if(!drag)return;
    const previous=drag;drag=null;canvas.classList.remove('panning');
    if(previous.pan){
      if(link&&previous.moved)link.finishPan(false);
      else if(!link)bounds(previous.lo,previous.hi,false);
    }
    if(canvas.hasPointerCapture(previous.pointerId))canvas.releasePointerCapture(previous.pointerId);
    schedule();
  }
  function moveDrag(event){
    drag.current=localX(event);
    const dx=drag.current-drag.x;
    if(!drag.moved&&Math.abs(dx)>4){
      drag.moved=true;
      if(link&&drag.pan)link.beginPan();
    }
    if(drag.moved&&drag.pan){
      const fraction=dx/(width-2*PAD);
      if(link)link.pan(fraction);
      else{
        const shift=fraction*(drag.hi-drag.lo);
        bounds(drag.lo-shift,drag.hi-shift,false);
      }
    }else schedule();
  }
  canvas.addEventListener('contextmenu',event=>event.preventDefault());
  canvas.addEventListener('pointerdown',event=>{
    if(drag||(event.button!==0&&event.button!==2))return;
    event.preventDefault();
    canvas.focus();
    const x=localX(event);
    const pan=event.button===0&&(link?!event.shiftKey:event.shiftKey);
    drag={x,current:x,lo,hi,pan,moved:false,button:event.button,pointerId:event.pointerId};
    canvas.setPointerCapture(event.pointerId);
    $('tooltip').hidden=true;
    canvas.classList.toggle('panning',pan);
  });
  canvas.addEventListener('pointermove',event=>{if(!drag){tooltip(event);return;}if(event.pointerId===drag.pointerId)moveDrag(event);});
  canvas.addEventListener('pointerup',event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    if(event.button!==drag.button){cancelDrag();return;}
    moveDrag(event);
    const finished=drag;
    drag=null;
    canvas.classList.remove('panning');
    if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);
    if(!finished.moved){
      if(finished.button===0){
        selected=hit(event);
        if(selected!==null){
          const sequence=Math.floor(sequenceAt(event));
          $('detail').textContent=describeSelection(selected,sequence);
          link?.inspect?.(sequence);
        }
      }
      schedule();
    }
    else if(finished.pan){
      if(link)link.finishPan(true);
      else if(history.length<500&&(lo!==finished.lo||hi!==finished.hi))history.push([finished.lo,finished.hi]);
      schedule();
    }
    else{const toValue=x=>finished.lo+(x-PAD)/(width-2*PAD)*(finished.hi-finished.lo);let a=toValue(Math.min(finished.x,finished.current)),b=toValue(Math.max(finished.x,finished.current));if(timeline){a=Math.floor(a);b=Math.ceil(b);}bounds(a,b);}
  });
  canvas.addEventListener('pointercancel',cancelDrag);canvas.addEventListener('lostpointercapture',cancelDrag);canvas.addEventListener('pointerleave',()=>{$('tooltip').hidden=true;});
  canvas.addEventListener('dblclick',event=>{const index=hit(event);if(index===null)reset();else focus(index);});
  canvas.addEventListener('keydown',event=>{let handled=true;if(['+','='].includes(event.key))zoom(.5);else if(['-','_'].includes(event.key))zoom(2);else if(event.key==='Home')reset();else if(event.key==='ArrowLeft'||event.key==='ArrowRight'){
    const fraction=event.key==='ArrowLeft'?-.2:.2;
    if(link)link.shift(fraction);
    else bounds(lo+(hi-lo)*fraction,hi+(hi-lo)*fraction);
  }else if(event.key==='Escape'){cancelDrag();selected=null;$('tooltip').hidden=true;schedule();}else handled=false;if(handled)event.preventDefault();});
  $('search').addEventListener('input',()=>{query=$('search').value.toLocaleLowerCase().trim();matches=[];if(query){
    const matchesName=names.map(name=>name.toLocaleLowerCase().includes(query));
    if(packed){
      for(let i=0;i<packed.length;i+=5)if(matchesName[packed[i]])matches.push(i/5);
    }else frames.forEach((f,i)=>{if(matchesName[f[0]])matches.push(i);});
  }matchPosition=-1;$('match-count').textContent=query?matches.length+' 处':'';schedule();});
  function match(direction){if(!matches.length)return;matchPosition=matchPosition<0?(direction>0?0:matches.length-1):(matchPosition+direction+matches.length)%matches.length;focus(matches[matchPosition]);$('match-count').textContent=(matchPosition+1)+' / '+matches.length;}
  $('next-match').onclick=()=>match(1);$('previous-match').onclick=()=>match(-1);$('search').addEventListener('keydown',e=>{if(e.key==='Enter')match(e.shiftKey?-1:1);});
  viewport.addEventListener('scroll',()=>{canvas.style.top=viewport.scrollTop+'px';$('tooltip').hidden=true;schedule();});window.addEventListener('resize',()=>{cancelDrag();if(data)layout();});
  for(const key of ['timeline','cycles']){const tab=$('tab-'+key);tab.onclick=()=>{if(active!==key)activate(key);};tab.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();const next=event.key==='Home'?'timeline':event.key==='End'?'cycles':active==='timeline'?'cycles':'timeline';activate(next);$('tab-'+next).focus();});}
  if(link?.openSource){
    const button=document.createElement('button');
    button.type='button';
    button.className='source-jump';
    button.textContent='查看本核源码';
    button.onclick=link.openSource;
    root.querySelector('header').append(button);
  }
  activate('timeline');
  return {jumpTo,showLinkedRange,setTraceCursor};
}

const standaloneData=document.getElementById('flame-data');
if(standaloneData){
  mountFlameViewer(document,JSON.parse(standaloneData.textContent))
    .then(()=>{document.documentElement.dataset.flameReady='true';})
    .catch(()=>{document.documentElement.dataset.flameError='true';});
}
