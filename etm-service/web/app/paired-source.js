/* Resolve per-core instruction sequence to the embedded ELF/source snapshot. */
function mountPairedSources(source){
  if(!source)return null;
  const hasExecutionFlags=source.schema==='etm-paired-source/2';
  const section=document.getElementById('embedded-source');
  section.hidden=false;
  const panes=['code-host','code-device'].map((id,i)=>{
    const root=document.getElementById(id);
    return {root,listing:root.querySelector('.source-code'),position:root.querySelector('.source-position'),
            core:source.cores[i],archive:null,cache:new Map(),revision:0,timer:0,key:null,active:null};
  });

  function upperBound(length,value,read){
    let lo=0,hi=length;
    while(lo<hi){
      const mid=(lo+hi)>>>1;
      if(read(mid)<=value)lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  function block(pane,index){
    if(pane.cache.has(index)){
      const pending=pane.cache.get(index);
      pane.cache.delete(index);
      pane.cache.set(index,pending);
      return pending;
    }
    const [begin,end,offset,bytes,count]=pane.core.chunks[index];
    pane.archive??=decodeFlameBase64(pane.core.archive);
    const pending=inflateFlameBytes(pane.archive.subarray(offset,offset+bytes)).then(buffer=>{
      if(buffer.byteLength!==count*12)throw new Error('源码索引块长度不符');
      const rows=new Uint32Array(buffer);
      const lastNotExecuted=hasExecutionFlags?new Uint8Array(count):null;
      let seq=begin;
      for(let i=0;i<rows.length;i+=3){
        const width=hasExecutionFlags?rows[i]&0x7fffffff:rows[i];
        if(lastNotExecuted)lastNotExecuted[i/3]=rows[i]>>>31;
        if(!width)throw new Error('源码索引含空执行区间');
        rows[i]=seq;
        seq+=width;
      }
      if(seq!==end)throw new Error('源码索引块未覆盖所声明区间');
      return {rows,lastNotExecuted};
    });
    pane.cache.set(index,pending);
    if(pane.cache.size>6)pane.cache.delete(pane.cache.keys().next().value);
    return pending;
  }

  async function locate(pane,seq){
    const {chunks,lines,assembly}=pane.core;
    const chunk=upperBound(chunks.length,seq,i=>chunks[i][0])-1;
    if(chunk<0||seq>=chunks[chunk][1])throw new Error('指令序号超出源码索引');
    const {rows,lastNotExecuted}=await block(pane,chunk);
    const range=(upperBound(rows.length/3,seq,i=>rows[i*3])-1)*3;
    const [begin,start,end]=rows.subarray(range,range+3);
    const count=(rows[range+3]??chunks[chunk][1])-begin;
    const executionNote=lastNotExecuted?.[range/3]&&seq===begin+count-1?' · 指令未执行':'';
    const first=upperBound(assembly.length,start-1,i=>assembly[i][0]);
    const advance=seq-begin;
    const maybe=assembly[first+advance]?.[0];
    const exact=end-start===4*count || (assembly[first]?.[0]===start && maybe!==undefined && maybe<end);
    const pc=end-start===4*count?start+4*advance:exact?maybe:start;
    const at=upperBound(lines.length,pc,i=>lines[i][0])-1;
    const location=lines[at];
    const caption='#'+seq.toLocaleString('en-US')+' · '+(exact?'PC ':'区间起点 PC ')+'0x'+pc.toString(16);
    if(location&&pc<location[1]){
      const file=source.files[location[2]],line=location[3];
      return {key:'source/'+location[2],line:line-1,caption:caption+' · '+file.path+':'+line+executionNote,
              render:()=>file.text.split(/\r?\n/).map((text,i)=>[i+1,text])};
    }
    const row=upperBound(assembly.length,pc,i=>assembly[i][0])-1;
    return {key:'assembly',line:assembly[row]?.[0]===pc?row:null,
            caption:caption+' · ELF 反汇编'+executionNote,
            render:()=>assembly.map(([address,text])=>['0x'+address.toString(16),text])};
  }

  function show(pane,result){
    const {listing,position}=pane;
    position.textContent=result.caption;
    if(pane.key!==result.key){
      const content=document.createDocumentFragment();
      for(const [label,text] of result.render()){
        const row=document.createElement('div'),number=document.createElement('span'),code=document.createElement('code');
        row.className='code-line';
        number.className='code-number';
        number.textContent=label;
        code.textContent=text;
        row.append(number,code);
        content.append(row);
      }
      listing.replaceChildren(content);
      pane.key=result.key;
      pane.active=null;
    }
    pane.active?.removeAttribute('aria-current');
    pane.active=result.line===null?null:listing.children[result.line];
    if(pane.active){
      pane.active.setAttribute('aria-current','true');
      listing.scrollTop=pane.active.offsetTop-(listing.clientHeight-pane.active.offsetHeight)/2;
    }
  }

  function inspect(core,seq,offset=null){
    const pane=panes[core],revision=++pane.revision;
    const prefix=offset===null?'':'trace 字节 '+offset.toLocaleString('zh-CN')+' · ';
    clearTimeout(pane.timer);
    if(offset!==null||seq===null){
      pane.active?.removeAttribute('aria-current');
      pane.active=null;
    }
    if(seq===null){
      pane.key=null;
      pane.position.textContent=prefix+(offset===null?'所选区间无本核指令记录':'本核在此位置无指令记录');
      pane.listing.replaceChildren();
      return;
    }
    if(offset!==null)pane.position.textContent=prefix+'正在定位…';
    pane.timer=setTimeout(async()=>{
      try{
        const result=await locate(pane,seq);
        if(pane.revision===revision)show(pane,{...result,caption:prefix+result.caption});
      }catch(error){
        if(pane.revision===revision){
          pane.position.textContent=prefix+'源码定位失败 · '+error.message;
          pane.active=pane.key=null;
          pane.listing.replaceChildren();
        }
      }
    },45);
  }
  return {inspect,open(core){panes[core].root.scrollIntoView({behavior:'smooth',block:'nearest'});}};
}
