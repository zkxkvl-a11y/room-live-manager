export type WriteMetric = {id:string;queuedAt:number;queueMs?:number;serverMs?:number;updaterCalls:number;outcome?:'returned'|'rejected';observedMs?:number}
const metrics:WriteMetric[]=[]
export function performanceSnapshot(){return metrics.map(x=>({...x}))}
export function recordAttempt(id:string){const item=metrics.find(x=>x.id===id);if(item)item.updaterCalls++}
export function recordObservation(id:string){const item=metrics.find(x=>x.id===id);if(item)item.observedMs=performance.now()-item.queuedAt}
export function createWriteQueue(onPending:(count:number)=>void){
  let tail:Promise<unknown>=Promise.resolve(),pending=0
  let active:WriteMetric|null=null
  return {
    get active(){return active},
    enqueue<T>(operation:()=>Promise<T>):Promise<T>{
      const metric:WriteMetric={id:crypto.randomUUID(),queuedAt:performance.now(),updaterCalls:0}
      metrics.push(metric);if(metrics.length>200)metrics.shift()
      onPending(++pending)
      const run=async()=>{active=metric;const started=performance.now();metric.queueMs=started-metric.queuedAt
        try{const result=await operation();metric.outcome='returned';return result}
        catch(error){metric.outcome='rejected';throw error}
        finally{metric.serverMs=performance.now()-started;active=null;onPending(--pending)}
      }
      const result=tail.then(run,run)
      tail=result.catch(()=>undefined)
      return result
    }
  }
}
// Only confirmed snapshots enter the cache. No synchronous serialization on every event.
export function createSnapshotCache(write:(state:unknown)=>void,delay=1500){
  let timer:ReturnType<typeof setTimeout>|undefined,latest:unknown
  const flush=()=>{if(timer)clearTimeout(timer);timer=undefined;if(latest!==undefined){const value=latest;latest=undefined;write(value)}}
  return {schedule(value:unknown){latest=value;if(!timer)timer=setTimeout(flush,delay)},flush,cancel(){if(timer)clearTimeout(timer);timer=undefined;latest=undefined}}
}
