export type ImportRow={name:string;time:string;error?:string}
export function parseAttendance(raw:string):ImportRow[]{
 return raw.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!/^\d{1,2}월\s*\d{1,2}일/.test(s)).map(line=>{
 const m=line.match(/^([^\d]+?)\s*(\d{1,2}(?::\d{2})?\s*(?:시)?(?:\s*[-~～–]\s*\d{1,2}(?::\d{2})?\s*(?:시)?)?\s*(?:전)?)?$/)
 if(!m)return {name:line,time:'',error:'형식 확인 필요'}
 const name=m[1].trim(),value=m[2]?.trim()
 if(!value)return {name,time:''}
 const end=value.split(/[-~～–]/).pop()!.trim().replace(/\s*(시|전)\s*/g,'')
 const [h,min='00']=end.split(':');let hour=Number(h)
 if(hour>=8&&hour<=11)hour+=12
 else if(hour===12)hour=0
 if(!((hour>=20&&hour<=23)||(hour>=0&&hour<=3))||!['00','30'].includes(min))return {name,time:'',error:'20:00~03:00, 30분 단위 확인'}
 return {name,time:String(hour).padStart(2,'0')+':'+min}
 })
}
export function arrivalTimestamp(day:string,time:string):number|null{
 if(!time)return null
 const [y,m,d]=day.split('-').map(Number),[h,min]=time.split(':').map(Number)
 return Date.UTC(y,m-1,d+(h<4?1:0),h,min)-9*3600000
}
