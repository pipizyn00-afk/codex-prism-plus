// Codex Prism · GPL-3.0-only. Both functions run only inside a disposable Web renderer.
// Keep WebGL pixels available after the wallpaper's own requestAnimationFrame callback.
export function webEnvironment() {
  const create=HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext=function(kind,opts){
    return create.call(this,kind,/^(experimental-)?webgl2?$/.test(kind)?{...opts,preserveDrawingBuffer:true}:opts);
  };
  window.wallpaperRegisterAudioListener=()=>{};
  window.wallpaperRegisterAudioStream=()=>{};
  window.wallpaperRequestRandomFileForProperty=(_,done)=>done?.('');
  // Coalesce the project's animation callbacks. Idle pages must not run an
  // uncapped render loop while Prism is reading, typing or in the background.
  const native=window.requestAnimationFrame.bind(window),callbacks=new Map();
  let tick=0, fps=24, scheduled=false, last=0;
  function pump(){
    if(scheduled || !fps || !callbacks.size)return;
    scheduled=true;
    native(now=>{
      scheduled=false;
      if(!fps)return;
      if(now-last>=1000/fps-1){
        last=now-((now-last)% (1000/fps));
        const batch=[...callbacks];callbacks.clear();
        for(const [,cb] of batch){try{cb(now)}catch(e){console.error(e)}}
      }
      pump();
    });
  }
  window.requestAnimationFrame=cb=>{callbacks.set(++tick,cb);pump();return tick};
  window.cancelAnimationFrame=id=>callbacks.delete(id);
  window.__prismRate=n=>{
    if(fps===n)return;
    const changed=!!fps!==!!n;
    fps=n;pump();
    if(changed){
      try{window.wallpaperPropertyListener?.setPaused?.(!n)}catch{}
      for(const el of document.querySelectorAll('video')){
        if(!n&&!el.paused){el.dataset.cpResume='1';el.pause()}
        else if(n&&el.dataset.cpResume){delete el.dataset.cpResume;el.play().catch(()=>{})}
      }
    }
  };
}

export async function webCanvas({properties,width,height,codecs,diagnostics}) {
  try{window.wallpaperPropertyListener?.applyUserProperties?.(properties)}catch{}
  const frame=document.createElement('canvas');
  frame.width=width;frame.height=height;
  const ctx=frame.getContext('2d',{alpha:false,desynchronized:false});
  const swatch=document.createElement('canvas');
  swatch.width=96;swatch.height=54;
  const probe=swatch.getContext('2d',{willReadFrequently:true});
  const loaded=new Map();
  function picture(url){
    if(!loaded.has(url)){
      if(loaded.size>48)loaded.clear();
      const img=new Image();img.src=url;loaded.set(url,img);
    }
    const img=loaded.get(url);
    return img.complete && img.naturalWidth ? img : null;
  }
  function fit(src,box,mode,pos){
    let {x,y,width:w,height:h}=box;
    const iw=src.naturalWidth||src.videoWidth||src.width,ih=src.naturalHeight||src.videoHeight||src.height;
    if(!iw||!ih||!w||!h)return;
    if(['cover','contain','auto','none'].includes(mode)){
      const scale=mode==='cover'?Math.max(w/iw,h/ih):mode==='contain'?Math.min(w/iw,h/ih):1;
      const offset=(s,d)=>s?.endsWith('%')?parseFloat(s)*d/100:parseFloat(s)||0;
      const [a,b]=pos.split(' ');x+=offset(a,w-iw*scale);y+=offset(b,h-ih*scale);
      w=iw*scale;h=ih*scale;
    }
    ctx.drawImage(src,x,y,w,h);
  }
  function paintBg(el,rect,css){
    const bg=css.backgroundImage;
    if(css.backgroundColor!=='rgba(0, 0, 0, 0)'){
      ctx.fillStyle=css.backgroundColor;ctx.fillRect(rect.x,rect.y,rect.width,rect.height);
    }
    if(bg==='none')return false;
    const url=bg.match(/url\("([^"]+)"\)/)?.[1];
    if(url){
      const img=picture(url);if(!img)return false;
      fit(img,rect,css.backgroundSize,css.backgroundPosition);return true;
    }
    if(bg.startsWith('linear-gradient')){
      const stops=bg.match(/rgba?\([^)]+\)/g)||[];
      if(stops.length<2)return false;
      const a=(parseFloat(bg.slice(16))||180)*Math.PI/180,dx=Math.sin(a),dy=-Math.cos(a);
      const span=(Math.abs(width*dx)+Math.abs(height*dy))/2;
      const g=ctx.createLinearGradient(width/2-dx*span,height/2-dy*span,width/2+dx*span,height/2+dy*span);
      stops.forEach((s,i)=>g.addColorStop(i/(stops.length-1),s));
      ctx.fillStyle=g;ctx.fillRect(0,0,width,height);return true;
    }
    return false;
  }
  function sample(){
    probe.clearRect(0,0,96,54);probe.drawImage(frame,0,0,96,54);
    const p=probe.getImageData(0,0,96,54).data;
    let max=0,min=255,total=0,hash=0;
    for(let i=0;i<p.length;i+=4){
      const v=(p[i]+p[i+1]+p[i+2])/3;
      min=Math.min(min,v);max=Math.max(max,v);total+=v;
      hash=(Math.imul(hash,31)+p[i]+3*p[i+1]+7*p[i+2])|0;
    }
    return {span:Math.round(max-min),mean:Math.round(total/5184),hash};
  }
  const full={x:0,y:0,width,height};
  function paint(){
    ctx.fillStyle='#15161c';ctx.fillRect(0,0,width,height);
    let bg=false,layers=0,clock=false;
    for(const el of document.querySelectorAll('html,body,#bg-layer,#background,#bg,.background,#wallpaper-bg')){
      const css=getComputedStyle(el);
      if(css.display==='none'||css.visibility==='hidden')continue;
      const rect=el===document.body||el===document.documentElement?full:el.getBoundingClientRect();
      bg=paintBg(el,rect,css)||bg;
    }
    for(const el of document.querySelectorAll('canvas,video,img')){
      const box=el.getBoundingClientRect();
      if(box.width<96||box.height<96||box.bottom<0||box.right<0||box.x>=width||box.y>=height||
         !el.checkVisibility({visibilityProperty:true,opacityProperty:true}))continue;
      const css=getComputedStyle(el);
      if(el.tagName==='VIDEO' && el.readyState<2 || el.tagName==='IMG' && !el.naturalWidth)continue;
      ctx.save();
      ctx.globalAlpha=Number(css.opacity);
      try{
        if(el.tagName==='CANVAS')bg=paintBg(el,box,css)||bg;
        fit(el,box,css.objectFit,css.objectPosition);layers++;
      }catch{}finally{ctx.restore()}
    }
    // HTML-only slide clocks draw text over a time-dependent CSS image.
    if(!layers && bg){
      for(const el of document.querySelectorAll('.column .num,.column2 .colon')){
        const r=el.getBoundingClientRect();if(r.bottom<0||r.top>=height)continue;
        const s=getComputedStyle(el);
        ctx.save();ctx.font=s.font;ctx.fillStyle=s.color;ctx.globalAlpha=Number(s.opacity);
        ctx.textAlign='center';ctx.textBaseline='middle';
        ctx.fillText(el.classList.contains('colon')?':':el.textContent.slice(0,5),r.x+r.width/2,r.y+r.height/2);
        ctx.restore();clock=true;
      }
    }
    return {bg,layers,clock};
  }
  // Only a small in-memory video packet crosses the process boundary.
  // No desktop surfaces, browser screenshots or video files are involved.
  let encoder, codec, sent=0, output, error, ready=false, lastHash, scans=0, start=performance.now();
  for (const candidate of codecs){
    const cfg={codec:candidate,width,height,bitrate:40000000,framerate:24,latencyMode:'realtime'};
    if(candidate.startsWith('avc'))cfg.avc={format:'annexb'};
    if(!(await VideoEncoder.isConfigSupported(cfg)).supported)continue;
    codec=candidate;
    encoder=new VideoEncoder({output(chunk){
      const data=new Uint8Array(chunk.byteLength);chunk.copyTo(data);
      output?.({key:chunk.type==='key',data:data.toBase64()});
    },error(){error=true;output?.(null)}});
    encoder.configure(cfg);break;
  }
  if(!encoder)throw Error('no-codec');
  window.__prismNext=async({key,rate})=>{
    window.__prismRate(rate);
    if(error)throw Error('encoder');
    if(!rate)return null;
    const info=paint();
    if(!info.layers&&!info.clock)return null;
    const metrics=(!ready||diagnostics)?sample():null;
    if(!ready){
      const elapsed=performance.now()-start;
      if(!metrics||metrics.span<14||metrics.mean<7||elapsed<340)return null;
      const changed=lastHash!==undefined && lastHash!==metrics.hash;
      lastHash=metrics.hash;
      if(!info.clock && !changed && (++scans<12 || elapsed<3500))return null;
      ready=true;
    }
    const vf=new VideoFrame(frame,{timestamp:Math.round(performance.now()*1000)});
    if(diagnostics){
      info.viewport=[innerWidth,innerHeight,devicePixelRatio];
      info.input=[vf.displayWidth,vf.displayHeight];
    }
    let packet;
    try {
      packet=await new Promise(resolve=>{
        output=resolve;encoder.encode(vf,{keyFrame:key||sent%96===0});sent++;
      });
    }finally{vf.close();output=null}
    if(!packet)throw Error('encoding');
    return {...packet,codec,...(diagnostics?{info,metrics}:{})};
  };
  return codec;
}
