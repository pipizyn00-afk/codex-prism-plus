/* Codex Prism · GPL-3.0-only · Modified 2026-12-22. Rendering optimizations by wmy5555 (#13). */
/* Codex Prism · GPL-3.0-only · 2026-12-14 · Modified 2026-12-18
 * Bind the upstream horizon, ripple field and pointer optics to visible Codex
 * surfaces. Never replace transcript nodes or animate historical turns. */
// Project pagination normally offers "Show less" only on the last page.
// Reuse the project list's own callback so the app persists the new limit.
function mountProjectCollapse(host) {
  const pagination = '[data-sidebar-project-drop-zone="project-pagination"]';
  const expanded = '[data-app-action-sidebar-project-show-all="true"]';
  const marker = '[data-cp-project-collapse]';
  let nav, frame = 0;

  function collapseAction(more) {
    const list = more.closest('[data-sidebar-archive-list]');
    if (!list || !more.closest(expanded) || !/^(展开显示|显示更多|Show more)$/i.test(more.textContent.trim())) return;
    // React can keep the previous render on the DOM node. Accept only a
    // matching, expanded project list, never a parent section or another list.
    const key = Object.keys(list).find(k => k.startsWith('__reactFiber$'));
    const fiber = key && list[key];
    for (const node of [fiber, fiber?.alternate]) {
      const p = node?.return?.memoizedProps;
      if (p?.expanded === true && p.showLessButton && p.maxItems === 5 &&
          p.navigationListId && p.navigationListId === list.dataset.sidebarArchiveList &&
          typeof p.onExpandedChange === 'function' &&
          list.querySelectorAll('[data-app-action-sidebar-thread-row]').length > p.maxItems) {
        return p.onExpandedChange;
      }
    }
  }

  function sync() {
    frame = 0;
    if (!nav?.isConnected || disposed || !config.enabled) return;
    for (const row of nav.querySelectorAll(pagination)) {
      const more = row.querySelector('button:not(' + marker + ')');
      let button = row.querySelector(marker);
      if (!more || !collapseAction(more)) {
        button?.remove();
        continue;
      }
      if (!button) {
        button = more.cloneNode(true);
        button.dataset.cpProjectCollapse = '';
        button.removeAttribute('id');
        button.removeAttribute('aria-label');
        button.removeAttribute('aria-busy');
        button.removeAttribute('aria-disabled');
        button.removeAttribute('aria-expanded');
        button.type = 'button';
        const label = more.textContent.trim().toLowerCase() === 'show more' ? 'Show less' : '收起';
        (button.querySelector('span span') || button).textContent = label;
        button.title = label === '收起' ? '收起到 5 条对话' : 'Show only 5 chats';
        button.style.marginInlineStart = '8px';
        row.append(button);
      }
      button.disabled = more.disabled || more.getAttribute('aria-busy') === 'true' ||
        more.getAttribute('aria-disabled') === 'true';
    }
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(sync);
  }
  const observer = new MutationObserver(changes => {
    if (changes.some(m => m.type === 'attributes' ||
        m.target.parentElement?.closest(pagination) ||
        (m.type === 'childList' && !m.target.closest('[data-app-action-sidebar-thread-row]')))) schedule();
  });
  listen(host, 'click', event => {
    const button = event.target.closest?.(marker);
    if (!button || !nav?.contains(button) || button.disabled) return;
    const more = button.parentElement.querySelector('button:not(' + marker + ')');
    const change = more && collapseAction(more);
    if (!change) return schedule();
    event.stopPropagation();
    more.focus({preventScroll:true});
    change(false);
    requestAnimationFrame(() => {
      if (!disposed && more.isConnected) more.scrollIntoView({block:'nearest'});
    });
  });
  function clear() {
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    nav?.querySelectorAll(marker).forEach(el => el.remove());
    nav = null;
  }
  function connect() {
    if (nav?.isConnected) return;
    if (nav) clear();
    nav = host.querySelector('[data-sidebar-navigation-root]');
    if (!nav) return;
    observer.observe(nav, {subtree:true, childList:true, characterData:true, attributes:true,
      attributeFilter:['data-app-action-sidebar-project-show-all','aria-busy','aria-disabled']});
    schedule();
  }
  return {connect, clear};
}

// Local Prism customization · 2026-12-26. Resend unchanged text on an explicit click.
function mountUnchangedResend(host) {
  const selector = 'form.user-message-edit';
  const entries = new Map();
  let active = false;
  const react = (node, prefix) => node[Object.keys(node).find(key => key.startsWith(prefix))];

  function resolve(form, button) {
    if (!button?.disabled || button.form !== form || button.getAttribute('aria-busy') === 'true') return;
    const live = react(button, '__reactProps$');
    if (live?.disabled !== true || typeof live.onClick !== 'function') return;
    let fiber = react(form, '__reactFiber$');
    for (let depth = 0; fiber && depth < 10; depth++, fiber = fiber.return) {
      for (const node of [fiber, fiber.alternate]) {
        const p = node?.memoizedProps;
        if (!p?.sentEdit || p.followupEdit || p.editableAttachments) continue;
        const cache = node.updateQueue?.memoCache?.data;
        if (!cache) continue;
        // Match the committed button, including after React switches buffers.
        const state = cache.find(row => row.at(-1)?.controls?.onSendClick === live.onClick)?.at(-1);
        const c = state?.controls, editor = state?.editor;
        if (!c || c.onSendKeyDown !== live.onKeyDown || c.submitDisabled !== true ||
            c.pending !== false || c.viewOnly !== false || c.cancelDisabled ||
            !editor?.view?.editable || !form.contains(editor.view.dom)) continue;
        const row = cache.find(r => r.length === 32 && r[7] === editor && r[8] === p.sentEdit &&
          r[9] === r[20] && r[22] === r[31]?.canSubmit && typeof r[22] === 'function');
        if (!row) continue;
        const guard = row[31], history = cache.find(r => r.length === 15 && r.at(-1)?.confirmHistory === guard.confirmHistory)?.at(-1);
        // Only the known sent-edit predicate is supported. Fail closed on app changes.
        if (String(guard.canSubmit) !== '()=>!L()&&R()&&!N()&&!h?.isSendBlockedNow()' ||
            !Object.getOwnPropertyDescriptor(guard, 'canSubmit')?.writable ||
            !String(c.submit).includes('.canSubmit()') || !String(c.submit).includes('.confirmHistory()') ||
            guard.locked !== false || guard.submitDisabled !== true || guard.recoveryNotice != null ||
            history?.hasLatestTurn !== true || row[21] != null) continue;
        const current = row[18], pending = row[19], unchanged = row[20];
        const ready = () => !pending() && current() === true && unchanged() === true;
        if (!p.sentEdit.originalMessage?.trim() || !editor.getText(undefined, {preserveLiteralMarkdown:true}).trim() ||
            !ready() || guard.canSubmit() !== false) continue;
        return { c, guard, ready, editor, sent:p.sentEdit };
      }
    }
  }

  function restore(entry) {
    if (!entry.copy) return;
    entry.copy.remove();
    entry.button.style.removeProperty('display');
    entry.copy = entry.button = entry.sent = null;
  }
  function sync(form, entry) {
    const button = form.querySelector('button[type="submit"]');
    let action;
    try { action = resolve(form, button); } catch { /* Unrecognized native editor. */ }
    if (!action || entry.button !== button || entry.sent !== action.sent || !entry.copy?.isConnected) restore(entry);
    if (!action) return;
    if (!entry.copy) {
      if (button.style.display) return;
      const copy = button.cloneNode(false);
      copy.type = 'button';
      copy.disabled = false;
      for (const key of ['id','aria-label','aria-disabled','name','form']) copy.removeAttribute(key);
      copy.dataset.cpResend = '';
      copy.style.setProperty('background','var(--cp-action)','important');
      copy.style.setProperty('color','var(--cp-on-action)','important');
      entry.button = button;
      entry.copy = copy;
      entry.sent = action.sent;
      button.style.setProperty('display','none','important');
      button.after(copy);
    }
    entry.confirming = action.guard.confirmingNewerHistory;
    const label = action.guard.confirmingNewerHistory ? button.textContent : '重新发送';
    if (entry.copy.textContent !== label) entry.copy.textContent = label;
    entry.copy.title = action.guard.confirmingNewerHistory ? label : '按原文重新发送，将替换回复并移除后续消息';
  }
  listen(host, 'click', event => {
    const copy = event.target.closest?.('[data-cp-resend]');
    if (!copy) return;
    event.preventDefault();
    event.stopPropagation();
    const form = copy.closest(selector), entry = entries.get(form);
    if (!active || !event.isTrusted || event.detail > 1 || entry?.copy !== copy || !config.enabled || disposed ||
        !copy.getClientRects().length || copy.closest('[inert],[data-app-shell-active-page="false"]')) return;
    let action;
    try { action = resolve(form, entry.button); } catch { return restore(entry); }
    if (!action || entry.sent !== action.sent) return restore(entry);
    const {c, guard, ready, editor} = action;
    if (editor.view.composing) return;
    if (entry.confirming !== guard.confirmingNewerHistory) return sync(form, entry);
    // Native submit checks this once, synchronously. Restore before history
    // confirmation or serialization. Never edit the original message or draft.
    const original = guard.canSubmit;
    guard.canSubmit = () => {
      guard.canSubmit = original;
      return ready();
    };
    try { c.submit(); } finally { guard.canSubmit = original; }
  }, {capture:true});

  function clear() {
    active = false;
    for (const entry of entries.values()) {
      entry.observer.disconnect();
      restore(entry);
    }
    entries.clear();
  }
  function connect() {
    active = true;
    for (const [form, entry] of entries) {
      if (host.contains(form)) continue;
      entry.observer.disconnect();
      restore(entry);
      entries.delete(form);
    }
    for (const form of host.querySelectorAll(selector)) {
      if (entries.has(form)) continue;
      const entry = {};
      entry.observer = new MutationObserver(() => sync(form, entry));
      entry.observer.observe(form, {subtree:true, childList:true, characterData:true,
        attributes:true, attributeFilter:['disabled','aria-busy','contenteditable']});
      entries.set(form, entry);
      sync(form, entry);
    }
  }
  // The app can finish loading history without changing the disabled attribute.
  function refresh(event) {
    const form = event.target.closest?.(selector);
    if (!active || !form || disposed || !config.enabled) return;
    if (!entries.has(form)) connect();
    else sync(form, entries.get(form));
  }
  listen(host, 'focusin', refresh);
  listen(host, 'pointerover', refresh);
  return {connect, clear};
}


function mountConversation() {
  let pane, composer, rim, layer, sky, glyphs, waves, gridKey;
  let streaming = false, home = false, focused = false;
  let rescanId = 0, frameId = 0, last = 0, wakeUntil = 0, finishAt = 0;
  let pointer = null, lastPointer = 0, skyKey = '';
  let driftTimer=0, driftFrame=0, lastGlyph=0, scrollingList=false;
  let holdUntil = 0, idleTimer = 0, scrolled = false, inChat = false, pickerOpen = false;
  const settle=createScrollSettle(()=>{endScroll();resume();});
  let pendingScan = false, rimDirty = true, needsPaint = false, sleeping = false;
  let away = false, typing = false, composing = false, typeTimer = 0;
  let switching=false;
  const paused = () => switching || scrolled || pickerOpen || !!idleTimer || away || typing;
  // Thread selection, page activation and scroll restoration arrive separately.
  // Keep one hold across the entire burst, including the old composer's teardown.
  const switchSettle=createScrollSettle(endSwitch);
  function beginSwitch(){
    if(disposed || sleeping || doc.hidden || !config.enabled || !config.wallpaper.enabled ||
        !(config.freezeOnScroll || config.adaptiveFps))return;
    if(!switching){
      switching=true;
      paper.scrolling(true);
      suspendPaint();
      stopDrift();
      if(config.adaptiveFps)mascot.scrollHold(true);
    }
    switchSettle.extend();
  }
  function endSwitch(){
    if(!switching)return;
    switching=false;
    switchSettle.cancel();
    mascot.scrollHold(scrolled && config.adaptiveFps);
    paper.scrolling(scrolled);
    if(disposed || sleeping)return;
    if(!scrolled && !typing)glass.flush();
    syncDrift();
    resume();
  }
  function focusBudget() {
    const next = config.enabled && config.blurSaver && (doc.hidden || !doc.hasFocus());
    if (next === away) return;
    away = next;
    setAttr(de,'data-codex-prism-win-blur',away?'1':null);
    if (away) {
      feedback.stopFlow();
      cancelAnimationFrame(frameId); frameId=wakeUntil=0;
      rim?.cancelPendingRaf();
    } else if (!sleeping) resume();
    syncDrift();
  }
  const host = doc.getElementById('root');
  const projectCollapse = mountProjectCollapse(host);
  const resend = mountUnchangedResend(host);
  let resting=false;
  const readingClock=mountReadingClock(reading=>{
    paper.reading(reading);
    resting=reading && config.onDemand;
    mascot.rest(resting);
    if (resting && !streaming) {
      rim?.cancelPendingRaf();
      if (last) {cancelAnimationFrame(frameId); frameId=wakeUntil=0;}
    }
  },()=>scrolled || switching);
  const pacer=createFramePacer();
  const glass = mountLiquidGlass(pacer,()=>typing || scrolled || switching);
  const feedback=mountTaskFeedback(()=>away);
  const historyWindow=mountHistoryWindow(()=>{
    if(!rim || sleeping || disposed)return;
    rimDirty=true;
    if(!paused())syncRim();
  });
  const controls = mountComposerControls(open => { pickerOpen = open; hold(180); });
  let taskTimer=0;
  const tasks = mountTaskSignals(scheduleTaskScan);
  const liveBlock = '[data-live-response-surface] :is(p,li,pre,h1,h2,h3), [data-response-update-host]';
  const watchFor = 'form.user-message-edit, ' + composerSel + ', ' + titlebarSel + ', [data-user-message-bubble], [data-app-shell-main-surface], [data-live-response-surface], ' + taskMarkers + ',' + taskKeyNode;
  const watchWithDetails = watchFor + ',' + taskDetails;
  const removedWithDetails = taskApproval + ',' + taskDetails;
  const active = new Set();
  const resize = new ResizeObserver(scheduleScan);
  const observed = new Set();
  function animate(el, frames, opts) {
    if (!moving() || config.reduceCodexMotion || paused() || !el?.animate) return;
    const anim = el.animate(frames, opts);
    active.add(anim);
    anim.onfinish = anim.oncancel = () => active.delete(anim);
  }
  function releaseRim() {
    rim?.teardown();
    rim = null;
    if (composer) {
      composer.removeAttribute('data-codex-prism-prism-box');
      for (const key of ['--ag-px','--ag-py']) composer.style.removeProperty(key);
    }
  }
  function syncRim() {
    if (!composer || !moving() || config.performanceMode || !config.intensity) {rimDirty=false;return releaseRim();}
    if (rim && !rimDirty) return;
    if (paused()) {rimDirty=true;return;}
    rimDirty=false;
    if (!rim) {
      setAttr(composer, 'data-codex-prism-prism-box', 1);
      rim = rimCore.createPrismRimCanvasController({
        isDestroyed: () => disposed, isDarkTheme: () => mode() === 'dark',
        motionReduced: () => !moving(), isSuspended:paused, getMinFrameGapMs:pacer.gap,
        // Short and virtualized threads may not have transcript markers.
        // Keep the fallback scan inside this conversation, never cached siblings.
        getBubbles:()=>historyWindow.bubbles() ?? Array.from(pane?.querySelectorAll('[data-user-message-bubble]')||[]),
        getActiveBox:()=>historyWindow.last()?composer:null,
        getAmbientIntensity: () => config.intensity / 100, getAccentTone: spectrum,
        canMountRealCanvas: el => el === composer || el.hasAttribute('data-user-message-bubble'),
        setAttrIfChanged: setAttr, runGuardedMut: fn => fn(), onComposerRimUpdate: mascot.light,
      });
    }
    rim.rescanNow();
  }
  // The home field keeps a slow clock of its own. Typing and sidebar
  // traversal may cancel the full scene without cancelling the next glyph.
  function canDrift(){
    return home && glyphs && glyphs.mode!=='none' && !disposed && !sleeping && !doc.hidden &&
      !away && !switching && !scrollingList && !config.performanceMode && moving();
  }
  function stopDrift(){
    clearTimeout(driftTimer);
    cancelAnimationFrame(driftFrame);
    driftTimer=driftFrame=0;
  }
  function syncDrift(){
    if(!canDrift())return stopDrift();
    if(driftTimer || driftFrame)return;
    const delay=glyphs.mode==='2d'?200:resting?160:100;
    driftTimer=setTimeout(()=>{
      driftTimer=0;
      if(!canDrift())return;
      if(frameId)return syncDrift();
      driftFrame=requestAnimationFrame(now=>{
        driftFrame=0;
        if(!canDrift())return;
        if(!frameId && now-lastGlyph>=delay-1 && glyphs.needsDraw(now,false))paintGlyphs(now,false);
        syncDrift();
      });
    },delay);
  }
  function releaseSky() {
    stopDrift();lastGlyph=0;
    cancelAnimationFrame(frameId);
    frameId = 0;
    sky?.dispose();
    glyphs?.dispose();
    layer?.remove();
    sky = glyphs = waves = layer = gridKey = pointer = null;
    skyKey=''; needsPaint=false; wakeUntil=last=0;
  }
  function opticsReady() {
    if(disposed || sleeping || !layer?.isConnected)return;
    sky?.invalidate(); glyphs?.invalidate();
    if(doc.hidden || paused())needsPaint=true;
    else wake();
  }
  function syncSky() {
    const field = !config.performanceMode && (config.ripple === 'all' || (home && config.ripple === 'home'));
    if (config.performanceMode && (sky || glyphs)) releaseSky();
    if (!pane || !config.enabled || config.intensity === 0 || (!config.ambientGlow && !field)) return releaseSky();
    if (!layer) {
      layer = doc.createElement('div');
      layer.className = 'cp-atmosphere';
      layer.setAttribute('aria-hidden','true');
      pane.prepend(layer);
    }
    setAttr(layer,'data-home',+home);
    if (config.performanceMode) return;
    const w = pane.clientWidth, h = pane.clientHeight;
    const key=[w,h,devicePixelRatio,home,field,config.ambientGlow].join('/');
    if (!w || !h || skyKey===key) return;
    skyKey=key;
    if (config.ambientGlow && !sky) {
      const cv = doc.createElement('canvas');
      cv.className = 'cp-horizon';
      layer.prepend(cv);
      sky = rippleCore.mountBrandHorizonGlow(cv, { width:0, height:0, conv:!home, onReady:opticsReady });
    } else if (!config.ambientGlow && sky) {
      sky.dispose(); sky = null;
      layer.querySelector('.cp-horizon')?.remove();
    }
    sky?.resize(w, Math.min(h, home ? 540 : 340), Math.min(home ? 1 : .85, devicePixelRatio));
    sky?.invalidate();
    if (field && gridKey !== w + '/' + h) {
      const cols = Math.ceil(w / rippleCore.RIPPLE.cellWidth), rows = Math.ceil(h / rippleCore.RIPPLE.cellHeight);
      const cv = layer.querySelector('.cp-runes') || doc.createElement('canvas');
      cv.className = 'cp-runes';
      if (!cv.isConnected) layer.append(cv);
      cv.width = w; cv.height = h;
      waves = rippleCore.createWaveField(cols,rows);
      if (glyphs) glyphs.resize(cols,rows,waves,1);
      else glyphs = rippleCore.createGlyphField(cv,cols,rows,waves,{onReady:opticsReady});
      gridKey = w + '/' + h;
    } else if (!field && glyphs) {
      glyphs.dispose();
      lastGlyph=0;
      glyphs = gridKey = waves = pointer = null;
      layer.querySelector('.cp-runes')?.remove();
    }
    glyphs?.invalidate();
    syncDrift();
    wake();
  }

  // Input must not start a WebGL burst. Only defer decorative work. Native
  // events, IME composition, scroll position and the caret stay synchronous.
  function suspendPaint() {
    if (frameId && !last) needsPaint=true;
    cancelAnimationFrame(frameId); frameId=0; wakeUntil=0;
    rim?.cancelPendingRaf();
    glass.suspend();
  }
  function hold(ms) {
    holdUntil=Math.max(holdUntil,performance.now()+ms);
    if (idleTimer) return;
    suspendPaint();
    idleTimer=setTimeout(resume,ms);
  }
  function endScroll(){
    if(!scrolled)return;
    settle.cancel();
    clearTimeout(taskTimer);taskTimer=0;
    if(inChat)controls.turnChanged();
    scrolled=false;
    // A pending task may have ended while the window lost focus. Finish
    // reconciliation even when the decorative renderers must stay paused.
    if(pendingScan)scheduleScan();
    scrollingList=false;
    syncDrift();
    if(inChat){
      inChat=false;
      composer?.removeAttribute('data-cp-scrolling');
      rim?.invalidateGeometry();
    }
    controls.scrollHold(false);
    mascot.scrollHold(switching && config.adaptiveFps);
    paper.scrolling(switching);
    if(!disposed && !sleeping && !typing && !switching)glass.flush();
  }
  function resume() {
    clearTimeout(idleTimer); idleTimer=0;
    if(disposed) return;
    const remaining=holdUntil-performance.now();
    if(remaining>1){idleTimer=setTimeout(resume,remaining);return;}
    if(paused()) return;
    if(!pendingScan && rimDirty) syncRim();
    if(needsPaint) wake();
  }
  function beginScroll(chat,hover=false){
    if(!hover && !scrollingList){
      scrollingList=true;
      stopDrift();
    }
    if(!scrolled) {
      scrolled=true;
      suspendPaint();
      controls.scrollHold(true);
      mascot.scrollHold(config.adaptiveFps);
      paper.scrolling(true);
    }
    if(chat && !inChat){
      inChat=true;
      composer.setAttribute('data-cp-scrolling','');
    }
    settle.extend();
  }
  function scroll(ev) {
    if(!config.enabled || disposed || sleeping || doc.hidden || (config.performanceMode && !config.freezeOnScroll))return;
    const node=ev.target;
    if(!node?.nodeType)return;
    if(ev.type==='wheel' && (ev.ctrlKey || (!ev.deltaX && !ev.deltaY) ||
        node.closest?.(menuSurface+',[role="dialog"]')))return;
    if(node.closest?.(sidebarSurface))return beginScroll(false);
    if(!composer || !pane || composer.contains(node) ||
       (node!==doc && !pane.contains(node) && !node.contains?.(pane)))return;
    beginScroll(true);
  }
  function wake(duration = 0) {
    if (!layer || doc.hidden || disposed || config.performanceMode) return;
    if (paused() && !(away && !last)) {needsPaint=true;return;}
    needsPaint=false;
    if (moving() && doc.hasFocus() && (!resting || streaming)) wakeUntil = Math.max(wakeUntil, performance.now() + duration);
    if (!frameId) frameId = requestAnimationFrame(draw);
  }
  function draw(now) {
    frameId = 0;
    if (disposed || !layer || doc.hidden) return;
    const still = !moving() || !doc.hasFocus() || now >= wakeUntil;
    const dt = now - last;
    if (!still && dt < pacer.gap(now,'sky')) return wake();
    last = now;
    const dark = mode() === 'dark';
    const intensity = config.intensity / 100;
    const spectrumKey = spectrum();
    const complete = moving() ? Math.max(0, 1-(now-finishAt)/1250) : 0;
    const lift = streaming ? .16 : focused ? .12 : 0;
    sky?.draw(now, {
      dark, still, conv: !home, ambientIntensity: intensity, spectrum: spectrumKey,
      wpPalette: colors.colors, wpPaletteKey: colors.colors?.join(''),
      reach: (home ? .8 : .64) + lift, strength: (home ? .96 : .69) + lift,
      prism: .42 + lift, surge: finishAt ? complete*.58 : 0, speed: streaming ? 1.45 : .85,
    });
    if (glyphs) paintGlyphs(now,still && !canDrift());
    if (!still) wake();
  }
  function paintGlyphs(now,still){
    const dark=mode()==='dark',intensity=config.intensity/100;
    const dt=Math.min(.05,Math.max(0,now-lastGlyph)/1000);
    lastGlyph=now;
    waves.advance(still && waves.active() ? .05 : dt,12);
    const strength=still?0:Math.max(0,1-(now-lastPointer)/720);
    glyphs.draw(now, {
      dark, conv:!home, da:1, ink: dark ? [144,154,177] : [97,115,137],
      wave:dark ? [198,219,242] : [55,112,196], fontFamily:'Consolas, monospace',
      alphaScale:home ? .88 : .38, nebulaLiftScale:home ? 1 : .44,
      auraLiftScale:.8, prismStrength:intensity, ambientIntensity:intensity, spectrum:spectrum(),
      aura: pointer && strength ? { ...pointer, active:true, strength:strength*intensity, radius:198 } : null,
      auraPhase:now*.0006,
    },still);
  }
  let overNav=false, navY=0, navAt=0;
  function onPointer(ev) {
    if (!pane || !config.enabled || sleeping || doc.hidden) return;
    const press = ev.type === 'pointerdown';
    if(!press && ev.target.closest?.(sidebarSurface)){
      const now=performance.now(), distance=Math.abs(ev.clientY-navY);
      if(!overNav){
        rim?.onPointerMove(ev);
        glass.resetLight();
        overNav=true;
      }else if(config.adaptiveFps && !ev.buttons && now-navAt<130 && distance>=24){
        beginScroll(false,true);
      }
      if(!navAt || now-navAt>=130 || distance>=24){
        navAt=now;navY=ev.clientY;
      }
      return;
    }
    overNav=false;navAt=0;
    if (!moving() || paused() || config.performanceMode) return;
    // A portal can sit directly over the editor. Skip backdrop hit testing
    // and painting while traversing its trigger, slider or menu items.
    if (!press) {
      if (ev.target.closest?.(menuTarget)) return;
      rim?.onPointerMove(ev);
      glass.move(ev);
    }
    if (!pane.contains(ev.target) || ev.target.closest('button,input,textarea,[role="button"],[contenteditable="true"],a')) return;
    if (press && home) mascot.notify('ripple', { x: ev.clientX - composer.getBoundingClientRect().left });
    if (!glyphs) return;
    const now = performance.now();
    if (!press && now - lastPointer < 30) return;
    const r = pane.getBoundingClientRect();
    pointer = { x: ev.clientX-r.left,y:ev.clientY-r.top };
    lastPointer = now;
    if (press) waves.disturb(Math.floor(pointer.x/7), Math.floor(pointer.y/15));
    glyphs.invalidate();
    wake(press ? 2050 : 790);
  }
  function scan() {
    rescanId = 0;
    if (disposed || sleeping) return;
    if (config.enabled) resend.connect();
    const candidates = config.enabled ? [...host.querySelectorAll(composerSel)] : [];
    const visible = candidates.filter(el => {
      if (el.closest('[role="dialog"]') || inactiveSurface(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 90 && r.height > 10 && r.top < innerHeight && r.bottom > 0 && el.querySelector('.ProseMirror,[contenteditable="true"],textarea');
    });
    const next = visible.find(el => el.contains(doc.activeElement)) || visible.at(-1);
    const main = next?.closest('[data-app-shell-main-surface],main') || next?.closest('[data-app-shell-main-pane]');
    const same = next && composer === next;
    pendingScan=false;
    if (composer !== next) { endTyping(); endScroll(); releaseRim(); composer = next; rimDirty=true;pickerOpen=false; }
    const nextHome=!!next && !next.closest('[data-composer-placement="thread"],[data-thread-find-composer],[data-thread-scroll-footer]');
    if (pane !== main) {
      // Move the existing glow and its GPU context between like-sized chat
      // panes. Switching to the home scene still needs its own ripple grid.
      if(main && layer && config.wallpaper.enabled && !home && !nextHome){
        main.prepend(layer);
        pointer=null;
        needsPaint=true;
      }else releaseSky();
      pane=main;
    }
    const targets = new Set([...candidates, ...(pane ? [pane] : [])]);
    for (const el of observed) if (!targets.has(el)) { resize.unobserve(el); observed.delete(el); }
    for (const el of targets) if (!observed.has(el)) { observed.add(el); resize.observe(el); }
    home=nextHome;
    heat.place(home ? composer : null,pane);
    if(historyWindow.sync(pane)) rimDirty=true;
    const task=tasks.read(composer,pane,historyWindow.last());
    const running=task.busy;
    const finished = same && streaming && !running;
    const start = same && !streaming && running;
    if (start || finished) readingClock.touch();
    streaming = running;
    focused = !!composer?.contains(doc.activeElement);
    feedback.apply(composer,pane,task);
    controls.apply(composer);
    glass.apply(composer);
    syncRim();
    syncSky();
    if (start) {
      glyphs?.triggerLiftoffBurst();
      wake(1420);
    } else if (finished && task.phase==='done') {
      finishAt = performance.now();
      wake(1320);
    }
    if (!moving()) for (const anim of active) anim.cancel();
  }
  function scheduleScan() {
    if (sleeping) return;
    if (scrolled && composer?.isConnected) {pendingScan=true;return;}
    if (!rescanId && !disposed) rescanId = requestAnimationFrame(scan);
  }
  // Continuous scrolling can last longer than a whole task. Coalesce only
  // its signals here, leaving geometry and history maintenance for endScroll.
  function scheduleTaskScan(){
    scheduleScan();
    if(!scrolled || taskTimer || disposed || sleeping || doc.hidden)return;
    taskTimer=setTimeout(()=>{
      taskTimer=0;
      if(!scrolled || disposed || sleeping || doc.hidden || !composer?.isConnected ||
          !pane?.isConnected || inactiveSurface(composer))return;
      feedback.apply(composer,pane,tasks.refresh(composer,pane));
    },90);
  }
  const observer = new MutationObserver(changes => {
    if (disposed || !config.enabled) return;
    projectCollapse.connect();
    // A page flip supersedes individual child records. Reconcile the new
    // visible page once, including task state and retained usage.
    if(changes.some(m=>m.attributeName==='data-app-shell-active-page')){
      beginSwitch();
      controls.turnChanged();
      endScroll();
      historyWindow.dirty();
      rimDirty=true;
      dock?.schedulePosition();
      scheduleReadZone();
      scheduleScan();
      return;
    }
    const details = needsTaskDetails();
    const added = details ? watchWithDetails : watchFor;
    const removed = details ? removedWithDetails : taskApproval;
    let count = 0;
    for (const change of changes) {
      // Replacing a text node cannot add controls or change turn identity.
      // Keep the existing deferred geometry pass while scrolling.
      if (!details && !scrolled && change.type==='childList' &&
          change.addedNodes.length<=1 && change.removedNodes.length<=1 &&
          change.addedNodes[0]?.nodeType!==1 && change.removedNodes[0]?.nodeType!==1) continue;
      if(!details && (change.attributeName==='data-tool-kind' || change.attributeName==='data-test-status' ||
          change.attributeName==='data-changed-file-count'))continue;
      if(change.attributeName==='data-app-action-sidebar-thread-selected'){
        if(change.target.matches('[data-app-action-sidebar-thread-row][data-app-action-sidebar-thread-selected="true"]'))beginSwitch();
        controls.turnChanged();
        continue;
      }
      // A recycled list can remove the selected row without changing its
      // attributes. Check cached references only, never scan the sidebar.
      if(change.removedNodes.length)controls.checkView();
      // Virtualized navigation rows never contain a conversation surface.
      if (change.target.closest?.(sidebarSurface)) continue;
      // Cached pages reconcile when activated. Their background task traffic
      // must not run the foreground layout or approval checks.
      if(change.target.closest?.('[data-app-shell-active-page="false"]'))continue;
      // One reconciliation after a burst of recycled turns. Don't walk each
      // newly added subtree for markers that cannot be painted mid-scroll.
      if(scrolled && change.type==='childList' && composer?.isConnected &&
          change.target.closest?.('[data-app-action-timeline-scroll]') &&
          !composer.contains(change.target) && !change.target.closest('[data-thread-scroll-footer]')){
        pendingScan=rimDirty=true;
        if(!taskTimer && tasks.affectsTask(change))scheduleTaskScan();
        if(config.longChat && !change.target.closest('[data-turn-transcript]'))historyWindow.dirty();
        continue;
      }
      if (change.type === 'attributes') {
        if(['data-content-search-turn-key','data-turn-id'].includes(change.attributeName))controls.turnChanged();
        // The last layout pass can predate a task started during auto-scroll.
        // Follow that task even when a reused button leaves the control set.
        if (change.attributeName !== 'aria-label' || (details && tasks.active && change.target.closest('[data-turn-summary-slot],[data-turn-disclosure-button]')) || (composer?.contains(change.target) &&
            (change.target.matches(taskControls) || (tasks.active && change.target.matches('button'))))) scheduleTaskScan();
        continue;
      }
      if(config.longChat && pane && change.removedNodes.length && !change.target.closest?.('[data-turn-transcript],'+composerSel)) {
        for(const node of change.removedNodes) if(node.nodeType===1 &&
            (node.hasAttribute('data-turn-transcript') || node.querySelector('[data-turn-transcript]'))) {
          historyWindow.dirty();scheduleScan();break;
        }
      }
      if(streaming && ((details && change.target.closest?.('[data-activity-text-slot]')) ||
        (change.removedNodes.length && [...change.removedNodes].some(n=>n.nodeType===1 && n.matches(removed)))))scheduleTaskScan();
      if (composer && (!composer.isConnected || (composer.contains(change.target) &&
          [...change.removedNodes].some(node=>node.nodeType===1 && (node.matches(taskControls) || node.querySelector(taskControls)))))) scheduleTaskScan();
      for (const el of change.addedNodes) {
        if (el.nodeType !== 1 || el.matches('canvas,.cp-smooth-caret,.cp-atmosphere,#codex-prism-mascot-host') || el.closest('#codex-prism-mascot-host')) continue;
        if (el.matches(added) || (el.firstElementChild && el.querySelector(added))) {
          if(el.matches(taskKeyNode) || (!composer?.contains(el) && el.querySelector(taskKeyNode)))controls.turnChanged();
          if (el.matches(titlebarSel) || el.querySelector(titlebarSel)) dock?.schedulePosition();
          if(config.longChat && (el.hasAttribute('data-turn-transcript') || el.querySelector('[data-turn-transcript]')))historyWindow.dirty();
          if(el.matches('[data-user-message-bubble]') || el.querySelector('[data-user-message-bubble]')) rimDirty=true;
          if(scrolled && (composer?.contains(el) || tasks.affectsTask(change)))scheduleTaskScan();else scheduleScan();
        }
        if (moving() && !config.reduceCodexMotion && !paused() && streaming && count < 4 && el.matches(liveBlock) && pane?.contains(el) && !el.closest('[data-app-shell-active-page="false"]')) {
          animate(el,[{opacity:.35,translate:'0 3px'},{opacity:1,translate:'0 0'}],
            { duration:motion()==='ultra'?300:190, delay:count++ * 22, easing:'cubic-bezier(.22,1,.36,1)' });
          wake(480);
        }
      }
    }
  });
  const observe=()=>observer.observe(host, {childList:true,subtree:true,attributes:true,
    attributeFilter:['data-app-action-sidebar-thread-selected','data-app-shell-active-page','aria-label','data-composer-placement','data-stop-response','data-turn-status',
      'data-final-response','data-turn-error','data-response-error','data-tool-kind','data-test-status','data-changed-file-count',
      'data-approval-pending','data-approval-request','data-approval-prompt','data-content-search-turn-key','data-turn-id']});
  observe();
  listen(doc,'pointerdown',ev=>{
    if(ev.button===0 && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey &&
        ev.target.closest?.('[data-app-action-sidebar-thread-row]:not([data-app-action-sidebar-thread-selected="true"])') &&
        !ev.target.closest('button:not([data-interactive-row-button]),[aria-haspopup],input,textarea,[contenteditable="true"],[data-sidebar-thread-actions]'))beginSwitch();
  },{capture:true,passive:true});
  listen(doc,'pointermove',onPointer,{passive:true});
  listen(doc,'pointerdown', ev => {
    if(scrolled && (ev.target.closest?.(sidebarSurface) || composer?.contains(ev.target))){
      endScroll();resume();
    }
    if(ev.target.closest?.(menuTarget)) { hold(260);return; }
    onPointer(ev);
    const button = ev.target.closest('button');
    if (motion() === 'ultra' && button && composer?.contains(button)) {
      animate(button,[{scale:1},{scale:.93},{scale:1}],{duration:280, easing:'ease-out'});
    }
  }, {passive:true});
  for (const event of ['focusin','focusout']) listen(doc,event,ev => {
    if (event==='focusin' && ev.target.closest?.(menuSurface)) hold(180);
    if (composer?.contains(ev.target)) focused=event==='focusin';
    else if (ev.target.closest?.(composerSel)) scheduleScan();
  });
  function endTyping() {
    if (!typing) return;
    clearTimeout(typeTimer); typeTimer=0;
    composing=typing=false;
    paper.typing(false);
    if (!disposed && !sleeping && !scrolled && !switching) { glass.flush(); resume(); }
  }
  function prioritize(ev) {
    if (!composer?.contains(ev.target)) return;
    if (ev.type==='input') hold(180);
    if (!config.inputPriority || !ev.target.closest?.(editorSel)) return;
    if (ev.type==='compositionstart') composing=true;
    if (ev.type==='compositionend') composing=false;
    if (!typing) {
      typing=true;
      paper.typing(true);
      hold(180);
    }
    clearTimeout(typeTimer);
    if (!composing) typeTimer=setTimeout(endTyping,300);
  }
  for (const name of ['beforeinput','input','compositionstart','compositionend'])
    listen(doc,name,prioritize,{capture:true,passive:true});
  listen(doc,'focusout',ev=>{ if (typing && composer?.contains(ev.target)) endTyping(); });
  listen(win,'blur',endTyping);
  for(const type of ['wheel','scroll'])listen(win,type,scroll,{capture:true,passive:true});
  listen(win,'resize',scheduleScan);
  listen(win,'blur',focusBudget);
  listen(win,'focus',()=>{focusBudget();scheduleScan();});
  function release() {
    resend.clear();
    projectCollapse.clear();
    cancelAnimationFrame(rescanId);rescanId=0;
    endSwitch();
    endTyping(); clearTimeout(idleTimer);idleTimer=holdUntil=0;endScroll();
    resize.disconnect();observed.clear();observer.disconnect();
    for(const anim of active)anim.cancel();
    if(sleeping && !disposed)feedback.suspend();else feedback.clear();
    controls.destroy();tasks.destroy();glass.destroy();
    historyWindow.clear();releaseRim();releaseSky();
    heat.place(null,null);
    composer=pane=null;streaming=pickerOpen=pendingScan=false;finishAt=0;
  }
  function refresh() {
    readingClock.apply();
    if(!config.enabled || !config.wallpaper.enabled || !(config.freezeOnScroll || config.adaptiveFps))endSwitch();
    if (!config.enabled || !config.inputPriority) endTyping();
    focusBudget();
    const hidden=config.enabled && config.deepSleep && doc.hidden;
    if(hidden) {
      if(!sleeping){
        sleeping=true;
        // The mascot rig reclaims its canvases while retaining the stack and habitat.
        release();caret.destroy();
      }
      return;
    }
    if(sleeping){sleeping=false;observe();caret.apply();}
    if (config.enabled) projectCollapse.connect();
    else { resend.clear(); projectCollapse.clear(); }
    cancelAnimationFrame(rescanId);pacer.reset();rimDirty=true;skyKey='';scan();
  }
  listen(doc,'visibilitychange',()=>{
    focusBudget();
    if(sleeping || config.deepSleep)refresh();
    else if(doc.hidden){stopDrift();cancelAnimationFrame(frameId);frameId=wakeUntil=0;feedback.suspend();}
    else {syncDrift();scheduleScan();}
  });
  return {
    apply:refresh, preview:feedback.preview,
    tintChanged() { rim?.refreshWpSpec(); sky?.invalidate(); glyphs?.invalidate(); wake(280); },
    destroy(){ readingClock.stop(); release(); },
  };
}
