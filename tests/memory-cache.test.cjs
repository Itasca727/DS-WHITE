const assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm'), path=require('node:path'), ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const {webcrypto}=require('node:crypto')
const storage=new Map(),localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}
const create=init=>{let state=init();return {getState:()=>state,setState:p=>{state={...state,...p}}}}
let seq=0;const createId=()=>`test-${++seq}`
function load(file,deps={},extras={}){const out=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'..',file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.equal(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const module={exports:{}};vm.runInNewContext(out.outputText,{module,exports:module.exports,localStorage,TextEncoder,crypto:webcrypto,require:id=>{if(!Object.hasOwn(deps,id) && Object.hasOwn(require('./current.cjs'),id))return require('./current.cjs')[id];if(id.endsWith('privacyVault.js'))return {protectedGet:k=>localStorage.getItem(k),protectedSet:(k,v)=>localStorage.setItem(k,v),securityLog:()=>{}};if(!(id in deps))throw Error(id);return deps[id]},...extras});return module.exports}
const lib=load('src/services/memoryLibrary.ts',{zustand:{create},'../utils/id.js':{createId}})
const reply=load('src/services/chat/reply.ts')
const context=load('src/services/chat/context.ts',{'../memory.js':{useMemory:{getState:()=>({coreAnchors:[]})}},'./recall.js':{recallRounds:()=>[]},'./reply.js':reply})
const diag=load('src/services/api/cacheDiagnostics.ts',{zustand:{create}})
const sessionId='A', group=lib.privateLibraryId(sessionId), other=lib.privateLibraryId('B')
lib.setLibraryEnabled(true)
lib.saveMemoryEntry('核心人设不变','manual',undefined,group,'core')
lib.saveMemoryEntry('重要约定不变','manual',undefined,group,'important')
lib.saveMemoryEntry('海边灯塔经历','manual',undefined,group,'archive')
lib.saveMemoryEntry('高中辩论经历','manual',undefined,group,'archive')
lib.saveMemoryEntry('其他会话秘密','manual',undefined,other,'archive')
const data=()=>lib.useMemoryLibrary.getState(), auth=()=>lib.archiveAuthorizer(data(),sessionId)
const u=(i,text,files=[])=>({id:`u${i}`,role:'user',createdAt:i,content:text,files})
const a=(i,text,snapshot,reminder)=>({id:`a${i}`,role:'assistant',createdAt:i,status:'done',prefix:true,model:'deepseek-flash',blocks:[{type:'text',text}],memoryArchive:snapshot,latestReminder:reminder})
const reminder='2026-11-25,星期三,中国,Web,中文'
const baseSystem='该助手为DeepSeek，由深度求索公司创造。'
const snapshot=q=>lib.snapshotArchive(data(),sessionId,q)
const body=(history,q,snap,prefix,rem=reminder)=>{const authorize=auth();const built=context.buildRequestMessages(history,q,prefix,false,rem,undefined,{previous:r=>lib.archiveSnapshotText(authorize(r.memoryArchive)),current:lib.archiveSnapshotText(authorize(snap))});return {model:'deepseek-flash',system:[baseSystem,built.system,lib.memoryLibraryStaticSystem(data(),sessionId)].filter(Boolean).join('\n\n'),messages:built.messages,thinking:{type:'disabled'},tools:[],safety_check:{level:'high'}}}
const history=[];for(let i=0;i<500;i++)history.push(u(i,'原始问题'+i+'甲'.repeat(300)),a(i,'原始回复'+i+'乙'.repeat(300),undefined,reminder))
const original=JSON.stringify(history)
const q1=u(500,'海边灯塔'),s1=snapshot(q1.content),b1=body(history,q1,s1)
assert.match(b1.system,/核心人设不变/);assert.doesNotMatch(b1.system,/海边灯塔经历|高中辩论经历/);assert.match(b1.messages.at(-1).content,/海边灯塔经历/)
const h2=[...history,q1,a(500,'回答一',JSON.parse(JSON.stringify(s1)),reminder)]
const q2=u(501,'高中辩论'),s2=snapshot(q2.content),b2=body(h2,q2,s2)
assert.equal(b1.system,b2.system);assert.equal(JSON.stringify(b2.messages.slice(0,b1.messages.length)),JSON.stringify(b1.messages));assert.match(b2.messages.at(-1).content,/高中辩论经历/);assert.doesNotMatch(b2.messages.at(-1).content,/海边灯塔经历|其他会话秘密/);assert.equal(JSON.stringify(history),original)
const b3=body([...h2,q2,a(501,'回答二',s2,reminder)],u(502,'完全不相关'),snapshot('完全不相关'))
assert.equal(b3.system,b2.system);assert.equal(JSON.stringify(b3.messages.slice(0,b2.messages.length)),JSON.stringify(b2.messages))
// New archive/draft updates do not rewrite the system or previously selected records.
lib.saveMemoryEntry('全新档案','manual',undefined,group,'archive');assert.equal(body(h2,q2,s2).system,b2.system);assert.equal(JSON.stringify(body(h2,q2,s2).messages),JSON.stringify(b2.messages))
const cont=body(h2,q2,s2,a(501,'未完成回答',s2,reminder));assert.equal(JSON.stringify(cont.messages.slice(0,-1)),JSON.stringify(b2.messages));assert.equal(cont.messages.at(-1).role,'assistant')
const fileQ=u(600,'高中辩论',[{serverId:'file-1',isImage:true}]);const fileBody=body([],fileQ,snapshot(fileQ.content));assert.equal(fileBody.messages.at(-1).content[0].source.file_id,'file-1');assert.match(fileBody.messages.at(-1).content.at(-1).text,/高中辩论经历/)
const oldArchive=data().entries.find(e=>e.text==='海边灯塔经历');lib.toggleMemoryEntry(oldArchive.id,false);assert.doesNotMatch(JSON.stringify(body(h2,q2,s2).messages),/海边灯塔经历/);lib.toggleMemoryEntry(oldArchive.id,true)
assert.throws(()=>lib.bindMemoryLibrary(sessionId,other),/专属库不可绑定/);const shared=lib.createMemoryLibrary('临时共享');lib.saveMemoryEntry('临时共享档案','manual',undefined,shared,'archive');lib.bindMemoryLibrary(sessionId,shared);const sharedSnap=snapshot('临时共享档案');assert.match(JSON.stringify(body(h2,q2,sharedSnap)),/临时共享档案/);lib.bindMemoryLibrary(sessionId,group);assert.doesNotMatch(JSON.stringify(body(h2,q2,sharedSnap)),/临时共享档案/);assert.match(JSON.stringify(body(h2,q2,sharedSnap)),/核心人设不变|海边灯塔经历/)
lib.setLibraryEnabled(false);const disabled=body(h2,q2,s2);assert.equal(disabled.system,baseSystem);assert.doesNotMatch(JSON.stringify(disabled.messages),/【本轮长期记忆/);lib.setLibraryEnabled(true)
const usage=(miss,hit)=>({input_tokens:miss,cache_read_input_tokens:hit,cache_creation_input_tokens:0,output_tokens:100})
;(async()=>{
 const d=diag.compareSignatures(await diag.requestSignature(b1),await diag.requestSignature(b2));assert.equal(d.systemChanged,false);assert.equal(d.commonMessages,b1.messages.length);assert.match(d.firstChange,/末尾追加/)
 const broken={...b2,system:b2.system+'变化'};assert.equal(diag.compareSignatures(await diag.requestSignature(b1),await diag.requestSignature(broken)).systemChanged,true)
 const edited={...b2,messages:b2.messages.map((m,i)=>i===3?{...m,content:'修改'}:m)};assert.equal(diag.compareSignatures(await diag.requestSignature(b1),await diag.requestSignature(edited)).commonMessages,3)
 // Exercise actual streamMessage with a mocked wire; final delta (not start) is recorded.
 let sent=[]; const events=[{type:'message_start',message:{id:'1',model:'deepseek-flash',usage:usage(100,0)}},{type:'message_delta',delta:{stop_reason:'end_turn',stop_sequence:null},usage:usage(100,9900)},{type:'message_stop'}]
 const client=load('src/services/api/client.ts',{'../../i18n/index.js':{translate:x=>x},'./cacheDiagnostics.js':diag,'./parseEvent.js':{readMessageEvent:x=>x},'./sse.js':{readServerSentEvents:async function*(){for(const e of events)yield {event:e.type,data:JSON.stringify(e)}}}},{__API_ORIGIN__:'https://api.deepseek.com',fetch:async(url,init)=>{sent.push(JSON.parse(init.body));return {ok:true,body:{},headers:{get:()=> 'text/event-stream'}}}})
 for(const [body,tag] of [[b1,{kind:'chat',scope:'A'}],[{...b1,messages:[{role:'user',content:'summary'}]},{kind:'memory-summary'}],[b2,{kind:'chat',scope:'A'}]])for await(const _ of client.streamMessage('fake-key',body,new AbortController().signal,tag)){}
 assert.equal(JSON.stringify(sent[0].messages),JSON.stringify(sent[2].messages.slice(0,sent[0].messages.length)))
 const rows=diag.useCacheDiagnostics.getState().records;assert.equal(rows.length,3);assert.equal(rows[0].diff.commonMessages,b1.messages.length);assert.equal(rows[0].usage.prompt_tokens,10000);assert.equal(diag.cacheTotals(rows,'chat').count,2);assert.equal(diag.cacheTotals(rows,'memory-summary').count,1);assert.equal(diag.cacheTotals(rows,'auxiliary').count,0);assert.equal(diag.cacheTotals(rows,'chat').rate,99);assert.doesNotMatch(storage.get('white:cache-diagnostics:v1'),/fake-key|海边灯塔经历|原始问题/)
 const noUsage=await diag.beginCacheRequest(b2,{kind:'auxiliary'});noUsage('failed');assert.equal(diag.cacheTotals(diag.useCacheDiagnostics.getState().records,'auxiliary').rate,null)
 console.log(`PASS cache: 500 original rounds (${history.reduce((n,m)=>n+(m.content??reply.getReplyText(m)).length,0)} text chars), stable system, ${d.commonMessages} unchanged messages, next-turn archival snapshots, attachment/continue/isolation/revocation, final usage and separated metrics`)
})().catch(e=>{console.error(e);process.exitCode=1})
