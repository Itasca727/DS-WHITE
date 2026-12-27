const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const {webcrypto}=require('node:crypto')
const storage=new Map(),localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)}
const create=init=>{let state=init();return {getState:()=>state,setState:p=>{state={...state,...p}}}}
let seq=0;const createId=()=>`test-${++seq}`
function load(file,deps={}){const out=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'..',file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});assert.equal(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const module={exports:{}};vm.runInNewContext(out.outputText,{module,exports:module.exports,localStorage,TextEncoder,crypto:webcrypto,require:id=>{if(!Object.hasOwn(deps,id) && Object.hasOwn(require('./current.cjs'),id))return require('./current.cjs')[id];if(id.endsWith('privacyVault.js'))return {protectedGet:k=>localStorage.getItem(k),protectedSet:(k,v)=>localStorage.setItem(k,v),securityLog:()=>{}};if(!(id in deps))throw Error(id);return deps[id]}});return module.exports}
const lib=load('src/services/memoryLibrary.ts',{zustand:{create},'../utils/id.js':{createId}})
const reply=load('src/services/chat/reply.ts')
const context=load('src/services/chat/context.ts',{'../memory.js':{useMemory:{getState:()=>({coreAnchors:[]})}},'./recall.js':{recallRounds:()=>[]},'./reply.js':reply})
const diag=load('src/services/api/cacheDiagnostics.ts',{zustand:{create}})
let calls=[],fail=false
const smart=load('src/services/chat/smartMemory.ts',{'../memoryLibrary.js':lib,'./reply.js':reply,'../api/client.js':{streamMessage:async function*(key,body,signal,tag){calls.push({key,body,tag});if(fail===true)throw Error('network');const candidate=JSON.parse(body.messages[0].content).items.find(x=>x.text.includes('十六岁'));yield {type:'content_block_delta',delta:{type:'text_delta',text:JSON.stringify(candidate?(fail==='invalid'?[candidate.id,'fabricated-id']:[candidate.id]):[])}};yield {type:'message_delta',delta:{stop_reason:'end_turn'}};yield {type:'message_stop'}}}})
const id='a',g=lib.privateLibraryId(id),other=lib.privateLibraryId('b'),data=()=>lib.useMemoryLibrary.getState()
const add=(text,tier='archive',group=g)=>{lib.saveMemoryEntry(text,'manual',undefined,group,tier);return data().entries.at(-1).id}
lib.setLibraryEnabled(true)
const core=add('核心设定不变','core'),school=add('十六岁参加辩论比赛 #校园经历'),tag=add('得到银色奖牌 #校园经历'),sea=add('海边灯塔旅行'),persona=add('用户：今天好累。\n助手：慢慢讲，我听着。','persona'),otherId=add('十六岁秘密','archive',other)
const snap=(q,r='',ids=[],pins=[],all=false)=>lib.snapshotArchive(data(),id,q,r,ids,pins,all)
assert.ok(snap('高中经历').entries.some(e=>e.id===school))
assert.ok(snap('那件事呢？','十六岁参加辩论').entries.some(e=>e.id===school))
assert.ok(snap('辩论比赛').entries.some(e=>e.id===tag))
assert.ok(!snap('高中经历').entries.some(e=>e.id===otherId))
assert.ok(snap('今天好累').entries.some(e=>e.id===persona))
assert.ok(snap('无关','',[],[sea]).entries.some(e=>e.id===sea&&e.reason==='手动指定'))
assert.ok(snap('无关','',[],[],true).entries.some(e=>e.id===sea))
lib.pinMemory(id,sea,true);assert.ok(lib.memoryPreference(data(),id).pinned.includes(sea));lib.consumeMemoryPins(id,[sea]);assert.ok(!lib.memoryPreference(data(),id).pinned.includes(sea))
const archivedPersona=snap('今天好累');lib.setAnchorPersona(id,persona,true);assert.equal(lib.fixedPersonaEntries(data(),id)[0].id,persona);assert.ok(!snap('今天好累').entries.some(e=>e.id===persona));assert.ok(!lib.archiveAuthorizer(data(),id)(archivedPersona).entries.some(e=>e.id===persona))
lib.setMemoryPreference(id,{injection:'natural',retrieval:'smart'});assert.equal(lib.memoryPreference(data(),id).injection,'natural');assert.equal(lib.memoryPreference(load('src/services/memoryLibrary.ts',{zustand:{create},'../utils/id.js':{createId}}).useMemoryLibrary.getState(),id).retrieval,'smart')
const u=(i,content)=>({id:`u${i}`,role:'user',createdAt:i,content,files:[]}),a=(i,text,archive)=>({id:`a${i}`,role:'assistant',createdAt:i,status:'done',prefix:true,blocks:[{type:'text',text}],memoryArchive:archive,latestReminder:'固定提醒'})
const history=[];for(let i=0;i<500;i++)history.push(u(i,'原始问题'+i+'甲'.repeat(300)),a(i,'原始回复'+i+'乙'.repeat(300)))
const original=JSON.stringify(history),base='该助手为DeepSeek，由深度求索公司创造。'
const body=(mode,h,q,s,summary='')=>{const auth=lib.archiveAuthorizer(data(),id);return context.buildMemoryAwareRequest(base,h,q,undefined,false,'固定提醒',undefined,mode,lib.memoryLibraryStaticSystem(data(),id),summary,{opening:lib.fixedPersonaText(lib.fixedPersonaEntries(data(),id)),previous:r=>lib.archiveSnapshotText(auth(r.memoryArchive)),current:lib.archiveSnapshotText(auth(s))})}
;(async()=>{
 const candidates=lib.dynamicMemoryEntries(data(),id);const result=await smart.smartSelect('fake',candidates,'过去的回忆','',new AbortController().signal,id)
 assert.ok(result.ids.includes(school));assert.ok(!result.ids.includes('fabricated-id'));assert.ok(calls.every(c=>c.tag.kind==='auxiliary'&&c.body.model==='deepseek-flash'));assert.ok(calls.length<=2);assert.ok(calls.every(c=>!JSON.stringify(c.body).includes('十六岁秘密')))
 fail='invalid'
 const invalid=await smart.smartSelect('fake',candidates,'过去的回忆','',new AbortController().signal,id)
 assert.equal(invalid.status,'failed')
 assert.equal(invalid.ids.length,0)
 assert.ok(invalid.fallbackIds.includes(school))
 fail=true;const fallback=await smart.smartSelect('fake',candidates,'过去的回忆','',new AbortController().signal,id);assert.equal(fallback.status,'failed');assert.ok(fallback.fallbackIds.includes(school));assert.equal(fallback.calls,1)
 assert.ok(smart.smartBatches(candidates,'"'.repeat(5000),'\\'.repeat(5000)).every(b=>new TextEncoder().encode(b.input).length<=16000))
 assert.doesNotMatch(smart.recentMemoryContext([u(1,'私密排除'),a(1,'私密答案'),u(2,'校园线索'),a(2,'学校经历')],new Set(['u1'])),/私密/)
 for(const mode of ['standard','natural','pure']){
  const q1=u(500,'高中经历'),s1=snap(q1.content),b1=body(mode,history,q1,s1,'固定压缩摘要')
  const q2=u(501,'海边灯塔'),s2=snap(q2.content),h2=[...history,q1,a(500,'回答一',s1)],b2=body(mode,h2,q2,s2,'固定压缩摘要')
  assert.equal(b1.system,b2.system);assert.equal(JSON.stringify(b2.messages.slice(0,b1.messages.length)),JSON.stringify(b1.messages));assert.equal(JSON.stringify(history),original)
  const diff=diag.compareSignatures(await diag.requestSignature(b1),await diag.requestSignature(b2));assert.equal(diff.commonMessages,b1.messages.length);assert.equal(diff.systemChanged,false)
  if(mode==='pure'){assert.equal(b1.system,base);assert.doesNotMatch(JSON.stringify(b1.messages),/十六岁|核心设定|慢慢讲|固定压缩摘要/)}
  else {assert.match(b1.messages.at(-1).content,/十六岁/);assert.match(b2.messages.at(-1).content,/海边灯塔/);assert.match(JSON.stringify(b1.messages[1]),/慢慢讲/);assert.doesNotMatch(b1.system,/慢慢讲|十六岁/);if(mode==='natural'){assert.equal(b1.system,base);assert.match(JSON.stringify(b1.messages[1]),/核心设定|固定压缩摘要/)}else assert.match(b1.system,/核心设定|固定压缩摘要/)}
  // Even first-turn history (opening appears in first question) must be replayed identically.
  const first=body(mode,[],q1,s1,'固定压缩摘要'),next=body(mode,[q1,a(500,'回答一',s1)],q2,s2,'固定压缩摘要');assert.equal(JSON.stringify(next.messages.slice(0,first.messages.length)),JSON.stringify(first.messages))
 }
 // Explicit opt-out and deletion intentionally invalidate prior injected material, never leak another library.
 const s1=snap('高中经历');lib.toggleMemoryEntry(school,false);assert.ok(!lib.archiveAuthorizer(data(),id)(s1).entries.some(e=>e.id===school));assert.throws(()=>lib.bindMemoryLibrary(id,other),/专属库不可绑定/);const shared=lib.createMemoryLibrary('共享测试');const sharedId=add('共享历史', 'archive',shared);lib.bindMemoryLibrary(id,shared);const sharedSnap=snap('共享历史');assert.ok(sharedSnap.entries.some(e=>e.id===sharedId));lib.bindMemoryLibrary(id,g);assert.ok(!lib.archiveAuthorizer(data(),id)(sharedSnap).entries.some(e=>e.id===sharedId));assert.equal(lib.fixedPersonaEntries(data(),id).length,1)
 lib.setLibraryEnabled(false);assert.equal(lib.memoryLibraryStaticSystem(data(),id),'');assert.equal(snap('高中经历').entries.length,0)
 console.log('PASS V7: concepts, recent context, tag links, persona, pin, all, stable opening, opt-in official API screening/fallback, separated cache tags, pure/standard/natural 500-round and first-turn prefix stability, isolation/revocation')
})().catch(e=>{console.error(e);process.exitCode=1})
