// Crew: the shared scoreboard of a group of players who entered the same crew code.
// Pure logic and a tiny REST client, no extension APIs: used by background.js, content.js and the Node tests.
//
// Storage layout (served by server/crew_server.py, which anyone can host for free):
//   GET    {server}/crews/{code}/members.json        -> { id: Member, ... } or null
//   PUT    {server}/crews/{code}/members/{id}.json   <- Member, with the header X-Crew-Secret
//                                                     -> { ok, members: { id: Member, ... }, pace: Pace }
//   DELETE {server}/crews/{code}/members/{id}.json   (leave the crew), with the header X-Crew-Secret
// A Member holds only scores, never positions on the map (the site's rules: no radar or map of other players):
//   { v, name, day, updated, races, roam, now: {...}, best: { trackKey: { n, l, s, c, t } } }
(function (root) {
  'use strict';

  const ONLINE_MS = 45000;          // a member not heard from for this long is offline (the server's pace.online)
  const DAY_CUTOFF_H = 6;           // an evening runs until 06:00 local time
  const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';   // Crockford base32: no I, L, O, U
  const KINDS = new Set(['circuit', 'sprint', 'drag', 'drift', 'streetx', 'url']);

  const codeOk = (c) => /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(c || '');
  function normCode(c) {
    const s = String(c || '').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
    return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : '';
  }
  function newCode(rand = Math.random) {
    let s = '';
    for (let i = 0; i < 8; i++) s += CODE_ALPHABET[Math.floor(rand() * 32)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  }
  // Who this player is on the crew server: a random id (the key of their entry) and a random secret that only
  // their extension knows. The server lets only that secret change or delete the entry. Made once per player and
  // kept in chrome.storage.sync, so the same player keeps the same entry on all their computers.
  const ID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';
  function randomToken(n, bytes) {
    const b = bytes || globalThis.crypto.getRandomValues(new Uint8Array(n));
    let s = '';
    for (let i = 0; i < n; i++) s += ID_ALPHABET[b[i] & 63];
    return s;
  }
  // One name per crew, first come first served; the crew server decides. Two names are the same when they differ
  // only in case, accents, spaces or symbols, or in letters that look alike. server/crew_server.py has the same rule.
  const LOOKS = 'αβγεζηικμνοπρτυχωςавекмнорстухіјѕһԁӏi10';
  const LIKE = 'abyezhlkmnonptyxwσabekmhopctyxljshdlllo';
  const SAME = new Map([...LOOKS].map((c, i) => [c, LIKE[i]]).concat([['ß', 'ss']]));
  function nameKey(name) {
    const raw = String(name || '');
    const s = [...raw.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()].map((c) => SAME.get(c) || c).join('');
    return s.replace(/[^\p{L}\p{N}]/gu, '') || raw.trim().toLowerCase();
  }
  // The other member of the crew that holds this name, or null. myIds: this player's id, or all ids they own.
  function nameHolder(members, name, myIds) {
    const k = nameKey(name), mine = new Set([].concat(myIds || []));
    for (const [id, m] of Object.entries(members || {})) {
      if (!mine.has(id) && m && m.claimed === true && nameKey(m.name) === k) return m;
    }
    return null;
  }

  // A login: the id and secret made from the name and a password, so that the same name and password give the same
  // entry on any computer and after a reinstall. The password never leaves this computer: only the secret goes to
  // the server, which keeps only its SHA-256. PBKDF2 makes guessing slow, and the server locks an address out of an
  // entry after 10 wrong secrets in an hour. Names that count as the same (nameKey) give the same login.
  const LOGIN_MIN = 6;
  const LOGIN_ITERATIONS = 210000;
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  async function deriveLogin(name, password, iterations = LOGIN_ITERATIONS) {
    const subtle = globalThis.crypto.subtle, enc = new TextEncoder(), key = nameKey(name);
    const base = await subtle.importKey('raw', enc.encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(`nfsu2-crew-login|${key}`),
                                           iterations }, base, 256);
    const secret = b64url(new Uint8Array(bits));
    const id = b64url(new Uint8Array(await subtle.digest('SHA-256', enc.encode(`nfsu2-crew-id|${secret}`)))).slice(0, 16);
    return { id, secret, key, login: true };
  }

  // After a login on a new computer: tonight's bests from the server join this computer's (the better one stays).
  function mergeMember(local, remote) {
    if (!remote || remote.day !== local.day) return false;
    let changed = false;
    const better = (a, b) => (b.k === 'drift' ? b.s > a.s : b.s > 0 && b.s < a.s);
    for (const [k, b] of Object.entries(remote.best || {})) {
      const a = local.best[k];
      if (!a || better(a, b)) { local.best[k] = { ...b }; changed = true; }
    }
    if ((remote.races || 0) > (local.races || 0)) { local.races = remote.races; changed = true; }
    if ((remote.roam || 0) > (local.roam || 0)) { local.roam = remote.roam; changed = true; }
    return changed;
  }
  const newIdentity = () => ({ id: randomToken(16), secret: randomToken(43) });
  const identityOk = (x) => !!x && /^[A-Za-z0-9_-]{16}$/.test(x.id || '') && /^[A-Za-z0-9_-]{43}$/.test(x.secret || '');

  // The evening a moment belongs to, as YYYY-MM-DD in local time (before 06:00 counts as the day before).
  function sessionDay(ms) {
    const d = new Date(ms - DAY_CUTOFF_H * 3600 * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  // What the player is doing now, from one car message. started: wall ms when the current event started.
  function nowFromCar(m, started) {
    const st = (m && m.state) || {}, r = (m && m.race) || {};
    if (st.race && KINDS.has(r.kind)) {
      return { mode: 'race', kind: r.kind, track: m.track || 0, name: r.name || '', laps: r.laps || 0,
               lap: r.lap || 0, score: r.driftScore || 0, finished: !!st.finished, network: !!st.network,
               started: started || 0 };
    }
    if (st.roam && m.car) return { mode: 'roam', district: m.district || '' };
    return { mode: 'idle' };
  }

  function emptyMember(name, ms) {
    return { v: 1, name, day: sessionDay(ms), updated: ms, races: 0, roam: 0, now: { mode: 'idle' }, best: {} };
  }

  // Fold one tracker event into the member's evening. Returns true when something changed.
  function applyEvent(member, ev, ms) {
    const day = sessionDay(ms);
    if (member.day !== day) Object.assign(member, { day, races: 0, roam: 0, best: {} });
    if (ev.type === 'race-end' && ev.summary && ev.summary.finished) {
      const s = ev.summary;
      member.races++;
      const key = `${s.track}|${s.laps}|${s.reverse ? 1 : 0}`;
      const drift = s.kind === 'drift';
      const old = member.best[key];
      const better = !old || (drift ? s.score > old.s : s.time < old.s);
      if (better) member.best[key] = { n: s.name, l: s.laps, k: s.kind, s: drift ? s.score : s.time,
                                       c: s.carName || s.car, t: ms };
      return true;
    }
    if (ev.type === 'roam-drift' && ev.points > (member.roam || 0)) { member.roam = ev.points; return true; }
    return false;
  }

  // Two players are in the same race when both are in an online event on the same track and laps that started
  // within this many ms of each other. Their scores stay hidden from each other until both finish.
  const SAME_RACE_MS = 60000;
  function sameRace(a, b) {
    return a && b && a.mode === 'race' && b.mode === 'race' && a.network && b.network && a.track === b.track
      && a.laps === b.laps && Math.abs((a.started || 0) - (b.started || 0)) < SAME_RACE_MS;
  }

  // The board to show: who is playing now, and the evening's bests per track and in free roam.
  // opt.seenAt: when the members were fetched (default ms). Who is online is judged as of then, so that a board
  // drawn between two requests does not drop the others one by one. opt.onlineMs: the server's pace.online.
  function buildBoard(members, meKey, myNow, ms, opt = {}) {
    const day = sessionDay(ms);
    const seenAt = opt.seenAt || ms, onlineMs = opt.onlineMs || ONLINE_MS;
    const list = Object.entries(cleanMembers(members)).map(([key, m]) => ({ key, ...m }));
    const online = list.filter((m) => m.key === meKey || seenAt - (m.updated || 0) < onlineMs);
    const order = { race: 0, roam: 1, idle: 2 };
    const playing = online.map((m) => {
      const me = m.key === meKey;
      const now = me && myNow ? myNow : (m.now || { mode: 'idle' });
      const hide = !me && sameRace(myNow, now) && !(myNow.finished && now.finished);
      return { name: m.name, me, mode: now.mode, kind: now.kind || '', track: now.name || now.district || '',
               lap: now.lap || 0, laps: now.laps || 0, score: now.mode === 'race' && !hide ? now.score : null,
               same: hide, finished: !!now.finished };
    }).sort((a, b) => (order[a.mode] - order[b.mode]) || (a.me ? -1 : b.me ? 1 : 0) || a.name.localeCompare(b.name));

    const tracks = new Map();
    let roam = [];
    for (const m of list) {
      if (m.day !== day) continue;
      for (const [key, b] of Object.entries(m.best || {})) {
        if (!tracks.has(key)) tracks.set(key, { key, name: b.n, laps: b.l, kind: b.k, last: 0, rows: [] });
        const t = tracks.get(key);
        t.rows.push({ name: m.name, me: m.key === meKey, v: b.s, car: b.c });
        t.last = Math.max(t.last, b.t || 0);
      }
      if (m.roam > 0) roam.push({ name: m.name, me: m.key === meKey, v: m.roam });
    }
    const tonight = [...tracks.values()].map((t) => {
      t.rows.sort((a, b) => (t.kind === 'drift' ? b.v - a.v : a.v - b.v));
      return t;
    }).sort((a, b) => b.last - a.last);
    roam.sort((a, b) => b.v - a.v);
    return { day, online: playing.length, playing, tonight, roam };
  }

  // What goes to the Drift Scoreboard widget: only what its crew board shows (names, tracks, laps, scores). No crew
  // code, no server, no times, no keys. A score hidden in the same race is already null in the board.
  const WIDGET_MSG = 'nfsu2crew';
  const TONIGHT_MAX = 12;           // tracks of tonight that the boards can page through, 4 to a page
  function forWidget(board, meRacing, error) {
    const s = (x, max = 40) => String(x == null ? '' : x).slice(0, max);
    const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
    const row = (r) => ({ name: s(r.name, 24), v: num(r.v), me: !!r.me });
    return {
      [WIDGET_MSG]: 1, v: 1, error: !!error, meRacing: !!meRacing,
      board: !board ? null : {
        online: num(board.online),
        playing: board.playing.slice(0, 6).map((p) => ({
          name: s(p.name, 24), me: !!p.me, mode: s(p.mode, 8), kind: s(p.kind, 10), track: s(p.track),
          lap: num(p.lap), laps: num(p.laps), score: p.score == null ? null : num(p.score), same: !!p.same,
          finished: !!p.finished })),
        tonight: board.tonight.slice(0, TONIGHT_MAX).map((t) => ({ name: s(t.name), laps: num(t.laps), kind: s(t.kind, 10),
                                                          rows: t.rows.slice(0, 3).map(row) })),
        roam: board.roam.slice(0, 3).map(row),
      },
    };
  }

  // What other people wrote is checked field by field before anything uses it: a member is rebuilt from known
  // fields only, strings are cut short and numbers must be numbers. Keys like __proto__ are dropped.
  const KEY_RE = /^[A-Za-z0-9_-]{1,32}$/;
  const BEST_RE = /^\d{1,7}\|\d{1,2}\|[01]$/;
  const str = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  const int = (x, hi) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(0, Math.round(x))) : 0);
  function cleanNow(n) {
    if (!n || typeof n !== 'object') return { mode: 'idle' };
    if (n.mode === 'race') {
      return { mode: 'race', kind: KINDS.has(n.kind) ? n.kind : 'drift', track: int(n.track, 1e7), name: str(n.name, 40),
               laps: int(n.laps, 99), lap: int(n.lap, 99), score: int(n.score, 1e10), finished: n.finished === true,
               network: n.network === true, started: int(n.started, 1e14) };
    }
    if (n.mode === 'roam') return { mode: 'roam', district: str(n.district, 40) };
    return { mode: 'idle' };
  }
  function cleanMembers(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const key of Object.keys(raw)) {
      const m = raw[key];
      if (!KEY_RE.test(key) || !m || typeof m !== 'object' || !str(m.name, 24)) continue;
      const best = {};
      if (m.best && typeof m.best === 'object') {
        for (const bk of Object.keys(m.best).slice(0, 40)) {
          const b = m.best[bk];
          if (!BEST_RE.test(bk) || !b || typeof b !== 'object' || typeof b.s !== 'number' || !Number.isFinite(b.s)) continue;
          best[bk] = { n: str(b.n, 40), l: int(b.l, 99), k: KINDS.has(b.k) ? b.k : 'drift', s: Math.max(0, b.s),
                       c: str(b.c, 40), t: int(b.t, 1e14) };
        }
      }
      out[key] = { name: str(m.name, 24), claimed: m.claimed === true, day: str(m.day, 10), updated: int(m.updated, 1e14),
                   races: int(m.races, 1e5), roam: int(m.roam, 1e10), now: cleanNow(m.now), best };
    }
    return out;
  }
  // The crew server says how long ago it heard from each member ("age"), by its own clock. Times are moved to this
  // computer's clock with it, so a wrong clock on either side does not make a member look offline.
  function toLocalClock(members, localNow) {
    for (const key of Object.keys(members)) {
      const m = members[key];
      if (!m || typeof m !== 'object' || typeof m.age !== 'number' || typeof m.updated !== 'number') continue;
      const off = localNow - (m.updated + m.age);
      m.updated += off;
      if (m.now && typeof m.now.started === 'number' && m.now.started) m.now.started += off;
      for (const b of Object.values(m.best && typeof m.best === 'object' ? m.best : {})) {
        if (b && typeof b.t === 'number' && b.t) b.t += off;
      }
    }
    return members;
  }

  // REST client. fetchFn is the browser's fetch (or Node's).
  const base = (server) => String(server || '').replace(/\/+$/, '');
  const memberUrl = (server, code, id) =>
    `${base(server)}/crews/${encodeURIComponent(code)}/members/${encodeURIComponent(id)}.json`;
  const TIMEOUT_MS = 8000;
  const opts = (o) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? { ...o, signal: AbortSignal.timeout(TIMEOUT_MS) } : o);
  async function pull(fetchFn, server, code) {
    const res = await fetchFn(`${base(server)}/crews/${encodeURIComponent(code)}/members.json`,
      opts({ cache: 'no-store', credentials: 'omit' }));
    if (!res.ok) throw new Error(`crew pull ${res.status}`);
    const raw = await res.json();
    return cleanMembers(toLocalClock(raw && typeof raw === 'object' ? raw : {}, Date.now()));
  }
  // Live log lines that go with a member update, for the server's admin (the player can turn this off): the oldest
  // unsent first, as many as fit in one request. Discord webhooks and other crews' codes are taken out.
  const MAX_BODY = 8000;
  const WEBHOOK_RE = /https?:\/\/(?:[\w-]+\.)*discord(?:app)?\.com\/api\/webhooks\/\S*/gi;
  const CODE_RE = /\b[0-9A-Z]{4}-[0-9A-Z]{4}\b/g;
  function scrubLog(text, code) {
    return String(text).replace(WEBHOOK_RE, '[webhook]').replace(CODE_RE, (c) => (c === code ? c : '****-****'))
      .slice(0, 200);
  }
  function packBody(member, lines, now, code) {
    const enc = new TextEncoder(), out = [];
    let size = enc.encode(JSON.stringify(member)).length + 12;
    for (const l of (lines || []).slice(0, 30)) {
      const e = { a: Math.max(0, now - (Number(l.t) || now)), x: scrubLog(l.text, code) };
      const add = enc.encode(JSON.stringify(e)).length + 1;
      if (size + add > MAX_BODY) break;
      out.push(e); size += add;
    }
    return { body: JSON.stringify(out.length ? { ...member, logs: out } : member), sent: out.length };
  }

  // ---- How often to talk to the crew server ----
  // The Free plan of Cloudflare counts requests per day, so the extension asks only as often as the board needs.
  // Pace, in ms between requests: race and roam while someone online (this player or another) races or roams and
  // someone else is there to see it; rest otherwise, the heartbeat that keeps this player online for the others.
  // online: how long after their last request a member counts as online. The server sends its own pace with every
  // answer (so it can slow everyone down without a new version); these are the defaults, and the bounds.
  const PACE = { race: 12000, roam: 20000, rest: 35000, online: 45000 };
  const PACE_MIN = 5000, PACE_MAX = 600000;
  const SOON_MS = 2000;               // something the crew should see now still waits this long after the last request
  function cleanPace(p) {
    const out = { ...PACE };
    if (!obj(p)) return out;
    for (const k of Object.keys(PACE)) {
      const v = Number(p[k]);
      if (Number.isFinite(v)) out[k] = Math.min(PACE_MAX, Math.max(PACE_MIN, Math.round(v)));
    }
    out.online = Math.max(out.online, out.rest + 10000);    // never a heartbeat slower than being online lasts
    return out;
  }
  // Whether a request is due now. s: { last: when the last one was sent (0: never), board: the last board, now: this
  // player's state, event: something the others should see soon (a race started, a lap, the finish), lasting:
  // something kept (a best, a new crew), errors: failed requests in a row }.
  function due(s, pace, ms) {
    const since = ms - (s.last || 0);
    if (s.errors) return since >= Math.min(120000, 15000 * 2 ** Math.min(3, s.errors));   // 30 s, 60 s, 120 s
    if (!s.last || s.lasting) return since >= SOON_MS;
    const others = ((s.board && s.board.playing) || []).filter((p) => !p.me);
    if (!others.length) return since >= pace.rest;            // nobody else online: only the heartbeat
    if (s.event) return since >= SOON_MS;
    const all = others.concat([s.now || { mode: 'idle' }]);
    const every = all.some((p) => p.mode === 'race') ? pace.race : all.some((p) => p.mode === 'roam') ? pace.roam : pace.rest;
    return since >= every;
  }
  // What counts as an event for due(): the race, the lap, the finish; not the score, which changes all the time.
  const eventKey = (now) => JSON.stringify(now && now.mode === 'race'
    ? [now.mode, now.track, now.laps, now.lap, !!now.finished, now.started || 0] : [now ? now.mode : 'idle']);

  // body: the member as JSON, with log lines (packBody); else the member alone.
  async function push(fetchFn, server, code, who, member, body) {
    return (await exchange(fetchFn, server, code, who, member, body)).members;
  }
  // The same, with the server's pace: { members (null from a server that does not send them), pace }.
  async function exchange(fetchFn, server, code, who, member, body) {
    const res = await fetchFn(memberUrl(server, code, who.id), opts({ method: 'PUT', credentials: 'omit',
      headers: { 'Content-Type': 'application/json', 'X-Crew-Secret': who.secret }, body: body || JSON.stringify(member) }));
    if (res.status === 403) throw new Error('crew push 403: η θέση σου στην crew ανήκει σε άλλον');
    if (res.status === 409) {
      const why = await res.json().then((j) => j && j.error, () => '');
      const e = why === 'name taken'
        ? new Error(`το όνομα «${member.name}» το έχει ήδη άλλος στην crew: διάλεξε άλλο στις ρυθμίσεις`)
        : new Error(why === 'the crew is full' ? 'η crew είναι γεμάτη (16 μέλη)' : 'crew push 409');
      e.nameTaken = why === 'name taken';
      e.status = 409;          // the server kept the log lines all the same
      throw e;
    }
    if (!res.ok) throw new Error(`crew push ${res.status}`);
    // The server answers with the crew as it is now, which saves a pull, and with its pace.
    const got = await res.json().catch(() => null);
    return { members: got && obj(got.members) ? cleanMembers(toLocalClock(got.members, Date.now())) : null,
             pace: cleanPace(got && got.pace) };
  }
  // Leaving a crew deletes this player's entry from it.
  async function leave(fetchFn, server, code, who) {
    const res = await fetchFn(memberUrl(server, code, who.id), opts({ method: 'DELETE', credentials: 'omit',
      headers: { 'X-Crew-Secret': who.secret } }));
    if (!res.ok && res.status !== 404) {
      const e = new Error(`crew leave ${res.status}`);
      e.status = res.status;          // 403: not this player's (the nuke goes on), 429: locked out for the hour
      throw e;
    }
    return true;
  }
  // What the server keeps under this player's id in a crew ("Download my data"): { member, log }, each null when none.
  async function mine(fetchFn, server, code, who) {
    const res = await fetchFn(memberUrl(server, code, who.id), opts({ method: 'GET', credentials: 'omit', cache: 'no-store',
      headers: { 'X-Crew-Secret': who.secret } }));
    if (!res.ok) {
      const e = new Error(`crew data ${res.status}`);
      e.status = res.status;          // 404 or 405: a server older than 0.8.0
      throw e;
    }
    const got = await res.json();
    return { member: obj(got && got.member) ? got.member : null, log: obj(got && got.log) ? got.log : null };
  }
  // Why a player pressed the nuke, to the crew server's admin: the text and the extension's version, nothing else.
  async function feedback(fetchFn, server, text, version) {
    const res = await fetchFn(String(server).replace(/\/+$/, '') + '/feedback', opts({ method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, v: version }) }));
    if (!res.ok) {
      const e = new Error(`feedback ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return true;
  }
  // Whether two addresses are the same crew server written differently: a '/' at the end, capitals in the host.
  function sameServer(a, b) {
    const norm = (u) => {
      try { const x = new URL(String(u || '').trim()); return x.origin + x.pathname.replace(/\/+$/, ''); } catch (_) { return null; }
    };
    const x = norm(a);
    return x !== null && x === norm(b);
  }
  // http only to this computer: anywhere else the crew code and the secret would cross the internet in clear.
  function serverOk(url) {
    let u;
    try { u = new URL(url); } catch (_) { return false; }
    if (u.username || u.password || u.search || u.hash) return false;
    return u.protocol === 'https:'
      || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
  }

  const api = { ONLINE_MS, SAME_RACE_MS, codeOk, normCode, newCode, nameKey, nameHolder, newIdentity, identityOk,
                LOGIN_MIN, deriveLogin, mergeMember, packBody, scrubLog, sameServer,
                randomToken, sessionDay,
                nowFromCar, emptyMember, applyEvent, sameRace, cleanMembers, toLocalClock, buildBoard, pull, push, leave, mine, feedback,
                PACE, cleanPace, due, eventKey, exchange,
                serverOk, forWidget, WIDGET_MSG, TONIGHT_MAX };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NFSU2Crew = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
