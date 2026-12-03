import { withoutLinkedMemories } from '../memoryLibrary.js'
import { windowEvidence,windowConfig,requestFiles } from '../api/windowBudget.js'
import type { CreateMessageRequest } from '../api/types.js'
import { estimateTextTokens, measureRequest, type BudgetParts } from '../api/requestBudget.js'
import { buildMemoryAwareRequest } from './context.js'
import { getVisibleMessages } from './branches.js'
import { validCompaction,validManualCompaction,withoutCompacted,compactionSystem,manualRounds } from './compaction.js'
import { getContextRounds,getReplyText, type RequestArchive } from './reply.js'
import { activeMemoryLibraries,archiveAuthorizer,archiveSnapshotText,fixedSnapshotEntries,fixedSnapshotAuthorizer,newFixedSnapshot,fixedSnapshotText,STABLE_MEMORY_RULE,reuseHistoricalArchive,memoryLibraryStaticSystem,snapshotArchive,useMemoryLibrary,memoryPreference,fixedPersonaEntries,fixedPersonaText } from '../memoryLibrary.js'
import { selectCompactionRecall,compactionRecallAuthorizer,compactionRecallText } from './compactionRecall.js'
import { recentMemoryContext } from './smartMemory.js'
import { createLatestReminder } from './latestReminder.js'
import { useSettings } from '../settings.js'
import type { Session, UserMessage, Message, AssistantMessage } from './types.js'

// The live send and the local preview both use the original request assembler.
// Only numeric accounting is added; the message bytes and order are unchanged.
type AccountingArchive=RequestArchive & {previousRecall?:(reply:Parameters<RequestArchive['previous']>[0])=>string;currentRecall?:string;compression?:{coveredRounds:number;sourceRaw:number}}
export const compressedSourceStats=(history:Message[],covered:ReadonlySet<string>,excluded:ReadonlySet<string>)=>{
  const rounds=getContextRounds(history).filter(([u])=>covered.has(u.id)&&!excluded.has(u.id))
  return {coveredRounds:rounds.length,sourceRaw:rounds.reduce((n,[u,a])=>n+estimateTextTokens(u.content)+estimateTextTokens(getReplyText(a)),0)}
}
export const buildAccountedRequest=(...args:[...head:Parameters<typeof buildMemoryAwareRequest> extends [...infer Head, RequestArchive] ? Head : never, memory:AccountingArchive])=>{
  const [base,history,question,prefix,thinking,reminder,session,mode,fixed,summary,memory]=args
  const parts:BudgetParts={summary:mode==='pure'?0:estimateTextTokens(summary),memory:mode==='pure'?0:estimateTextTokens(fixed)+estimateTextTokens(memory.opening??'')+estimateTextTokens(memory.current),recall:mode==='pure'?0:estimateTextTokens(memory.currentRecall??''),compressedRounds:mode==='pure'?0:memory.compression?.coveredRounds,sourceRaw:mode==='pure'?0:memory.compression?.sourceRaw}
  const wrapped:RequestArchive={...memory,previous:reply=>{const text=memory.previous(reply);parts.memory+=estimateTextTokens(text);parts.recall=(parts.recall??0)+estimateTextTokens(memory.previousRecall?.(reply)??'');return text}}
  const built=buildMemoryAwareRequest(base,history,question,prefix,thinking,reminder,session,mode,fixed,summary,wrapped)
  return {...built,parts}
}
export const previewContextRequest=(session:Session,question:UserMessage,model:CreateMessageRequest['model']='deepseek-flash',thinking?:boolean,search?:boolean,historyOverride?:Message[],prefix?:AssistantMessage)=>{
  const settings=useSettings.getState(),rawData=useMemoryLibrary.getState(),p=memoryPreference(rawData,session.id),pure=p.injection==='pure'
  const visible=historyOverride??getVisibleMessages(session),excluded=new Set(session.contextExcluded??[])
  const auto=!pure&&settings.autoCompact?validCompaction(session,visible):undefined
  const afterAuto=withoutCompacted(visible,auto),manual=pure?undefined:validManualCompaction(session,afterAuto)
  const history=withoutCompacted(afterAuto,manual),covered=new Set([...(auto?.msgIds??[]),...(manual?.msgIds??[])])
  const summary=[compactionSystem(auto),compactionSystem(manual)].filter(Boolean).join('\n\n')
  const data=withoutLinkedMemories(rawData,session.id,new Set([...(auto?.blocks??[]),...(manual?.blocks??[])].flatMap(b=>b.memoryKey?[b.memoryKey]:[])))
  const live=getContextRounds(history).filter(([u])=>!excluded.has(u.id)&&(u.content||u.files.some(f=>(f.serverId&&!f.unsupported)||f.unsupported)))
  const recent=recentMemoryContext(visible,excluded),archiveAuth=archiveAuthorizer(data,session.id),recallAuth=compactionRecallAuthorizer(visible,covered,session)
  const archive=pure?undefined:archiveAuth(prefix?prefix.memoryArchive:snapshotArchive(data,session.id,question.content,recent,[],p.pinned,p.retrieval==='all'))
  const currentArchive=pure||prefix||p.reuseArchive===false?archive:reuseHistoricalArchive(archive,live.map(([,a])=>archiveAuth(a.memoryArchive)),p.pinned).snapshot
  const currentRecall=pure?undefined:recallAuth(prefix?prefix.compactionRecall:selectCompactionRecall(visible,covered,question.content,session,recent))
  const fixed=pure?[]:fixedSnapshotEntries(data,session.id),appendFixed=!pure&&p.cachePolicy!=='legacy',authFixed=fixedSnapshotAuthorizer(fixed)
  const fixedDelta=appendFixed?(prefix?authFixed(prefix.memoryFixed):newFixedSnapshot(fixed,live.map(([,a])=>authFixed(a.memoryFixed)))):undefined
  const fixedText=pure?'':appendFixed?(data.enabled&&p.injection==='standard'?STABLE_MEMORY_RULE:''):memoryLibraryStaticSystem(data,session.id)
  const opening=pure||appendFixed?'':fixedPersonaText(fixedPersonaEntries(data,session.id))
  const compression=compressedSourceStats(visible,covered,excluded)
  const built=buildAccountedRequest('该助手为DeepSeek，由深度求索公司创造。',history,question,prefix,thinking??settings.thinking,prefix?prefix.latestReminder:createLatestReminder(settings),session,p.injection,fixedText,summary,{
    opening,compression,previousRecall:a=>compactionRecallText(recallAuth(a.compactionRecall)),currentRecall:compactionRecallText(currentRecall),previous:a=>[appendFixed?fixedSnapshotText(authFixed(a.memoryFixed)):'',archiveSnapshotText(archiveAuth(a.memoryArchive)),compactionRecallText(recallAuth(a.compactionRecall))].filter(Boolean).join('\n\n'),current:[appendFixed?fixedSnapshotText(fixedDelta):'',archiveSnapshotText(currentArchive),compactionRecallText(currentRecall)].filter(Boolean).join('\n\n')})
  const tools:CreateMessageRequest['tools']=p.privateMode?[]:[{type:'deepseek_read_url',name:'deepseek_read_url'}]
  if(!p.privateMode&&(search??settings.search))tools.push({type:'deepseek_web_search',name:'deepseek_web_search'})
  const body:CreateMessageRequest={model,system:built.system,messages:built.messages,thinking:{type:(thinking??settings.thinking)?'enabled':'disabled'},safety_check:{level:'high'},tools}
  const rounds=getContextRounds(visible),excludedCount=rounds.filter(([u])=>excluded.has(u.id)).length,compressed=rounds.filter(([u])=>!excluded.has(u.id)&&covered.has(u.id)).length
  const unsent=rounds.length-excludedCount-compressed-live.length
  const evidence=windowEvidence(body,measureRequest(body,built.parts),requestFiles(visible,question),windowConfig(p,data.enabled,session.compactionRecallEnabled!==false,activeMemoryLibraries(data,session.id)))
  return {body,evidence,parts:built.parts,total:rounds.length,live:live.length,compressed,excluded:excludedCount,unsent,recall:currentRecall?.length??0,smart:!pure&&!prefix&&(p.retrieval==='smart'||p.semantic===true),pending:!pure&&!manual&&manualRounds(afterAuto,session).length>0,rawCovered:compression.sourceRaw}
}
