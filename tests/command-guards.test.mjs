import {test} from 'node:test'
import assert from 'node:assert/strict'
import {normalizeRemote} from '../src/store-model.ts'
import {roomToken,assignmentToken,requireRoom,requireAssignments} from '../src/services/command-guards.ts'
const fixture=()=>normalizeRemote({rooms:[{id:'1T',uid:'r1',started:10,ends:20,tags:['a']},{id:'2T',uid:'r2',started:null,ends:null,tags:[]}],sessions:[{id:'s',room:'1T',roomUid:'r1',started:10,ended:null}],visits:[{id:'v',tag:'a',room:'1T',roomUid:'r1',entered:10,exited:null}]})
test('stale finish cannot close a replacement session or overwrite an extension',()=>{
 const current=fixture(),expected=roomToken(current,'r1',true)
 const restarted=structuredClone(current);restarted.sessions[0].id='new-session'
 assert.throws(()=>requireRoom(restarted,'r1',expected,true))
 const extended=structuredClone(current);extended.rooms[0].ends=30
 assert.throws(()=>requireRoom(extended,'r1',expected,true))
 current.rooms[1].memo='unrelated update';assert.doesNotThrow(()=>requireRoom(current,'r1',expected,true))
})
test('stale OUT or move cannot remove a newly reassigned staff member',()=>{
 const current=fixture(),expected=assignmentToken(current,['a'])
 current.rooms[0].tags=[];current.rooms[1].tags=['a'];current.visits[0].id='new-visit'
 assert.throws(()=>requireAssignments(current,['a'],expected))
})
