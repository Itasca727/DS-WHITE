// Actual production modules, mocked API. No real keys or paid requests.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const localStorage={getItem:()=>null,setItem:()=>{}}
function load(file,deps={}){const x=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'..',file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.equal(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const module={exports:{}};vm.runInNewContext(x.outputText,{module,exports:module.exports,localStorage,TextEncoder,AbortController,require:id=>{if(!Object.hasOwn(deps,id) && Object.hasOwn(require('./current.cjs'),id))return require('./current.cjs')[id];if(id.endsWith('privacyVault.js'))return {protectedGet:k=>localStorage.getItem(k),protectedSet:(k,v)=>localStorage.setItem(k,v),securityLog:()=>{}};if(!(id in deps))throw Error(id);return deps[id]}});return module.exports}
let calls=[],mode='ok',failAt=0
const client={streamMessage:async function*(key,body,signal,tag){assert.equal(tag.kind,'memory-summary');const input=body.messages[0].content;calls.push(input);assert.ok(Buffer.byteLength(input)<=22000);if(mode==='split'){mode='ok';throw Error('user input too long, exceeds max 32768 tokens')}if(mode==='network'&&calls.length===failAt)throw Error('network failure');const parts=input.split(/(?=^【来源 R[0-9.]+】$)/m).filter(Boolean);const text=parts.map(part=>{const i=part.indexOf('\n'),head=part.slice(0,i),body=part.slice(i+1).trim();return head+'\n'+body.slice(0,Math.max(1,Math.ceil(body.length*.38)))}).join('\n\n');yield {type:'content_block_delta',delta:{type:'text_delta',text}};if(mode==='interrupted')return;yield {type:'message_delta',delta:{stop_reason:mode==='refusal'?'refusal':mode==='limit'?'max_tokens':'end_turn'}};yield {type:'message_stop'}}}
const reply=load('src/services/chat/reply.ts')
const context=load('src/services/chat/context.ts',{'../memory.js':{useMemory:{getState:()=>({coreAnchors:[]})}},'./recall.js':{recallRounds:()=>[]},'./reply.js':reply})
const summary=load('src/services/chat/memorySummary.ts',{'../api/client.js':client,'./branches.js':{getVisibleMessages:s=>s.messages},'./reply.js':reply})
const c=load('src/services/chat/compaction.ts',{'../api/client.js':client,'./context.js':context,'./memorySummary.js':summary,'./reply.js':reply})
const recall=load('src/services/chat/compactionRecall.ts',{'./compaction.js':c,'./reply.js':reply})
const u=(i,text,files=[])=>({id:'u'+i,role:'user',createdAt:i*1000,content:text,files})
const a=(i,text)=>({id:'a'+i,role:'assistant',createdAt:i*1000+1,status:'done',prefix:true,stopReason:'end_turn',blocks:[{type:'text',text}]})
const round=(i,text='甲'.repeat(9000))=>[u(i,text),a(i,'回复'+i+'乙'.repeat(9000))]
const history=[round(1,'开头'+'甲'.repeat(5000)+'高中辩论比赛珍贵原话'+'丙'.repeat(4000)),round(2),round(3)]
const raw=history.flat(),signal=new AbortController().signal
const original=JSON.stringify(raw)
;(async()=>{
 const old={text:'旧截断摘要',msgIds:['u1'],coveredTokens:100,createdAt:1,fallback:true}
 assert.equal(c.validCompaction({compaction:old},raw),undefined)
 const legacy={contextCompress:2};assert.equal(c.manualRounds(raw,legacy).length,0)
 const config={safeManualRequested:true,contextCompress:2,manualTargetIds:['u1','u2'],manualTargetReplyIds:['a1','a2']}
 assert.equal(c.manualRounds([...raw,...round(4)],config).length,2)
 assert.equal(c.manualRounds(raw,{...config,compactionProtectedIds:['u1']}).length,1)
 assert.equal(c.canCompactRound([u(4,'附件',[{}]),a(4,'回复')]),false)
 calls=[];mode='split';const first=await c.summarizeRounds('fake',undefined,[history[0]],signal)
 assert.ok(calls.length>2);assert.ok(calls.join('').includes('高中辩论比赛珍贵原话'));assert.ok(calls.join('').includes('回复1'));assert.equal(first.msgIds.length,1);assert.ok(first.blocks.length===1);assert.equal(JSON.stringify(raw),original)
 const saved=JSON.stringify(first.blocks[0]);calls=[];const second=await c.summarizeRounds('fake',first,[history[1]],signal);assert.equal(JSON.stringify(second.blocks[0]),saved);assert.ok(!calls.join('').includes(first.text));assert.equal(second.msgIds.length,2)
 assert.equal(c.withoutCompacted(raw,second).length,2)
 const valid=c.validCompaction({compaction:second,contextExcluded:['u1']},raw);assert.deepEqual(Array.from(valid.msgIds),['u2'])
 const changed=[raw[0],{...raw[1],blocks:[{type:'text',text:'同ID但修改了'}]},...raw.slice(2)];assert.deepEqual(Array.from(c.validCompaction({compaction:second},changed).msgIds),['u2'])
 for(const failure of ['network','interrupted','refusal','limit']){calls=[];mode=failure;failAt=2;await assert.rejects(()=>c.summarizeRounds('fake',first,[history[1],history[2]],signal));assert.equal(JSON.stringify(first.blocks[0]),saved);assert.equal(JSON.stringify(raw),original)}
 mode='ok';const set=new Set(second.msgIds),snap=recall.selectCompactionRecall(raw,set,'高中辩论比赛',{});assert.ok(snap.length);assert.match(snap[0].text,/高中辩论比赛珍贵原话/);assert.ok(snap.every(item=>item.text.length<=3000) && snap.reduce((sum,item)=>sum+item.text.length,0)<=9600);assert.equal(recall.selectCompactionRecall(raw,set,'高中辩论比赛',{compactionRecallEnabled:false}).length,0);assert.equal(recall.compactionRecallAuthorizer(raw,set,{contextExcluded:['u1']})(snap).length,0)
 // Pending manual settings cannot cause old direct truncation; actual recall snapshots remain an append-only prefix.
 const plain=context.buildRequestMessages(raw,u(10,'hello'),undefined,false,undefined,{contextCompress:2});assert.equal(plain.messages.length,7)
 const live=c.withoutCompacted(raw,second),q1=u(10,'高中辩论比赛'),a1={...a(10,'回答'),compactionRecall:snap},auth=recall.compactionRecallAuthorizer(raw,set,{})
 const prev=r=>recall.compactionRecallText(auth(r.compactionRecall)),current=recall.compactionRecallText(snap)
 const b1=context.buildRequestMessages(live,q1,undefined,false,undefined,undefined,{previous:prev,current})
 const b2=context.buildRequestMessages([...live,q1,a1],u(11,'其他话题'),undefined,false,undefined,undefined,{previous:prev,current:''})
 assert.equal(JSON.stringify(b2.messages.slice(0,b1.messages.length)),JSON.stringify(b1.messages));assert.equal(JSON.stringify(raw),original)
 console.log('PASS safe compaction: complete batches, oversized split, no original mutation, refusal/interruption/failure rollback, stable prior blocks, protected/edited/excluded source, legacy safety, raw recall and stable request prefix')
})().catch(e=>{console.error(e);process.exitCode=1})
