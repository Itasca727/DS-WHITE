import type { MemoryEntry } from './memoryLibrary.js'
type Result={scores:Record<string,number>;indexed:number}
let worker:Worker|undefined,seq=0,ready=false,busy=false
export const semanticReady=()=>ready
export function stopSemanticIndex(){worker?.terminate();worker=undefined;ready=false;busy=false}
async function request(entries:MemoryEntry[],build:boolean,query?:string,progress?:(n:number,total:number)=>void,signal?:AbortSignal):Promise<Result>{
 if(busy)throw Error('语义索引正在工作')
 worker??=new Worker(new URL('./semanticWorker.ts',import.meta.url),{type:'module'})
 const w=worker,id=++seq;busy=true
 return new Promise<Result>((resolve,reject)=>{
 let timer:ReturnType<typeof setTimeout>
 const finish=()=>{clearTimeout(timer);w.removeEventListener('message',onMessage);w.removeEventListener('error',onError);signal?.removeEventListener('abort',onAbort);busy=false}
 const fail=(error:string)=>{finish();stopSemanticIndex();reject(Error(error))}
 const onAbort=()=>fail('语义检索已取消')
 const onError=()=>fail('语义模型加载失败')
 const onMessage=(e:MessageEvent)=>{if(e.data?.id!==id)return;if(e.data.error){fail(e.data.error);return}if(typeof e.data.progress==='number'){progress?.(e.data.progress,e.data.total);return}finish();ready=true;resolve(e.data as Result)}
 timer=setTimeout(()=>fail('语义模型超时'),build?20*60_000:8_000)
 w.addEventListener('message',onMessage);w.addEventListener('error',onError);signal?.addEventListener('abort',onAbort,{once:true});if(signal?.aborted){onAbort();return}
 try{w.postMessage({id,entries:entries.map(e=>({id:e.id,text:e.text})),build,query})}catch{fail('语义索引不可用')}
 })
}
export const buildSemanticIndex=(entries:MemoryEntry[],progress?:(n:number,total:number)=>void)=>request(entries,true,undefined,progress)
export async function semanticScores(entries:MemoryEntry[],query:string,signal:AbortSignal):Promise<Record<string,number>|undefined>{
 if(!ready||busy||!entries.length||!query.trim())return undefined
 try{return (await request(entries,false,query,undefined,signal)).scores}catch{signal.throwIfAborted();return undefined}
}
