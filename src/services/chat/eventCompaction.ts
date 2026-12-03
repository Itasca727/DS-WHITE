// WHITE V12: local event planning and bounded, non-destructive batch orchestration.
export type BatchOutcome<T> = { accepted:T[]; kept:number; failed:number; deferred:number; calls:number; reasons:string[] }
export type EventPart<T> = {value:T; tokens:number; bytes:number; at:number; index:number; shortOnly?:boolean}
export const MIN_EVENT_TOKENS=420
export const MAX_COMPRESSION_CALLS=48
// A heuristic candidate, not an AI-verified semantic event. Never cross a missing/protected round.
export function planEventBatches<T>(parts:EventPart<T>[],maxBytes:number,maxRounds:number):EventPart<T>[][] {
  const result:EventPart<T>[][]=[];let group:EventPart<T>[]=[],size=0
  for(const part of parts){
    const last=group.at(-1)
    if(last&&(part.index!==last.index+1||part.at-last.at>45*60_000||part.at<last.at||size+part.bytes>maxBytes||group.length>=maxRounds)){result.push(group);group=[];size=0}
    group.push(part);size+=part.bytes
  }
  if(group.length)result.push(group)
  return result
}
export class CompressionCallLimit extends Error {constructor(){super('本次整理调用额度已用完');this.name='CompressionCallLimit'}}
export function compressionBudget(limit=MAX_COMPRESSION_CALLS){let calls=0;return {get calls(){return calls},take(){if(calls>=limit)throw new CompressionCallLimit();calls++}}}
// No paid retry for a refused, empty, interrupted or non-beneficial group. One group is atomic.
export async function runEventBatches<T,R>(groups:EventPart<T>[][],signal:AbortSignal,summarize:(group:T[],budget:ReturnType<typeof compressionBudget>)=>Promise<R>,limit=MAX_COMPRESSION_CALLS):Promise<BatchOutcome<R>>{
  const budget=compressionBudget(limit),accepted:R[]=[],reasons=new Set<string>();let kept=0,failed=0,deferred=0
  for(let i=0;i<groups.length;i++){
    signal.throwIfAborted();const group=groups[i]!
    if(group.every(p=>p.shortOnly===true)||group.reduce((n,p)=>n+p.tokens,0)<MIN_EVENT_TOKENS){kept+=group.length;reasons.add('短事件收益不足');continue}
    if(budget.calls>=limit){deferred+=groups.slice(i).reduce((n,g)=>n+g.length,0);reasons.add('本次调用额度已用完');break}
    try {const result=await summarize(group.map(p=>p.value),budget);signal.throwIfAborted();accepted.push(result)}
    catch(error){signal.throwIfAborted();if(error instanceof CompressionCallLimit){deferred+=groups.slice(i).reduce((n,g)=>n+g.length,0);reasons.add('本次调用额度已用完');break}
      // Only fixed labels persist; never retain error bodies, prompts or secrets.
      const msg=error instanceof Error?error.message:''
      if(/不比原文短|节省不足/.test(msg)){kept+=group.length;reasons.add('摘要收益不足')}
      else {failed+=group.length;reasons.add(/摘要.*(来源|细节|原话)/.test(msg)?'档案校验未通过':/摘要.*(结束|拒绝|为空)|summary output limit/.test(msg)?'摘要未正常完成':'整理请求失败');
        // Stop after a failed group to avoid paying for repeated refusal/network errors.
        deferred+=groups.slice(i+1).reduce((n,g)=>n+g.length,0);break}
    }
  }
  signal.throwIfAborted();return {accepted,kept,failed,deferred,calls:budget.calls,reasons:[...reasons]}
}
// Only exact short exchanges can be audited locally. Longer text remains in source storage.
export function shortExchangePreserved(user:string,assistant:string,summary:string):boolean{
  return [user,assistant].every(s=>!s.trim()||s.length>80||summary.includes(s.trim()))
}
