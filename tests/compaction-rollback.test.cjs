// Real production helpers, mocked API and storage. No API keys or paid requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const localStorage={getItem:()=>null,setItem:()=>{}}
function load(file,deps={}){const x=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'..',file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.equal(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const module={exports:{}};vm.runInNewContext(x.outputText,{module,exports:module.exports,localStorage,TextEncoder,AbortController,require:id=>{if(!Object.hasOwn(deps,id) && Object.hasOwn(require('./current.cjs'),id))return require('./current.cjs')[id];if(id.endsWith('privacyVault.js'))return {protectedGet:k=>localStorage.getItem(k),protectedSet:(k,v)=>localStorage.setItem(k,v),securityLog:()=>{}};if(!(id in deps))throw Error(id);return deps[id]}});return module.exports}
let mode='ok',calls=[]
const api={streamMessage:async function*(key,body,signal,tag){const input=body.messages[0].content;calls.push({system:body.system,input});assert.equal(tag.kind,'memory-summary');const sections=input.split(/(?=^【来源 R[0-9.]+】$)/m).filter(Boolean);let text=sections.map(part=>{const i=part.indexOf('\n'),header=part.slice(0,i),raw=part.slice(i+1).trim();return header+'\n'+(mode==='thin'?'一句话':raw.slice(0,Math.ceil(raw.length*.4)))}).join('\n\n');if(mode==='missing')text='遗漏全部来源';yield {type:'content_block_delta',delta:{type:'text_delta',text}};yield {type:'message_delta',delta:{stop_reason:'end_turn'}};yield {type:'message_stop'}}}
const reply=load('src/services/chat/reply.ts'),context=load('src/services/chat/context.ts',{'../memory.js':{useMemory:{getState:()=>({coreAnchors:[]})}},'./recall.js':{recallRounds:()=>[]},'./reply.js':reply})
const summary=load('src/services/chat/memorySummary.ts',{'../api/client.js':api,'./branches.js':{getVisibleMessages:s=>s.messages},'./reply.js':reply})
const c=load('src/services/chat/compaction.ts',{'../api/client.js':api,'./context.js':context,'./memorySummary.js':summary,'./reply.js':reply})
const v=load('src/services/chat/compactionVersions.ts',{'./compaction.js':c})
const round=i=>[{id:'u'+i,role:'user',content:`第${i}轮的经历：`+'甲'.repeat(1000),createdAt:i*1000,files:[]},{id:'a'+i,role:'assistant',createdAt:i*1000+1,status:'done',stopReason:'end_turn',prefix:true,blocks:[{type:'text',text:'乙'.repeat(1000)}]}]
const rounds=Array.from({length:10},(_,i)=>round(i+1)), history=rounds.flat(), signal=new AbortController().signal
const original=JSON.stringify(history)
;(async()=>{
 assert.equal(c.compactionProfile(), 'detail'); assert.equal(c.getKeepTokens(),450000);assert.equal(c.getKeepTokens({compactionProfile:'balanced'}),300000)
 assert.ok(c.compactionBatches(rounds,'detail').every(g=>g.length<=6));assert.ok(c.compactionBatches(rounds,'balanced').every(g=>g.length<=12))
 const first=await c.summarizeRounds('fake',undefined,rounds.slice(0,2),signal);assert.equal(first.msgIds.length,2);assert.ok(calls.every(x=>Buffer.byteLength(x.input)<=12000));assert.ok(calls[0].system.includes('35%～60%'))
 const next=await c.summarizeRounds('fake',first,rounds.slice(2,4),signal);assert.equal(next.msgIds.length,4);assert.equal(JSON.stringify(first.blocks[0]),JSON.stringify(next.blocks[0]))
 for(const failure of ['missing','thin']){mode=failure;await assert.rejects(()=>c.summarizeRounds('fake',first,rounds.slice(4,5),signal),/摘要来源不完整|摘要细节量不足/);assert.equal(JSON.stringify(history),original);assert.equal(first.msgIds.length,2)}
 mode='ok';calls=[];const manual=await c.summarizeRounds('fake',undefined,rounds.slice(5,7),signal,'balanced');assert.ok(calls[0].system.includes('20%～40%'))
 const session={id:'s',title:'我的聊天',messages:history,compaction:first,manualCompaction:manual,contextCompress:2,safeManualRequested:true,manualTargetIds:manual.msgIds,manualTargetReplyIds:manual.blocks.flatMap(b=>b.replyIds),contextExcluded:['u10'],compactionProfile:'detail'}
 const latest={...session,compaction:next,compactionVersions:v.appendCompactionVersion(session,'自动压缩前'),messages:[...history,...round(11)],title:'新标题'}
 const current=latest.messages
 const rolled=v.rollbackCompactionVersion(latest,0,current)
 assert.equal(rolled.messages,current);assert.equal(rolled.title,'新标题');assert.equal(rolled.compactionPaused,true);assert.deepEqual(Array.from(rolled.compaction.msgIds),['u1','u2']);assert.equal(c.validManualCompaction(rolled,c.withoutCompacted(current,rolled.compaction)).msgIds.length,2);assert.equal(rolled.contextExcluded,latest.contextExcluded);assert.equal(rolled.compactionVersions.length,0)
 const restored=v.restoreAllCompaction(latest,current);assert.equal(restored.messages,current);assert.equal(restored.compaction,undefined);assert.equal(restored.manualCompaction,undefined);assert.equal(restored.safeManualRequested,false);assert.equal(restored.compactionPaused,true);assert.equal(c.manualRounds(current,restored).length,0);assert.equal(restored.compactionVersions.length,2)
 const one=v.restoreCompactionBlock(latest,'auto',0,current);assert.ok(one.compaction);assert.ok(!one.compaction.msgIds.includes('u1'));assert.ok(one.compaction.msgIds.includes('u4'));assert.equal(one.manualCompaction.msgIds.length,2);assert.equal(one.compactionPaused,true)
 const manualOne=v.restoreCompactionBlock(latest,'manual',0,current);assert.ok(manualOne.compaction);assert.equal(c.manualRounds(current,manualOne).length,manualOne.manualCompaction?.msgIds.length??0)
 // A stale version never reintroduces edited/deleted/protected/excluded source material.
 const changed=current.map(x=>x.id==='a1'?{...x,blocks:[{type:'text',text:'edited'}]}:x).filter(x=>!['u6','a6'].includes(x.id))
 const stale=v.rollbackCompactionVersion({...latest,contextExcluded:['u2'],compactionProtectedIds:['u7']},0,changed)
 assert.equal(stale.compaction,undefined);assert.equal(stale.manualCompaction,undefined);assert.equal(stale.safeManualRequested,false);assert.equal(stale.compactionPaused,true)
 let many=latest;for(let i=0;i<10;i++)many={...many,compactionVersions:v.appendCompactionVersion(many,'test')};assert.equal(many.compactionVersions.length,5)
 const store=fs.readFileSync(path.resolve(__dirname,'../src/services/chat/store.ts'),'utf8');assert.ok(/automatic\s*&&\s*!current\.compactionPaused/.test(store));assert.ok(store.includes('compactionVersions:appendCompactionVersion(current,'));assert.ok(store.includes('...compressionFields(next)'));assert.equal(JSON.stringify(history),original)
 console.log('PASS detail/rollback: per-source missing/thin rejected, profiles, independent old blocks, last/all/block restore, new conversation retained, source validation, pause, bounded versions')
})().catch(e=>{console.error(e);process.exitCode=1})
