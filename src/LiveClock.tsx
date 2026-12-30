import {memo,useEffect,useState} from 'react'
import {format} from './store-model'
import type {Room} from './store-model'
export function useClock(interval=1000){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{const update=()=>setNow(Date.now());const timer=setInterval(update,interval);document.addEventListener('visibilitychange',update);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update)}},[interval])
  return now
}
export const Countdown=memo(function Countdown({ends,empty='--:--:--'}:{ends:number|null;empty?:string}){
  const now=useClock()
  return <>{ends===null?empty:format(ends-now)}</>
})
// Parent only needs minute values and exact visual-state boundaries, not second ticks.
export function useBoardClock(rooms:Pick<Room,'ends'>[]){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>
    const schedule=()=>{
      clearTimeout(timer)
      const at=Date.now();setNow(at)
      const boundaries=rooms.flatMap(r=>r.ends===null?[]:[r.ends,r.ends-180000+1,r.ends-600000])
      const next=Math.min(at+(60000-at%60000),...boundaries.filter(t=>t>at))
      timer=setTimeout(schedule,Math.max(1,next-at))
    }
    schedule();document.addEventListener('visibilitychange',schedule)
    return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',schedule)}
  },[rooms])
  return now
}
