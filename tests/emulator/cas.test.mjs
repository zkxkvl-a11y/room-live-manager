import {test,before,after,beforeEach} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {initializeTestEnvironment,assertFails,assertSucceeds} from '@firebase/rules-unit-testing'
import {ref,set,get,update,onValue} from 'firebase/database'
import {makeCore,applyMutation,safe} from '../../src/services/perf/model.ts'
import {createMockUserToken} from '@firebase/util'
import {createPerfRepository} from '../../src/services/perf/repository.ts'
import {createRemoteWriter} from '../../src/services/perf/remote-write.ts'
import {applyCheckout} from '../../src/services/checkout.ts'
const admin='P4ksHlEQiqNhQRRHKdPRAaE8Srb2'
const fixture=()=>({rooms:[{id:'1T',uid:'r1',started:1000,ends:3601000,tags:['a']},{id:'2T',uid:'r2',started:null,ends:null,tags:[]}],attendance:[{id:'a',name:'테스트',working:true}],tags:[],logs:[],visits:[{id:'v1',tag:'a',room:'1T',roomUid:'r1',entered:1000,exited:null}],sessions:[{id:'s1',room:'1T',roomUid:'r1',started:1000,ended:null}],payments:[],shops:[],groups:[],roomHistory:[],attendanceShifts:[]})
let env,worker
before(async()=>{env=await initializeTestEnvironment({projectId:'demo-room-live-perf',database:{host:'127.0.0.1',port:9000,rules:readFileSync('database.rules.json','utf8')}});worker=env.authenticatedContext('worker').database()})
after(async()=>{await env?.cleanup()})
beforeEach(async()=>{await env.clearDatabase();const {outbox:_outbox,...core}=makeCore(fixture(),1);await env.withSecurityRulesDisabled(async context=>set(ref(context.database()),safe({roomLiveAccess:{worker:'worker',observer:'observer'},roomLivePerf:{control:{mode:'perf',status:'ready',epoch:1},core,finance:{meta:{revision:0}}}})))})
const cmd=id=>({id,uid:'worker',epoch:1,at:Date.now()})
const close=s=>({...s,rooms:s.rooms.map(r=>({...r,started:null,ends:null,tags:[]})),sessions:s.sessions.map(x=>({...x,ended:2000})),visits:s.visits.map(x=>({...x,exited:2000}))})
function patchFor(core,id,change=s=>s){const next=applyMutation({...core,outbox:{}},cmd(id),change);const {outbox,...wire}=next;return {patch:safe({'roomLivePerf/core':wire,...Object.fromEntries(Object.entries(outbox).map(([k,v])=>['roomLivePerf/outbox/'+k,v]))}),outbox,wire}}
async function write(id='op1',change=close){const current=(await get(ref(worker,'roomLivePerf/core'))).val();const result=patchFor(current,id,change);await update(ref(worker),result.patch);return result}
async function archive(entries){await update(ref(worker),Object.fromEntries(Object.values(entries).map(x=>['roomLivePerf/archive/'+x.kind+'/'+x.id,x])))}
test('atomic core and pending records, durable archive, idempotent ACK',async()=>{
 const {outbox}=await assertSucceeds(write());assert.equal(Object.keys(outbox).length,3)
 await assertFails(update(ref(worker),Object.fromEntries(Object.keys(outbox).map(k=>['roomLivePerf/outbox/'+k,null]))))
 await assertSucceeds(archive(outbox));await assertSucceeds(archive(outbox))
 const ack=Object.fromEntries(Object.keys(outbox).map(k=>['roomLivePerf/outbox/'+k,null]))
 await assertSucceeds(update(ref(worker),ack));await assertSucceeds(update(ref(worker),ack))
 assert.equal((await get(ref(worker,'roomLivePerf/outbox'))).exists(),false)
 assert.equal((await get(ref(worker,'roomLivePerf/archive/visits/v1'))).exists(),true)
})
test('partial mutation, stale version, forged archive and replay are denied',async()=>{
 const original=(await get(ref(worker,'roomLivePerf/core'))).val(),op=patchFor(original,'once',close)
 await assertFails(set(ref(worker,'roomLivePerf/core'),op.wire))
 await update(ref(worker),op.patch)
 const item=Object.values(op.outbox)[0]
 await assertFails(set(ref(worker,`roomLivePerf/archive/${item.kind}/${item.id}`),{...item,payload:'forged'}))
 await assertFails(update(ref(worker),patchFor(original,'stale').patch))
 await archive(op.outbox);await update(ref(worker),Object.fromEntries(Object.keys(op.outbox).map(k=>['roomLivePerf/outbox/'+k,null])))
 await write('later',s=>s)
 const fresh=(await get(ref(worker,'roomLivePerf/core'))).val()
 await assertFails(update(ref(worker),patchFor(fresh,'once').patch))
})
test('observer reads only projection; worker cannot read finance; freeze fences old clients',async()=>{
 const db=env.authenticatedContext('observer').database()
 await assertSucceeds(get(ref(db,'roomLivePerf/core/observer')));await assertFails(get(ref(db,'roomLivePerf/core')))
 await assertFails(get(ref(worker,'roomLivePerf/finance/payments')));await assertFails(set(ref(db,'roomLivePerf/core/observer/updatedAt'),0))
 await set(ref(env.authenticatedContext(admin).database(),'roomLivePerf/control'),{mode:'perf',status:'frozen',epoch:1})
 await assertFails(write());await assertFails(set(ref(worker,'roomLive'),fixture()))
})
test('2, 5, 10 and 20 concurrent operators preserve every accepted increment',async()=>{
 for(const count of [2,5,10,20]){
  await Promise.all(Array.from({length:count},async(_,i)=>{
   const db=env.authenticatedContext('worker',{session:count+'-'+i}).database()
   for(let attempt=0;attempt<100;attempt++){
    const core=(await get(ref(db,'roomLivePerf/core'))).val()
    const operation=patchFor(core,`parallel-${count}-${i}`,s=>({...s,rooms:s.rooms.map((r,j)=>j===1?{...r,memo:String(Number(r.memo??0)+1)}:r)}))
    try{await update(ref(db),operation.patch);return}catch{if(attempt===99)throw Error('retry exhausted')}
   }
  }))
 }
 const core=(await get(ref(worker,'roomLivePerf/core'))).val()
 assert.equal(core.state.rooms[1].memo,'37');assert.equal(core.revision,37)
 assert.equal(Object.keys((await get(ref(worker,'roomLivePerf/outbox'))).val()).length,37)
})
test('server rejects duplicate assignments even when client validation is bypassed',async()=>{
 const core=(await get(ref(worker,'roomLivePerf/core'))).val(),op=patchFor(core,'duplicate')
 op.patch['roomLivePerf/core'].state.rooms[1].tags=['a']
 await assertFails(update(ref(worker),op.patch))
})
test('checkout cannot reuse an existing payment instead of saving a new sale',async()=>{
 await env.withSecurityRulesDisabled(context=>set(ref(context.database(),'roomLivePerf/finance/payments/old'),{id:'old',room:'1T',roomUid:'r1',amount:1000,method:'현금',at:5,startedAt:1}))
 const core=(await get(ref(worker,'roomLivePerf/core'))).val(),op=patchFor(core,'reuse-payment',close)
 op.patch['roomLivePerf/core'].last.kind='checkout'
 op.patch['roomLivePerf/finance/meta']={revision:1,lastOperation:'reuse-payment',paymentId:'old',roomIndex:0,kind:'checkout'}
 await assertFails(update(ref(worker),op.patch))
 assert.equal((await get(ref(worker,'roomLivePerf/core/revision'))).val(),0)
})
test('production repository uses authenticated REST, reconciles lost ACK, archives and checks out atomically',async()=>{
 const token=createMockUserToken({sub:'worker'},'demo-room-live-perf')
 // The production writer also accepts a database URL with an emulator namespace query.
 const remote=createRemoteWriter('http://127.0.0.1:9000?ns=demo-room-live-perf',async()=>token)
 let dropResponse=false
 const transport=async patch=>{await remote(patch);if(dropResponse){dropResponse=false;throw Error('simulated lost response')}}
 const errors=[]
 const repo=createPerfRepository(worker,'worker',1,e=>errors.push(e),transport)
 let observed
 const ready=new Promise(resolve=>{observed=resolve})
 const unsubscribe=repo.subscribe(()=>observed())
 try{
  await ready
  dropResponse=true
  await repo.mutate(s=>({...s,rooms:s.rooms.map((r,i)=>i===1?{...r,memo:'saved'}:r)}),'lost-response')
  assert.equal((await get(ref(worker,'roomLivePerf/core/revision'))).val(),1)
  await repo.finance(s=>applyCheckout(s,{paymentId:'pay1',roomUid:'r1',amount:1000,method:'현금',at:2000,manager:'',memo:'',wari:'',wt:''}),'pay1')
  const core=await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{off();reject(Error('checkout listener did not confirm'))},5000)
   const off=onValue(ref(worker,'roomLivePerf/core'),snap=>{if(snap.val()?.last.id==='pay1'){clearTimeout(timeout);queueMicrotask(()=>off());resolve(snap.val())}})
  })
  assert.equal(core.state.rooms[0].started,undefined)
  const adminDb=env.authenticatedContext(admin).database()
  assert.equal((await get(ref(adminDb,'roomLivePerf/finance/payments/pay1/amount'))).val(),1000)
  assert.equal((await get(ref(adminDb,'roomLivePerf/finance/logs/pay1-checkout'))).exists(),true)
  await assertFails(set(ref(worker,'roomLivePerf/finance/payments/fake'),{id:'fake',room:'1T',roomUid:'r1',amount:999,method:'현금',at:2000}))
 }finally{unsubscribe();repo.close()}
})
test('20 production repositories resolve simultaneous REST conflicts without lost updates',async()=>{
 const token=createMockUserToken({sub:'worker'},'demo-room-live-perf')
 const writer=createRemoteWriter('http://127.0.0.1:9000?ns=demo-room-live-perf',async()=>token)
 const clients=Array.from({length:20},()=>{
  const db=env.authenticatedContext('worker').database()
  const repo=createPerfRepository(db,'worker',1,()=>{},writer)
  let resolveReady
  const ready=new Promise(resolve=>{resolveReady=resolve})
  const off=repo.subscribe(()=>resolveReady())
  return {repo,off,ready}
 })
 try{
  await Promise.all(clients.map(x=>x.ready))
  await Promise.all(clients.map(({repo},i)=>repo.mutate(s=>({...s,rooms:s.rooms.map((r,j)=>j===1?{...r,memo:String(Number(r.memo??0)+1)}:r)}),'rest-'+i)))
  const verified=(await get(ref(env.authenticatedContext(admin).database(),'roomLivePerf/core'))).val()
  assert.equal(verified.revision,20);assert.equal(verified.state.rooms[1].memo,'20')
 }finally{clients.forEach(({repo,off})=>{off();repo.close()})}
})
