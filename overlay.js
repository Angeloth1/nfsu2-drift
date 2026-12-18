// The crew board drawn by the extension inside the page's #ext-overlay (feeds.txt, Zero-mark extension contract).
// Everything from the crew server is text set with textContent: names come from other people.
// Like a window: dragged with the mouse, resized from its bottom-right corner. Only the board itself takes the
// mouse (the rest of the overlay lets it through to the game), and its clicks never reach the page or the game.
(function (root) {
  'use strict';

  const CSS = `
  :host { all: initial; }
  .board { position: absolute; width: 330px; padding: 10px 14px 12px; border-radius: 12px;
    background: rgba(13, 13, 13, var(--bg, .78)); border-right: 3px solid var(--accent, #c8f088); color: #fff;
    font: 600 13px/1.3 system-ui, "Segoe UI", Roboto, sans-serif; font-variant-numeric: tabular-nums;
    text-shadow: 0 1px 2px rgba(0, 0, 0, .6); pointer-events: auto; cursor: move; user-select: none;
    transition: opacity .25s, box-shadow .15s; transform: scale(var(--scale, 1)); touch-action: none; }
  .board.hidden { opacity: 0; pointer-events: none; }
  .board:hover, .board.moving { box-shadow: 0 0 0 1px rgba(255, 255, 255, .35); }
  .board[data-corner="custom"] { transform-origin: top left; }
  .sizer { position: absolute; right: 0; bottom: 0; width: 16px; height: 16px; cursor: nwse-resize; opacity: 0;
    transition: opacity .15s; background: linear-gradient(135deg, transparent 55%, rgba(255, 255, 255, .55) 55%,
    rgba(255, 255, 255, .55) 62%, transparent 62%, transparent 72%, rgba(255, 255, 255, .55) 72%,
    rgba(255, 255, 255, .55) 79%, transparent 79%); border-bottom-right-radius: 12px; }
  .board:hover .sizer, .board.moving .sizer { opacity: 1; }
  .board[data-corner="top-right"] { right: 2.5%; top: 14%; transform-origin: top right; }
  .board[data-corner="top-left"] { left: 2.5%; top: 14%; transform-origin: top left; }
  .board[data-corner="mid-right"] { right: 2.5%; top: 50%; transform: translateY(-50%) scale(var(--scale, 1)); transform-origin: right center; }
  .board[data-corner="mid-left"] { left: 2.5%; top: 50%; transform: translateY(-50%) scale(var(--scale, 1)); transform-origin: left center; }
  .board[data-corner="bottom-right"] { right: 2.5%; bottom: 24%; transform-origin: bottom right; }
  .board[data-corner="bottom-left"] { left: 2.5%; bottom: 24%; transform-origin: bottom left; }
  .head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 6px;
    font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #bbb; }
  .head b { color: var(--accent, #c8f088); font-weight: 800; }
  .row { display: grid; grid-template-columns: 14px 92px 1fr auto; gap: 6px; align-items: baseline; padding: 2px 0; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: #666; align-self: center; }
  .dot.race { background: #ff5a5a; box-shadow: 0 0 6px #ff5a5a; }
  .dot.roam { background: #6be38f; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .me .name { color: var(--accent, #c8f088); }
  .what { color: #bbb; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
  .score { font-weight: 800; text-align: right; }
  .score.muted { color: #888; font-weight: 600; font-size: 11px; }
  .sect { margin-top: 8px; padding-top: 6px; border-top: 1px solid rgba(255, 255, 255, .12);
    font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #999; }
  .page { float: right; padding: 0 4px; border-radius: 4px; letter-spacing: .02em; text-transform: none; color: #ddd;
    cursor: pointer; }
  .page:hover { background: rgba(255, 255, 255, .15); }
  .best { padding: 3px 0 1px; }
  .best .t { color: #ddd; font-size: 12px; }
  .best .r { color: #bbb; font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .best .r b { color: #fff; font-weight: 800; }
  .best .r .me { color: var(--accent, #c8f088); }
  .note { color: #888; font-size: 11px; margin-top: 6px; }
  `;

  const n = (x) => Math.round(Number(x) || 0).toLocaleString('en-US');
  function t(sec) {
    sec = Math.max(0, Number(sec) || 0);
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  }
  const str = (x, max = 40) => String(x == null ? '' : x).slice(0, max);
  function h(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = String(text);
    return el;
  }

  const TXT = {
    crew: 'Crew', tonight: 'Απόψε', roam: 'Free roam', roamBest: 'Free roam Best', same: 'ίδιος αγώνας',
    done: 'τερμάτισε', online: (k) => `● ${k}`, laps: (l) => (l === 1 ? '1 γύρος' : `${l} γύροι`),
    offline: 'Ο server της crew δεν απαντάει', menu: 'στο μενού', next: 'Επόμενη σελίδα',
  };
  const PER_PAGE = 4, TONIGHT_MAX = 12;   // tonight's tracks: 4 to a page, at most 12 (as crew.js sends the widget)

  const SCALE_MIN = 0.5, SCALE_MAX = 2;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const posOk = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

  // onPlace({ pos: { x, y }, scale }): the board was moved or resized (x, y: its top-left corner as fractions of
  // the overlay), to be saved in the settings.
  function create(host, onPlace) {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    const shadow = holder.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const board = h('div', 'board hidden');
    const sizer = h('div', 'sizer');
    sizer.title = 'Μέγεθος';
    board.title = 'Σύρε για να το μετακινήσεις, από την κάτω δεξιά γωνία αλλάζει μέγεθος';
    board.dataset.corner = 'top-right';
    shadow.append(style, board);
    host.appendChild(holder);

    // Where the board is: a corner from the settings, or where the player left it. A drag shows at once and holds
    // until the settings say the same (they come back with the next crew tick), or for 20 s.
    let cfgNow = {}, local = null, scale = 1, page = 0, last = null;
    function place() {
      let corner = cfgNow.corner || 'top-right', pos = cfgNow.pos, s = (cfgNow.scale || 100) / 100;
      if (local) {
        const same = corner === 'custom' && posOk(pos) && Math.abs(pos.x - local.pos.x) < 1e-3
          && Math.abs(pos.y - local.pos.y) < 1e-3 && Math.abs(s - local.scale) < 0.01;
        if (same || Date.now() - local.at > 20000) local = null;
        else { corner = 'custom'; pos = local.pos; s = local.scale; }
      }
      if (corner === 'custom' && !posOk(pos)) corner = 'top-right';
      scale = clamp(s, SCALE_MIN, SCALE_MAX);
      board.dataset.corner = corner;
      board.style.setProperty('--scale', String(scale));
      board.style.left = corner === 'custom' ? `${clamp(pos.x, 0, 1) * 100}%` : '';
      board.style.top = corner === 'custom' ? `${clamp(pos.y, 0, 1) * 100}%` : '';
    }

    // Dragging and resizing. The clicks stop here: the page and the game never see them, and the game keeps the focus.
    const swallow = (e) => { e.stopPropagation(); e.preventDefault(); };
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu', 'wheel']) {
      board.addEventListener(type, swallow, { passive: false });
    }
    board.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || board.classList.contains('hidden')) return;
      swallow(e);
      const area = holder.getBoundingClientRect(), r = board.getBoundingClientRect();
      if (!area.width || !area.height) return;
      const resize = e.composedPath()[0] === sizer;
      const pager = e.composedPath()[0].classList && e.composedPath()[0].classList.contains('page');
      const start = { x: e.clientX, y: e.clientY, left: r.left - area.left, top: r.top - area.top, w: r.width,
                      h: r.height, scale };
      let moved = false;
      board.setPointerCapture(e.pointerId);
      board.classList.add('moving');
      const move = (ev) => {
        swallow(ev);
        const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        moved = true;
        let left = start.left, top = start.top, s = start.scale;
        if (resize) {
          const base = start.w / start.scale;              // the board's width at 100 %
          const most = Math.min(SCALE_MAX, (area.width - left) / base, (area.height - top) / (start.h / start.scale));
          s = clamp((start.w + Math.max(dx, dy * start.w / start.h)) / base, SCALE_MIN, Math.max(SCALE_MIN, most));
        } else {
          left = clamp(start.left + dx, 0, Math.max(0, area.width - start.w));
          top = clamp(start.top + dy, 0, Math.max(0, area.height - start.h));
        }
        local = { pos: { x: left / area.width, y: top / area.height }, scale: Math.round(s * 100) / 100, at: Date.now() };
        place();
      };
      const end = (ev) => {
        swallow(ev);
        board.removeEventListener('pointermove', move);
        board.removeEventListener('pointerup', end);
        board.removeEventListener('pointercancel', end);
        board.classList.remove('moving');
        try { board.releasePointerCapture(ev.pointerId); } catch (_) { /* already released */ }
        if (!moved && pager && last && ev.type === 'pointerup') { page++; render(last.state, last.cfg); return; }   // a click on «1/3 ▸»
        if (moved && local) {
          local.at = Date.now();
          if (onPlace) onPlace({ pos: local.pos, scale: local.scale });
        }
      };
      board.addEventListener('pointermove', move);
      board.addEventListener('pointerup', end);
      board.addEventListener('pointercancel', end);
    });

    function render(state, cfg = {}) {
      cfgNow = cfg;
      last = { state, cfg };
      place();
      board.style.setProperty('--accent', cfg.accent || '#c8f088');
      board.style.setProperty('--bg', String((cfg.opacity == null ? 78 : cfg.opacity) / 100));
      const b = state && state.board;
      if (!state || !state.code || cfg.show === false || (!b && !state.error)) { board.classList.add('hidden'); return; }
      board.classList.remove('hidden');
      board.replaceChildren();
      fill(state, cfg, b);
      board.appendChild(sizer);
    }

    function fill(state, cfg, b) {

      const head = h('div', 'head');
      const left = h('span', null, `${TXT.crew} · `);
      left.appendChild(h('b', null, state.code));
      head.append(left, h('span', null, b ? TXT.online(b.online) : ''));
      board.appendChild(head);
      if (!b) { board.appendChild(h('div', 'note', TXT.offline)); return; }

      for (const p of b.playing.slice(0, 6)) {
        const row = h('div', 'row' + (p.me ? ' me' : ''));
        row.appendChild(h('span', 'dot ' + str(p.mode, 8)));
        row.appendChild(h('span', 'name', str(p.name, 24)));
        let what = TXT.menu, score = '', muted = false;
        if (p.mode === 'race') {
          what = str(p.track) + (p.laps > 1 ? ` ${Number(p.lap) || 0}/${Number(p.laps) || 0}` : '');
          if (p.same) { score = TXT.same; muted = true; }
          else if (p.score != null && p.kind === 'drift') score = n(p.score);
          else if (p.finished) { score = TXT.done; muted = true; }
        } else if (p.mode === 'roam') {
          what = TXT.roam + (p.track ? ` · ${str(p.track)}` : '');
        }
        row.appendChild(h('span', 'what', what));
        row.appendChild(h('span', 'score' + (muted ? ' muted' : ''), score));
        board.appendChild(row);
      }

      const compact = cfg.compactInRace !== false && state.meRacing;
      if (compact || (!b.tonight.length && !b.roam.length)) {
        if (state.error) board.appendChild(h('div', 'note', TXT.offline));
        return;
      }
      const tonight = b.tonight.slice(0, TONIGHT_MAX);
      const pages = Math.max(1, Math.ceil(tonight.length / PER_PAGE));
      page %= pages;
      const sect = h('div', 'sect', TXT.tonight);
      if (pages > 1) {
        const pager = h('span', 'page', `${page + 1}/${pages} ▸`);
        pager.title = TXT.next;
        sect.appendChild(pager);
      }
      board.appendChild(sect);
      for (const tr of tonight.slice(page * PER_PAGE, (page + 1) * PER_PAGE)) {
        const box = h('div', 'best');
        box.appendChild(h('div', 't', `${str(tr.name) || '—'} · ${TXT.laps(Number(tr.laps) || 0)}`));
        box.appendChild(ranking(tr.rows, tr.kind === 'drift' ? n : t));
        board.appendChild(box);
      }
      if (b.roam.length) {
        const box = h('div', 'best');
        box.appendChild(h('div', 't', TXT.roamBest));
        box.appendChild(ranking(b.roam, n));
        board.appendChild(box);
      }
      if (state.error) board.appendChild(h('div', 'note', TXT.offline));
    }

    function ranking(rows, fmt) {
      const line = h('div', 'r');
      rows.slice(0, 3).forEach((r, i) => {
        if (i) line.append(' · ');
        const who = h('span', r.me ? 'me' : null, (i === 0 ? '👑 ' : '') + str(r.name, 24) + ' ');
        line.append(who, h('b', null, fmt(r.v)));
      });
      return line;
    }

    return { render, destroy: () => holder.remove() };
  }

  root.NFSU2Overlay = { create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
