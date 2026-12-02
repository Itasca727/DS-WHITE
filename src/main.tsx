import { startPrivacyGate } from './services/privacyGate.js'
void startPrivacyGate().then(()=>import('./appEntry.js')).catch(error=>{
  const root=document.getElementById('root');if(root)root.textContent='WHITE 无法启动：'+(error instanceof Error?error.message:String(error))
})
