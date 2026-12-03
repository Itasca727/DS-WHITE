import type { MemoryMeta } from '../memoryV14.js'
// WHITE Pro 13.1 — source-linked review jobs. Drafts never enter request assembly.
import { canCompactRound, compactionRoundTokens,compactionSourceMark,validCompaction,validManualCompaction,withoutCompacted,reviewTextIssue,reviewedBlock } from './compaction.js'
import { getContextRounds,getReplyText } from './reply.js'
import { estimateTokens } from './context.js'
import { planEventBatches,CompressionCallLimit } from './eventCompaction.js'
import type { AssistantMessage,Compaction,CompactionBlock,CompactionProfile,Message,Session,UserMessage } from './types.js'
export type ReviewMode='manual'|'hybrid'|'auto'
export type ReviewState='queued'|'skipped'|'running'|'draft'|'accepted'|'kept'|'failed'|'applied'
export type ReviewRef={userId:string;replyId:string;mark:string;index:number}
export type ReviewGroup={id:string;refs:ReviewRef[];before:number;short:boolean;eligible:boolean;state:ReviewState;reason?:string;draft?:string;originalDraft?:string;issue?:string;interrupted?:boolean;meta?:MemoryMeta;libraryId?:string}
export type ReviewJob={id:string;source:'manual'|'auto';mode:ReviewMode;profile:CompactionProfile;groups:ReviewGroup[];createdAt:number;calls:number;elapsed:number;lastRunMs?:number;lastRunDone?:number}
export type ReviewRound=[UserMessage,AssistantMessage]
export const reviewMode=(s?:Session):ReviewMode=>s?.reviewModeV131==='auto'||s?.reviewModeV131==='hybrid'?s.reviewModeV131:'manual'
const ref=(r:ReviewRound,index:number):ReviewRef=>({userId:r[0].id,replyId:r[1].id,mark:compactionSourceMark(r),index:index+1})
export const reviewCovered=(session:Session,history:Message[])=>{
  // Include inactive auto archives too, to prevent duplicate archives when re-enabled.
  const a=validCompaction(session,history),m=validManualCompaction(session,withoutCompacted(history,a))
  return new Set([...(a?.msgIds??[]),...(m?.msgIds??[])])
}
export const resolveReviewRounds=(group:ReviewGroup,history:Message[]):ReviewRound[]|undefined=>{
  const byId=new Map(getContextRounds(history).map(r=>[r[0].id,r]))
  const rounds=group.refs.map(s=>{const r=byId.get(s.userId);return r&&r[1].id===s.replyId&&compactionSourceMark(r)===s.mark?r:undefined})
  return rounds.length&&rounds.every((r):r is ReviewRound=>!!r)?rounds:undefined
}
export const eligibleReviewRounds=(group:ReviewGroup,session:Session,history:Message[]):ReviewRound[]|undefined=>{
  const rounds=resolveReviewRounds(group,history),covered=reviewCovered(session,history),excluded=new Set(session.contextExcluded??[])
  return group.eligible&&rounds?.every(r=>!covered.has(r[0].id)&&!excluded.has(r[0].id)&&canCompactRound(r,session)&&!!r[0].content.trim())?rounds:undefined
}
export function makeReviewJob(session:Session,history:Message[],count:number,source:'manual'|'auto'='manual',picked?:ReadonlySet<string>):ReviewJob{
  const profile=session.compactionProfile==='balanced'?'balanced':'detail',covered=reviewCovered(session,history),excluded=new Set(session.contextExcluded??[])
  const all=getContextRounds(history),selected=all.map((r,i)=>({r,i})).filter(x=>picked?picked.has(x.r[0].id):x.i<Math.max(0,Math.floor(count)))
  const groups:ReviewGroup[]=[],parts:Parameters<typeof planEventBatches<ReviewRound>>[0]=[]
  const add=(rs:ReviewRef[],before:number,short:boolean,eligible:boolean,state:ReviewState,reason?:string)=>groups.push({id:`g${rs[0]!.index}`,refs:rs,before,short,eligible,state,reason})
  for(const {r,i} of selected){
    const reason=excluded.has(r[0].id)?'已排除':covered.has(r[0].id)?'已有归档':session.compactionProtectedIds?.includes(r[0].id)?'原文保护':r[0].files.length?'含附件':!canCompactRound(r,session)||!r[0].content.trim()?'工具或未完成回复':undefined
    const tokens=compactionRoundTokens(r),short=r[0].content.length<=80&&getReplyText(r[1]).length<=80
    if(reason){add([ref(r,i)],tokens,short,false,'skipped',reason);continue}
    parts.push({value:r,index:i,tokens,shortOnly:short,bytes:new TextEncoder().encode(r[0].content+getReplyText(r[1])).length+220,at:r[0].createdAt})
  }
  // Combine adjacent short messages; no fixed "six rounds" cap. A time gap is still a boundary.
  for(const batch of planEventBatches(parts,profile==='detail'?11200:20000,profile==='detail'?40:60)){
    const tokens=batch.reduce((n,p)=>n+p.tokens,0),short=batch.every(p=>p.shortOnly===true)
    const low=tokens<420||(short&&tokens<1600)
    add(batch.map(p=>ref(p.value,p.index)),tokens,short,true,low?'skipped':'queued',low?'短事件／预计收益低':undefined)
  }
  groups.sort((a,b)=>a.refs[0]!.index-b.refs[0]!.index)
  return {id:`${Date.now()}-${Math.random().toString(36).slice(2)}`,source,mode:source==='manual'?'manual':reviewMode(session),profile,groups,createdAt:Date.now(),calls:0,elapsed:0}
}
export const reviewCounts=(job:ReviewJob)=>{
  let total=0,queued=0,running=0,draft=0,accepted=0,kept=0,failed=0,applied=0
  for(const g of job.groups){const n=g.refs.length;total+=n;switch(g.state){case 'queued':queued+=n;break;case 'running':running+=n;break;case 'draft':draft+=n;break;case 'accepted':accepted+=n;break;case 'failed':failed+=n;break;case 'applied':applied+=n;break;default:kept+=n}}
  const done=total-queued-running
  return {total,queued,running,draft,accepted,kept,failed,applied,done,percent:total?Math.floor(done/total*100):0}
}
export const chooseReviewGroup=(g:ReviewGroup,on:boolean):ReviewGroup=>!g.eligible||!['queued','skipped','kept'].includes(g.state)?g:{...g,state:on?'queued':'skipped',reason:on?undefined:'用户保留原文',issue:undefined}
export function splitReviewGroup(job:ReviewJob,group:ReviewGroup,rounds:ReviewRound[]):ReviewJob{
  if(!group.eligible||group.state==='applied'||rounds.length!==group.refs.length||rounds.length<2)throw new Error('该批不可拆分')
  const mid=Math.ceil(rounds.length/2)
  const split=[rounds.slice(0,mid),rounds.slice(mid)].map((rs,i):ReviewGroup=>{
    const refs=i===0?group.refs.slice(0,mid):group.refs.slice(mid)
    return {id:`g${refs[0]!.index}`,refs,before:rs.reduce((n,r)=>n+compactionRoundTokens(r),0),short:rs.every(r=>r[0].content.length<=80&&getReplyText(r[1]).length<=80),eligible:true,state:'queued',reason:'已拆批'}
  })
  return {...job,groups:job.groups.flatMap(g=>g.id===group.id?split:[g])}
}
export const reviewAutomaticApproval=(mode:ReviewMode,g:ReviewGroup,rounds:ReviewRound[],profile:CompactionProfile)=>{
  if(mode==='manual'||g.issue||g.interrupted||!g.draft||reviewTextIssue(g.draft,rounds,profile))return false
  // Hybrid is conservative: short exchanges, low savings and abnormal output all wait for approval.
  return mode==='auto'||(!rounds.some(r=>r[0].content.length<=80||getReplyText(r[1]).length<=80)&&g.before-estimateTokens(g.draft)>=Math.max(128,g.before*.30))
}
export const mergeReviewBlocks=(old:Compaction|undefined,add:CompactionBlock[],history:Message[]):Compaction|undefined=>{
  const ids=new Set(old?.msgIds??[]),blocks=[...(old?.blocks??[])]
  for(const b of add){if(b.msgIds.some(id=>ids.has(id)))throw new Error('重复归档');b.msgIds.forEach(id=>ids.add(id));blocks.push(b)}
  const order=new Map(getContextRounds(history).map((r,i)=>[r[0].id,i]));blocks.sort((a,b)=>(order.get(a.msgIds[0]!)??0)-(order.get(b.msgIds[0]!)??0))
  return blocks.length?{blocks,msgIds:blocks.flatMap(b=>b.msgIds),text:blocks.map(b=>b.text).join('\n\n'),coveredTokens:blocks.reduce((n,b)=>n+b.coveredTokens,0),createdAt:Math.max(...blocks.map(b=>b.createdAt))}:undefined
}
export const acceptedReviewBlocks=(job:ReviewJob,session:Session,history:Message[],only?:ReadonlySet<string>)=>{
  const blocks:CompactionBlock[]=[],groupIds:string[]=[]
  for(const group of job.groups){if(group.state!=='accepted'||(only&&!only.has(group.id)))continue
    const rounds=eligibleReviewRounds(group,session,history)
    if(!rounds||!group.draft||group.interrupted)throw new Error('原文或权限已变化，不能应用此批')
    blocks.push({...reviewedBlock(group.draft,rounds,job.profile),memoryKey:`${job.id}:${group.id}`});groupIds.push(group.id)
  }
  return {blocks,groupIds}
}
export type ReviewProgress={stage:'request'|'validation'|'saving';group:string;chars:number;started:number;runStarted:number;processed:number;runTotal:number}
/** Orchestration is injected for deterministic tests; no simulated time advances the counters. */
export async function runReviewGroups(job:ReviewJob,signal:AbortSignal,options:{resolve:(g:ReviewGroup)=>ReviewRound[]|undefined;generate:(g:ReviewGroup,r:ReviewRound[],take:()=>void,progress:(stage:'request'|'validation',chars:number)=>void)=>Promise<{text:string;meta?:MemoryMeta;issue?:string;interrupted?:boolean}>;save:(job:ReviewJob)=>Promise<void>;progress:(p:ReviewProgress|undefined)=>void;limit?:number;now?:()=>number}):Promise<ReviewJob>{
  const now=options.now??Date.now,runStarted=now(),limit=options.limit??(job.calls===0?2:12)
  let calls=0,processed=0,consecutive=0
  let current={...job,groups:job.groups.map(g=>g.state==='running'?{...g,state:'queued' as const}:g)}
  const queue=current.groups.filter(g=>g.state==='queued'),runTotal=queue.length
  const update=async(group:ReviewGroup)=>{current={...current,calls:job.calls+calls,elapsed:job.elapsed+Math.max(0,now()-runStarted),lastRunMs:Math.max(0,now()-runStarted),lastRunDone:processed,groups:current.groups.map(g=>g.id===group.id?group:g)};await options.save(current)}
  try{
    for(const group of queue){
      if(signal.aborted||calls>=limit||consecutive>=2)break
      const rounds=options.resolve(group)
      if(!rounds){processed++;await update({...group,state:'skipped',reason:'来源或权限已变化'});continue}
      const started=now();let last=0
      const emit=(stage:ReviewProgress['stage'],chars:number,force=false)=>{if(force||now()-last>=200){last=now();options.progress({stage,group:group.id,chars,started,runStarted,processed,runTotal})}}
      await update({...group,state:'running',reason:undefined});emit('request',0,true)
      let result:{text:string;meta?:MemoryMeta;issue?:string;interrupted?:boolean}
      try{
        result=await options.generate(group,rounds,()=>{signal.throwIfAborted();if(calls>=limit)throw new CompressionCallLimit();calls++},(s,n)=>emit(s,n))
        signal.throwIfAborted()
      }catch(error){
        if(signal.aborted||error instanceof CompressionCallLimit){await update({...group,state:'queued',reason:signal.aborted?'已暂停':'调用额度用完'});break}
        processed++;consecutive++;await update({...group,state:'failed',reason:'整理请求失败',interrupted:true});continue
      }
      processed++
      const next:ReviewGroup={...group,state:result.interrupted?'failed':'draft',draft:result.text,originalDraft:result.text,issue:result.issue,reason:result.issue,interrupted:result.interrupted,meta:result.meta??group.meta}
      if(reviewAutomaticApproval(job.mode,next,rounds,job.profile))next.state='accepted'
      consecutive=result.interrupted||result.issue?consecutive+1:0
      emit('saving',result.text.length,true);await update(next)
    }
    return current
  }finally{options.progress(undefined)}
}
