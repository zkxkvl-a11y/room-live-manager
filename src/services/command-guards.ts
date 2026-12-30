import type {Store} from '../store-model.ts'
export function roomToken(store:Store,id:string,strict=false){
 const room=store.rooms.find(r=>(r.uid??r.id)===id)
 if(!room)return 'missing'
 const sessions=store.sessions.filter(s=>s.ended===null&&(s.roomUid?s.roomUid===id:s.room===room.id)).map(s=>s.id).sort()
 return JSON.stringify([sessions,room.started,room.runStartedAt??null,!!room.cleaning,...(strict?[room.ends,room.tags.slice().sort(),room.headcount??0]:[])])
}
export function assignmentToken(store:Store,ids:string[]){
 return JSON.stringify(ids.slice().sort().map(id=>[id,store.rooms.filter(r=>r.tags.includes(id)).map(r=>r.uid??r.id).sort(),store.visits.filter(v=>v.tag===id&&v.exited===null).map(v=>v.id).sort()]))
}
export function requireRoom(store:Store,id:string,expected:string,strict=false){if(roomToken(store,id,strict)!==expected)throw Error('방의 진행 상태가 변경되었습니다. 최신 상태에서 다시 선택해 주세요.')}
export function requireAssignments(store:Store,ids:string[],expected:string){if(assignmentToken(store,ids)!==expected)throw Error('선택한 직원의 배치가 변경되었습니다. 다시 선택해 주세요.')}
