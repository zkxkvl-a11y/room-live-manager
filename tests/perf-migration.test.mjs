import {test} from 'node:test'
import assert from 'node:assert/strict'
import {normalizeRemote} from '../src/store-model.ts'
import {stageMigration,restoreMigration,assertEquivalent} from '../src/services/perf/migration.ts'
import {applyMutation,safe} from '../src/services/perf/model.ts'
const fixture=()=>normalizeRemote({rooms:[{id:'1T',uid:'r1',started:1000,ends:3000,tags:[]}],sessions:[{id:'live',room:'1T',roomUid:'r1',started:1000},{id:'old',room:'1T',roomUid:'r1',started:1,ended:2}],logs:[{id:'financial',at:2,room:'1T',roomUid:'r1',action:'마무리(결제) · 현금 · 1,000원'}],visits:[{id:'v',room:'1T',roomUid:'r1',tag:'a',entered:1000}],attendanceShifts:[{id:'shift',tag:'a',clockIn:1000}],payments:[{id:'p',amount:1000,room:'1T',roomUid:'r1',at:2,method:'현금'}]})
test('RTDB missing null fields preserve open session, visit and attendance shift',()=>{
 const source=fixture()
 assert.equal(source.sessions[0].ended,null);assert.equal(source.visits[0].exited,null);assert.equal(source.attendanceShifts[0].clockOut,null)
 const {staged}=stageMigration(source,1)
 assert.equal(staged.core.state.sessions.length,1);assert.equal(staged.core.state.visits.length,1)
 assert.equal(staged.core.state.logs.length,0);assert.equal(staged.finance.logs.financial.id,'financial')
 assertEquivalent(source,restoreMigration(staged))
})
test('rollback includes accepted post-cutover changes and unarchived records',()=>{
 const {staged}=stageMigration(fixture(),1)
 const result=applyMutation({...staged.core,outbox:{}},{id:'close',uid:'worker',epoch:1,at:4000},s=>({...s,rooms:s.rooms.map(r=>({...r,started:null,ends:null,memo:'latest'})),sessions:s.sessions.map(x=>({...x,ended:4000})),visits:s.visits.map(x=>({...x,exited:4000}))}))
 const {outbox,...core}=result
 const recovered=restoreMigration({...staged,core,outbox})
 assert.equal(recovered.rooms[0].memo,'latest');assert.equal(recovered.sessions.find(x=>x.id==='live').ended,4000)
 assert.equal(recovered.sessions.length,2);assert.equal(recovered.payments[0].amount,1000)
})
test('migration refuses duplicate IDs instead of silently replacing history',()=>{
 const source=fixture();source.sessions.push({...source.sessions[0]})
 assert.throws(()=>stageMigration(safe(source),1),/duplicate record ID/)
})
