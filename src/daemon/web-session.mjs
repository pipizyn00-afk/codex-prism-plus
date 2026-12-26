// Codex Prism · GPL-3.0-only. A single guest per wallpaper, shared by all Prism windows.
import {setTimeout as delay} from 'node:timers/promises';
import {launchWebEngine,openWebProject} from './web-renderer.mjs';

async function bounded(task,ms){
  let timer;
  try{return await Promise.race([task,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('timeout')),ms)})])}
  finally{clearTimeout(timer)}
}
export function createWebSession(log=()=>{}){
  let active=null,engine=null,idleTimer=null,closed=false;
  const stop=()=>{
    const previous=active;
    active=null;
    previous?.controller.abort();
  };
  async function release(){
    const pending=engine;
    engine=null;
    if(pending)await pending.then(b=>b.close()).catch(()=>{});
  }
  function idle(){
    clearTimeout(idleTimer);
    if(engine)idleTimer=setTimeout(()=>{if(!active)void release()},8000);
  }
  async function send(current,payload){
    const literal=JSON.stringify(payload);
    const results=await Promise.all([...current.targets].map(async entry=>{
      if(entry.session.closed||entry.webFile!==current.file){current.targets.delete(entry);return -1}
      // A window can join while a previous delta frame is still encoding.
      if(current.joining.has(entry)&&payload&&!payload.error){
        if(!payload.key)return 24;
        current.joining.delete(entry);
      }
      // A second active window must not keep sending UHD packets to a
      // paused decoder. Poll it cheaply, then rejoin on a fresh keyframe.
      const resumeAt=current.paused.get(entry);
      const poll=resumeAt!==undefined&&!payload?.error;
      if(poll&&payload&&Date.now()<resumeAt)return 0;
      const call='window.__codexPrismWebFrame?.('+JSON.stringify(current.file)+','+(poll?'null':literal)+')';
      try{
        const rate=await entry.session.evaluate(call,{timeoutMs:2500});
        if(rate===0){current.paused.set(entry,Date.now()+400);return 0}
        if(rate===12||rate===24){
          if(current.paused.delete(entry))current.key=true;
          return rate;
        }
      }catch(e){
        // A busy window still shows its last frame. Poll until it answers.
        if(e?.timeout&&!entry.session.closed){current.paused.set(entry,Date.now()+400);return 0}
      }
      current.targets.delete(entry);return -1;
    }));
    return Math.max(-1,...results);
  }
  async function render(current){
    const {controller,item}=current, {signal}=controller;
    let guest;
    try{
      const pending=engine??=launchWebEngine();
      pending.catch(()=>{if(engine===pending)engine=null});
      const browser=await pending;
      signal.throwIfAborted();
      if(!browser.isConnected()){engine=null;throw Error('disconnected')}
      guest=await bounded(openWebProject(browser,item,{signal}),22000);
      let deadline=Date.now()+17000,rate=24,first=true,paused=false;
      while(!signal.aborted && current.targets.size){
        const start=Date.now();
        if(!rate){
          if(!paused)await bounded(guest.next(0),3000);
          paused=true;
          await delay(420,undefined,{signal});
          rate=await send(current,null);
          if(rate<0)break;
          continue;
        }
        const force=first||current.key||paused;
        current.key=false;paused=false;
        const packet=await bounded(guest.next(rate,force),4000);
        if(signal.aborted)return;
        if(!packet){
          if(Date.now()>deadline)throw Error('no-content');
          current.key=true;
          await delay(80,undefined,{signal});continue;
        }
        first=false;deadline=Date.now()+5000;
        rate=await send(current,packet);
        if(rate<0)break;
        if(rate)await delay(Math.max(0,1000/rate-(Date.now()-start)),undefined,{signal});
      }
    }catch(e){
      if(!signal.aborted){
        log('Web wallpaper unavailable: '+(e.message==='no-content'?'no-rendered-layers':'renderer'));
        await send(current,{error:true});
      }
    }finally{
      if(active===current){stop();idle()}
      if(guest&&!signal.aborted)await guest.close();
    }
  }
  function sync(entry,item,file,restart=false){
    if(closed)return;
    entry.webFile=item?file:'';
    if(!item){
      active?.targets.delete(entry);
      if(active&&!active.targets.size){stop();idle()}
      return;
    }
    clearTimeout(idleTimer);
    if(active?.file===file&&active.item.id===item.id){
      if(!active.targets.has(entry)||restart){
        active.key=true;active.paused.delete(entry);active.joining.add(entry);
      }
      active.targets.add(entry);return;
    }
    stop();
    const current=active={item,file,controller:new AbortController(),targets:new Set([entry]),
      paused:new WeakMap(),joining:new WeakSet(),key:true};
    void render(current).catch(()=>log('Web renderer closed'));
  }
  return {sync,async close(){closed=true;clearTimeout(idleTimer);stop();await release()}};
}
