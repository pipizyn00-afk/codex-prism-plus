// Codex Prism local extension · GPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {atomicWriteFileSync,resolveWallpaperFilePath} from '../config/store.mjs';
const run=promisify(execFile), join=path.join;
const bin=join(process.env.LOCALAPPDATA,'Microsoft','WinGet','Links');
const options={windowsHide:true,timeout:12000,maxBuffer:1024*1024,encoding:'buffer'};
const ff=(args,timeout=12000,signal)=>run(join(bin,'ffmpeg.exe'),['-nostdin','-v','error',...args],{...options,timeout,signal});
const regular=(p,dir=false)=>{
  try {const s=fs.lstatSync(p);return !s.isSymbolicLink() && (dir?s.isDirectory():s.isFile());} catch{return false}
};
function local(dir,name){
  if(typeof name!=='string'|| !name || /[\\/:*\x00-\x1f]/.test(name)||name==='..')return;
  const p=join(dir,name);
  if(regular(p))return p;
}
export function scan(){
  const steam=join(process.env['ProgramFiles(x86)'],'Steam');
  const libs=new Set([steam]);
  const vdf=join(steam,'steamapps','libraryfolders.vdf');
  if(regular(vdf))for(const match of fs.readFileSync(vdf,'utf8').matchAll(/"path"\s+"([^"]+)"/ig)){
    const lib=match[1].replaceAll('\\\\','\\');
    if(/^[a-z]:\\/i.test(lib))libs.add(lib);
  }
  const apps=[...libs].map(x=>join(x,'steamapps'));
  const engine=apps.map(x=>join(x,'common','wallpaper_engine','wallpaper32.exe')).find(x=>regular(x));
  const catalog=new Map();
  for(const app of apps){
    const root=join(app,'workshop','content','431960');
    if(!regular(root,true))continue;
    for(const id of fs.readdirSync(root)){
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
        catalog.set(id,{id,type,title,mode,project,engine,image,source,dir});
      }catch{}
    }
  }
  return catalog;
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
const encode=['-an','-c:v','libx264','-preset','veryfast','-pix_fmt','yuv420p','-movflags','+faststart'];
async function renderScene(item,out,signal){
  const title='CodexPrism'+randomUUID().replaceAll('-','');
  const we=args=>run(item.engine,['-control',...args],{...options,cwd:path.dirname(item.engine)});
  const tasks=await run(join(process.env.SystemRoot,'System32','tasklist.exe'),['/FI','IMAGENAME eq wallpaper32.exe','/NH'],options);
  if(!/wallpaper32\.exe/i.test(String(tasks.stdout)))throw Error('请先启动 Wallpaper Engine');
  try{
    const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=fileURLToPath(new URL('./scene-position.ps1',import.meta.url));
    const placed=await run(ps,['-NoProfile','-NonInteractive','-File',script,title,item.engine,item.project],options);
    if(!String(placed.stdout).includes('edge-ready'))throw Error('未能定位场景窗口');
    const filter='gfxcapture=window_title=^'+title+'$:window_exe=^wallpaper32.exe$:capture_cursor=0:max_framerate=24,hwdownload,format=bgra,fps=24,format=yuv420p';
    signal?.throwIfAborted();
    await ff(['-filter_complex',filter+',crop=2560:1440','-t','12',...encode,'-crf','17','-maxrate','22M','-bufsize','24M',out],45000,signal);
  }finally{await we(['closeWallpaper','-location',title]).catch(()=>{});}
  const {stdout}=await ff(['-i',out,'-vf','fps=2,scale=80:45,format=gray','-f','framemd5','pipe:1']);
  const frames=String(stdout).split('\n').filter(l=>l.includes(',')).map(l=>l.split(',').at(-1));
  if(new Set(frames).size<2)throw Error('场景未产生动态画面，请检查 Wallpaper Engine 的暂停设置');
}
export async function prepare(item,cache,signal){
  const {mode,source,title,image}=item;
  const thumb=await thumbnail(item);
  signal?.throwIfAborted();
  if(mode==='preview'||mode==='web'){
    if(!image)throw Error('该项目没有可用的预览图');
    const {stdout}=await ff(['-protocol_whitelist','file','-f','image2pipe','-i',image,'-frames:v','1','-vf','scale=min(1280\\,iw):-2','-f','mjpeg','pipe:1']);
    return {buffer:stdout,thumb,mime:'image/jpeg',name:title+(mode==='web'?' · 网页':' · 预览')};
  }
  const out=join(cache,'we-'+randomUUID()+'.mp4');
  try{
    if(mode==='scene')await renderScene(item,out,signal);
    else {
      const format=/\.mp4$/i.test(source)?'mov':'matroska';
      const input=['-protocol_whitelist','file','-f',format,'-i',source];
      const {stdout}=await run(join(bin,'ffprobe.exe'),['-v','error','-select_streams','v:0','-show_entries','stream=codec_name,width,height:format=duration','-of','json',...input],options);
      const meta=JSON.parse(stdout),v=meta.streams[0],duration=Number(meta.format.duration);
      if(!v||!(duration>0))throw Error('无法读取视频');
      if(fs.statSync(source).size<=50*1024*1024 && ['h264','vp9','vp8','av1'].includes(v.codec_name)&&v.width<=1920&&v.height<=1920)
        return {buffer:fs.readFileSync(source),thumb,mime:format==='mov'?'video/mp4':'video/webm',name:title};
      const rate=Math.min(18000,Math.floor(360000/duration));
      if(rate<180)throw Error('视频过长，请先裁剪到 33 分钟以内');
      signal?.throwIfAborted();
      await ff([...input,'-map','0:v:0','-vf','fps=30,scale=min(2560\\,iw):min(2560\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',...encode,'-b:v',rate+'k','-maxrate',rate+'k','-bufsize',rate*2+'k',out],600000,signal);
    }
    if(fs.statSync(out).size>50*1024*1024)throw Error('转换结果超过 50 MB');
    return {buffer:fs.readFileSync(out),thumb,mime:'video/mp4',name:title};
  }finally{fs.rmSync(out,{force:true});}
}
