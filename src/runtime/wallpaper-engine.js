/* Codex Prism · GPL-3.0-only · Modified 2026-12-20. Rendering optimizations by wmy5555 (#13). */
/* Codex Prism — Static Image & Live Video Wallpaper Runtime Module
 * Licensed under GPL-3.0-only
 */
// Adapted for built-in scenes and a multi-image library, 2026-12-14.
  'use strict';

  const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
  const ALLOWED_VIDEO_TYPES = new Set(['video/mp4', 'video/webm']);
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

  function mountWallpaperEngine({ doc = document, win = window } = {}) {
    let layer = null;
    let mediaEl = null;
    let dimEl = null;
    let objectUrl = null, currentBlob = null;
    let spectrumTracks = null, reading = false;
    let stream = null, capped = null;
    let currentKind = 'none';
    let currentFile = '';
    let pauseOnBlur = true, scrolling = false, typing = false;
    let activeEnabled = false;
    let destroyed = false;
    let liveFile='', surface=null, decoder=null, decoded=0;
    function endWeb(){
      if(decoder&&decoder.state!=='closed')decoder.close();
      decoder=null;surface?.remove();surface=null;liveFile='';decoded=0;
      if(mediaEl)mediaEl.hidden=false;
      layer?.removeAttribute('data-web-state');
    }
    function fallback(){
      endWeb();colors?.apply(mediaEl);
      layer?.setAttribute('data-web-state','preview');
      dock?.toast(text('网页未能渲染，已保留静态图','The page could not render. A still is shown instead.'),text('重试','Retry'),()=>sendHost({type:'requestSync'}));
      win.__prismWorkshop?.({webStatus:'preview'});
      return -1;
    }
    function webFrame(file,packet){
      if(destroyed||!activeEnabled||!layer||file!==currentFile||file!==liveFile||file!==config.wallpaper.file)return -1;
      if(packet?.error)return fallback();
      // Preserve the last complete frame during thread switches, scrolling and typing.
      const paused=()=>doc.hidden||((pauseOnBlur||config.blurSaver)&&!doc.hasFocus())||
        (typing&&config.inputPriority)||(scrolling&&config.freezeOnScroll);
      if(decoded&&paused())return 0;
      if(decoder?.decodeQueueSize>=5)return 0;
      if(packet){
        try{
          if(!decoder){
            if(!packet.key)return 24;
            const output=doc.createElement('canvas');
            output.className='cp-wp-media';output.dataset.web=webActive;
            const {width,height}=catalogs.webOutput;
            output.width=width;output.height=height;
            const ctx=output.getContext('2d',{alpha:false});
            const handle=new VideoDecoder({
              output(frame){
                try{
                  if(destroyed||decoder!==handle||file!==liveFile)return;
                  if(frame.displayWidth!==width||frame.displayHeight!==height||
                     frame.visibleRect.width!==width||frame.visibleRect.height!==height)return fallback();
                  ctx.drawImage(frame,0,0);
                  if(!decoded++){
                    surface=output;layer.insertBefore(output,dimEl);
                    mediaEl.hidden=true;
                    layer.dataset.webState='live';
                    colors?.apply(output);
                    win.__prismWorkshop?.({webStatus:'live'});
                  }
                }finally{frame.close()}
              },
              error(){if(decoder===handle)fallback()}
            });
            decoder=handle;
            handle.configure({codec:packet.codec,codedWidth:width,codedHeight:height,optimizeForLatency:true});
          }
          decoder.decode(new EncodedVideoChunk({type:packet.key?'key':'delta',timestamp:Math.round(performance.now()*1000),
            data:Uint8Array.fromBase64(packet.data)}));
        }catch{return fallback()}
      }
      if(!decoded)return 24;
      return config.performanceMode||(reading&&config.smartVideo)||decoder?.decodeQueueSize>2?12:24;
    }
    win.__codexPrismWebFrame=webFrame;

    const cleanup = [];
    const listen = (t, type, fn, opts) => {
      t.addEventListener(type, fn, opts);
      cleanup.push(() => t.removeEventListener(type, fn, opts));
    };

    function syncReading() {
      const low = reading && config.smartVideo && !doc.hidden && !mediaEl?.paused;
      stream?.rate(low);
      if (!low || stream || mediaEl?.tagName !== 'VIDEO') {
        capped?.dispose(); capped=null;
      } else capped ||= capImportedVideo(mediaEl);
    }

    function syncVideoPlayback() {
      if (mediaEl?.tagName !== 'VIDEO') return;
      const busy = (typing && config.inputPriority) || (scrolling && config.freezeOnScroll);
      const away = (pauseOnBlur || config.blurSaver) && (doc.hidden || !doc.hasFocus());
      if (!activeEnabled || busy || away || (config.deepSleep && doc.hidden)) {
        try { mediaEl.pause(); } catch {}
      } else {
        if (!mediaEl.paused) return syncReading();
        try { Promise.resolve(mediaEl.play()).catch(() => {}); } catch {}
      }
      syncReading();
    }

    listen(doc, 'visibilitychange', syncVideoPlayback);
    listen(win, 'blur', syncVideoPlayback);
    listen(win, 'focus', syncVideoPlayback);

    function ensureLayer() {
      if (destroyed) return null;
      if (layer && layer.isConnected) return layer;
      layer = doc.getElementById('codex-prism-wallpaper-layer');
      if (!layer) {
        layer = doc.createElement('div');
        layer.id = 'codex-prism-wallpaper-layer';
        layer.setAttribute('aria-hidden', 'true');
        dimEl = doc.createElement('div');
        dimEl.className = 'cp-wp-dim';
        layer.appendChild(dimEl);
        (doc.body || doc.documentElement).prepend(layer);
      } else {
        dimEl = layer.querySelector('.cp-wp-dim');
      }
      return layer;
    }

    function stopStream() {
      capped?.dispose(); capped=null;
      stream?.dispose();
      stream = null;
    }

    function removeLayer() {
      endWeb();
      stopStream();
      if (mediaEl) {
        try { if (typeof mediaEl.pause === 'function') mediaEl.pause(); } catch {}
        mediaEl.remove();
        mediaEl = null;
      }
      if (layer) {
        layer.remove();
        layer = null;
      }
      dimEl = null;
    }

    function revokeUrl() {
      stopStream();
      spectrumTracks = null;
      if (objectUrl) {
        try { URL.revokeObjectURL(objectUrl); } catch {}
        objectUrl = null;
      }
    }

    function apply(cfg) {
      if (destroyed) return;
      const wp = cfg?.wallpaper || {};
      pauseOnBlur = wp.pauseOnBlur !== false;
      const rootEl = doc.documentElement;

      rootEl.style.setProperty('--codex-prism-dim', String((Number(wp.dim ?? 28)) / 100));
      const blur = Number(wp.blur ?? 3);
      rootEl.style.setProperty('--codex-prism-blur', `${blur}px`);
      rootEl.style.setProperty('--codex-prism-panel-alpha', String((Number(wp.panelAlpha ?? 56)) / 100));
      rootEl.style.setProperty('--codex-prism-bubble-alpha', String((Number(wp.bubbleAlpha ?? 54)) / 100));
      rootEl.style.setProperty('--codex-prism-conv-overlay', String((Number(wp.convOverlay ?? 18)) / 100));
      rootEl.style.setProperty('--codex-prism-fit', wp.fit === 'contain' ? 'contain' : 'cover');
      rootEl.style.setProperty('--codex-prism-pos', wp.position || 'center');

      const useScene = Boolean(wp.scene);
      const ready = currentFile === wp.file && objectUrl && currentKind !== 'none';
      const spectrum = !useScene && wp.file === catalogs.spectrum.file;
      const showPoster = spectrum && !ready && catalogs.videoPreview;
      activeEnabled = Boolean(cfg.enabled && wp.enabled && (useScene || ready || showPoster));
      rootEl.setAttribute('data-codex-prism-wallpaper', activeEnabled ? '1' : '0');

      if (!activeEnabled) {
        removeLayer();
        return;
      }

      const hostLayer = ensureLayer();
      if (!hostLayer) return;
      const nextWeb=!useScene&&ready&&webActive&&webFiles[wp.file]===webActive?wp.file:'';
      if(liveFile!==nextWeb){
        endWeb();
        if(nextWeb){liveFile=nextWeb;hostLayer.dataset.webState='loading'}
      }
      hostLayer.toggleAttribute('data-sharp', blur === 0);
      const wantTag = !useScene && ready && currentKind === 'video' ? 'VIDEO' : 'IMG';
      if (!mediaEl || mediaEl.tagName !== wantTag) {
        stopStream();
        mediaEl?.pause?.();
        mediaEl?.remove();
        mediaEl = doc.createElement(wantTag === 'VIDEO' ? 'video' : 'img');
        mediaEl.className = 'cp-wp-media';
        mediaEl.alt = '';
        if (wantTag === 'VIDEO') {
          mediaEl.muted = true;
          mediaEl.loop = true;
          // Playback is controlled by syncVideoPlayback, including while the window is hidden.
          mediaEl.preload = 'auto';
          mediaEl.playsInline = true;
        }
        hostLayer.insertBefore(mediaEl, dimEl || null);
      }
      const key = wp.scene || wp.file;
      const mediaSrc = showPoster || objectUrl;
      if (mediaEl.dataset.source !== key || (!useScene && mediaEl.src !== (stream?.url || mediaSrc))) {
        stopStream();
        mediaEl.dataset.source = key;
        if (wantTag === 'VIDEO') {
          if (spectrum && catalogs.videoPreview) mediaEl.poster = catalogs.videoPreview;
          else mediaEl.removeAttribute('poster');
        }
        if (wantTag === 'VIDEO' && spectrumTracks) {
          stream = spectrumStream(mediaEl, spectrumTracks, () => {
            stopStream();
            mediaEl.src = objectUrl;
            applyAll(false);
          });
        }
        mediaEl.src = useScene ? sceneImage(wp.scene, true) : stream?.url || mediaSrc;
      }
      syncVideoPlayback();
    }

    function setMediaBlob(blob, mime, cfg, index, low) {
      if (destroyed) return;
      if(liveFile&&currentFile===cfg.wallpaper.file&&surface&&webActive===surface.dataset.web&&blob){
        apply(cfg);return;
      }
      // A repeated sync of the playing file must not restart its video.
      if (blob && blob === currentBlob && objectUrl && currentFile === cfg.wallpaper.file) {
        apply(cfg);
        return;
      }
      revokeUrl();
      currentBlob = blob;
      currentFile = cfg.wallpaper.file;
      if (!blob) {
        currentKind = 'none';
        apply(cfg);
        return;
      }
      const normMime = String(mime || blob.type || '').toLowerCase();
      if (ALLOWED_VIDEO_TYPES.has(normMime)) currentKind = 'video';
      else if (ALLOWED_IMAGE_TYPES.has(normMime)) currentKind = 'image';
      else {
        currentKind = 'none';
        apply(cfg);
        return;
      }
      if (currentFile === catalogs.spectrum.file && index?.[0]) {
        spectrumTracks = [{data:blob, cuts:index[0]}, low && {data:low, cuts:index[1]}];
      }
      objectUrl = URL.createObjectURL(blob);
      apply(cfg);
    }

    function getPreviewUrl(file) {
      return file && file === currentFile ? objectUrl : null;
    }

    function getKind() {
      return currentKind;
    }

    async function validateMediaFile(file) {
      if (!file) throw new Error('No file selected.');
      const mime = String(file.type || '').toLowerCase();
      const isVideo = ALLOWED_VIDEO_TYPES.has(mime);
      const isImage = ALLOWED_IMAGE_TYPES.has(mime);
      if (!isVideo && !isImage) {
        throw new Error('Supported formats: PNG, JPG, WebP, GIF, AVIF, MP4, WebM.');
      }
      const maxBytes = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
      if (file.size <= 0 || file.size > maxBytes) {
        throw new Error(`File size must be under ${Math.round(maxBytes / (1024 * 1024))} MB.`);
      }
      const url = URL.createObjectURL(file);
      const source = doc.createElement(isImage ? 'img' : 'video');
      let timer;
      try {
        if (isImage) {
          source.src = url;
          await source.decode();
          if (!source.naturalWidth || source.naturalWidth * source.naturalHeight > 60_000_000) {
            throw new Error('Image exceeds 60 MP.');
          }
        } else {
          source.muted = true;
          await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Video timed out')), 10000);
            source.onloadeddata = resolve;
            source.onerror = () => reject(new Error('Video decode failed.'));
            source.src = url;
          });
        }
        const cv = doc.createElement('canvas');
        cv.width = 192;
        cv.height = 108;
        const width = source.naturalWidth || source.videoWidth;
        const height = source.naturalHeight || source.videoHeight;
        const scale = Math.max(cv.width / width, cv.height / height);
        cv.getContext('2d').drawImage(source, (192-width*scale)/2, (108-height*scale)/2, width*scale, height*scale);
        const thumb = cv.toDataURL('image/jpeg', .65).split(',')[1];
        return { mime, kind: isVideo ? 'video' : 'image', thumb };
      } finally {
        clearTimeout(timer);
        source.removeAttribute('src');
        URL.revokeObjectURL(url);
      }
    }

    function arrayBufferToBase64(buf) {
      const bytes = new Uint8Array(buf);
      const chunk = 0x8000;
      const parts = [];
      for (let i = 0; i < bytes.length; i += chunk) {
        parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
      }
      return btoa(parts.join(''));
    }

    async function uploadMediaFile(file, sendHost) {
      const { mime, kind, thumb } = await validateMediaFile(file);
      const ab = await file.arrayBuffer();
      const b64 = arrayBufferToBase64(ab);
      const chunkSize = 200_000;
      const totalChunks = Math.ceil(b64.length / chunkSize);
      const uploadId = `wp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      if (!sendHost({
        type: 'wallpaperStart',
        thumb,
        id: uploadId,
        name: String(file.name || `wallpaper.${kind === 'video' ? 'mp4' : 'png'}`).slice(0, 128),
        mime,
        totalChunks,
      })) throw new Error('offline');
      for (let i = 0; i < totalChunks; i++) {
        sendHost({
          type: 'wallpaperChunk',
          id: uploadId,
          index: i,
          data: b64.slice(i * chunkSize, (i + 1) * chunkSize),
        });
      }
      sendHost({ type: 'wallpaperCommit', id: uploadId });
      return { mime, kind };
    }

    function destroy() {
      if (destroyed) return;
      if(win.__codexPrismWebFrame===webFrame)delete win.__codexPrismWebFrame;
      destroyed = true;
      for (const fn of cleanup.splice(0)) {
        try { fn(); } catch {}
      }
      removeLayer();
      sceneCache.clear();
      revokeUrl();
      const rootEl = doc.documentElement;
      rootEl.removeAttribute('data-codex-prism-wallpaper');
      for (const prop of Array.from(rootEl.style)) {
        if (prop.startsWith('--codex-prism-')) rootEl.style.removeProperty(prop);
      }
    }

    return {
      apply,
      setMediaBlob,
      reading(value) { reading=value; syncReading(); },
      typing(value) { typing = value; if (!disposed) syncVideoPlayback(); },
      scrolling(value) { scrolling = value; if (!disposed && config.freezeOnScroll) syncVideoPlayback(); },
      get media(){return activeEnabled ? surface||mediaEl : null;},
      getPreviewUrl,
      getKind,
      uploadMediaFile,
      destroy,
    };
  }
