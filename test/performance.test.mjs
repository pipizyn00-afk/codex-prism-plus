// Codex Prism performance regressions · GPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {saveWallpaperBuffer,readConfig} from '../src/config/store.mjs';
import {activeMediaKey,transferWallpaper} from '../src/daemon/wallpaper-media.mjs';
import {WORKSPACE_READY} from '../src/daemon/daemon.mjs';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function home(t,size){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'prism-perf-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  const buffer=Buffer.alloc(size);
  buffer.write('ftypisom',4);
  for(let i=16;i<size;i++)buffer[i]=i*31;
  saveWallpaperBuffer({buffer,name:'clip',mime:'video/mp4',thumb:''},dir);
  return {dir,buffer};
}

test('an interrupted wallpaper transfer continues where it stopped',async t=>{
  const {dir,buffer}=home(t,2_600_000), cfg=readConfig(dir), key=activeMediaKey(cfg,dir);
  const context=vm.createContext({window:{}});
  let calls=0, limit=3;
  const session={async evaluate(source){
    const value=vm.runInContext(source,context);
    // The renderer ran this slice, only its reply was late.
    if(++calls===limit)throw Object.assign(Error('CDP timeout: Runtime.evaluate'),{timeout:true});
    return value;
  }};
  await assert.rejects(transferWallpaper(session,cfg,dir,key),/timeout/);
  assert.equal(context.window.__codexPrismIncomingMedia.length,2);
  calls=limit=0;
  await transferWallpaper(session,cfg,dir,key);
  const queue=context.window.__codexPrismIncomingMedia;
  assert.equal(calls,1+queue.length-2);
  assert.ok(Buffer.concat([...queue].map(x=>Buffer.from(x,'base64'))).equals(buffer));
  // Another wallpaper never continues a queue it does not own.
  await transferWallpaper(session,cfg,dir,'other');
  assert.equal(context.window.__codexPrismIncomingMedia.length,queue.length);
  assert.notEqual(context.window.__codexPrismIncomingMedia,queue);
});

test('rules for code blocks do not nest under :has()',()=>{
  // Nesting there restyled the whole conversation for every streamed token.
  const css=fs.readFileSync(path.join(ROOT,'src/runtime/theme-styles.css'),'utf8').replace(/\/\*[\s\S]*?\*\//g,'');
  let found=0;
  for(const {index} of css.matchAll(/\[data-code-block\]:has\(/g)){
    found++;
    const open=css.indexOf('{',index), next=css.slice(open+1).search(/[{}]/)+open+1;
    assert.equal(css[next],'}',css.slice(index,open));
  }
  assert.ok(found);
});

// A shell script stands in for powershell.exe, so this part needs a POSIX host.
test('a busy Codex window keeps its connection, UI and wallpaper',{skip:process.platform==='win32',timeout:45000},async t=>{
  const {wsServer}=createRequire(import.meta.url)('playwright-core/lib/utilsBundle');
  const {dir}=home(t,1_000_000), log=path.join(dir,'ps.log');
  const put=(file,data,mode)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,data,{mode})};
  put(path.join(dir,'win/System32/WindowsPowerShell/v1.0/powershell.exe'),
    `#!/bin/sh\necho x >> '${log}'\necho '{"ok":true,"verified":true,"bareCodexRunning":false}'\n`,0o755);
  const page={version:'',key:'',mounts:0,slices:0,connections:0,freeUntil:0};
  const answer=source=>{
    // The status check carries an ID that is random for each process.
    if(source.length<3000 && source.includes("return 'skip'"))return page.version;
    if(source===WORKSPACE_READY)return true;
    if(source.length>300_000 && source.includes('__codexPrismInstance')){
      page.mounts++;page.version=/const VERSION = '([^']+)'/.exec(source)[1];return true;
    }
    if(source.includes('__codexPrismRecall?.('))return Boolean(page.key) && source.includes(JSON.stringify(page.key));
    if(source.includes('q?.key===k'))return 0;
    if(source.includes('.push(')){page.slices++;return true}
    if(source.includes('__codexPrismApplyHostState(')){page.key=/"_mediaKey":"([^"]*)"/.exec(source)[1];return true}
    return true;
  };
  const server=http.createServer((req,res)=>{
    const at=`ws://127.0.0.1:${server.address().port}/devtools/`;
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify(req.url==='/json/version'?{webSocketDebuggerUrl:at+'browser/id'}:
      [{type:'page',id:'A',url:'app://-/index.html',webSocketDebuggerUrl:at+'page/A'}]));
  });
  const sockets=new wsServer({server});
  sockets.on('connection',socket=>{
    page.connections++;
    let order=Promise.resolve();
    socket.on('message',raw=>{order=order.then(async()=>{
      const m=JSON.parse(raw);
      await sleep(Math.max(0,page.freeUntil-Date.now()));
      const result=m.method==='Runtime.evaluate'?{result:{value:answer(m.params.expression)}}:{};
      if(socket.readyState===1)socket.send(JSON.stringify({id:m.id,result}));
    })});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  put(path.join(dir,'local/Packages/OpenAI.Codex_x/LocalCache/Roaming/Codex/web/Codex/DevToolsActivePort'),server.address().port+'\n/devtools/browser/id\n');
  put(path.join(dir,'run.mjs'),`import {runDaemon} from ${JSON.stringify(pathToFileURL(path.join(ROOT,'src/daemon/daemon.mjs')).href)};await runDaemon({homeDir:${JSON.stringify(dir)}});`);
  const child=spawn(process.execPath,[path.join(dir,'run.mjs')],{stdio:'ignore',
    env:{...process.env,HOME:dir,LOCALAPPDATA:path.join(dir,'local'),SystemRoot:path.join(dir,'win')}});
  t.after(async()=>{
    if(child.exitCode===null){const gone=new Promise(r=>child.once('exit',r));child.kill('SIGKILL');await gone}
    for(const s of sockets.clients)s.terminate();
    await new Promise(r=>server.close(r));
  });
  const until=async(ok,ms)=>{const end=Date.now()+ms;while(!ok()&&Date.now()<end)await sleep(50);assert.ok(ok(),JSON.stringify(page))};
  await until(()=>page.key,12000);
  // Let the mount finish, so the next request is an ordinary status check.
  await sleep(1500);
  const before={...page}, shells=()=>fs.readFileSync(log,'utf8').length, checks=shells();
  assert.equal(before.mounts,1);
  // Longer than the 3 s status check, as when Codex opens a long conversation.
  page.freeUntil=Date.now()+7000;
  const daemonLog=path.join(dir,'.codex-prism/daemon.log');
  await sleep(10500);
  assert.deepEqual([page.connections,page.mounts,page.slices],[before.connections,before.mounts,before.slices]);
  assert.equal(shells(),checks);
  // Proves that the stall was long enough to be noticed at all.
  assert.match(fs.readFileSync(daemonLog,'utf8'),/window is busy/);
  assert.doesNotMatch(fs.readFileSync(daemonLog,'utf8'),/mount failed/);
});
