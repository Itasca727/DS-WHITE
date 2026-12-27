// Actual budget modules; all usage values below are synthetic. No network or API key.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript')
const root=process.env.WHITE_BUDGET_ROOT||path.resolve(__dirname,'../src/services/api')
function load(name,deps={}){const x=ts.transpileModule(fs.readFileSync(path.join(root,name+'.ts'),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});assert.equal(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const m={exports:{}};vm.runInNewContext(x.outputText,{module:m,exports:m.exports,require:id=>{if(!(id in deps))throw Error(id);return deps[id]}});return m.exports}
const b=load('requestBudget'),w=load('windowBudget',{'./requestBudget.js':b});let n=0
const check=(v,msg)=>{assert.ok(v,msg);n++};const eq=(a,b,msg)=>{assert.equal(a,b,msg);n++}
const mk=(messages=[],system='该助手为DeepSeek，由深度求索公司创造。')=>({model:'deepseek-flash',system,messages,thinking:{type:'disabled'},safety_check:{level:'high'},tools:[]})
const text={role:'user',content:'甲'.repeat(5000)}
const file=(type,id)=>({type,source:{type:'file',file_id:id}})
const doc={id:'local',serverId:'private-doc-123',size:1600000,mimeType:'application/pdf',name:'secret.pdf'}
const docs=mk([text,{role:'user',content:[file('document',doc.serverId)]}])
const plain=mk([text]);const config=w.windowConfig({injection:'standard',retrieval:'local'},true,true,['library-secret']);const scope='a'
const evidence=(body,files=[])=>w.windowEvidence(body,b.measureRequest(body),files,config)
const e=evidence(docs,[doc]),p=evidence(plain);const frozen=JSON.stringify(docs)
const row=(ev,body,extra={})=>({kind:'chat',scope,model:'deepseek-flash',status:'complete',at:1,budget:b.measureRequest(body),windowEvidence:ev,runtimeTools:false,...extra})
eq(w.firstInputCount({input_tokens:Number.MAX_SAFE_INTEGER,cache_creation_input_tokens:1,cache_read_input_tokens:0}),undefined)
eq(w.firstInputCount({input_tokens:20,cache_creation_input_tokens:2,cache_read_input_tokens:78,output_tokens:0}),100)
eq(w.firstInputCount({input_tokens:20,cache_creation_input_tokens:-2,cache_read_input_tokens:78}),undefined)
eq(w.documentAllowance(doc),400000)
eq(w.documentAllowance(),32768)
const d=w.assessWindow(e,[],scope);check(d.high>d.estimated&&d.opaqueEstimate===400000);check(!JSON.stringify(e).includes(doc.serverId)&&!JSON.stringify(e).includes(doc.name)&&!config.includes('library-secret'))
const large=w.assessWindow(evidence(mk([{role:'user',content:[file('document',doc.serverId)]}]),[{...doc,size:5000000}]),[],scope);check(large.blocked)
const img=w.assessWindow(evidence(mk([text,{role:'user',content:[file('image','img-secret')]}])),[],scope);eq(img.opaqueEstimate,1024)
const page={role:'assistant',content:[{type:'web_fetch_tool_result',kind:'read_link',tool_use_id:'private-page',signature:'a'.repeat(100000),content:{type:'web_fetch_result'}}]};const pageEv=evidence(mk([text,page]));eq(pageEv.webpages,1);check(w.assessWindow(pageEv,[],scope).opaqueEstimate>=37500);check(!JSON.stringify(pageEv).includes('private-page')&&!JSON.stringify(pageEv).includes('a'.repeat(100)))
const observed=row(e,docs,{firstInputTokens:220000,runtimeTools:true,usage:{prompt_tokens:2200000}});const matched=w.assessWindow(e,[observed],scope);eq(matched.matched,1);check(matched.estimated<300000&&matched.high<500000,'first inference, not 2.2M cumulative');check(matched.estimated>=220000)
const noFirst={...observed,firstInputTokens:undefined};eq(w.assessWindow(e,[noFirst],scope).matched,0)
const wrong={...observed,scope:'other'};eq(w.assessWindow(e,[wrong],scope).matched,0)
const different={...e,group:'different'};eq(w.assessWindow(different,[observed],scope).matched,0)
const duplicate=evidence(mk([text,{role:'user',content:[file('document',doc.serverId),file('document',doc.serverId)]}]),[doc]);eq(Object.keys(duplicate.opaque).length,2);const next=w.assessWindow(duplicate,[observed],scope);check(next.opaqueEstimate>=matched.opaqueEstimate+400000)
const replaced=evidence(mk([text,{role:'user',content:[file('document','another')]}]),[{...doc,serverId:'another'}]);eq(w.assessWindow(replaced,[observed],scope).matched,0)
const sample=row(p,plain,{firstInputTokens:Math.round(p.visible*1.3)});let result=w.assessWindow(p,[sample,sample,sample],scope);check(result.calibrated&&result.samples===3&&Math.abs(result.factor-1.3)<.01);eq(w.assessWindow(p,[sample,sample,{...sample,scope:'other'}],scope).calibrated,false)
const old=row(e,docs,{windowEvidence:undefined,usage:{prompt_tokens:900000},runtimeTools:false});result=w.assessWindow(e,[old],scope);check(result.legacy&&result.blocked);eq(w.assessWindow(e,[{...old,runtimeTools:true}],scope).legacy,false)
const incomplete={...observed,status:'incomplete'};eq(w.assessWindow(e,[incomplete],scope).matched,0)
const titled={...observed,budget:{...observed.budget,title:true}};eq(w.assessWindow(e,[titled],scope).matched,0)
const afterSmart=evidence(mk([{role:'user',content:'甲'.repeat(1500000)}]));check(w.assessWindow(afterSmart,[],scope).blocked,'final assembled input after memory additions')
const continuation=evidence(mk([text,{role:'assistant',content:[{type:'thinking',thinking:'乙'.repeat(5000)},{type:'text',text:'回答'}]}]));check(continuation.visible>p.visible)
eq(JSON.stringify(docs),frozen,'never mutate body');console.log(`PASS ${n} V13 window budget assertions (synthetic usage, real modules; no API)`)
