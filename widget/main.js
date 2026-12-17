// Drift Scoreboard: an in-game overlay widget (widgets.txt). Reads window.nfsu2Widget and its bundle files, and
// shows the crew board that the NFSU2 drift browser extension sends to it (agreed with the site's operator).
(() => {
  'use strict';
  const api = window.nfsu2Widget;
  const { DriftTracker } = window.NFSU2Drift;
  const KINDS = new Set(['circuit', 'sprint', 'drag', 'drift', 'streetx', 'url']);
  const DEFAULTS = { corner: 'mid-right', roamCorner: 'top-left', scale: 100, opacity: 78, accent: '#c8f088',
                     pace: true, pops: true, roam: true, races: false, finalCard: true, crew: true,
                     crewCorner: 'top-right', crewScale: 100 };
  const CURVE_MAX = 1200;   // seconds of race kept for the pace comparison

  const n = (x) => Math.round(x || 0).toLocaleString('en-US');
  const k = (x) => (x >= 1000 ? (x / 1000).toFixed(1) + 'k' : String(Math.round(x)));
  const t = (sec) => {
    sec = Math.max(0, sec || 0);
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  const KIND = { drift: 'Drift', circuit: 'Circuit', sprint: 'Sprint', drag: 'Drag', streetx: 'Street X', url: 'URL' };
  const EL = {
    roam: 'Free roam drift', drifts: 'Drifts', best: 'Καλύτερο', lost: 'Χάθηκαν', place: 'Θέση',
    myBest: 'Ρεκόρ μου', team: 'Ομάδα', session: 'Βραδιά', allTime: 'Ρεκόρ', time: 'Χρόνος',
    ahead: (d) => `▲ +${n(d)} από το ρεκόρ σου`, behind: (d) => `▼ −${n(d)} από το ρεκόρ σου`,
    finish: 'Τέλος', newPb: (d) => `🔥 Νέο ρεκόρ! +${n(d)}`, newPbTime: (d) => `🔥 Νέο ρεκόρ! −${d.toFixed(2)} s`,
    firstRun: '🆕 Πρώτος αγώνας εδώ', below: (pb, d) => `Ρεκόρ σου ${n(pb)} (−${n(d)})`,
    belowTime: (pb) => `Ρεκόρ σου ${t(pb)}`, newBest: 'ΝΕΟ BEST', bestLap: 'καλύτερος',
  };
  const EN = {
    roam: 'Free roam drift', drifts: 'Drifts', best: 'Best', lost: 'Lost', place: 'Place',
    myBest: 'My best', team: 'Team', session: 'Session', allTime: 'Record', time: 'Time',
    ahead: (d) => `▲ +${n(d)} on your best`, behind: (d) => `▼ −${n(d)} on your best`,
    finish: 'Finish', newPb: (d) => `🔥 New best! +${n(d)}`, newPbTime: (d) => `🔥 New best! −${d.toFixed(2)} s`,
    firstRun: '🆕 First run here', below: (pb, d) => `Your best ${n(pb)} (−${n(d)})`,
    belowTime: (pb) => `Your best ${t(pb)}`, newBest: 'NEW BEST', bestLap: 'best',
  };
  const T = String(api.lang || '').toLowerCase().startsWith('el') ? EL : EN;
  document.documentElement.lang = api.lang || 'en';   // Greek capitals without accents (text-transform)

  const $ = (id) => document.getElementById(id);
  const board = $('board'), pic = $('pic'), scoreEl = $('score');
  function setText(el, v) { if (el._v !== v) { el._v = v; el.textContent = v; } }
  function setHTML(el, v) { if (el._h !== v) { el._h = v; el.innerHTML = v; } }
  function show(el, on) { if (el.hidden === on) el.hidden = !on; }
  const stat = (label, value) => `<div><span>${esc(label)}</span>${value}</div>`;

  let cfg = { ...DEFAULTS, ...api.settings };
  let visible = true;
  let mode = null;
  let run = null;               // the event being driven
  let roamSession = 0;
  let roamBest = Number(api.getKV('roamBest')) || 0;
  let target = 0, disp = 0;
  const team = loadTeam();
  const tracker = new DriftTracker();

  // records.json (optional, bundled): [{ "name": "City Lights", "laps": 3, "holder": "Dimitris", "score": 702000 }]
  // or with "track": 4105 instead of name; "time" (seconds) for the other events.
  function loadTeam() {
    try { const s = api.assetText('records.json'); return s ? JSON.parse(s) : []; } catch (_) { return []; }
  }
  function teamRecord(r) {
    const name = String(r.name || '').trim().toLowerCase();
    return team.find((e) => (e.track ? e.track === r.track : String(e.name || '').trim().toLowerCase() === name)
      && (!e.laps || e.laps === r.laps)) || null;
  }

  function readPb(key) { try { return JSON.parse(api.getKV('pb:' + key) || 'null'); } catch (_) { return null; } }

  // ---- The crew board, from the NFSU2 drift extension ----
  // The extension's content script posts { nfsu2crew: 1, board } to this frame every 3 s; this frame answers with
  // an ack so the extension hides its own copy. Everything in it is shown as text: the names come from other people.
  const CT = T === EL
    ? { crew: 'Crew', tonight: 'Απόψε', roam: 'Free roam', roamBest: 'Free roam Best', same: 'ίδιος αγώνας',
        done: 'τερμάτισε', menu: 'στο μενού', offline: 'Ο server της crew δεν απαντάει',
        laps: (l) => (l === 1 ? '1 γύρος' : `${l} γύροι`) }
    : { crew: 'Crew', tonight: 'Tonight', roam: 'Free roam', roamBest: 'Free roam best', same: 'same race',
        done: 'finished', menu: 'in the menus', offline: 'The crew server does not answer',
        laps: (l) => (l === 1 ? '1 lap' : `${l} laps`) };
  const crewEl = $('crew');
  let crewMsg = null, crewAt = 0, crewShown = false, lastState = {};
  // Tonight's tracks, 4 to a page: the crewPage hotkey (Alt+0 unless the player rebinds it) shows the next page,
  // crewPagePrev (Alt+9) the one before. Both go round: after the last page comes the first.
  const PER_PAGE = 4;
  const keyOf = (keys, id) => (keys && keys[id]) || '';
  let crewPage = 0, pageKey = keyOf(api.hotkeys, 'crewPage'), prevKey = keyOf(api.hotkeys, 'crewPagePrev');
  // The crewToggle hotkey (Alt+C unless the player rebinds it) hides and shows the crew board alone, until the game
  // reloads; Alt+J hides the scoreboard and the crew board together.
  let crewOn = true;
  const str = (x, max = 40) => String(x == null ? '' : x).slice(0, max);
  const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window.parent || !d || typeof d !== 'object' || d.nfsu2crew !== 1) return;
    crewMsg = d; crewAt = Date.now();
    try { window.parent.postMessage({ nfsu2crewAck: 1 }, '*'); } catch (_) {}
    renderCrew();
  });

  function renderCrew() {
    const st = lastState;
    const on = cfg.crew && visible && crewOn && crewMsg && Date.now() - crewAt < 10000 && st.world && !st.photo && !st.drone
      && !st.skate && !st.replay && (crewMsg.board || crewMsg.error);
    crewEl.dataset.corner = cfg.crewCorner;
    crewEl.classList.toggle('hidden', !on);
    crewShown = !!on;
    if (!on) return;
    const b = crewMsg.board;
    crewEl.replaceChildren();
    const head = h('div', 'c-head');
    head.append(h('b', null, CT.crew), h('span', null, b ? `● ${num(b.online)}` : ''));
    crewEl.appendChild(head);
    if (!b) { crewEl.appendChild(h('div', 'c-note', CT.offline)); return; }
    for (const p of (b.playing || []).slice(0, 6)) {
      const row = h('div', 'c-row' + (p.me ? ' me' : ''));
      row.appendChild(h('span', 'dot ' + (p.mode === 'race' || p.mode === 'roam' ? p.mode : '')));
      row.appendChild(h('span', 'c-name', str(p.name, 24)));
      let what = CT.menu, score = '', muted = false;
      if (p.mode === 'race') {
        what = str(p.track) + (num(p.laps) > 1 ? ` ${num(p.lap)}/${num(p.laps)}` : '');
        if (p.same) { score = CT.same; muted = true; }
        else if (p.score != null && p.kind === 'drift') score = n(p.score);
        else if (p.finished) { score = CT.done; muted = true; }
      } else if (p.mode === 'roam') {
        what = CT.roam + (p.track ? ` · ${str(p.track)}` : '');
      }
      row.append(h('span', 'c-what', what), h('span', 'c-score' + (muted ? ' muted' : ''), score));
      crewEl.appendChild(row);
    }
    const tonight = b.tonight || [], roam = b.roam || [];
    if (!crewMsg.meRacing && (tonight.length || roam.length)) {
      const pages = Math.max(1, Math.ceil(tonight.length / PER_PAGE));
      crewPage = ((crewPage % pages) + pages) % pages;
      const sect = h('div', 'c-sect', CT.tonight);
      if (pages > 1) {   // e.g. «Alt+9 ◂ 1/2 ▸ Alt+0»; a key the player turned off is left out
        const label = [prevKey && `${prevKey} ◂`, `${crewPage + 1}/${pages}`, pageKey && `▸ ${pageKey}`].filter(Boolean).join(' ');
        sect.appendChild(h('span', 'c-page', label));
      }
      crewEl.appendChild(sect);
      for (const tr of tonight.slice(crewPage * PER_PAGE, (crewPage + 1) * PER_PAGE)) {
        const box = h('div', 'c-best');
        box.appendChild(h('div', 'c-t', `${str(tr.name) || '—'} · ${CT.laps(num(tr.laps))}`));
        box.appendChild(ranking(tr.rows || [], tr.kind === 'drift' ? n : t));
        crewEl.appendChild(box);
      }
      if (roam.length) {
        const box = h('div', 'c-best');
        box.appendChild(h('div', 'c-t', CT.roamBest));
        box.appendChild(ranking(roam, n));
        crewEl.appendChild(box);
      }
    }
    if (crewMsg.error) crewEl.appendChild(h('div', 'c-note', CT.offline));
  }
  function ranking(rows, fmt) {
    const line = h('div', 'c-r');
    rows.slice(0, 3).forEach((r, i) => {
      if (i) line.append(' · ');
      line.append(h('span', r.me ? 'me' : null, (i === 0 ? '👑 ' : '') + str(r.name, 24) + ' '), h('b', null, fmt(num(r.v))));
    });
    return line;
  }

  function applyStyle() {
    board.dataset.corner = mode === 'roam' ? cfg.roamCorner : cfg.corner;
    board.style.setProperty('--scale', String(cfg.scale / 100));
    board.style.setProperty('--accent', cfg.accent);
    board.style.setProperty('--bg', `rgba(13, 13, 13, ${cfg.opacity / 100})`);
    for (const p of ['--accent', '--bg']) crewEl.style.setProperty(p, board.style.getPropertyValue(p));
    crewEl.style.setProperty('--scale', String(Math.min(200, Math.max(50, Number(cfg.crewScale) || 100)) / 100));
    crewEl.dataset.corner = cfg.crewCorner;
  }

  function pop(text, cls) {
    if (!cfg.pops || !mode || !visible) return;
    const box = $('pops');
    while (box.children.length >= 3) box.firstChild.remove();
    const el = document.createElement('div');
    el.className = 'pop' + (cls ? ' ' + cls : '');
    el.textContent = text;
    el.addEventListener('animationend', () => el.remove());
    box.appendChild(el);
  }

  function onEvent(e) {
    switch (e.type) {
      case 'race-start': {
        const r = e.race;
        const key = `${r.track}|${r.laps}|${r.reverse ? 1 : 0}`;
        run = { ...r, key, pb: readPb(key), team: teamRecord(r), curve: [], drifts: 0, best: 0,
                lostN: 0, lostPts: 0, final: null };
        target = disp = 0;
        setText(scoreEl, '0');
        break;
      }
      case 'race-drift':
        if (run) { run.drifts++; run.best = Math.max(run.best, e.points); }
        pop('+' + n(e.points), run && e.points >= run.best && run.drifts > 1 ? 'best' : '');
        break;
      case 'race-lost':
        if (run) { run.lostN++; run.lostPts += e.points; }
        pop('✖ ' + n(e.points), 'lost');
        break;
      case 'race-end':
        if (run) run.final = finish(e.summary);
        break;
      case 'race-place':     // passed (or not) by the ones still racing, after the finish
        if (run && run.final) run.final.s = { ...run.final.s, place: e.place, racers: e.racers };
        break;
      case 'race-quit':
        run = null;
        break;
      case 'roam-drift':
        roamSession = Math.max(roamSession, e.points);
        if (e.points > roamBest) {
          roamBest = e.points;
          api.setKV('roamBest', String(roamBest));
          pop(`${T.newBest} ${n(e.points)}`, 'best');
        } else {
          pop('+' + n(e.points));
        }
        break;
      case 'roam-lost':
        pop('✖ ' + n(e.points), 'lost');
        break;
    }
  }

  // Keeps a new personal best (with its pace curve) and returns what the final card shows.
  function finish(s) {
    if (!s.finished) return null;
    const drift = s.kind === 'drift';
    const prev = run.pb;
    const value = drift ? s.score : s.time;
    const better = !prev || (drift ? value > prev.v : value < prev.v);
    if (better) {
      api.setKV('pb:' + run.key, JSON.stringify({
        v: value, curve: drift ? run.curve.slice(0, CURVE_MAX) : [], car: s.carName || s.car,
        day: new Date().toISOString().slice(0, 10),
      }));
    }
    return { s, prev, better };
  }

  function onCar(c) {
    for (const e of tracker.feed(c, Date.now())) onEvent(e);
    const st = c.state || {}, r = c.race || {};
    const wasWorld = !!lastState.world;
    lastState = { ...st, world: !!(st.world && c.car) };
    if (wasWorld !== lastState.world) renderCrew();
    const inEvent = !!st.race && KINDS.has(r.kind);
    if (run && !inEvent) run = null;
    const usable = c.car && st.world && !st.photo && !st.drone && !st.skate && !st.replay;

    let next = null;
    if (usable && inEvent && run) {
      if (run.final && cfg.finalCard && st.menu) next = 'final';
      else if (!st.menu || st.finished) next = r.kind === 'drift' ? 'drift' : (cfg.races ? 'race' : null);
      if (r.kind === 'drift' && r.raceTime > 0 && !st.finished) {
        const sec = Math.floor(r.raceTime);
        if (sec < CURVE_MAX) {
          while (run.curve.length <= sec) run.curve.push(r.driftScore || 0);
          run.curve[sec] = r.driftScore || 0;
        }
      }
    } else if (usable && !inEvent && st.roam && cfg.roam && !st.menu
               && ((c.drift && c.drift.on) || (r.driftMultiplier || 0) > 0)) {
      next = 'roam';
    }
    if (next !== mode) { mode = next; applyStyle(); }
    board.classList.toggle('hidden', !mode || !visible);
    if (!mode) return;

    show($('scoreRow'), mode === 'drift' || mode === 'roam');
    show($('raceRow'), mode === 'race');
    show($('final'), mode === 'final');
    show($('stats'), mode !== 'final');

    step();
    if (mode === 'drift') renderDrift(c, r);
    else if (mode === 'roam') renderRoam(c, r);
    else if (mode === 'race') renderRace(r);
    else renderFinal();
  }

  function scoreTo(v) {
    if (v < target || v < disp) { disp = v; setText(scoreEl, n(v)); }   // a new race or a reset: no counting down
    target = v;
  }

  function renderDrift(c, r) {
    setText($('title'), `${KIND.drift} · ${r.name || ''}`);
    setText($('lap'), r.laps > 1 ? `${r.lap}/${r.laps}` : '');
    scoreTo(r.driftScore || 0);
    setText($('pending'), r.driftPending > 0 ? '+' + n(r.driftPending) : '');
    setText($('mult'), r.driftMultiplier > 1 ? 'x' + r.driftMultiplier : '');

    const pace = $('pace');
    let paceText = '', paceCls = 'pace';
    if (cfg.pace && run.pb && run.pb.curve && run.pb.curve.length && r.raceTime > 0) {
      const ref = run.pb.curve[Math.min(Math.floor(r.raceTime), run.pb.curve.length - 1)] || 0;
      const d = (r.driftScore || 0) - ref;
      paceText = d >= 0 ? T.ahead(d) : T.behind(-d);
      paceCls = 'pace ' + (d >= 0 ? 'up' : 'down');
    }
    setText(pace, paceText);
    if (pace.className !== paceCls) pace.className = paceCls;

    const stats = [];
    if (r.racers > 1) stats.push(stat(T.place, `${r.position}/${r.racers}`));
    stats.push(stat(T.drifts, String(run.drifts)));
    stats.push(stat(T.best, n(run.best)));
    stats.push(stat(T.lost, run.lostN ? `${run.lostN} (−${k(run.lostPts)})` : '0'));
    setHTML($('stats'), stats.join(''));
    setHTML($('refs'), refs(true));
  }

  function renderRoam(c, r) {
    setText($('title'), T.roam + (c.district ? ` · ${c.district}` : ''));
    setText($('lap'), '');
    scoreTo(r.driftScore || 0);
    setText($('pending'), r.driftPending > 0 ? '+' + n(r.driftPending) : '');
    setText($('mult'), r.driftMultiplier > 1 ? 'x' + r.driftMultiplier : '');
    setText($('pace'), '');
    setHTML($('stats'), stat(T.session, n(roamSession)) + stat(T.allTime, n(roamBest)));
    setHTML($('refs'), '');
  }

  function renderRace(r) {
    setText($('title'), `${KIND[r.kind] || r.kind} · ${r.name || ''}`);
    setText($('lap'), r.laps > 1 ? `${r.lap}/${r.laps}` : '');
    setHTML($('place'), r.racers > 1 ? `${r.position}<small>/${r.racers}</small>` : '');
    setHTML($('lapTime'), `${t(r.lapTime)}` + (r.bestLap ? `<small>${T.bestLap} ${t(r.bestLap)}</small>` : ''));
    setHTML($('stats'), stat(T.time, t(r.raceTime)));
    setHTML($('refs'), refs(false));
  }

  function refs(drift, teamOnly) {
    const out = [];
    if (run.pb && !teamOnly) out.push(`<div>${esc(T.myBest)} <b>${drift ? n(run.pb.v) : t(run.pb.v)}</b></div>`);
    const tr = run.team;
    if (tr) {
      const v = drift ? (tr.score ? n(tr.score) : '') : (tr.time ? t(tr.time) : '');
      if (v) out.push(`<div>${esc(T.team)} <b>${v}</b> · ${esc(tr.holder || '')}</div>`);
    }
    return out.join('');
  }

  function renderFinal() {
    const { s, prev, better } = run.final;
    const drift = s.kind === 'drift';
    setText($('title'), `${KIND[s.kind] || s.kind} · ${s.name || ''}`);
    setText($('lap'), s.laps > 1 ? `${s.laps}/${s.laps}` : '');
    setText($('finalHead'), T.finish + (s.place && s.racers > 1 ? ` · ${s.place}/${s.racers}` : ''));
    setText($('finalScore'), drift ? n(s.score) : t(s.time));
    const pb = $('finalPb');
    let text;
    if (!prev) text = T.firstRun;
    else if (better) text = drift ? T.newPb(s.score - prev.v) : T.newPbTime(prev.v - s.time);
    else text = drift ? T.below(prev.v, prev.v - s.score) : T.belowTime(prev.v);
    setText(pb, text);
    pb.className = 'final-pb' + (better ? ' up' : '');
    const stats = [];
    if (drift) {
      stats.push(stat(T.drifts, String(s.drifts)));
      stats.push(stat(T.best, s.best ? n(s.best.points) : '0'));
      stats.push(stat(T.lost, s.lost ? `${s.lost} (−${k(s.lostPoints)})` : '0'));
    }
    stats.push(stat(T.time, t(s.time)));
    setHTML($('finalStats'), stats.join(''));
    setHTML($('refs'), refs(drift, true));
  }

  // The score counts up to its new value over about half a second, by time, so a slow frame rate only makes
  // fewer steps. Called on every animation frame and on every car message.
  let lastStep = 0;
  function step() {
    const now = performance.now();
    const dt = Math.min(1000, now - (lastStep || now));
    lastStep = now;
    if (disp !== target) {
      const d = target - disp;
      disp = Math.abs(d) < 2 ? target : disp + d * (1 - Math.exp(-dt / 110));
      setText(scoreEl, n(disp));
    }
  }
  function tick() { step(); requestAnimationFrame(tick); }

  api.on('settings', (s) => { cfg = { ...DEFAULTS, ...s }; applyStyle(); renderCrew(); });
  api.on('hotkey', (id) => {
    if (id === 'toggle') { visible = !visible; board.classList.toggle('hidden', !mode || !visible); renderCrew(); }
    if (id === 'crewPage') { crewPage++; renderCrew(); }
    if (id === 'crewPagePrev') { crewPage--; renderCrew(); }
    if (id === 'crewToggle') { crewOn = !crewOn; renderCrew(); }
  });
  api.on('hotkeys', (keys) => { pageKey = keyOf(keys, 'crewPage'); prevKey = keyOf(keys, 'crewPagePrev'); renderCrew(); });
  setInterval(() => { if (crewShown && Date.now() - crewAt >= 10000) renderCrew(); }, 2000);   // the extension went away
  api.on('layout', (l) => {
    if (!l || !Array.isArray(l.rect)) return;
    const [x, y, w, h] = l.rect;
    Object.assign(pic.style, { left: `${x * 100}vw`, top: `${y * 100}vh`, width: `${w * 100}vw`, height: `${h * 100}vh` });
  });
  api.on('car-info', (ci) => tracker.setCarInfo(ci));
  api.on('car', onCar);
  setInterval(() => { for (const e of tracker.tick(Date.now())) onEvent(e); }, 1000);

  applyStyle();
  requestAnimationFrame(tick);
})();
