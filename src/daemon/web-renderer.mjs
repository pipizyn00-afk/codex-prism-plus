// Codex Prism · GPL-3.0-only. Disposable, offline WebGL renderer for Steam Web wallpapers.
import fs from 'node:fs';
import path from 'node:path';
import {assertNoSymlink} from '../config/store.mjs';
import {webEnvironment,webCanvas} from './web-canvas.mjs';
import {WEB_OUTPUT,WEB_CODECS} from '../config/web-output.mjs';

const origin='https://prism-wallpaper.invalid';
const types={
  html:'text/html',htm:'text/html',js:'text/javascript',mjs:'text/javascript',css:'text/css',json:'application/json',
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif',svg:'image/svg+xml',
  mp4:'video/mp4',webm:'video/webm',wasm:'application/wasm',ttf:'font/ttf',woff:'font/woff',woff2:'font/woff2',
  mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',opus:'audio/ogg',mpeg:'audio/mpeg',
  txt:'text/plain',lua:'text/plain',atlas:'text/plain',xml:'application/xml',bin:'application/octet-stream',skel:'application/octet-stream',
  moc3:'application/octet-stream',moc:'application/octet-stream',dat:'application/octet-stream',frag:'text/plain',vert:'text/plain',
};
// These self-contained WebGL runtimes compile shaders and script modules dynamically.
// This policy applies only to the offline guest, never to the Codex application.
const csp="default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
export function resolveAsset(dir,url){
  const u=new URL(url);
  if(u.origin!==origin || u.username || u.password)return;
  const parts=decodeURIComponent(u.pathname.slice(1)).split('/');
  if(parts.some(s=>!s||s.startsWith('.')||/[\\:\x00-\x1f*?"<>|]|[ .]$/.test(s)))return;
  const type=types[path.extname(parts.at(-1)).slice(1).toLowerCase()];
  if(typeof type!=='string')return;
  const file=assertNoSymlink(path.resolve(dir,...parts));
  if(!file.startsWith(path.resolve(dir)+path.sep))return;
  const st=fs.lstatSync(file,{throwIfNoEntry:false});
  if(!st?.isFile()||st.nlink!==1||st.size>128*1024*1024)return;
  return {file,type,size:st.size};
}
function readProperties(item){
  const props=JSON.parse(fs.readFileSync(item.project,'utf8').replace(/^\uFEFF/,'')).general?.properties||{};
  const result=Object.create(null);
  for(const [key,p] of Object.entries(props)){
    if(!/^[a-zA-Z][\w-]{0,95}$/.test(key)||['text','group'].includes(p?.type))continue;
    if(['file','directory'].includes(p?.type)){result[key]={value:''};continue}
    let value=p?.value;
    if(!['number','boolean','string'].includes(typeof value)||String(value).length>2048)continue;
    if(typeof value==='number'&&/volume|soundeffects/i.test(key))value=0;
    if(typeof value==='boolean'&&/voice|music|sound|bgm/i.test(key))value=false;
    result[key]={value};
  }
  return result;
}
export async function launchWebEngine(){
  // Use the local runtime only. No browser installation, profile, listener or public origin.
  const {chromium}=await import('playwright-core');
  return chromium.launch({channel:'msedge',headless:true,chromiumSandbox:true,timeout:15000,
    args:['--mute-audio','--disable-background-networking','--disable-sync','--disable-extensions',
      '--host-resolver-rules=MAP * ~NOTFOUND','--force-webrtc-ip-handling-policy=disable_non_proxied_udp']});
}
export async function openWebProject(browser,item,{diagnostics=false,signal}={}){
  if(item.type!=='web'||!item.source||!/\.(html|htm)$/i.test(item.source)||path.dirname(item.source)!==item.dir)throw Error('missing-entry');
  const errors=[];
  const ctx=await browser.newContext({viewport:WEB_OUTPUT,screen:WEB_OUTPUT,deviceScaleFactor:1,offline:true,
    serviceWorkers:'block',acceptDownloads:false,permissions:[],locale:'zh-CN'});
  const close=()=>ctx.close().catch(()=>{});
  signal?.addEventListener('abort',close,{once:true});
  try{
    signal?.throwIfAborted();
    const page=await ctx.newPage(), entry=origin+'/'+encodeURIComponent(path.basename(item.source));
    let mainLoaded=false;
    ctx.on('page',extra=>{if(extra!==page)extra.close().catch(()=>{})});
    await ctx.route('**/*',async route=>{
      const req=route.request();
      try{
        const asset=resolveAsset(item.dir,req.url());
        if(!asset||!['GET','HEAD'].includes(req.method())||(req.isNavigationRequest()&&(req.url()!==entry||mainLoaded))){
          if(diagnostics&&errors.length<8)errors.push('blocked '+req.resourceType()+(req.url().startsWith(origin)?new URL(req.url()).pathname.slice(0,65):''));
          return await route.abort();
        }
        if(req.isNavigationRequest())mainLoaded=true;
        if(req.method()==='HEAD')return await route.fulfill({body:'',contentType:asset.type,headers:{'Content-Length':String(asset.size)}});
        await route.fulfill({path:asset.file,contentType:asset.type,headers:{
          'Content-Security-Policy':csp,'Referrer-Policy':'no-referrer','X-DNS-Prefetch-Control':'off',
          'Permissions-Policy':'camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), serial=(), clipboard-read=(), clipboard-write=()'}});
      }catch{await route.abort().catch(()=>{})}
    });
    await ctx.routeWebSocket('**/*',s=>s.close());
    if(diagnostics)page.on('pageerror',e=>{if(errors.length<12)errors.push(e.message.slice(0,120))});
    if(diagnostics)page.on('console',m=>{if(m.type()==='error'&&errors.length<12)errors.push(m.text().slice(0,100))});
    await page.addInitScript(webEnvironment);
    await page.goto(entry,{waitUntil:'domcontentloaded',timeout:16000});
    const codec=await page.evaluate(webCanvas,{properties:readProperties(item),...WEB_OUTPUT,codecs:WEB_CODECS,diagnostics});
    if(!WEB_CODECS.includes(codec))throw Error('unsupported-codec');
    return {close,errors,codec,
      next:async(rate=24,key=false)=>{
        const packet=await page.evaluate(opts=>window.__prismNext(opts),{key,rate});
        if(!packet)return null;
        if(packet.codec!==codec||typeof packet.key!=='boolean'||typeof packet.data!=='string'||packet.data.length>4000000||
           !/^[a-zA-Z0-9+/]+={0,2}$/.test(packet.data))throw Error('invalid-frame');
        return {codec,key:packet.key,data:packet.data,...(diagnostics?{metrics:packet.metrics,info:packet.info}:{})};
      },
      ...(diagnostics?{inspect:()=>page.evaluate(()=>[document.title.startsWith('ERR')?document.title.slice(0,100):'',document.querySelector('#release-error:not([hidden])')?.textContent.slice(0,90),...[...document.querySelectorAll('canvas,video,#background,#bg-layer,body')].slice(0,9).map(el=>{
        const r=el.getBoundingClientRect();return [el.tagName,el.id?.slice(0,20),el.width,el.height,...[r.x,r.y,r.width,r.height].map(Math.round),getComputedStyle(el).backgroundImage.slice(0,80),el.readyState];
      })])}:{})
    };
  }catch(e){await close();throw e}
}
