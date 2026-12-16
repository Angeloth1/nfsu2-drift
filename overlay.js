// The crew board drawn by the extension inside the page's #ext-overlay (feeds.txt, Zero-mark extension contract).
// Everything from the crew server is text set with textContent: names come from other people.
(function (root) {
  'use strict';

  const CSS = `
  :host { all: initial; }
  .board { position: absolute; width: 330px; padding: 10px 14px 12px; border-radius: 12px;
    background: rgba(13, 13, 13, var(--bg, .78)); border-right: 3px solid var(--accent, #c8f088); color: #fff;
    font: 600 13px/1.3 system-ui, "Segoe UI", Roboto, sans-serif; font-variant-numeric: tabular-nums;
    text-shadow: 0 1px 2px rgba(0, 0, 0, .6); pointer-events: none; transition: opacity .25s;
    transform: scale(var(--scale, 1)); }
  .board.hidden { opacity: 0; }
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
    offline: 'Ο server της crew δεν απαντάει', menu: 'στο μενού',
  };

  function create(host) {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;inset:0;pointer-events:none;';
    const shadow = holder.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const board = h('div', 'board hidden');
    board.dataset.corner = 'top-right';
    shadow.append(style, board);
    host.appendChild(holder);

    function render(state, cfg = {}) {
      board.dataset.corner = cfg.corner || 'top-right';
      board.style.setProperty('--scale', String((cfg.scale || 100) / 100));
      board.style.setProperty('--accent', cfg.accent || '#c8f088');
      board.style.setProperty('--bg', String((cfg.opacity == null ? 78 : cfg.opacity) / 100));
      const b = state && state.board;
      if (!state || !state.code || cfg.show === false || (!b && !state.error)) { board.classList.add('hidden'); return; }
      board.classList.remove('hidden');
      board.replaceChildren();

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
      board.appendChild(h('div', 'sect', TXT.tonight));
      for (const tr of b.tonight.slice(0, 4)) {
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
