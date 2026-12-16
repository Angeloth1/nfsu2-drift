// Content script on nfsu2.xyz. It only listens to the game's documented read-only feed (feeds.txt), sends the crew
// board to the Drift Scoreboard widget, and draws it inside the page's #ext-overlay when no widget shows it. No page
// globals, no game memory, no input, nothing written to the page's storage; it sends the page only the documented
// 'car-on', and the widgets only the crew board.
(() => {
  'use strict';
  const { DriftTracker } = globalThis.NFSU2Drift;
  const Crew = globalThis.NFSU2Crew;
  const tracker = new DriftTracker();
  let ready = null, lastCar = 0, last = null, started = 0, overlay = null, count = 0, stale = false;

  const turnOn = () => window.postMessage({ nfsu2: 'car-on' }, location.origin);

  function toBackground(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      return p && p.catch ? p.catch(() => null) : Promise.resolve(null);
    } catch (_) {
      return Promise.resolve(null);       // the extension was reloaded: this page needs a reload too
    }
  }
  const log = (text) => toBackground({ type: 'nfsu2-log', text });

  function send(events) {
    for (const event of events) {
      if (event.type === 'race-start') started = Date.now();
      toBackground({ type: 'nfsu2-event', event });
    }
  }

  // ---- The Drift Scoreboard widget shows the crew board (agreed with the site's operator, 2026-12-16) ----
  // The board goes to the widget iframes inside #widget-layer (the overlay layer named in widgets.txt) with
  // postMessage; nothing is injected into them. The widget answers with an ack; while it does, the board here hides.
  let widgetAck = 0;
  function widgetWindows() {
    const layer = document.getElementById('widget-layer');
    if (!layer) return [];
    const frames = layer.tagName === 'IFRAME' ? [layer] : [...layer.querySelectorAll('iframe')];
    return frames.map((f) => f.contentWindow).filter(Boolean);
  }
  function toWidgets(state, meRacing) {
    if (!state || !state.code) return;
    const msg = Crew.forWidget(state.board, meRacing, state.error);
    for (const w of widgetWindows()) {
      try { w.postMessage(msg, '*'); } catch (_) { /* a widget frame going away */ }
    }
  }
  const widgetShowsBoard = () => Date.now() - widgetAck < 10000;

  window.addEventListener('message', (e) => {
    if (e.data && e.data.nfsu2crewAck === 1 && e.source && widgetWindows().includes(e.source)) {
      if (!widgetShowsBoard()) log('Το widget δείχνει τον πίνακα της crew (ο πίνακας της επέκτασης κρύβεται)');
      widgetAck = Date.now();
      return;
    }
    if (e.source !== window || !e.data || typeof e.data !== 'object') return;
    const m = e.data;
    if (m.nfsu2 === 'feed-ready') {
      if (!ready) log(`Το παιχνίδι απάντησε: feeds ${(m.feeds || []).join(', ')}, overlay #${m.overlay}`);
      ready = m;
    } else if (m.nfsu2 === 'car-info') {
      tracker.setCarInfo(m);
    } else if (m.nfsu2 === 'car') {
      lastCar = Date.now(); last = m; count++;
      if (stale) { stale = false; log('Το feed ξαναήρθε'); }
      record(m);
      send(tracker.feed(m, lastCar));
    }
  });

  function mountOverlay() {
    if (overlay || !ready || !ready.overlay) return;
    const host = document.getElementById(ready.overlay);
    if (!host) return;
    overlay = globalThis.NFSU2Overlay.create(host, savePlace);
    log('Ο πίνακας της crew μπήκε στο #' + ready.overlay);
  }
  // The player moved or resized the board: kept in the settings (Θέση: «εκεί που τον άφησες»).
  function savePlace({ pos, scale }) {
    try {
      chrome.storage.sync.set({ crewCorner: 'custom', crewPos: pos, crewScale: Math.round(scale * 100) })
        .then(() => log(`Ο πίνακας της crew μετακινήθηκε (μέγεθος ${Math.round(scale * 100)}%)`), () => {});
    } catch (_) { /* the extension was reloaded: this page needs a reload too */ }
  }

  // Shown with the game's world, hidden with the HUD (F10), Photo Mode, the drone and the skateboard.
  function boardVisible() {
    const st = (last && last.state) || {};
    return !!(last && st.world && !st.hudHidden && !st.photo && !st.drone && !st.skate && !st.replay
              && Date.now() - lastCar < 5000);
  }

  async function crewTick() {
    mountOverlay();
    const t = Date.now();
    const now = last ? Crew.nowFromCar(last, started) : { mode: 'idle' };
    if (now.mode !== 'race') started = 0;
    const feed = { ready: !!ready, overlay: !!overlay, hz: Math.round(count / 3), age: lastCar ? t - lastCar : -1,
                   recording: !!rec };
    count = 0;
    const state = await toBackground({ type: 'crew-tick', now, active: t - lastCar < 10000, feed });
    const meRacing = now.mode === 'race' && !now.finished;
    toWidgets(state, meRacing);
    if (!overlay) return;
    if (!state) { overlay.render(null); return; }
    const cfg = { ...(state.cfg || {}),
                  show: (state.cfg ? state.cfg.show : true) && boardVisible() && !widgetShowsBoard() };
    overlay.render({ ...state, meRacing }, cfg);
  }

  // ---- Recording, for the live test: the feed's race and drift fields, saved in the extension's storage ----
  // Started and stopped from the extension's Live log page. A frame is kept when something the tracker reads
  // changes, and at least every 100 ms; the recording stops by itself after REC_MAX_MS.
  const REC_MAX_MS = 15 * 60 * 1000;
  let rec = null, recKey = '', recLast = 0, recStart = 0;
  const pick = (m) => {
    const r = m.race || {}, ev = m.events || {};
    return {
      w: Date.now(), frame: m.frame, time: m.time, dt: m.dt, map: m.map, state: m.state, car: m.car, carModel: m.carModel,
      speed: m.speed, slipAngle: m.slipAngle, airborne: m.airborne, drift: m.drift, track: m.track,
      district: m.district, hud: m.hud, race: r,
      events: { impacts: ev.impacts, impactDv: ev.impactDv, impactWith: ev.impactWith, resets: ev.resets,
                lapsCompleted: ev.lapsCompleted, raceFinishes: ev.raceFinishes, finishTime: ev.finishTime,
                finishPlace: ev.finishPlace },
    };
  };
  const sigOf = (m) => {
    const r = m.race || {}, ev = m.events || {}, st = m.state || {};
    return JSON.stringify([st, r.kind, r.lap, r.position, r.driftScore, r.driftMultiplier, (r.driftPending || 0) > 0,
      ev.impacts, ev.resets, ev.lapsCompleted, ev.raceFinishes, m.drift && m.drift.on, m.car, m.track]);
  };
  let recSig = '';
  function record(m) {
    if (!rec) return;
    const t = Date.now(), sig = sigOf(m);
    if (sig === recSig && t - recLast < 100) return;
    recSig = sig; recLast = t;
    rec.push(pick(m));
  }
  function startRec() {
    if (rec) return;
    rec = []; recStart = Date.now(); recKey = 'rec:' + recStart; recSig = '';
    log('Καταγραφή: ξεκίνησε');
  }
  async function flushRec(final) {
    if (!rec) return;
    if (rec.length) {
      // One storage key per minute, so no single write grows big.
      const key = recKey + ':' + String(Math.floor((Date.now() - recStart) / 60000)).padStart(2, '0');
      const frames = rec.splice(0);
      const prev = (await chrome.storage.local.get(key))[key] || [];
      await chrome.storage.local.set({ [key]: prev.concat(frames) });
    }
    if (final || Date.now() - recStart > REC_MAX_MS) {
      rec = null;
      log('Καταγραφή: σταμάτησε');
      if (!final) chrome.storage.local.set({ recOn: false });
    }
  }
  chrome.storage.local.get('recOn').then((o) => { if (o.recOn) startRec(); });
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch.recOn) return;
    if (ch.recOn.newValue) startRec(); else flushRec(true);
  });

  // The page starts listening once it has loaded, and 'car-on' is safe to repeat (feeds.txt, Quick start).
  turnOn();
  setInterval(() => {
    const t = Date.now();
    if (!ready || t - lastCar > 10000) turnOn();
    if (lastCar && !stale && t - lastCar > 10000) { stale = true; log('Το feed σταμάτησε (10 s χωρίς μηνύματα)'); }
    send(tracker.tick(t));
    flushRec(false).catch(() => {});
  }, 3000);
  setInterval(crewTick, 5000);      // the board is drawn again; a request goes only when Crew.due says so
})();
