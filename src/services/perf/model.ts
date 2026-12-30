import {normalizeRemote,sanitizeWings,operatingDay,kstDate} from '../../store-model.ts'
import type {Store,ObserverSnapshot} from '../../store-model.ts'

export const PERF_ROOT='roomLivePerf'
export const archiveKinds=['logs','visits','sessions','attendanceShifts','roomHistory'] as const
export type ArchiveKind=typeof archiveKinds[number]|'receipts'
export type ArchivedRecord={id:string;kind:ArchiveKind;day:string;at:number;payload:string;operationId:string;source:string;subject:string}
export type PerfCore={schema:1;epoch:number;revision:number;state:Store;observer:ObserverSnapshot;assignments:Record<string,{room:number;slot:number}>;outbox:Record<string,ArchivedRecord>;last:{id:string;uid:string;kind:'write'|'checkout';at:number;added:number;acks:Record<string,boolean>}}
export type Command={id:string;uid:string;at:number;epoch:number}
export function safe<T>(value:T):T{return JSON.parse(JSON.stringify(value)) as T}
export function observerOf(s:Store,at:number):ObserverSnapshot{
  const names=new Map((s.attendance??[]).map(a=>[a.id,a.name]))
  const assigned=new Set(s.rooms.flatMap(r=>r.tags))
  return safe({rooms:s.rooms.map(r=>{
    const group=s.groups?.find(g=>g.id===r.groupId)
    return {uid:r.uid??r.id,name:r.id,shop:s.shops?.find(x=>x.id===group?.shopId)?.name??'',group:group?.name??'',started:r.started??null,ends:r.ends??null,headcount:r.headcount??r.tags.length,staffNames:r.tags.map(id=>names.get(id)??id),memo:r.memo??'',cleaning:!!r.cleaning}
  }),waitingNames:(s.attendance??[]).filter(a=>a.working&&!a.archivedAt&&!assigned.has(a.id)).map(a=>a.name),updatedAt:at})
}
export function recordDay(at:number){return operatingDay(at)??kstDate(at-86400000)}
export function validateAssignments(s:Store){
  const seen=new Set<string>()
  for(const room of s.rooms)for(const tag of room.tags){
    if(seen.has(tag))throw Error('같은 직원이 여러 방에 배치되어 있습니다. 관리자 확인이 필요합니다.')
    seen.add(tag)
  }
}
/** Keep active runs intact; only finished data leaves the transaction domain. */
export function partitionStore(input:Store,command:Command){
  const s=normalizeRemote(input)
  const roomByKey=new Map(s.rooms.map(r=>[r.uid??r.id,r]))
  const activeStart=new Map<string,number>()
  for(const room of s.rooms){
    const key=room.uid??room.id
    const open=s.sessions.filter(x=>(x.roomUid?x.roomUid===key:x.room===room.id)&&x.ended===null)
    if(room.started!==null||room.runStartedAt!==undefined||room.tags.length||(room.headcount??0)>0||open.length){
      const starts=[room.runStartedAt,room.started,...open.map(x=>x.started)].filter((x):x is number=>typeof x==='number')
      activeStart.set(key,starts.length?Math.min(...starts):0)
    }
  }
  const keyFor=(x:{room:string;roomUid?:string})=>x.roomUid??s.rooms.find(r=>r.id===x.room)?.uid??x.room
  const inActiveRun=(x:{room:string;roomUid?:string},at:number)=>{const key=keyFor(x);return roomByKey.has(key)&&activeStart.has(key)&&at>=activeStart.get(key)!}
  const keep:Record<typeof archiveKinds[number],(x:any)=>boolean>={
    sessions:x=>x.ended===null,
    visits:x=>x.exited===null||inActiveRun(x,x.entered),
    logs:x=>inActiveRun(x,x.at),
    attendanceShifts:x=>x.clockOut===null,
    roomHistory:()=>false
  }
  const outbox:Record<string,ArchivedRecord>={}
  const state={...s,payments:[]} as Store
  let index=0
  for(const kind of archiveKinds){
    const retained:any[]=[]
    for(const row of (s[kind]??[]) as any[]){
      if(keep[kind](row)){retained.push(row);continue}
      if(!row.id||typeof row.id!=='string'||/[.#$[\]/]/.test(row.id))throw Error('기록 ID 형식을 확인해야 합니다.')
      const at=kind==='roomHistory'?(row.started??row.ended):kind==='visits'?row.entered:kind==='sessions'?row.started:kind==='attendanceShifts'?row.clockIn:row.at
      const key=command.id+'_'+index++
      outbox[key]={id:row.id,kind,day:recordDay(at),at,payload:JSON.stringify(safe(row)),operationId:command.id,source:key,subject:typeof row.tag==='string'?row.tag:''}
    }
    ;(state[kind] as any[])=retained
  }
  return {state:safe(sanitizeWings(state)),outbox}
}
export function makeCore(input:Store,epoch:number):PerfCore{
  const command={id:'migration',uid:'migration',at:Date.now(),epoch}
  const {state}=partitionStore(input,command)
  validateAssignments(state)
  return {schema:1,epoch,revision:0,state,observer:observerOf(state,command.at),assignments:assignmentsOf(state),outbox:{},last:{id:'migration',uid:'migration',kind:'write',at:command.at,added:0,acks:{}}}
}
export function applyMutation(current:PerfCore,command:Command,updater:(previous:Store)=>Store|undefined):PerfCore|undefined{
  if(current.schema!==1||current.epoch!==command.epoch)throw Error('앱 데이터 버전이 변경되었습니다. 최신 상태를 확인해 주세요.')
  if(current.last.id===command.id||Object.values(current.outbox??{}).some(x=>x.operationId===command.id))return current
  const previous=normalizeRemote(current.state)
  const next=updater(previous)
  if(!next)return
  if(next.payments.length)throw Error('결제 작업은 장부와 함께 원자적으로 저장해야 합니다.')
  validateAssignments(next)
  const {state,outbox}=partitionStore(next,command)
  const receiptKey=command.id+'_receipt'
  outbox[receiptKey]={id:command.id,kind:'receipts',day:recordDay(command.at),at:command.at,payload:JSON.stringify({id:command.id,uid:command.uid,at:command.at}),operationId:command.id,source:receiptKey,subject:command.uid}
  if(Object.keys(current.outbox??{}).length+Object.keys(outbox).length>2000)throw Error('기록 동기화가 지연되고 있습니다. 연결 상태를 확인해 주세요.')
  return safe({...current,revision:current.revision+1,state,observer:observerOf(state,command.at),assignments:assignmentsOf(state),outbox:{...current.outbox,...outbox},last:{id:command.id,uid:command.uid,kind:'write',at:command.at,added:Object.keys(outbox).length,acks:{}}})
}
export function mergeArchived(state:Store,records:ArchivedRecord[]):Store{
  const next={...state}
  for(const kind of archiveKinds){
    const rows=new Map(records.filter(x=>x.kind===kind).map(x=>[x.id,JSON.parse(x.payload)]))
    for(const row of state[kind]??[])rows.set(row.id,row)
    ;(next[kind] as any[])=Array.from(rows.values())
  }
  return normalizeRemote(next)
}

export function assignmentsOf(state:Store){const result:Record<string,{room:number;slot:number}>={};state.rooms.forEach((room,i)=>room.tags.forEach((id,j)=>{result[id]={room:i,slot:j}}));return result}
