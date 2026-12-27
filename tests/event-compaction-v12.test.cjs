const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require(process.env.WHITE_TEST_TYPESCRIPT || 'typescript');
const file=process.env.WHITE_EVENT_MODULE||path.resolve(__dirname,'../src/services/chat/eventCompaction.ts');
const out=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});
assert.equal(out.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);
const m={exports:{}};vm.runInNewContext(out.outputText,{module:m,exports:m.exports,AbortController,Error});const c=m.exports;
const part=(i,tokens=500,at=i*1000)=>({value:{i},tokens,bytes:100,at,index:i});
const sig=()=>new AbortController().signal;
(async()=>{let n=0;const check=(v)=>{assert.ok(v);n++};let calls=0;
check(c.planEventBatches([part(1),part(2),part(4)],10000,24).length===2);
check(c.planEventBatches([part(1),part(2,500,3600000)],10000,24).length===2);
check(c.planEventBatches([part(1),part(2),part(3)],210,24).length===2);
let groups=c.planEventBatches(Array.from({length:24},(_,i)=>part(i,30)),12000,24);check(groups.length===1);
let r=await c.runEventBatches([[part(0,25),part(1,30)]],sig(),async()=>{calls++;throw Error('should not call')});check(r.kept===2&&calls===0&&r.calls===0);
r=await c.runEventBatches(groups,sig(),async(g,b)=>{b.take();return g.length});check(r.accepted[0]===24&&r.calls===1);
r=await c.runEventBatches([[part(1)],[part(2)],[part(3)]],sig(),async(g,b)=>{b.take();if(g[0].i===2)throw Error('本批摘要不比原文短');return g[0].i});check(r.accepted.length===2&&r.kept===1&&r.failed===0&&r.calls===3);
r=await c.runEventBatches([[part(1)],[part(2)],[part(3)]],sig(),async(g,b)=>{b.take();if(g[0].i===2)throw Error('摘要未完整结束');return g[0].i});check(r.accepted.length===1&&r.failed===1&&r.deferred===1&&r.calls===2);
r=await c.runEventBatches([[part(1)],[part(2)]],sig(),async(g,b)=>{b.take();return g[0].i},1);check(r.accepted.length===1&&r.deferred===1&&r.calls===1);
r=await c.runEventBatches([[part(1)],[part(2)]],sig(),async(g,b)=>{b.take();b.take();return g[0].i},1);check(r.accepted.length===0&&r.deferred===2&&r.calls===1);
const controller=new AbortController();await assert.rejects(()=>c.runEventBatches([[part(1)]],controller.signal,async()=>{controller.abort();return 1}));n++;
check(c.shortExchangePreserved('抱抱','我在。','用户：抱抱\n助手：我在。'));check(!c.shortExchangePreserved('抱抱','我在。','双方互相安慰'));check(c.shortExchangePreserved('甲'.repeat(81),'我在。','我在。'));
const orig=JSON.stringify(groups);await c.runEventBatches(groups,sig(),async(g,b)=>{b.take();return g.length});check(JSON.stringify(groups)===orig);
console.log(`PASS ${n} local event planner / bounded scheduler / short-exchange checks (mock summarizer; no API)`);
})().catch(e=>{console.error(e);process.exitCode=1});

// Production compaction + recall modules, with a fake streaming API and small dependency stubs.
const root=process.env.WHITE_CORE_ROOT||path.resolve(__dirname,'../src/services/chat');
const sourcePath=(name)=>process.env.WHITE_CORE_ROOT?path.join(root,'new-'+name+'.ts'):path.join(root,name+'.ts');
function loadCore(name,deps){const x=ts.transpileModule(fs.readFileSync(sourcePath(name),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},reportDiagnostics:true});assert.equal(x.diagnostics.filter(d=>d.category===ts.DiagnosticCategory.Error).length,0);const mod={exports:{}};vm.runInNewContext(x.outputText,{module:mod,exports:mod.exports,localStorage:{getItem:()=>null},TextEncoder,AbortController,Error,require:id=>{if(!Object.hasOwn(deps,id) && Object.hasOwn(require('./current.cjs'),id))return require('./current.cjs')[id];if(!(id in deps))throw Error('unknown '+id);return deps[id]}});return mod.exports}
const estimate=s=>Math.ceil(Array.from(s||'').reduce((n,ch)=>n+(/[\u3400-\u9fff]/.test(ch)?0.6:0.35),0));
const reply={getReplyText:a=>a.blocks.map(b=>b.text||'').join(''),getContextRounds:h=>h.filter((m,i)=>m.role==='user'&&h[i+1]?.role==='assistant').map(u=>[u,h[h.indexOf(u)+1]])};
let mode='ok',calls=0;const client={streamMessage:async function*(key,body,signal,tag){calls++;assert.equal(tag.kind,'memory-summary');const input=body.messages[0].content;if(mode==='interrupt'||mode==='partial'&&calls===2)return;const text=mode==='long'?input:input.split(/(?=^【来源 R[0-9.]+】$)/m).map(part=>{const i=part.indexOf('\n');const body=part.slice(i+1);if(body.length<200)return part;return part.slice(0,i+1)+body.slice(0,Math.ceil(body.length*.4))}).join('\n\n');yield {type:'content_block_delta',delta:{type:'text_delta',text:mode==='empty'?'':text}};yield {type:'message_delta',delta:{stop_reason:mode==='refusal'?'refusal':'end_turn'}};yield {type:'message_stop'}}};
const core=loadCore('compaction',{'../api/client.js':client,'./eventCompaction.js':c,'./context.js':{estimateTokens:estimate},'./memorySummary.js':{SUMMARY_INPUT_BYTES:22000,isSummaryTooLong:e=>/too many tokens/.test(e.message),splitText:(s,max)=>{const a=[];let str='';for(const ch of s){if(Buffer.byteLength(str+ch)>max){a.push(str);str=''}str+=ch}if(str)a.push(str);return a}},'./reply.js':reply});
const recall=loadCore('compactionRecall',{'./compaction.js':core,'./reply.js':reply});
const round=(i,u='青山'.repeat(600),a='松林'.repeat(600))=>[{id:'u'+i,role:'user',createdAt:i*3600000,content:u,files:[]},{id:'a'+i,role:'assistant',createdAt:i*3600000+1,status:'done',stopReason:'end_turn',blocks:[{type:'text',text:a}]}];
(async()=>{let checks=0;const check=v=>{assert.ok(v);checks++};const rs=[round(1),round(2),round(3)],history=rs.flat(),raw=JSON.stringify(history);
mode='partial';calls=0;let r=await core.attemptCompaction('fake',undefined,rs,history,sig());check(r.notice.saved===1&&r.notice.failed===1&&r.notice.deferred===1);check(r.next.msgIds.join()==='u1');check(core.withoutCompacted(history,r.next).length===4);check(JSON.stringify(history)===raw);check(r.next.blocks[0].event.from===rs[0][0].createdAt);
const old=r.next,oldText=JSON.stringify(old.blocks[0]);mode='ok';calls=0;r=await core.attemptCompaction('fake',old,rs,history,sig());check(r.next.msgIds.join()==='u1,u2,u3'&&calls===2);check(JSON.stringify(r.next.blocks[0])===oldText);
mode='long';calls=0;r=await core.attemptCompaction('fake',undefined,[rs[0]],history,sig());check(!r.next&&r.notice.kept===1&&r.notice.failed===0);
for(const failure of ['empty','interrupt','refusal']){mode=failure;calls=0;r=await core.attemptCompaction('fake',undefined,rs,history,sig());check(!r.next&&r.notice.failed===1&&r.notice.deferred===2&&calls===1)}
const short=Array.from({length:24},(_,i)=>round(i+10,'抱抱'.repeat(15),'我在。'.repeat(15)));short.forEach((r,i)=>{r[0].createdAt=10000+i*1000;r[1].createdAt=r[0].createdAt+1});mode='ok';calls=0;r=await core.attemptCompaction('fake',undefined,short,short.flat(),sig());check(!r.next&&r.notice.kept===24&&calls===0);
const mixed=[round(50,'抱抱','我在。'),round(51)];mixed[1][0].createdAt=mixed[0][0].createdAt+1000;mixed[1][1].createdAt=mixed[1][0].createdAt+1;mode='ok';r=await core.attemptCompaction('fake',undefined,mixed,mixed.flat(),sig());check(r.next.msgIds.length===2);check(r.next.text.includes('抱抱')&&r.next.text.includes('我在。'));
const valid=core.validateCompaction(r.next,mixed.flat(),{contextExcluded:['u50']});check(!valid);
const allIds=new Set(old.msgIds);const indexed={...old,blocks:old.blocks.map(b=>({...b,text:b.text+'\n候选标签：古典音乐会'}))};indexed.text=indexed.blocks[0].text;const snap=recall.selectCompactionRecall(history,allIds,'古典音乐会',{compaction:indexed});check(snap.length===1&&snap[0].userId==='u1'&&snap[0].text.includes('青山'));check(recall.compactionRecallAuthorizer(history,allIds,{contextExcluded:['u1']})(snap).length===0);check(JSON.stringify(history)===raw);
console.log(`PASS ${checks} actual compaction/recall module assertions (mock API, dependency stubs)`);
})().catch(e=>{console.error(e);process.exitCode=1});
