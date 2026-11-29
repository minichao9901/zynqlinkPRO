/* Offset and sequence boundaries interleaved as little-endian uint32 deltas. */
async function loadTraceRangeIndex(encoded) {
  const points=new Uint32Array(await inflateFlameData(encoded));
  const length=points.length/2;
  for(let i=2;i<points.length;i++)points[i]+=points[i-2];

  function bound(value,column,strict=false){
    let lo=0,hi=length;
    while(lo<hi){
      const mid=(lo+hi)>>>1,point=points[mid*2+column];
      if(point<value||(strict&&point===value))lo=mid+1;
      else hi=mid;
    }
    return lo;
  }

  function offsetAt(seq){
    return points[Math.max(0,bound(Math.floor(seq),1,true)-1)*2];
  }

  return {
    offsetAt,
    sequenceAtOffset(offset){
      const index=bound(offset,0);
      return index<length-1&&points[index*2]===offset?points[index*2+1]:null;
    },
    sequences([start,end]){
      return [points[bound(start,0)*2+1],points[bound(end,0)*2+1]];
    },
    bytes(start,end){
      const last=bound(Math.ceil(end),1);
      return [offsetAt(start),points[last*2]];
    },
  };
}
