// Discord webhook payloads for the tracker's events. Pure functions: used by background.js and by the tests.
(function (root) {
  'use strict';

  const KIND = { drift: 'Drift', circuit: 'Circuit', sprint: 'Sprint', drag: 'Drag', streetx: 'Street X', url: 'URL' };
  const GREEN = 0x57f287, LIME = 0xc8f088, GREY = 0x5865f2;

  const n = (x) => Math.round(x || 0).toLocaleString('en-US');
  const signed = (x) => (x >= 0 ? '+' : '−') + n(Math.abs(x));
  function t(sec) {
    sec = Math.max(0, sec || 0);
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(2).padStart(5, '0')}`;
  }
  const lapsText = (l) => (l > 0 ? `${l} ${l === 1 ? 'γύρος' : 'γύροι'}` : '');
  const who = (ctx) => (ctx && ctx.name) || 'Ο παίκτης';
  const trackName = (s) => (s.name || `πίστα ${s.track}`) + (s.reverse ? ' (ανάποδα)' : '');

  // The key of a personal best: the game's track number, laps and direction.
  const trackKey = (s) => `${s.track}|${s.laps}|${s.reverse ? 1 : 0}`;
  // Drift ranks by points (higher is better), the other events by time (lower is better).
  const metric = (s) => (s.kind === 'drift' ? s.score : s.time);
  const better = (s, pb) => (!pb ? true : s.kind === 'drift' ? s.score > pb : s.time < pb);

  function base(ctx) {
    return {
      username: (ctx && ctx.name) ? `${ctx.name} · NFSU2` : 'NFSU2 drift',
      content: ctx && ctx.userId ? `<@${ctx.userId}>` : '',
      allowed_mentions: { parse: [] },
    };
  }

  // ctx: { name, userId, version, pb }  (pb: the previous personal best on this track, 0 if none)
  function raceEnd(s, ctx = {}) {
    const drift = s.kind === 'drift';
    const head = [];
    if (drift) head.push(`**${n(s.score)}** πόντοι`);
    if (s.place && s.racers > 1) head.push(`${s.place}ος από ${s.racers}`);   // racers 1: the feed counted no opponents
    head.push(drift ? t(s.time) : `**${t(s.time)}**`);
    head.push(s.carName || s.car);
    if (s.network) head.push('online');

    let pbLine, color = GREY;
    if (!ctx.pb) {
      pbLine = '🆕 Πρώτος καταγεγραμμένος αγώνας εδώ';
      color = LIME;
    } else if (better(s, ctx.pb)) {
      pbLine = `🔥 **Νέο προσωπικό ρεκόρ!** (${drift ? signed(s.score - ctx.pb) : `${(s.time - ctx.pb).toFixed(2)} s`})`;
      color = GREEN;
    } else {
      pbLine = drift ? `Ρεκόρ σου εδώ: ${n(ctx.pb)} (${signed(s.score - ctx.pb)})` : `Ρεκόρ σου εδώ: ${t(ctx.pb)}`;
    }

    const fields = [];
    if (drift) {
      fields.push({ name: 'Drifts', inline: true,
        value: `${s.drifts}` + (s.best ? ` · καλύτερο **${n(s.best.points)}** στο ${t(s.best.at)}` : '') });
      if (s.score > 0) fields.push({ name: 'Τα 3 καλύτερα', inline: true, value: `${Math.round(s.top3Share * 100)}% του σκορ` });
      fields.push({ name: 'Χάθηκαν', inline: true,
        value: s.lost ? `${s.lost} drift (~${n(s.lostPoints)})` : '0 👌' });
      if (s.driftShare) fields.push({ name: 'Σε drift', inline: true,
        value: `${Math.round(s.driftShare * 100)}% του χρόνου · γωνία ~${s.avgSlipDeg}°` });
      if (s.maxMult) fields.push({ name: 'Πολλαπλασιαστής', inline: true, value: `ως x${s.maxMult}` });
    }
    fields.push({ name: 'Resets / χτυπήματα', inline: true,
      value: `${s.resets} / ${s.walls} τοίχος, ${s.carHits} αμάξι` });
    fields.push({ name: 'Τελική', inline: true, value: `${s.topSpeedKmh} km/h` });
    if (drift && s.lapScores && s.lapScores.length > 1) {
      fields.push({ name: 'Ανά γύρο', inline: false, value: s.lapScores.map((p, i) => `${i + 1}: ${n(p)}`).join(' · ') });
    }

    return {
      ...base(ctx),
      embeds: [{
        title: `🏁 ${KIND[s.kind] || s.kind} · ${trackName(s)}` + (s.laps > 0 ? ` · ${lapsText(s.laps)}` : ''),
        description: head.join(' · ') + '\n' + pbLine,
        color, fields,
        footer: { text: `${who(ctx)} · nfsu2 drift reporter ${ctx.version || ''}`.trim() },
        timestamp: ctx.when || new Date().toISOString(),
      }],
    };
  }

  function raceQuit(s, ctx = {}) {
    const pts = s.kind === 'drift' ? ` με ${n(s.score)} πόντους` : '';
    return { ...base(ctx), content: `${base(ctx).content} 🏳️ ${who(ctx)} βγήκε από ${KIND[s.kind] || s.kind} στο ${trackName(s)} πριν τον τερματισμό${pts}.`.trim() };
  }

  function raceStart(r, ctx = {}) {
    const bits = [lapsText(r.laps), r.racers > 1 ? `${r.racers} παίκτες` : '', r.carName || r.car, r.network ? 'online' : '']
      .filter(Boolean).join(' · ');
    return { ...base(ctx), content: `${base(ctx).content} 🚦 ${who(ctx)} ξεκίνησε ${KIND[r.kind] || r.kind} στο **${trackName(r)}**${bits ? ' · ' + bits : ''}`.trim() };
  }

  function raceDrift(ev, ctx = {}) {
    return { ...base(ctx), content: `💥 ${who(ctx)}: drift **${n(ev.points)}** στο ${ev.race || 'αγώνα'} (${t(ev.at)})` };
  }

  // ctx.prev: the free-roam best before this drift (0 if none)
  function roamBest(ev, ctx = {}) {
    const where = [ev.carName || ev.car, ev.district].filter(Boolean).join(' · ');
    const prev = ctx.prev ? ` (πριν ${n(ctx.prev)})` : '';
    return { ...base(ctx), content: `${base(ctx).content} 🌙 ${who(ctx)}: νέο free roam Best **${n(ev.points)}**${prev}${where ? ' · ' + where : ''}`.trim() };
  }

  function roamDrift(ev, ctx = {}) {
    const where = [ev.carName || ev.car, ev.district].filter(Boolean).join(' · ');
    return { ...base(ctx), content: `🌙 ${who(ctx)}: drift **${n(ev.points)}** στο free roam${where ? ' · ' + where : ''}` };
  }

  const api = { raceEnd, raceQuit, raceStart, raceDrift, roamBest, roamDrift, trackKey, metric, better, t, n };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NFSU2Format = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
