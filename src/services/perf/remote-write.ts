/** REST PATCH emits listener events only after the server commits, unlike SDK update's local echo. */
export function createRemoteWriter(databaseUrl:string,getToken:()=>Promise<string>){
  const base=new URL(databaseUrl)
  base.pathname=base.pathname.replace(/\/$/,'')+'/.json'
  if(base.protocol!=='https:'&&!(base.protocol==='http:'&&['127.0.0.1','localhost'].includes(base.hostname)))throw Error('지원하지 않는 데이터베이스 주소입니다.')
  return async(patch:Record<string,unknown>)=>{
    const token=await getToken()
    const url=new URL(base);url.searchParams.set('auth',token);url.searchParams.set('print','silent')
    const response=await fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch),cache:'no-store',signal:AbortSignal.timeout(10000)})
    if(!response.ok)throw Error(response.status===401||response.status===403?'저장 권한 또는 데이터 버전이 변경되었습니다.':'서버 저장 실패 ('+response.status+')')
  }
}
