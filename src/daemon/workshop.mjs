// Codex Prism local extension · GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {atomicWriteFileSync,resolveWallpaperFilePath} from '../config/store.mjs';
const run=promisify(execFile), join=path.join;
const options={windowsHide:true,timeout:12000,maxBuffer:1024*1024,encoding:'buffer'};
const powershell=()=>join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');

// The daemon sends short codes. The dock owns their wording in both languages.
export function fail(reason){return Object.assign(Error(reason),{reason})}
export function failureReason(e){
  if(e?.reason)return e.reason;
  if(e?.message==='library-full')return 'library-full';
  if(e?.code==='ENOSPC')return 'disk-full';
  if(e?.code==='ENOENT'&&/ff(mpeg|probe)\.exe$/i.test(e.path||''))return 'ffmpeg-missing';
  if(e?.killed)return 'timeout';
  return 'failed';
}

const regular=(p,dir=false)=>{
  try {const s=fs.lstatSync(p);return !s.isSymbolicLink() && (dir?s.isDirectory():s.isFile());} catch{return false}
};
const names=dir=>{try{return fs.readdirSync(dir)}catch{return []}};

// WinGet publishes links, or only extends PATH when it cannot create links.
// A running daemon keeps its old PATH, so look inside the package folder too.
export function findFfmpeg(env=process.env){
  const local=env.LOCALAPPDATA, dirs=[];
  if(local)dirs.push(join(local,'Microsoft','WinGet','Links'));
  for(const entry of String(env.PATH||env.Path||'').split(path.delimiter)){
    const dir=entry.trim().replace(/^"|"$/g,'');
    if(path.isAbsolute(dir))dirs.push(dir);
  }
  if(local){
    const packages=join(local,'Microsoft','WinGet','Packages');
    for(const name of names(packages).filter(n=>/ffmpeg/i.test(n))){
      dirs.push(join(packages,name));
      for(const build of names(join(packages,name)))dirs.push(join(packages,name,build,'bin'));
    }
  }
  if(env.USERPROFILE)dirs.push(join(env.USERPROFILE,'scoop','shims'));
  if(env.ProgramData)dirs.push(join(env.ProgramData,'chocolatey','bin'));
  // These may be links, unlike anything read from a Workshop folder.
  const file=p=>fs.statSync(p,{throwIfNoEntry:false})?.isFile();
  return dirs.find(dir=>{
    try{return file(join(dir,'ffmpeg.exe'))&&file(join(dir,'ffprobe.exe'))}catch{return false}
  })||'';
}
let toolDir='';
function tool(name){
  if(!toolDir||!fs.existsSync(join(toolDir,name)))toolDir=findFfmpeg();
  if(!toolDir)throw fail('ffmpeg-missing');
  return join(toolDir,name);
}
const ff=async(args,timeout=12000,signal)=>run(tool('ffmpeg.exe'),['-nostdin','-v','error',...args],{...options,timeout,signal});

function local(dir,name){
  if(typeof name!=='string'|| !name || /[\\/:*\x00-\x1f]/.test(name)||name==='..')return;
  const p=join(dir,name);
  if(regular(p))return p;
}
// Steam records its own folder per user. Base64 keeps non-ASCII paths intact
// regardless of the console code page.
let registry=[];
async function registeredSteam(){
  if(registry.length||process.platform!=='win32')return registry;
  const script="$u=(Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue).SteamPath;"+
    "$m=(Get-ItemProperty -LiteralPath 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam' -ErrorAction SilentlyContinue).InstallPath;"+
    "@($u,$m)|Where-Object{$_}|ForEach-Object{[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_))}";
  try{
    const {stdout}=await run(powershell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',script],options);
    registry=String(stdout).split(/\s+/).filter(Boolean).map(s=>path.normalize(Buffer.from(s,'base64').toString('utf8')))
      .filter(p=>path.isAbsolute(p));
  }catch{}
  return registry;
}
export async function steamRoots(){
  const base=process.env['ProgramFiles(x86)'];
  return [...(base?[join(base,'Steam')]:[]),...await registeredSteam()];
}
export function libraryPaths(vdf){
  return [...vdf.matchAll(/"path"\s+"([^"]+)"/ig)].map(m=>m[1].replaceAll('\\\\','\\')).filter(p=>/^[a-z]:\\/i.test(p));
}
export async function scan(roots){
  const libs=new Map(), add=dir=>{
    const key=dir.replace(/[\\/]+$/,'').toLowerCase();
    if(!libs.has(key))libs.set(key,dir);
  };
  for(const root of roots||await steamRoots()){
    add(root);
    const vdf=join(root,'steamapps','libraryfolders.vdf');
    try{if(regular(vdf))libraryPaths(fs.readFileSync(vdf,'utf8')).forEach(add)}catch{}
  }
  const apps=[...libs.values()].map(x=>join(x,'steamapps'));
  const engine=apps.map(x=>join(x,'common','wallpaper_engine','wallpaper32.exe')).find(x=>regular(x));
  const found=new Map();
  for(const app of apps){
    const root=join(app,'workshop','content','431960');
    if(!regular(root,true))continue;
    for(const id of names(root)){
      if(!/^\d{1,20}$/.test(id))continue;
      const dir=join(root,id);
      if(!regular(dir,true))continue;
      try{
        const project=local(dir,'project.json');
        if(!project||fs.statSync(project).size>8*1024*1024)continue;
        const j=JSON.parse(fs.readFileSync(project,'utf8').replace(/^\uFEFF/,''));
        const type=String(j.type).toLowerCase();
        if(!['scene','video','web'].includes(type))continue;
        const preview=local(dir,j.preview);
        const image=preview && /\.(gif|png|jpg|jpeg|webp)$/i.test(preview)?preview:null;
        const source=local(dir,j.file);
        const video=type==='video'&&source&&/\.(mp4|webm)$/i.test(source);
        const scene=type==='scene'&&engine&&j.file==='scene.json'&&local(dir,'scene.pkg');
        const web=type==='web'&&source&&/\.html?$/i.test(source);
        const mode=video?'video':scene?'scene':web?'web':'preview';
        const title=String(j.title||id).slice(0,100);
        found.set(id,{id,type,title,mode,project,engine,image,source,dir,added:fs.statSync(dir).mtimeMs});
      }catch{}
    }
  }
  // A new download should appear on the first page.
  const catalog=new Map([...found].sort(([,a],[,b])=>b.added-a.added));
  return {catalog,health:{steam:apps.some(x=>regular(x,true)),engine:!!engine,ffmpeg:!!findFfmpeg()}};
}
// Index only local library entries. A changed Workshop source invalidates its link.
export function fingerprint(x){
  const files=[x.project,x.mode==='scene'?join(x.dir,'scene.pkg'):x.mode==='video'?x.source:x.image];
  if(files.some(p=>!p||!regular(p)))return '';
  return files.map(p=>{const s=fs.statSync(p);return s.size+'-'+s.mtimeMs}).join('/');
}
export function workshopIndex(paths,homeDir){
  const file=join(paths.root,'workshop-links.json');
  let links={};
  try{if(regular(file))links=JSON.parse(fs.readFileSync(file,'utf8'))||{}}catch{}
  function save(){atomicWriteFileSync(file,JSON.stringify(links))}
  function remember(item,localFile){
    links[item.id]={file:localFile,key:fingerprint(item)};
    save();
  }
  function lookup(item,wp){
    const link=links[item.id];
    if(!link||!link.key||link.key!==fingerprint(item))return;
    return wp.library.find(v=>v.file===link.file&&regular(resolveWallpaperFilePath(v.file,homeDir)));
  }
  async function migrate(catalog,wp){
    let changed=false;
    for(const v of wp.library){
      const preview=resolveWallpaperFilePath(v.file+'.preview',homeDir);
      if(!preview||!regular(preview))continue;
      const matches=[...catalog.values()].filter(x=>!links[x.id]&&
        (x.mode==='preview'||x.mode==='web'?v.name===x.title+' · 预览':v.name===x.title||v.name===x.title+' · 1440p'));
      if(!matches.length)continue;
      const bytes=fs.readFileSync(preview,'base64');
      const hits=[];
      for(const x of matches)if(bytes&&await thumbnail(x)===bytes)hits.push(x);
      if(hits.length===1&&!links[hits[0].id]){
        const x=hits[0]; links[x.id]={file:v.file,key:fingerprint(x)};changed=true;
      }
    }
    if(changed)save();
  }
  // Previously imported JPEGs remain valid as fallback posters.
  function webId(v){
    const id=/^web-wallpaper-(\d{1,20})\.jpg$/.exec(v.file)?.[1];
    if(id)return id;
    if(v.mime!=='image/jpeg'||!v.name.endsWith(' · 预览'))return;
    return Object.keys(links).find(key=>/^\d{1,20}$/.test(key)&&links[key]?.file===v.file);
  }
  return {remember,lookup,migrate,webId};
}
const previews=new Map();
export async function thumbnail(x){
  if(!x?.image)return '';
  try{
    const key=x.image+':'+fs.statSync(x.image).mtimeMs;
    if(previews.has(key))return previews.get(key);
    const {stdout}=await ff(['-protocol_whitelist','file','-f','image2pipe','-i',x.image,'-frames:v','1','-vf','scale=240:136:force_original_aspect_ratio=increase,crop=240:136','-q:v','6','-f','mjpeg','pipe:1']);
    const value=stdout.length<=18000?stdout.toString('base64'):'';
    if(previews.size>=256)previews.delete(previews.keys().next().value);
    previews.set(key,value);
    return value;
  }catch{return ''}
}
// Without FFmpeg the original preview still identifies a tile. It is never
// saved as a library thumbnail.
const previewTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp'};
export async function tilePreview(x){
  const thumb=await thumbnail(x);
  if(thumb)return {thumb,mime:'image/jpeg'};
  try{
    if(x?.image&&fs.statSync(x.image).size<=2*1024*1024)
      return {thumb:fs.readFileSync(x.image,'base64'),mime:previewTypes[path.extname(x.image).slice(1).toLowerCase()]};
  }catch{}
  return {thumb:'',mime:''};
}
const encode=['-an','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart'];
// The daemon usually starts at logon, where Windows blocks unsigned scripts by default.
export const sceneArgs=(title,item)=>['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
  fileURLToPath(new URL('./scene-position.ps1',import.meta.url)),title,item.engine,item.project];
async function renderScene(item,out,signal){
  const title='CodexPrism'+randomUUID().replaceAll('-','');
  const we=args=>run(item.engine,['-control',...args],{...options,cwd:path.dirname(item.engine)});
  const tasks=await run(join(process.env.SystemRoot,'System32','tasklist.exe'),['/FI','IMAGENAME eq wallpaper32.exe','/NH'],options);
  if(!/wallpaper32\.exe/i.test(String(tasks.stdout)))throw fail('engine-off');
  try{
    const placed=await run(powershell(),sceneArgs(title,item),options).catch(()=>null);
    signal?.throwIfAborted();
    if(!String(placed?.stdout).includes('edge-ready'))throw fail('scene-window');
    const filter='gfxcapture=window_title=^'+title+'$:window_exe=^wallpaper32.exe$:capture_cursor=0:max_framerate=24,hwdownload,format=bgra,fps=24,format=yuv420p';
    await ff(['-filter_complex',filter+',crop=2560:1440','-t','12',...encode,'-crf','17','-maxrate','22M','-bufsize','24M',out],45000,signal)
      .catch(e=>{throw /No such filter/i.test(String(e.stderr))?fail('ffmpeg-old'):e});
  }finally{await we(['closeWallpaper','-location',title]).catch(()=>{});}
  const {stdout}=await ff(['-i',out,'-vf','fps=2,scale=80:45,format=gray','-f','framemd5','pipe:1']);
  const frames=String(stdout).split('\n').filter(l=>l.includes(',')).map(l=>l.split(',').at(-1));
  if(new Set(frames).size<2)throw fail('scene-static');
}
export async function prepare(item,cache,signal){
  const {mode,source,title,image}=item;
  tool('ffmpeg.exe');
  const thumb=await thumbnail(item);
  signal?.throwIfAborted();
  if(mode==='preview'||mode==='web'){
    if(!image)throw fail('no-preview');
    const {stdout}=await ff(['-protocol_whitelist','file','-f','image2pipe','-i',image,'-frames:v','1','-vf','scale=min(1280\\,iw):-2','-f','mjpeg','pipe:1']);
    return {buffer:stdout,thumb,mime:'image/jpeg',name:title+(mode==='web'?' · 网页':' · 预览')};
  }
  const out=join(cache,'we-'+randomUUID()+'.mp4');
  try{
    if(mode==='scene')await renderScene(item,out,signal);
    else {
      const format=/\.mp4$/i.test(source)?'mov':'matroska';
      const input=['-protocol_whitelist','file','-f',format,'-i',source];
      const {stdout}=await run(tool('ffprobe.exe'),['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height:format=duration','-of','json',...input],options)
        .catch(e=>{throw typeof e.code==='number'?fail('unreadable'):e});
      const meta=JSON.parse(stdout),v=meta.streams[0],duration=Number(meta.format.duration);
      if(!v||!(duration>0))throw fail('unreadable');
      if(fs.statSync(source).size<=50*1024*1024 && ['h264','vp9','vp8','av1'].includes(v.codec_name)&&v.width<=1920&&v.height<=1920)
        return {buffer:fs.readFileSync(source),thumb,mime:format==='mov'?'video/mp4':'video/webm',name:title};
      const rate=Math.min(18000,Math.floor(360000/duration));
      if(rate<180)throw fail('too-long');
      signal?.throwIfAborted();
      await ff([...input,'-map','0:v:0','-vf','fps=30,scale=min(2560\\,iw):min(2560\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',...encode,'-b:v',rate+'k','-maxrate',rate+'k','-bufsize',rate*2+'k',out],600000,signal);
    }
    if(fs.statSync(out).size>50*1024*1024)throw fail('too-large');
    return {buffer:fs.readFileSync(out),thumb,mime:'video/mp4',name:title};
  }finally{fs.rmSync(out,{force:true});}
}
