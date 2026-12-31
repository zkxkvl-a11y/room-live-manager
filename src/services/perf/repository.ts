import {ref,get,onValue,query,orderByChild,equalTo} from 'firebase/database'
import {recordObservation,recordAttempt} from '../performance.ts'
import type {Database} from 'firebase/database'
import type {Store} from '../../store-model.ts'
import {normalizeRemote} from '../../store-model.ts'
import {PERF_ROOT,applyMutation,mergeArchived,safe,archiveKinds,recordDay} from './model.ts'
import type {PerfCore,Command,ArchivedRecord} from './model.ts'

export type PerfControl={mode:'legacy'|'perf';status:'ready'|'frozen'|'staging';epoch:number}
export function createPerfRepository(database:Database,uid:string,epoch:number,onError:(error:unknown)=>void,writeRemote:(patch:Record<string,unknown>)=>Promise<void>,isAdmin=false){
  const coreRef=ref(database,PERF_ROOT+'/core')
  let closed=false,flushing=false,latest:PerfCore|null=null,connected=false
  let pending:Record<string,ArchivedRecord>={}
  let flushTimer:ReturnType<typeof setTimeout>|undefined
  const scheduleFlush=()=>{if(flushTimer||closed)return;const own=Object.values(pending).some(x=>x.kind==='receipts'&&x.subject===uid);flushTimer=setTimeout(()=>{flushTimer=undefined;void flush()},own?250:1000+Math.random()*1000)}
  const command=(id:string=crypto.randomUUID()):Command=>({id,uid,epoch,at:Date.now()})
  async function flush(){
    if(flushing||closed||!latest)return
    flushing=true
    try{
      const entries=Object.fromEntries(Object.entries(pending).slice(0,64))
      if(!Object.keys(entries).length)return
      const archivePatch:Record<string,unknown>={}
      for(const item of Object.values(entries))archivePatch[`${PERF_ROOT}/archive/${item.kind}/${item.id}`]=item
      await writeRemote(archivePatch)
      // An ACK cannot erase a pending record until the exact archive copy exists.
      await writeRemote(Object.fromEntries(Object.keys(entries).map(key=>[`${PERF_ROOT}/outbox/${key}`,null])))
    }catch(error){onError(error)}finally{flushing=false}
  }
  const timer=setInterval(()=>void flush(),2000)
  return {
    subscribe(receive:(state:Store,core:PerfCore)=>void){
      const publish=()=>{if(latest)receive(normalizeRemote(latest.state),latest)}
      const unsubConnection=onValue(ref(database,'.info/connected'),snapshot=>{connected=snapshot.val()===true})
      const unsubCore=onValue(coreRef,snapshot=>{
        const core=snapshot.val() as PerfCore|null
        if(!core||core.schema!==1||core.epoch!==epoch){onError(Error('운영 데이터 버전이 일치하지 않습니다.'));return}
        latest=core;recordObservation(core.last.id);publish();scheduleFlush()
      },onError)
      const unsubPending=onValue(ref(database,PERF_ROOT+'/outbox'),snapshot=>{
        pending=snapshot.val()??{};publish();scheduleFlush()
      },onError)
      return()=>{unsubCore();unsubPending();unsubConnection()}
    },
    async mutate(updater:(previous:Store)=>Store|undefined,id:string=crypto.randomUUID()){
      if(closed)throw Error('데이터 연결이 변경되었습니다.')
      if(!connected)throw Error('서버 연결이 끊겼습니다. 연결 복구 후 다시 시도해 주세요.')
      const cmd=command(id)
      for(let attempt=0;attempt<25;attempt++){
        if(closed||!connected)throw Error('데이터 연결이 변경되었습니다.')
        const current=attempt===0&&latest?latest:(await get(coreRef)).val() as PerfCore
        if(!current)throw Error('운영 데이터를 확인할 수 없습니다.')
        if(current.last.id===id||Object.values(pending).some(x=>x.operationId===id))return {committed:true,snapshot:{val:()=>normalizeRemote(current.state)}}
        if(Object.keys(pending).length>=2000)throw Error('기록 동기화가 지연되고 있습니다. 연결 상태를 확인해 주세요.')
        recordAttempt(id)
        const result=applyMutation({...current,outbox:{}},cmd,updater)
        if(!result)throw Error('상태가 변경되어 저장하지 못했습니다. 최신 상태를 확인해 주세요.')
        const {outbox,...wireCore}=result
        const patch:Record<string,unknown>={[PERF_ROOT+'/core']:wireCore}
        for(const [key,item]of Object.entries(outbox))patch[PERF_ROOT+'/outbox/'+key]=item
        try{await writeRemote(safe(patch));latest=wireCore as PerfCore;return {committed:true,snapshot:{val:()=>normalizeRemote(wireCore.state)}}}
        catch(error){
          const receipt=await get(ref(database,`${PERF_ROOT}/archive/receipts/${id}`))
          const pendingReceipt=await get(ref(database,`${PERF_ROOT}/outbox/${id}_receipt`))
          const refreshed=(await get(coreRef)).val() as PerfCore
          if(receipt.exists()||pendingReceipt.exists()||refreshed?.last.id===id)return {committed:true,snapshot:{val:()=>normalizeRemote(refreshed.state)}}
          if(attempt===24||refreshed.revision===current.revision||refreshed.epoch!==epoch)throw error
          latest=refreshed
        }
      }
      throw Error('동시 저장이 계속되고 있습니다. 최신 상태를 확인해 주세요.')
    },
    watchArchive(day:string,receive:(records:ArchivedRecord[])=>void,kinds:readonly (typeof archiveKinds[number])[]=archiveKinds,subject?:string){
      const data=new Map<string,ArchivedRecord[]>()
      const unsubscribes=kinds.map(kind=>onValue(query(ref(database,`${PERF_ROOT}/archive/${kind}`),orderByChild(subject?'subject':'day'),equalTo(subject??day)),snapshot=>{
        data.set(kind,Object.values(snapshot.val()??{}));receive([...data.values()].flat())
      },onError))
      return()=>unsubscribes.forEach(fn=>fn())
    },
    async readAllRecords(){
      const records=await Promise.all(archiveKinds.map(async kind=>Object.values((await get(ref(database,`${PERF_ROOT}/archive/${kind}`))).val()??{}) as ArchivedRecord[]))
      return records.flat()
    },
    pending(){return Object.values(pending)},
    merge(state:Store,records:ArchivedRecord[]){return mergeArchived(state,[...records,...Object.values(pending)])},
    async finance(updater:(previous:Store)=>Store|undefined,id:string=crypto.randomUUID()){
      if(closed)throw Error('데이터 연결이 변경되었습니다.')
      if(!connected)throw Error('서버 연결이 끊겼습니다. 연결 복구 후 다시 시도해 주세요.')
      // Rare financial operations use a version-checked, atomic root update. No partial closure.
      const cmd=command(id)
      for(let attempt=0;attempt<4;attempt++){
        const core=(await get(coreRef)).val() as PerfCore
        if(core.last.id===id||(await get(ref(database,`${PERF_ROOT}/outbox/${id}_receipt`))).exists()||(await get(ref(database,`${PERF_ROOT}/archive/receipts/${id}`))).exists())return {committed:true,snapshot:{val:()=>normalizeRemote(core.state)}}
        const meta=(await get(ref(database,PERF_ROOT+'/finance/meta'))).val()??{}
        const payments=isAdmin?((await get(ref(database,PERF_ROOT+'/finance/payments'))).val()??{}):{}
        const finance={meta,payments}
        const previous=normalizeRemote({...core.state,payments:Object.values(finance.payments??{})})
        const next=updater(previous)
        if(!next)throw Error('이미 마감되었거나 장부 상태가 변경되었습니다.')
        const changed=next.payments.filter(p=>JSON.stringify(p)!==JSON.stringify(previous.payments.find(x=>x.id===p.id)))
        if(changed.length>1)throw Error('결제는 한 건씩 확정해야 합니다.')
        if(!changed.length)return {committed:true,snapshot:{val:()=>previous}}
        const financialLogs=next.logs.filter(x=>!previous.logs.some(old=>old.id===x.id)&&(changed.some(p=>x.id.startsWith(p.id+'-checkout'))||/장부 정정|미수 전액 회수/.test(x.action)))
        const operations={...next,payments:[],logs:next.logs.filter(x=>!changed.some(p=>x.id.startsWith(p.id+'-checkout'))&&!/장부 정정|미수 전액 회수/.test(x.action))}
        recordAttempt(id)
        const updated=applyMutation({...core,outbox:{}},cmd,()=>operations)
        if(!updated)throw Error('저장할 변경이 없습니다.')
        updated.last.kind='checkout'
        const {outbox,...wireCore}=updated
        const patch:Record<string,unknown>={[PERF_ROOT+'/core']:wireCore}
        for(const [key,item]of Object.entries(outbox))patch[PERF_ROOT+'/outbox/'+key]=item
        for(const log of financialLogs)patch[PERF_ROOT+'/finance/logs/'+log.id]=log
        for(const payment of changed)patch[PERF_ROOT+'/finance/payments/'+payment.id]=payment
        const payment=changed[0],roomIndex=core.state.rooms.findIndex(r=>(r.uid??r.id)===payment.roomUid)
        patch[PERF_ROOT+'/finance/meta']={revision:(meta.revision??0)+1,lastOperation:id,paymentId:payment.id,roomIndex,kind:previous.payments.some(p=>p.id===payment.id)?'correction':'checkout'}
        try{await writeRemote(safe(patch));return {committed:true,snapshot:{val:()=>next}}}
        catch(error){
          const receipt=await get(ref(database,`${PERF_ROOT}/archive/receipts/${id}`))
          const pendingReceipt=await get(ref(database,`${PERF_ROOT}/outbox/${id}_receipt`))
          const current=(await get(coreRef)).val() as PerfCore
          if(receipt.exists()||pendingReceipt.exists()||current?.last.id===id)return {committed:true,snapshot:{val:()=>normalizeRemote(current.state)}}
          if(attempt===3||current.revision===core.revision)throw error
        }
      }
      throw Error('다른 사용자의 저장이 계속되고 있습니다. 최신 상태를 확인해 주세요.')
    },
    close(){closed=true;clearInterval(timer);if(flushTimer)clearTimeout(flushTimer)},
    day:recordDay
  }
}
