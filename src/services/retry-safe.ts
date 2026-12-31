export type RetryContext={at:number;uuid:()=>string}
/** Allocate identities once per user command, replay the same sequence on retries. */
export function retrySafe<T,R>(updater:(value:T,context:RetryContext)=>R):(value:T)=>R{
  const at=Date.now(),ids:string[]=[]
  return value=>{let index=0;return updater(value,{at,uuid:()=>{const i=index++;return ids[i]??(ids[i]=crypto.randomUUID())}})}
}
