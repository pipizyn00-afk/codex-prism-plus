/* Codex Prism · GPL-3.0-only · Modified 2026-12-20. Windows update recovery by Ghost1827 (#14). */
/**
 * Codex Prism — Background Daemon
 * Watches Codex DevToolsActivePort, attaches to main/detached windows, handles live config/wallpaper sync,
 * and cleans up cleanly on stop/uninstall.
 * Licensed under GPL-3.0-only
 */
import { recovery } from './update-recovery.mjs';
import { scan, tilePreview, prepare, workshopIndex, fail, failureReason } from './workshop.mjs';
import {createWebSession} from './web-session.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CdpSession, HOST_BINDING_NAME, listEligiblePages } from '../cdp/transport.mjs';
import {
  ALLOWED_IMAGE_MIMES,
  ALLOWED_VIDEO_MIMES,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  galleryKind, galleryLimits,
  createDefaultConfig,
} from '../config/schema.mjs';
import {
  appendLog,
  atomicWriteFileSync,
  clearWallpaper,
  ensureDataDirs,
  getPaths,
  readConfig,
  readPreviews,
  saveWallpaperBuffer,
  updateConfigPatch,
  writeConfig,
  writeRuntimeState,
} from '../config/store.mjs';
import { discoverActiveCodexEndpoint, probeCodexPackage } from '../platform/codex-env.mjs';
import { repairShortcutIcon } from '../platform/win-launcher.mjs';
import { activeMediaKey, selectWallpaperFile, transferWallpaper } from './wallpaper-media.mjs';
import { compileRuntimeBundle, UPDATE_ACCESS, UI_INSTANCE } from '../runtime/bundle-compiler.mjs';
import { createUpdater } from '../updates/service.mjs';

const POLL_MS = 2500;
// A window that is still opening is checked more often, for a limited time.
const OPENING_POLL_MS = 400, OPENING_MS = 120000;
const CHUNK_CHARS = 200_000;

// Use one read per poll. Excluded windows can share the main page URL.
// Delay first mount until Codex has an actual workspace, including after a reload.
export const WORKSPACE_READY = `(() => {
  if (document.readyState !== 'complete') return false;
  const root = document.getElementById('root');
  if (!root) return false;
  const visible = selector => Array.from(root.querySelectorAll(selector)).some(node =>
    node.getClientRects().length && !node.closest('[hidden],[inert],[data-app-shell-active-page="false"]'));
  // Full tab view makes the main pane inert and moves its composer outside #root.
  // Require both pieces of a visible tab workspace, never a bare loading shell.
  return visible('[data-composer-surface-variant]') ||
    (visible('[data-sidebar-navigation-root]') && visible('[data-app-shell-main-pane]')) ||
    (visible('[data-app-shell-titlebar] [data-app-shell-tab-strip-controller]') &&
      visible('[data-app-shell-tabs] [data-app-shell-tab-panel-controller]'));
})()`;
export const WINDOW_STATUS = `(() => {
  if (location.protocol!=='app:' || location.host!=='-' ||
      !['/index.html','/detached-window.html'].includes(location.pathname) ||
      new URLSearchParams(location.search).get('initialRoute')?.startsWith('/avatar-overlay') ||
      ['extension','avatar','pet'].includes(document.documentElement?.dataset.codexWindowType)) return 'skip';
  if(document.readyState==='loading' || !document.getElementById('root'))return 'pending';
  return typeof window[${JSON.stringify(HOST_BINDING_NAME)}]==='function' &&
    window.__codexPrismInstance===${JSON.stringify(UI_INSTANCE)} &&
    typeof window.__codexPrismUpdateState==='function' &&
    typeof window.__codexPrismApplyHostState==='function' &&
    document.getElementById('codex-prism-dock-host') && window.__codexPrismVersion || '';
})()`;

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

export function readExistingDaemonPid(homeDir = os.homedir()) {
  const { pidFile } = getPaths(homeDir);
  try {
    if (!fs.existsSync(pidFile)) return 0;
    const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    return isPidAlive(pid) ? pid : 0;
  } catch {
    return 0;
  }
}

// A stale PID can belong to another process. Only request cooperative shutdown.
export async function stopDaemonAndWait(timeoutMs=15000, homeDir=os.homedir()) {
  const paths=ensureDataDirs(homeDir);
  const pid=readExistingDaemonPid(homeDir);
  if(!pid) return {stopped:true,wasRunning:false};
  atomicWriteFileSync(paths.stopFlagFile,String(Date.now())+'\n');
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    if(!readExistingDaemonPid(homeDir)) return {stopped:true,wasRunning:true,pid};
    await new Promise(r=>setTimeout(r,200));
  }
  throw Error('Prism shutdown timed out. Installation and removal stopped. No process was killed.');
}

export async function runDaemon({ homeDir = os.homedir() } = {}) {
  const paths = ensureDataDirs(homeDir);
  const existingPid = readExistingDaemonPid(homeDir);
  if (existingPid && existingPid !== process.pid) {
    return { ok: true, alreadyRunning: true, pid: existingPid };
  }
  if (fs.existsSync(paths.stopFlagFile)) fs.unlinkSync(paths.stopFlagFile);
  atomicWriteFileSync(paths.pidFile, `${process.pid}\n`);

  let stopping = false;
  const sessions = new Map(); // targetId -> { session, pushedRevision, pushedMediaKey }
  const uploads = new WeakMap();
  let lastEndpoint = '', verifiedEndpoint = '', lastBundle, lastState = '', stateTime = 0;
  function report(state) {
    const value=JSON.stringify(state);
    if(value===lastState && Date.now()-stateTime<60000)return;
    writeRuntimeState(state,homeDir);
    lastState=value;stateTime=Date.now();
  }
  // A missing capability on old services selects the portable tool in the same UI.
  let iconRepair='ready';
  function showUpdate(entry,state,restore=false){
    return entry.session.evaluate('window.__codexPrismUpdateState?.('+JSON.stringify({...state,iconRepair})+','+restore+')')
      .catch(()=>{});
  }
  function notify(state,restore){
    for(const entry of sessions.values()) if(entry.ready && !entry.session.closed) {
      showUpdate(entry,state,entry===restore && !!entry.reopen);
    }
  }
  const updater=createUpdater({homeDir,notify});
  async function repairIcon(){
    if(iconRepair==='busy')return;
    iconRepair='busy';
    notify(updater.state());
    try {
      const result=await repairShortcutIcon(homeDir);
      iconRepair=['repaired','current','custom','missing','foreign','unavailable'].includes(result)?result:'failed';
    } catch { iconRepair='failed'; }
    if(!stopping)notify(updater.state());
  }
  const recover = recovery(msg => appendLog(msg, homeDir));
  let lastBareCheckAt = 0, bareCheck = null;
  let bareCodexRunning = false;
  let configRev = '', endpointAt = 0;

  function computeConfigRev(cfg) {
    return crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex').slice(0, 12);
  }

  const currentMediaKey = cfg => activeMediaKey(cfg, homeDir);

  // Serialize the chunk stream per window. Initial sync, a gallery click and a
  // poll can otherwise interleave chunks in the same renderer buffer.
  function pushStateToSession(entry, cfg, forceMedia = false) {
    const queued = entry.sync;
    const send = () => {
      if (entry.session.closed || stopping) return;
      // A poll may have started before the user's last click. Never replay
      // that snapshot after awaiting a window probe or another transfer.
      return deliver(entry, readConfig(homeDir), forceMedia);
    };
    const pending = queued ? queued.then(send,send) : Promise.resolve().then(send);
    const clear = () => { if (entry.sync === pending) entry.sync = null; };
    pending.then(clear, clear);
    entry.sync = pending;
    return pending;
  }

  async function deliver(entry, cfg, forceMedia) {
    const { session } = entry;
    const mKey = currentMediaKey(cfg);
    const needMedia = forceMedia || entry.pushedMediaKey !== mKey;

    if (needMedia && mKey) {
      const hit=!forceMedia && await session.evaluate('window.__codexPrismRecall?.('+JSON.stringify(mKey)+')===true');
      if(!hit)await transferWallpaper(session, cfg, homeDir, mKey);
      // Changing a setting or picking another wallpaper may race a large
      // transfer. Keep new settings and discard superseded media chunks.
      cfg=readConfig(homeDir);
      if(currentMediaKey(cfg)!==mKey){
        entry.pushedMediaKey=null;
        await session.evaluate('delete window.__codexPrismIncomingMedia;window.__codexPrismRecall?.("");true');
        return;
      }
    }

    const rev = computeConfigRev(cfg);
    // Selecting a cached file moves it to the front without changing previews.
    const libraryKey = cfg.wallpaper.library.map(x => x.file).sort().join('|');
    const webFiles=Object.create(null);
    for(const v of cfg.wallpaper.library){
      const id=index.webId(v);
      if(id)webFiles[v.file]=id;
    }
    const webId=mKey&&webFiles[cfg.wallpaper.file];
    if(webId&&(!catalog.has(webId)||forceMedia))catalog=(await scan()).catalog;
    const webItem=webId&&catalog.get(webId)?.mode==='web'?catalog.get(webId):null;
    const payloadCfg = { ...cfg, _revision: rev, _mediaKey:mKey, _webFiles:webFiles, _webActive:webItem?.id||'' };
    if (forceMedia || entry.libraryKey !== libraryKey) payloadCfg._thumbs = readPreviews(cfg.wallpaper, homeDir);
    const applied=await session.evaluate(
      `window.__codexPrismApplyHostState && window.__codexPrismApplyHostState(${JSON.stringify(payloadCfg)}, ${JSON.stringify(needMedia)})`,
      { awaitPromise: true, timeoutMs: 30000 }
    );
    if(applied!==true)throw Error('Renderer did not accept Prism state');
    entry.libraryKey = libraryKey;
    entry.pushedRevision = rev;
    entry.pushedMediaKey = mKey;
    web.sync(entry,webItem,cfg.wallpaper.file,needMedia);
  }

  async function broadcastState(cfg, { forceMedia = false, skipEntry = null } = {}) {
    for (const entry of sessions.values()) {
      if (entry === skipEntry || entry.session.closed || !entry.ready || entry.attaching) continue;
      try {
        await pushStateToSession(entry, cfg, forceMedia);
      } catch (err) {
        appendLog(`Broadcast sync warning: ${err?.message || err}`, homeDir);
      }
    }
  }

  let catalog=new Map(), job, jobOwner;
  const index=workshopIndex(paths,homeDir);
  const web=createWebSession(line=>appendLog(line,homeDir));
  async function workshop(entry,msg){
    const reply=data=>entry.session.evaluate('window.__prismWorkshop?.('+JSON.stringify(data)+');true').catch(()=>{});
    if(msg.action==='scan'){
      try{
        const found=await scan();
        catalog=found.catalog;
        await index.migrate(catalog,readConfig(homeDir).wallpaper).catch(()=>{});
        const wp=readConfig(homeDir).wallpaper;
        return reply({health:found.health,items:[...catalog.values()].map(x=>
          ({id:x.id,type:x.type,title:x.title,mode:x.mode,file:index.lookup(x,wp)?.file||''}))});
      }catch(err){
        appendLog('Workshop scan failed: '+(err?.code||err?.name||'Error'),homeDir);
        return reply({scanError:true});
      }
    }
    if(msg.action==='thumbs' && Array.isArray(msg.ids)){
      const ids=msg.ids.slice(0,8);
      entry.wePage=ids;
      for(let i=0;i<ids.length && entry.wePage===ids;i+=2){
        await Promise.all(ids.slice(i,i+2).map(async id=>{
          if(catalog.has(id))await reply({id,...await tilePreview(catalog.get(id))});
        }));
      }
      return;
    }
    if(msg.action==='cancel'){
      if(jobOwner===entry)job?.abort();
      return;
    }
    if(msg.action!=='apply')return;
    if(!catalog.has(msg.id))return reply({request:msg.request,error:'stale'});
    job?.abort();
    jobOwner=entry;
    const task=job=new AbortController();
    const finish=data=>reply({...data,request:msg.request});
    try{
      const wp=readConfig(homeDir).wallpaper;
      const hit=index.lookup(catalog.get(msg.id),wp);
      if(hit){
        const next=updateConfigPatch({enabled:true,wallpaper:{...hit,scene:'',enabled:true,recent:[hit.file,...wp.recent]}},homeDir);
        configRev=computeConfigRev(next);
        await broadcastState(next);
        return finish({done:true,cached:true,file:hit.file});
      }
      const isWeb=catalog.get(msg.id).mode==='web';
      const bucket=isWeb?'web':'workshop';
      const existingWeb=isWeb&&wp.library.some(v=>v.file==='web-wallpaper-'+msg.id+'.jpg');
      if(!existingWeb&&wp.library.filter(v=>galleryKind(v.file)===bucket).length>=galleryLimits[bucket])throw fail('library-full');
      await new Promise(r=>setTimeout(r,isWeb?40:350));
      task.signal.throwIfAborted();
      const item=(await scan()).catalog.get(msg.id);
      if(!item||item.mode!==catalog.get(msg.id)?.mode)throw fail('stale');
      const data=await prepare(item,paths.wallpapersDir,task.signal);
      task.signal.throwIfAborted();
      if(stopping||entry.session.closed)return;
      const saved=saveWallpaperBuffer(data,homeDir,isWeb?item.id:'',true);
      index.remember(item,saved.fileName);
      configRev=computeConfigRev(saved.config);
      await broadcastState(saved.config,{forceMedia:true});
      await finish({done:true,file:saved.fileName});
    }catch(e){
      if(task.signal.aborted)return finish({error:'cancelled'});
      const reason=failureReason(e);
      appendLog('Workshop import failed: '+reason+(e?.code?' ('+e.code+')':''),homeDir);
      await finish({error:reason,limit:galleryLimits[catalog.get(msg.id)?.mode==='web'?'web':'workshop']});
    }finally{if(job===task)job=null;}
  }
  function handleBindingPayload(entry, rawPayload) {
    let msg;
    try {
      msg = JSON.parse(rawPayload);
    } catch {
      return;
    }
    const type = String(msg?.type || '');
    if (!entry.ready || entry.session.closed || stopping) return;
    if(type==='workshop' && msg.access===UPDATE_ACCESS && !entry.attaching){
      workshop(entry,msg).catch(()=>{});
      return;
    }
    if (type==='uiUpdate' || type==='repairShortcutIcon') {
      if(!stopping && !entry.attaching && !entry.session.closed && msg.access===UPDATE_ACCESS) {
        if(type==='repairShortcutIcon')void repairIcon();
        else updater.command(entry,msg).catch(()=>{});
      }
      return;
    }
    if (type === 'requestSync') {
      if (entry.attaching) return;
      const cfg = readConfig(homeDir);
      showUpdate(entry,updater.state());
      pushStateToSession(entry, cfg, true).catch((err) => {
        appendLog(`Initial sync warning: ${err?.message || err}`, homeDir);
      });
      return;
    }
    if (type === 'patchConfig') {
      const patch = msg.patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return;
      if (patch.wallpaper && typeof patch.wallpaper !== 'object') return;
      if (patch.wallpaper) {
        if('file' in patch.wallpaper||'scene' in patch.wallpaper||patch.wallpaper.enabled===false)job?.abort();
        const { wallpaper } = readConfig(homeDir);
        selectWallpaperFile(wallpaper, patch.wallpaper);
      }
      const nextCfg = updateConfigPatch(patch, homeDir);
      configRev = computeConfigRev(nextCfg);
      const mediaChange = currentMediaKey(nextCfg) !== entry.pushedMediaKey;
      if (!mediaChange && !entry.sync) entry.pushedRevision = configRev;
      broadcastState(nextCfg, { skipEntry: mediaChange || entry.sync ? null : entry }).catch(() => {});
      return;
    }
    if (type === 'resetConfig') {
      job?.abort();
      const cur = readConfig(homeDir);
      const def = createDefaultConfig();
      // Preserve imported wallpaper reference unless user removes it explicitly
      def.wallpaper = { ...def.wallpaper, file: cur.wallpaper.file, name: cur.wallpaper.name, mime: cur.wallpaper.mime, kind: cur.wallpaper.kind, library: cur.wallpaper.library, favorites: cur.wallpaper.favorites, recent: cur.wallpaper.recent, enabled: false };
      const nextCfg = writeConfig(def, homeDir);
      configRev = computeConfigRev(nextCfg);
      broadcastState(nextCfg, { forceMedia: false }).catch(() => {});
      return;
    }
    if (type === 'wallpaperClear') {
      const nextCfg = clearWallpaper(homeDir, msg.file);
      configRev = computeConfigRev(nextCfg);
      // Deleting an unrelated import only changes the gallery, not the playing video.
      broadcastState(nextCfg).catch(() => {});
      return;
    }
    if (type === 'wallpaperStart') {
      const id = String(msg.id || '');
      const mime = String(msg.mime || '').toLowerCase();
      const totalChunks = Number(msg.totalChunks || 0);
      if (!id || !Number.isInteger(totalChunks) || (!ALLOWED_IMAGE_MIMES.includes(mime) && !ALLOWED_VIDEO_MIMES.includes(mime)) || totalChunks < 1 || totalChunks > 512) {
        return;
      }
      uploads.set(entry, {
        id, thumb: msg.thumb,
        name: String(msg.name || 'wallpaper').slice(0, 128),
        mime,
        totalChunks,
        chunks: new Array(totalChunks),
        received: 0,
      });
      return;
    }
    if (type === 'wallpaperChunk') {
      const up = uploads.get(entry);
      if (up?.id !== msg.id || msg.data?.length > CHUNK_CHARS) return;
      const idx = Number(msg.index);
      if (!up || !Number.isInteger(idx) || idx < 0 || idx >= up.totalChunks || typeof msg.data !== 'string') return;
      if (up.chunks[idx] === undefined) up.received += 1;
      up.chunks[idx] = msg.data;
      return;
    }
    if (type === 'wallpaperCommit') {
      const id = String(msg.id || '');
      const up = uploads.get(entry);
      if (up?.id !== id) return;
      uploads.delete(entry);
      if (!up || up.received !== up.totalChunks) return;
      try {
        const buf = Buffer.from(up.chunks.join(''), 'base64');
        const maxBytes = ALLOWED_VIDEO_MIMES.includes(up.mime) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
        if (buf.byteLength === 0 || buf.byteLength > maxBytes) return;
        const saved = saveWallpaperBuffer({ buffer: buf, name: up.name, mime: up.mime, thumb: up.thumb }, homeDir);
        configRev = computeConfigRev(saved.config);
        broadcastState(saved.config, { forceMedia: true }).catch(() => {});
      } catch (err) {
        const reason = err?.message === 'library-full' ? 'full' : 'failed';
        entry.session.evaluate(`window.__codexPrismMediaError?.("${reason}")`).catch(() => {});
        appendLog(`Wallpaper save error: ${err?.message || err}`, homeDir);
      }
    }
  }

  // Serialize UI replacement with wallpaper transfers. A new renderer must
  // report a usable dock, state bridge and the exact expected build.
  // Replacing the UI must finish completely or roll back. A window that is
  // opening keeps a working dock and receives a delayed wallpaper later.
  const busy=(entry,err)=>!!err?.timeout && !!entry && !entry.session.closed;
  async function mount(entry,bundle,cfg,opening=false) {
    entry.attaching=true;
    try {
      await entry.sync?.catch(err=>{if(!opening)throw err});
      if(stopping || entry.session.closed) throw Error('Window closed');
      // The daemon polls on navigation. Don't run a preloaded bundle on login pages.
      await entry.session.ensureBinding();
      // After a reconnect the dock and its media are usually still in place.
      const kept=opening && await entry.session.evaluate(WINDOW_STATUS)===bundle.version;
      if(!kept)await entry.session.evaluate(bundle.script,{timeoutMs:opening?30000:10000});
      const live=await entry.session.evaluate(WINDOW_STATUS);
      if(live!==bundle.version || stopping)throw Error('UI health check failed');
      if(opening){
        entry.bundleVersion=bundle.version;
        entry.ready=true;
      }
      await pushStateToSession(entry,cfg,!kept);
      if(stopping || entry.session.closed)throw Error('Interrupted');
      entry.bundleVersion=bundle.version;
      await showUpdate(entry,updater.state());
    } finally { entry.attaching=false; }
  }

  async function activate(entry,ui){
    const cfg=readConfig(homeDir);
    const bundle=compileRuntimeBundle(cfg,ui);
    await mount(entry,bundle,cfg);
  }

  async function cleanupAndExit(reason) {
    if (stopping) return;
    stopping = true;
    job?.abort();
    appendLog(`Daemon stopping (${reason})`, homeDir);
    await web.close();
    for (const entry of sessions.values()) {
      try {
        await entry.session.removeOnNewDocument();
        await entry.session.evaluate('typeof window.__codexPrismDispose === "function" && window.__codexPrismDispose(); true;', { timeoutMs: 2500 });
      } catch {}
      entry.session.close();
    }
    sessions.clear();
    writeRuntimeState({
      status: 'stopped',
      daemonPid: null,
      attachedWindows: 0,
      bareCodexRunning: false,
      reason,
    }, homeDir);
    try {
      if (fs.existsSync(paths.pidFile)) {
        const owner = Number.parseInt(fs.readFileSync(paths.pidFile, 'utf8').trim(), 10);
        if (owner === process.pid) fs.unlinkSync(paths.pidFile);
      }
    } catch {}
    process.exit(0);
  }

  process.on('SIGINT', () => cleanupAndExit('SIGINT'));
  process.on('SIGTERM', () => cleanupAndExit('SIGTERM'));

  appendLog(`Codex Prism daemon started (pid=${process.pid})`, homeDir);

  while (!stopping) {
    if (fs.existsSync(paths.stopFlagFile)) {
      try { fs.unlinkSync(paths.stopFlagFile); } catch {}
      await cleanupAndExit('stop-flag');
      break;
    }

    const cfg = readConfig(homeDir);
    const nextCfgRev = computeConfigRev(cfg);
    try {
      lastBundle = compileRuntimeBundle(cfg,updater.ui);
    } catch {
      // Incomplete local upgrade. Leave already mounted windows alone.
      if(!lastBundle){
        report({status:'ui-unavailable',daemonPid:process.pid,attachedWindows:0});
        await new Promise(r=>setTimeout(r,POLL_MS));
        continue;
      }
    }
    let bundleVersion=lastBundle.version, opening=false;
    let endpoint = await discoverActiveCodexEndpoint({verifyProcessOwner:false});
    // The path holds a random ID per Codex start and is checked on every poll.
    // Its owner needs one check, which has to start PowerShell.
    if(endpoint.reachable && endpoint.port+endpoint.wsPath!==verifiedEndpoint) {
      endpoint = await discoverActiveCodexEndpoint({verifyProcessOwner:true});
      if(endpoint.reachable)verifiedEndpoint=endpoint.port+endpoint.wsPath;
    }
    const identity=endpoint.reachable?endpoint.port+endpoint.wsPath:'';
    if(identity!==lastEndpoint) {
      for (const entry of sessions.values()) {web.sync(entry,null);entry.session.close()}
      sessions.clear();
      lastEndpoint=identity;
      endpointAt=Date.now();
    }
    if (!endpoint.reachable) {
      if(updater.pending)await updater.apply([],activate);
      for (const entry of sessions.values()) entry.session.close();
      sessions.clear();

      // Check once every 15s whether Codex is running bare without CDP port
      // Do not hold up the connection while PowerShell starts.
      if (!bareCheck && Date.now() - lastBareCheckAt > 15000) {
        lastBareCheckAt = Date.now();
        bareCheck = probeCodexPackage({ force: true }).then(info => {
          if (stopping || lastEndpoint) return;
          bareCodexRunning = Boolean(info?.bareCodexRunning);
          recover(info);
        }).catch(() => { bareCodexRunning = false; }).finally(() => { bareCheck = null; });
      }

      report({
        status: bareCodexRunning ? 'bare-codex-running' : 'waiting-for-codex',
        daemonPid: process.pid,
        attachedWindows: 0,
        port: 0,
        bundleVersion,
        bareCodexRunning,
      });
    } else {
      recover({ ok: true });
      bareCodexRunning = false;
      try {
        const pages = await listEligiblePages(endpoint.port);
        const activeIds = new Set(), ready=[];
        let complete=true;
        if(!pages.length)opening=Date.now()-endpointAt<OPENING_MS;
        for (const page of pages) {
          activeIds.add(page.id);
          let entry=sessions.get(page.id);
          try {
            if(!entry || entry.session.closed){
              const session=new CdpSession(page.webSocketDebuggerUrl,endpoint.port);
              entry={session,attaching:false,ready:false,pushedRevision:'',pushedMediaKey:'',bundleVersion:'',since:Date.now()};
              await session.connect();
              session.onBinding(payload=>handleBindingPayload(entry,payload));
              sessions.set(page.id,entry);
            }
            const live=await entry.session.evaluate(WINDOW_STATUS,{timeoutMs:3000});
            entry.busy=false;
            const waiting=()=>{complete=false;opening||=Date.now()-entry.since<OPENING_MS};
            if(live==='skip' || live==='pending'){
              web.sync(entry,null);
              if(entry.ready)entry.since=Date.now();
              entry.ready=false;
              if(live==='pending')waiting();
              continue;
            }
            if(!entry.ready || live!==bundleVersion || entry.bundleVersion!==bundleVersion){
              if(!await entry.session.evaluate(WORKSPACE_READY,{timeoutMs:3000})){
                entry.ready=false;
                entry.workspaceSeen=false;
                waiting();
                continue;
              }
              if(!entry.workspaceSeen){
                entry.workspaceSeen=true;
                waiting();
                continue;
              }
              await mount(entry,lastBundle,cfg,true);
            } else if(nextCfgRev!==configRev || entry.pushedRevision!==nextCfgRev || entry.pushedMediaKey!==currentMediaKey(cfg)){
              await pushStateToSession(entry,cfg);
            }
            entry.ready=true;
            ready.push(entry);
          } catch(err){
            complete=false;
            // A blocked renderer still has its dock and socket. Reconnecting
            // would send the whole wallpaper again and block it for longer.
            if(busy(entry,err)){
              if(!entry.busy)appendLog('Codex window is busy. Keeping the connection.',homeDir);
              entry.busy=true;
              if(entry.ready)ready.push(entry);
              continue;
            }
            if(entry)web.sync(entry,null);
            entry?.session.close();
            sessions.delete(page.id);
            appendLog('UI mount failed: '+(/^(CDP |UI |Window |Renderer |Interrupted)/.test(err?.message)?err.message:err?.name || 'Error'),homeDir);
          }
        }

        for (const [id, entry] of sessions.entries()) {
          if (!activeIds.has(id)) {
            web.sync(entry,null);
            entry.session.close();
            sessions.delete(id);
          }
        }

        if(updater.pending){
          const entries=complete?ready:[];
          for(const item of entries) {
            item.reopen=await item.session.evaluate(`(() => {const h=document.getElementById('codex-prism-dock-host');return h?.dataset.dockOpen==='1' && h.shadowRoot?.querySelector('#prism-panel')?.dataset.activeTab==='system';})()`).catch(()=>false);
          }
          await updater.apply(entries,activate);
          lastBundle=compileRuntimeBundle(readConfig(homeDir),updater.ui);
          bundleVersion=lastBundle.version;
        }
        configRev = nextCfgRev;
        report({
          status: ready.length ? 'ready' : complete ? 'waiting-for-window' : 'ui-unavailable',
          daemonPid: process.pid,
          attachedWindows: ready.length,
          port: endpoint.port,
          packageFamily: endpoint.packageFamily,
          bundleVersion,
          bareCodexRunning: false,
          uiVersion:updater.state().current,
        });
      } catch (err) {
        if(updater.pending)await updater.apply([],activate);
        appendLog(`Target poll error: ${err?.message || err}`, homeDir);
      }
    }

    if(opening)await new Promise(r=>setTimeout(r,OPENING_POLL_MS));
    else await waitForPoll(lastEndpoint?'':endpoint.portFile,()=>stopping);
  }
}

// Codex rewrites this small file once its debugging port is open. Watching it
// costs less than a full poll and removes most of the wait at startup.
async function waitForPoll(portFile,stopped) {
  const stamp=()=>{try{return portFile?fs.statSync(portFile).mtimeMs:0}catch{return 0}};
  const before=stamp(), until=Date.now()+POLL_MS;
  while(!stopped() && Date.now()<until){
    await new Promise(r=>setTimeout(r,portFile?250:POLL_MS));
    if(stamp()!==before)return;
  }
}
