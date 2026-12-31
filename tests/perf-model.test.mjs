import {test} from 'node:test'
import assert from 'node:assert/strict'
import {makeCore,partitionStore,applyMutation,mergeArchived} from '../src/services/perf/model.ts'
import {retrySafe} from '../src/services/retry-safe.ts'
import {createWriteQueue} from '../src/services/performance.ts'
export function fixture(){return {rooms:[{id:'1T',uid:'r1',started:1000,ends:3601000,tags:['a']},{id:'2T',uid:'r2',started:null,ends:null,tags:[]}],attendance:[{id:'a',name:'테스트',working:true}],tags:[],logs:[],visits:[{id:'v1',tag:'a',room:'1T',roomUid:'r1',entered:1000,exited:null}],sessions:[{id:'s1',room:'1T',roomUid:'r1',started:1000,ended:null}],payments:[],shops:[],groups:[],roomHistory:[],attendanceShifts:[]}}
const command={id:'test-op',uid:'worker',epoch:1,at:2000}
test('historical growth does not grow the current transaction',()=>{
 const source=fixture()
 const before=JSON.stringify(makeCore(source,1).state).length
 for(let i=0;i<50000;i++)source.sessions.push({id:'old-'+i,room:'2T',roomUid:'r2',started:10,ended:20})
 const {state,outbox}=partitionStore(source,command)
 assert.equal(JSON.stringify(state).length,before)
 assert.equal(Object.keys(outbox).length,50000)
 assert.equal(state.sessions.length,1)
 assert.equal(source.sessions.length,50001)
})
test('closing a run durably queues its records in the same mutation',()=>{
 const source=fixture(),core=makeCore(source,1)
 const next=applyMutation(core,command,s=>({...s,rooms:s.rooms.map(r=>({...r,started:null,ends:null,tags:[]})),sessions:s.sessions.map(x=>({...x,ended:2000})),visits:s.visits.map(x=>({...x,exited:2000}))}))
 assert.equal(next.state.sessions.length,0)
 assert.equal(next.state.visits.length,0)
 assert.equal(Object.keys(next.outbox).length,3)
 assert.equal(core.state.sessions.length,1)
 const recovered=mergeArchived(next.state,Object.values(next.outbox))
 assert.equal(recovered.sessions[0].ended,2000)
 assert.equal(recovered.visits[0].exited,2000)

})
test('duplicate assignments and stale epochs are rejected',()=>{
 const core=makeCore(fixture(),1)
 assert.throws(()=>applyMutation(core,{...command,epoch:2},s=>s))
 assert.throws(()=>applyMutation(core,command,s=>({...s,rooms:s.rooms.map(r=>({...r,tags:['a']}))})))
})
test('retry-safe updater reuses time and identities',()=>{
 const updater=retrySafe((s,c)=>({...s,a:c.uuid(),b:c.uuid(),at:c.at}))
 assert.deepEqual(updater({}),updater({}))
 assert.notEqual(updater({}).a,updater({}).b)
})
test('queue recovers after rejection and includes all pending requests',async()=>{
 const pending=[],order=[];const queue=createWriteQueue(n=>pending.push(n))
 const a=queue.enqueue(async()=>{order.push('a');throw Error('expected')})
 const b=queue.enqueue(async()=>{order.push('b');return 2})
 await assert.rejects(a);assert.equal(await b,2)
 assert.deepEqual(order,['a','b']);assert.deepEqual(pending,[1,2,1,0])
})
