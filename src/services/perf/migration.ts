import {normalizeRemote} from '../../store-model.ts'
import type {Store} from '../../store-model.ts'
import {makeCore,partitionStore,mergeArchived,archiveKinds,safe} from './model.ts'
import type {ArchivedRecord,PerfCore} from './model.ts'
export const financialLog=(action:string)=>/결제|장부|미수|원 →|원 ·/.test(action??'')
const keyed=<T extends {id:string}>(rows:T[])=>Object.fromEntries(rows.map(x=>[x.id,x]))
export function canonical(value:unknown):string{
  if(value===undefined)return 'null'
  if(value===null||typeof value!=='object')return JSON.stringify(value)
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+canonical((value as Record<string,unknown>)[k])).join(',')+'}'
}
export function migrationSummary(s:Store){return {rooms:s.rooms.length,attendance:s.attendance?.length??0,payments:s.payments.length,paymentTotal:s.payments.reduce((n,x)=>n+x.amount,0),records:Object.fromEntries(archiveKinds.map(k=>[k,s[k]?.length??0]))}}
export function stageMigration(raw:Store,epoch:number){
  if(!Number.isInteger(epoch)||epoch<1)throw Error('Invalid epoch')
  const source=normalizeRemote(raw)
  for(const kind of [...archiveKinds,'payments'] as const){
    const rows=source[kind]??[],ids=new Set<string>()
    for(const row of rows){if(!row.id||/[.#$[\]/]/.test(row.id)||ids.has(row.id))throw Error('Invalid or duplicate record ID in '+kind);ids.add(row.id)}
  }
  const financeLogs=source.logs.filter(x=>financialLog(x.action))
  const operations={...source,payments:[],logs:source.logs.filter(x=>!financialLog(x.action))}
  const {outbox:_unused,...core}=makeCore(operations,epoch)
  const archived=partitionStore(operations,{id:'migration-'+epoch,uid:'migration',epoch,at:Date.now()}).outbox
  const archive=Object.fromEntries(archiveKinds.map(kind=>[kind,keyed(Object.values(archived).filter(x=>x.kind===kind))]))
  const staged=safe({control:{mode:'legacy',status:'frozen',epoch},core,archive,finance:{meta:{revision:0},payments:keyed(source.payments),logs:keyed(financeLogs)}})
  assertEquivalent(source,restoreMigration(staged))
  return {staged,summary:migrationSummary(source)}
}
export function restoreMigration(perf:{core:Omit<PerfCore,'outbox'>;archive?:Record<string,Record<string,ArchivedRecord>>;outbox?:Record<string,ArchivedRecord>;finance?:{payments?:Record<string,Store['payments'][number]>;logs?:Record<string,Store['logs'][number]>}}):Store{
  const archive=Object.values(perf.archive??{}).flatMap(x=>Object.values(x))
  const recovered=mergeArchived(normalizeRemote(perf.core.state),[...archive,...Object.values(perf.outbox??{})])
  return {...recovered,payments:Object.values(perf.finance?.payments??{}),logs:[...recovered.logs,...Object.values(perf.finance?.logs??{})]}
}
export function assertEquivalent(a:Store,b:Store){
  const sorted=(s:Store)=>({...s,...Object.fromEntries([...archiveKinds,'payments'].map(k=>[k,[...(s[k as keyof Store] as {id:string}[]??[])].sort((a,b)=>a.id.localeCompare(b.id))]))})
  if(canonical(safe(sorted(normalizeRemote(a))))!==canonical(safe(sorted(normalizeRemote(b)))))throw Error('Migration round-trip verification failed; nothing may be activated')
}
