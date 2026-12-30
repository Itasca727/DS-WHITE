import { pipeline,env } from '@huggingface/transformers'
import { semanticChunks } from './memoryV14.js'
// Model files are downloaded; queries/entries are processed only in this worker.
// Cache vectors and content digests only. The main thread handles vault writes.
type Saved={id:string;digest:string;vectors:string[]}
async function digest(text:string){
 const data=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))
 return btoa(String.fromCharCode(...new Uint8Array(data)))
}
const encode=(v:Float32Array)=>btoa(String.fromCharCode(...new Uint8Array(v.buffer,v.byteOffset,v.byteLength)))
const decode=(s:string)=>new Float32Array(Uint8Array.from(atob(s),c=>c.charCodeAt(0)).buffer)
env.allowLocalModels=false
const scope=self as unknown as {onmessage:(e:MessageEvent)=>void;postMessage:(v:unknown)=>void}
const loadModel=()=>pipeline('feature-extraction','Xenova/multilingual-e5-small',{device:'wasm',dtype:'q8',revision:'0b7ea4d6ad2e9d527e013a65b805a4b4df72f648'})
let model:ReturnType<typeof loadModel>|undefined
const index=new Map<string,{text:string;vectors:Float32Array[]}>()
const embed=async(text:string)=>{
 model??=loadModel()
 const extractor=await model
 const output=await extractor(text,{pooling:'mean',normalize:true})
 return Float32Array.from(output.data as Float32Array)
}
const cosine=(a:Float32Array,b:Float32Array)=>{let n=0;for(let i=0;i<Math.min(a.length,b.length);i++)n+=a[i]!*b[i]!;return n}
let tail=Promise.resolve()
scope.onmessage=e=>{const msg=e.data as {id:number;snapshot:Saved[];entries:{id:string;text:string}[];query?:string;build:boolean};tail=tail.then(async()=>{
 try{
 const active=new Set(msg.entries.map(x=>x.id));for(const key of index.keys())if(!active.has(key))index.delete(key)
 if(msg.snapshot?.length){
   const saved=new Map(msg.snapshot.map(row=>[row.id,row]))
   for(const item of msg.entries){
     const row=saved.get(item.id)
     if(row&&row.digest===await digest(item.text)){
       const vectors=row.vectors.map(decode)
       if(vectors.every(v=>v.length===384))index.set(item.id,{text:item.text,vectors})
     }
   }
 }
 if(msg.build){await embed('query: 初始化');let done=0;for(const item of msg.entries){if(index.get(item.id)?.text!==item.text){const vectors:Float32Array[]=[];for(const chunk of semanticChunks(item.text))vectors.push(await embed('passage: '+chunk));index.set(item.id,{text:item.text,vectors})}scope.postMessage({id:msg.id,progress:++done,total:msg.entries.length})}}
 const scores:Record<string,number>=Object.create(null)
 if(msg.query){const q=await embed('query: '+msg.query.slice(-1800));for(const item of msg.entries){const v=index.get(item.id);if(v?.text===item.text&&v.vectors.length)scores[item.id]=Math.max(...v.vectors.map(x=>cosine(x,q)))}}
 const snapshot=msg.build?await Promise.all([...index].map(async([id,v])=>({id,digest:await digest(v.text),vectors:v.vectors.map(encode)}))):undefined
 scope.postMessage({id:msg.id,scores,indexed:index.size,snapshot})
 }catch{model=undefined;scope.postMessage({id:msg.id,error:'本地语义模型或索引不可用'})}
 })}
