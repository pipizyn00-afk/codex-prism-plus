/* Codex Prism · GPL-3.0-only · Files are selected by the normalized config, never by an arbitrary path. */
import fs from 'node:fs';
import { resolveWallpaperFilePath } from '../config/store.mjs';
import { SPECTRUM, readSpectrumAsset, spectrumVideo, spectrumReading } from '../config/spectrum.mjs';

// Codex can block for several seconds while it opens a long conversation.
const SLICE_TIMEOUT=30000;

export function activeMediaKey(cfg, homeDir) {
  const wp = cfg.wallpaper;
  if (!cfg.enabled || !wp.enabled || wp.scene || !wp.file) return '';
  if (wp.file === SPECTRUM.file) return SPECTRUM.file + (cfg.smartVideo ? '' : ':single');
  const full = resolveWallpaperFilePath(wp.file, homeDir);
  if (!full) return '';
  try {
    const st = fs.statSync(full);
    return wp.file + ':' + st.size + ':' + Math.trunc(st.mtimeMs);
  } catch {
    return '';
  }
}

export function selectWallpaperFile(wallpaper, patch) {
  const selected = patch.file === SPECTRUM.file ? SPECTRUM : wallpaper.library.find(x => x.file === patch.file);
  for (const field of ['library', 'file', 'mime', 'kind', 'name']) delete patch[field];
  if (selected) Object.assign(patch, selected);
}

// Only our two hash-checked files use this 12 x 1 s fragmented layout.
// Read top-level box lengths once instead of scanning large blobs in each renderer.
function boundaries(bytes) {
  const offsets=[];
  for(let at=0; at<bytes.length;) {
    const length=bytes.readUInt32BE(at);
    if (length<8 || at+length>bytes.length) throw new Error('Invalid Spectrum fragment');
    if (bytes.toString('ascii',at+4,at+8)==='moof') offsets.push(at);
    at+=length;
  }
  if (offsets.length!==12) throw new Error('Unexpected Spectrum duration');
  return [...offsets,bytes.length];
}

// Deliver each slice separately so a full base64 string is never allocated by the daemon.
// The renderer consumes and deletes this per-window queue in __codexPrismApplyHostState.
// A keyed queue survives an interrupted transfer. CDP keeps calls in order, so its
// length already includes a slice whose reply came too late.
export async function transferWallpaper(session, cfg, homeDir, key='') {
  const file = cfg.wallpaper.file;
  const bytes = file === SPECTRUM.file
    ? readSpectrumAsset(spectrumVideo)
    : fs.readFileSync(resolveWallpaperFilePath(file, homeDir));
  const queue='window.__codexPrismIncomingMedia';
  const resumable=key && file!==SPECTRUM.file;
  const held=await session.evaluate(resumable
    ? `(()=>{const k=${JSON.stringify(key)},q=${queue};if(q?.key===k)return q.length;(${queue}=[]).key=k;return 0})()`
    : queue+' = []; true;',{timeoutMs:SLICE_TIMEOUT});
  if (!bytes) return;
  async function send(data, target, skip=0) {
    // Keep the first message small, then batch large video transfers.
    // Both sizes are multiples of three so only the final slice needs padding.
    for(let offset=0;offset<data.length;) {
      const end=Math.min(data.length,offset+(offset===0?150_000:750_000));
      if(skip-->0){offset=end;continue;}
      const chunk=data.toString('base64',offset,end);
      await session.evaluate(target+'.push('+JSON.stringify(chunk)+'); true;',{timeoutMs:SLICE_TIMEOUT});
      offset=end;
    }
  }
  await send(bytes,queue,resumable?held:0);
  if(file===SPECTRUM.file) {
    const low=cfg.smartVideo ? readSpectrumAsset(spectrumReading) : null;
    const index=[boundaries(bytes),low && boundaries(low)];
    await session.evaluate(queue+'.index='+JSON.stringify(index)+'; '+queue+'.low=[]; true;');
    if(low) await send(low,queue+'.low');
  }
}
