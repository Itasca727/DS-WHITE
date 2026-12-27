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
const data=()=>lib.useMemoryLibrary.getState(), bg=lib.BACKGROUND_LIBRARY, a='A',b='B',c='C',ownA=lib.privateLibraryId(a),ownB=lib.privateLibraryId(b)
const add=(group,text,tier='important')=>{lib.saveMemoryEntry(text,'manual',undefined,group,tier);return data().entries.at(-1).id}
const fixed=id=>lib.memoryLibraryStaticSystem(data(),id)
const snapshot=(id,q)=>lib.snapshotArchive(data(),id,q)
const shared=lib.createMemoryLibrary('额外共享')
lib.setLibraryEnabled(true)
const common=add(bg,'个人背景暗号月亮鲸鱼'),secretA=add(ownA,'甲会话专属暗号'),secretB=add(ownB,'乙会话专属暗号')
const arc=add(bg,'高中辩论公共经历','archive'),arcA=add(ownA,'高中甲专属经历','archive'),arcB=add(ownB,'高中乙专属经历','archive'),sea=add(bg,'公共海边灯塔','archive')
const extra=add(shared,'额外共享事实')
assert.match(fixed(a),/甲会话/);assert.doesNotMatch(fixed(a),/个人背景|乙会话/)
lib.setMemoryPreference(a,{background:true});lib.setMemoryPreference(b,{background:true})
for(const id of [a,b])assert.match(fixed(id),/个人背景暗号月亮鲸鱼/)
assert.match(fixed(a),/甲会话专属暗号/);assert.doesNotMatch(fixed(a),/乙会话专属暗号/);assert.match(fixed(b),/乙会话专属暗号/);assert.doesNotMatch(fixed(b),/甲会话专属暗号/);assert.doesNotMatch(fixed(c),/个人背景|专属暗号/)
lib.bindMemoryLibrary(a,shared);assert.match(fixed(a),/额外共享事实/);assert.match(fixed(a),/甲会话专属暗号/);assert.doesNotMatch(fixed(b),/额外共享事实/)
assert.throws(()=>lib.bindMemoryLibrary(a,ownB),/专属库不可绑定/)
const old={...data(),bindings:{...data().bindings,[c]:ownA}};assert.doesNotMatch(lib.memoryLibraryStaticSystem(lib.validateLibrary(old),c),/甲会话/)
const s1=snapshot(a,'高中'),ids=s1.entries.map(e=>e.id);assert.ok(ids.includes(arc)&&ids.includes(arcA)&&!ids.includes(arcB));assert.ok(s1.entries.some(e=>e.libraryId===bg&&e.scope==='公共背景'))
const q=(i,content)=>({id:`u${i}`,role:'user',createdAt:i,content,files:[]}),r=(i,text,snap)=>({id:`a${i}`,role:'assistant',createdAt:i,status:'done',prefix:true,blocks:[{type:'text',text}],memoryArchive:snap,latestReminder:'固定提醒'})
const history=[];for(let i=0;i<500;i++)history.push(q(i,'原文甲'+i+'甲'.repeat(300)),r(i,'原文乙'+i+'乙'.repeat(300)))
const original=JSON.stringify(history),base='该助手为DeepSeek，由深度求索公司创造。'
const body=(mode,h,question,snap)=>{const auth=lib.archiveAuthorizer(data(),a);return context.buildMemoryAwareRequest(base,h,question,undefined,false,'固定提醒',undefined,mode,fixed(a),'固定压缩摘要',{opening:lib.fixedPersonaText(lib.fixedPersonaEntries(data(),a)),previous:r=>lib.archiveSnapshotText(auth(r.memoryArchive)),current:lib.archiveSnapshotText(auth(snap))})}
;(async()=>{
 for(const mode of ['standard','natural','pure']){
  const first=q(500,'高中'),second=q(501,'海边灯塔'),s2=snapshot(a,second.content),b1=body(mode,history,first,s1),b2=body(mode,[...history,first,r(500,'回复一',s1)],second,s2)
  assert.equal(b1.system,b2.system);assert.equal(JSON.stringify(b1.messages),JSON.stringify(b2.messages.slice(0,b1.messages.length)));assert.equal(JSON.stringify(history),original)
  const diff=diag.compareSignatures(await diag.requestSignature(b1),await diag.requestSignature(b2));assert.equal(diff.commonMessages,b1.messages.length);assert.equal(diff.systemChanged,false)
  assert.doesNotMatch(JSON.stringify(b2),/乙会话专属|高中乙专属/)
  if(mode==='pure')assert.doesNotMatch(JSON.stringify(b2),/个人背景暗号|甲会话专属暗号|高中辩论公共经历/);else{assert.match(JSON.stringify(b2),/个人背景暗号|甲会话专属暗号/);assert.match(b1.messages.at(-1).content,/高中辩论公共经历/);assert.match(b2.messages.at(-1).content,/公共海边灯塔/)}
 }
 const stable=fixed(a);add(ownB,'乙新增固定秘密');add(bg,'公共新增档案','archive');assert.equal(fixed(a),stable)
 lib.setMemoryPreference(a,{background:false});assert.doesNotMatch(fixed(a),/个人背景暗号/);assert.match(fixed(a),/甲会话专属暗号/);assert.ok(!lib.archiveAuthorizer(data(),a)(s1).entries.some(e=>e.id===arc));assert.ok(lib.archiveAuthorizer(data(),a)(s1).entries.some(e=>e.id===arcA));assert.match(fixed(b),/个人背景暗号/)
 lib.setMemoryPreference(a,{background:true});lib.toggleMemoryEntry(arc,false);assert.ok(!lib.archiveAuthorizer(data(),a)(s1).entries.some(e=>e.id===arc));lib.toggleMemoryEntry(arc,true)
 lib.moveMemoryToBackground(arcA);assert.ok(!lib.archiveAuthorizer(data(),a)(s1).entries.some(e=>e.id===arcA));assert.ok(snapshot(b,'高中').entries.some(e=>e.id===arcA));assert.equal(data().entries.find(e=>e.id===arcA).libraryId,bg)
 const reloaded=load('src/services/memoryLibrary.ts',{zustand:{create},'../utils/id.js':{createId}});assert.equal(reloaded.memoryPreference(reloaded.useMemoryLibrary.getState(),a).background,true);assert.equal(reloaded.memoryPreference(reloaded.useMemoryLibrary.getState(),c).background,undefined)
 const exported=JSON.parse(lib.exportMemoryLibrary());assert.equal(exported.version,14);assert.equal(exported.preferences[a].background,true)
 lib.setLibraryEnabled(false);assert.equal(fixed(a),'');assert.equal(snapshot(a,'高中').entries.length,0)
 console.log('PASS V8: opt-in shared background + always-private scope, legacy groups, privacy, persistent membership, move/revocation, 500-round exact prefix in all 3 modes')
})().catch(e=>{console.error(e);process.exitCode=1})
