// The extension's backend (a service worker in Chrome and Edge, background scripts in Firefox). It keeps this
// player's crew entry and syncs it with the crew server, sends results to a Discord webhook, and keeps personal
// bests and a race history.
if (typeof importScripts === 'function') importScripts('config.js', 'crew.js', 'format.js', 'sample.js');   // Firefox: in manifest

const F = globalThis.NFSU2Format;
const Crew = globalThis.NFSU2Crew;
const { DEFAULTS, CREW_SERVER } = globalThis.NFSU2Config;
const HISTORY_MAX = 300;

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
  // Before 0.8.0 the Live log went to the admin unless the player turned it off (sendLogs). Now it goes only when the
  // player turns it on (shareLog): the old setting is dropped, so nobody is in without having said so.
  if (d.reason === 'update') chrome.storage.sync.remove('sendLogs').catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg) return false;
  if (msg.type === 'nfsu2-nuke') {
    nuke().then(reply, (e) => reply({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'nfsu2-export') {
    exportData().then(reply, (e) => reply({ error: String(e && e.message || e) }));
    return true;
  }
  if (nuking) {             // nothing new is stored or sent while the nuke runs
    if (msg.type === 'crew-tick' || msg.type === 'nfsu2-saved') reply(null);
    return false;
  }
  if (msg.type === 'nfsu2-event') {
    track(handle(msg.event)).catch((e) => console.warn('nfsu2:', e));
    return false;
  }
  if (msg.type === 'crew-tick') {
    track(crewTick(msg)).then(reply, (e) => { console.warn('nfsu2 crew:', e); reply(null); });
    return true;
  }
  if (msg.type === 'nfsu2-log') {
    log(msg.text);
    return false;
  }
  if (msg.type === 'nfsu2-saved') {          // settings saved: leave the old crew now, not when the game is next open
    (async () => {
      const cfg = await settings();
      const code = Crew.normCode(cfg.crewCode);
      await leaveOldCrew(cfg.name && code && cfg.crewServer ? code : '', cfg.crewServer, await identity());
      Object.assign(crew, { dirty: true, errors: 0 });       // new settings: try at once, whatever failed before
    })().then(() => reply(true), () => reply(false));
    return true;
  }
  if (msg.type === 'nfsu2-identity') {          // the options page: which ids are this player's
    myIds(msg.name || '').then((ids) => reply({ ids }), () => reply(null));
    return true;
  }
  if (msg.type === 'nfsu2-test') {
    test().then(reply, (e) => reply({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

async function settings() {
  const cfg = await chrome.storage.sync.get(DEFAULTS);
  // A saved address that is this version's own server, written differently ('…/'), counts as no address: it must
  // not keep a build for another server (the test server, say) on this one.
  if (!cfg.crewServer || Crew.sameServer(cfg.crewServer, CREW_SERVER)) cfg.crewServer = CREW_SERVER;
  return cfg;
}
// ---- Live log (the extension's log.html): what the extension saw and did, for testing in a real game ----
const LOG_MAX = 600;
let logChain = Promise.resolve();
function log(text) {
  const entry = { t: Date.now(), text: String(text) };
  logChain = logChain.then(async () => {
    const { log: list = [] } = await chrome.storage.local.get('log');
    list.push(entry);
    await chrome.storage.local.set({ log: list.slice(-LOG_MAX) });
  }).catch(() => {});
  return logChain;
}
const num = (n) => Math.round(n || 0).toLocaleString('en-US');
function describe(ev) {
  const s = ev.summary;
  switch (ev.type) {
    case 'race-start': {
      const r = ev.race || {};
      return `Αγώνας ξεκίνησε: ${r.kind} «${r.name}», ${r.laps} ${r.laps === 1 ? 'γύρος' : 'γύροι'}, `
        + `${r.racers > 1 ? r.racers + ' οδηγοί' : 'χωρίς αντιπάλους στο feed'}${r.network ? ', online' : ''}, πίστα ${r.track}`;
    }
    case 'race-drift': return `  drift +${num(ev.points)} (×${ev.mult}, ${ev.dur} s, γύρος ${ev.lap})`;
    case 'race-lost': return `  ΧΑΘΗΚΕ drift ${num(ev.points)} (×${ev.mult}, ${ev.dur} s, γύρος ${ev.lap})`;
    case 'roam-drift': return `Free roam drift +${num(ev.points)} (×${ev.mult}, ${ev.dur} s)`;
    case 'roam-lost': return `Free roam ΧΑΘΗΚΕ ${num(ev.points)} (×${ev.mult}, ${ev.dur} s)`;
    case 'race-end':
      return `Αγώνας τέλος: «${s.name}» ${!s.finished ? 'χωρίς τερματισμό' : s.racers > 1 ? `θέση ${s.place}/${s.racers}` : 'τερμάτισε (το παιχνίδι δεν έδωσε αντιπάλους)'}, `
        + `${s.kind === 'drift' ? num(s.score) + ' πόντοι, ' + s.drifts + ' drifts, χάθηκαν ' + s.lost + ' (' + num(s.lostPoints) + ')' : ''}`
        + `, χρόνος ${s.time} s, resets ${s.resets}, τοίχοι ${s.walls}`;
    case 'race-place': return `Θέση μετά τον τερματισμό: ${ev.was} → ${ev.place}/${ev.racers} `
      + (ev.place > ev.was ? '(σε πέρασε κάποιος που έτρεχε ακόμα)' : '(ανέβηκες)');
    case 'race-quit': return `Βγήκες από τον αγώνα «${s.name}» πριν τον τερματισμό (${num(s.score)} πόντοι ως εκεί)`;
    default: return ev.type;
  }
}

const ctxOf = (cfg) => ({ name: cfg.name, userId: cfg.userId, version: chrome.runtime.getManifest().version });

async function handle(ev) {
  log(describe(ev));
  const cfg = await settings();
  if (cfg.name && (ev.type === 'race-end' || ev.type === 'roam-drift')) {
    const m = await loadMember(cfg.name);
    if (Crew.applyEvent(m, ev, Date.now())) { crew.dirty = true; await saveMember(); }
  }
  if (ev.type === 'race-end') await raceEnd(ev.summary, cfg);
  if (ev.type === 'race-place') await racePlace(ev, cfg);
  if (!cfg.webhook) return;
  const ctx = ctxOf(cfg);
  if (ev.type === 'race-start' && cfg.postStart) await post(cfg, F.raceStart(ev.race, ctx));
  if (ev.type === 'race-quit' && cfg.postQuit) await post(cfg, F.raceQuit(ev.summary, ctx));
  if (ev.type === 'race-drift' && cfg.raceDriftMin > 0 && ev.points >= cfg.raceDriftMin) await post(cfg, F.raceDrift(ev, ctx));
  if (ev.type === 'roam-drift') {
    const { roamBest = 0 } = await chrome.storage.local.get('roamBest');
    if (ev.points > roamBest) {
      await chrome.storage.local.set({ roamBest: ev.points });
      if (cfg.roamBest) await post(cfg, F.roamBest(ev, { ...ctx, prev: roamBest }));
    } else if (cfg.roamMin > 0 && ev.points >= cfg.roamMin) {
      await post(cfg, F.roamDrift(ev, ctx));
    }
  }
}

// ---- Crew ----

// The crew as this extension last heard it. lastTry: when the last request was sent; members and seenAt: the
// crew in its answer, and when; pace: the server's (Crew.due decides from it when the next request is due).
const freshCrew = () => ({ member: null, dirty: true, lastPush: 0, lastTry: 0, lastEvent: '', code: '', board: null,
  error: false, errorText: '', online: '', connected: false, missing: '', adopted: '', logFrom: undefined,
  members: null, seenAt: 0, pace: Crew.cleanPace(null), errors: 0 });
const crew = freshCrew();

async function loadMember(name) {
  if (crew.member && crew.member.name === name) return crew.member;
  const { crewMember } = await chrome.storage.local.get('crewMember');
  crew.member = crewMember && crewMember.name === name ? crewMember : Crew.emptyMember(name, Date.now());
  return crew.member;
}
const saveMember = () => chrome.storage.local.set({ crewMember: crew.member });

// This player's id and secret on crew servers (see crew.js). With a login (a password for the name, set in the
// options), they come from the name and the password, the same on every computer. Without one, a random identity
// made once, here only, and kept in sync storage.
let randomP = null;
function randomIdentity() {
  randomP = randomP || (async () => {
    const { crewIdentity } = await chrome.storage.sync.get('crewIdentity');
    if (Crew.identityOk(crewIdentity)) return crewIdentity;
    const who = Crew.newIdentity();
    await chrome.storage.sync.set({ crewIdentity: who });
    return who;
  })().catch((e) => { randomP = null; throw e; });
  return randomP;
}
async function identityFor(name) {
  const { crewLogin } = await chrome.storage.sync.get('crewLogin');
  if (crewLogin && Crew.identityOk(crewLogin) && crewLogin.key === Crew.nameKey(name)) return crewLogin;
  return randomIdentity();
}
async function identity() {
  return identityFor((await chrome.storage.sync.get({ name: '' })).name);
}
// Every id this computer owns: its random identity, its login, and the one it is in a crew with.
async function myIds(name) {
  const { crewJoined } = await chrome.storage.local.get('crewJoined');
  const ids = [(await randomIdentity()).id, (await identityFor(name)).id];
  if (crewJoined && crewJoined.who) ids.push(crewJoined.who.id);
  return [...new Set(ids)];
}
// When the crew code, the server or the identity (a login) changes, this player's entry is deleted from the crew
// they were in, with the identity they joined it with.
async function leaveOldCrew(code, server, who) {
  const { crewJoined } = await chrome.storage.local.get('crewJoined');
  if (!crewJoined) return;
  const was = crewJoined.who && Crew.identityOk(crewJoined.who) ? crewJoined.who : await randomIdentity();
  if (crewJoined.code === code && Crew.sameServer(crewJoined.server, server) && was.id === who.id) return;
  try {
    await Crew.leave(fetch, crewJoined.server, crewJoined.code, was);
    log(`Crew ${crewJoined.code}: βγήκες, η εγγραφή σου σβήστηκε από τον server`);
  } catch (e) {
    log(`Crew ${crewJoined.code}: δεν σβήστηκε η εγγραφή σου (${String(e && e.message || e)})`);
  }
  await chrome.storage.local.remove('crewJoined');
}

// ---- The nuke (the options page, Danger zone): everything this player has on the crew server and in this browser ----

// First the server: every id this browser has a secret for, in every crew it knows (the one in the settings and the
// one it joined). If a request fails, nothing here is deleted: the secrets that can delete it would be gone with it.
// Then everything in this browser: sync storage too, so the other computers of this browser profile lose it as well.
let nuking = false;
// Crew ticks and game events still running: a request sent before the nuke must not land after it, nor a race be
// stored after the storage is cleared.
const busy = new Set();
function track(run) {
  const done = run.catch(() => {}).then(() => busy.delete(done));
  busy.add(done);
  return run;
}
// Where this player may have something on a crew server: every id this browser has a secret for (the random one,
// the login, the one it joined with), in the crew of the settings and the one it joined last.
async function knownEntries() {
  const cfg = await settings();
  const { crewIdentity, crewLogin } = await chrome.storage.sync.get(['crewIdentity', 'crewLogin']);
  const { crewJoined } = await chrome.storage.local.get('crewJoined');
  const ids = new Map();
  for (const who of [crewIdentity, crewLogin, crewJoined && crewJoined.who]) if (Crew.identityOk(who)) ids.set(who.id, who);
  const crews = [];
  const addCrew = (server, raw) => {
    const code = Crew.normCode(raw);
    if (code && Crew.serverOk(server) && !crews.some((c) => c.code === code && Crew.sameServer(c.server, server))) {
      crews.push({ server, code });
    }
  };
  addCrew(cfg.crewServer, cfg.crewCode);
  if (crewJoined) addCrew(crewJoined.server, crewJoined.code);
  return { cfg, crews, ids };
}

async function nuke() {
  if (nuking) return { ok: false, error: 'τρέχει ήδη' };
  nuking = true;
  try {
    await Promise.all([...busy]);
    const { cfg, crews, ids } = await knownEntries();
    const failed = [];
    for (const c of crews) {
      for (const who of ids.values()) {
        try {
          await Crew.leave(fetch, c.server, c.code, who);
        } catch (e) {
          if (e.status !== 403) failed.push(e.status === 429 ? 'κλειδωμένο για μία ώρα' : String(e && e.message || e));
        }
      }
    }
    if (failed.length) return { ok: false, error: [...new Set(failed)].join(', ') };
    await logChain;
    await Promise.all([chrome.storage.local.clear(), chrome.storage.sync.clear(), chrome.storage.session.clear()]);
    Object.assign(crew, freshCrew());
    randomP = null;
    return { ok: true, server: Crew.serverOk(cfg.crewServer) ? cfg.crewServer : '' };
  } finally {
    nuking = false;
  }
}

// ---- Download my data (the options page): what the crew servers keep under this player's ids, and what this
// browser keeps. The secrets are left out: they are keys, not data about the player, and the file may be shared. ----
const HIDDEN = '(κρυφό: είναι κλειδί, όχι δεδομένο σου)';
function withoutSecrets(x) {
  if (Array.isArray(x)) return x.map(withoutSecrets);
  if (!x || typeof x !== 'object') return x;
  const out = {};
  for (const [k, v] of Object.entries(x)) {
    if (k === 'secret') out[k] = HIDDEN;
    else if (k === 'webhook' && typeof v === 'string' && v) out[k] = v.replace(/(\/webhooks\/\d+\/).+$/, `$1${HIDDEN}`);
    else out[k] = withoutSecrets(v);
  }
  return out;
}
async function exportData() {
  const { crews, ids } = await knownEntries();
  const server = [];
  for (const c of crews) {
    for (const who of ids.values()) {
      const at = { server: c.server, crew: c.code, id: who.id };
      try {
        const got = await Crew.mine(fetch, c.server, c.code, who);
        if (got.member || got.log) server.push({ ...at, entry: got.member, liveLog: got.log });
      } catch (e) {
        server.push({ ...at, error: [404, 405, 501].includes(e.status)
          ? 'αυτός ο server δεν δίνει ακόμα τα δεδομένα σου (παλιότερη έκδοση)' : String(e && e.message || e) });
      }
    }
  }
  const [sync, local] = await Promise.all([chrome.storage.sync.get(null), chrome.storage.local.get(null)]);
  return {
    about: 'NFSU2 drift: τα δεδομένα σου. Η πολιτική απορρήτου: https://github.com/Angeloth1/nfsu2-drift/blob/main/PRIVACY.md',
    made: new Date().toISOString(),
    version: chrome.runtime.getManifest().version,
    crewServers: server,
    thisBrowser: { settings: withoutSecrets(sync), kept: withoutSecrets(local) },
  };
}

// The Live log lines not sent to the crew server's admin yet (setting shareLog), oldest first. The place up to which
// lines were sent is { t, n }: the time of the last one, and how many lines of that same millisecond went.
async function unsentLog(cfg) {
  if (!cfg.shareLog) {
    if (crew.logFrom !== null) { crew.logFrom = null; await chrome.storage.local.remove('crewLogFrom'); }
    return [];
  }
  const got = await chrome.storage.local.get(['log', 'crewLogFrom']);
  let from = got.crewLogFrom;
  if (!from || !Number.isFinite(from.t)) {          // from now on: never what was logged before it was turned on
    from = { t: Date.now(), n: 0 };
    await chrome.storage.local.set({ crewLogFrom: from });
  }
  crew.logFrom = from;
  let same = 0;
  return (got.log || []).filter((l) => l.t > from.t || (l.t === from.t && same++ >= from.n));
}
async function markLogSent(lines, count) {
  if (!count || !crew.logFrom) return;
  const from = crew.logFrom, last = lines[count - 1].t;
  const n = (last === from.t ? from.n : 0) + lines.slice(0, count).filter((l) => l.t === last).length;
  crew.logFrom = { t: last, n };
  await chrome.storage.local.set({ crewLogFrom: crew.logFrom });
}

// Called by the game tab every 5 s. A request to the crew server only when one is due (Crew.due: soon for a new
// race, a lap or a best while others are online, every 12-20 s while the crew races or roams, else every 35 s);
// it sends this player's state and its answer carries the crew. tests/pace.js counts the requests in an hour.
async function crewTick(msg) {
  const cfg = await settings();
  const code = Crew.normCode(cfg.crewCode);
  const view = { code, cfg: { show: cfg.crewShow, corner: cfg.crewCorner, scale: cfg.crewScale, pos: cfg.crewPos,
                              compactInRace: cfg.crewCompact } };
  const status = { t: Date.now(), feed: msg.feed || null, now: msg.now, active: msg.active, name: cfg.name, code,
                   server: cfg.crewServer };
  const who = await identity();
  if (!code || !cfg.name || !cfg.crewServer) await leaveOldCrew(code, cfg.crewServer, who);
  if (!code || !cfg.name || !cfg.crewServer) {
    const missing = [!cfg.name && 'όνομα', !code && 'κωδικός crew', !cfg.crewServer && 'server της crew']
      .filter(Boolean).join(', ');
    if (missing !== crew.missing) {
      log(`Crew: δεν συνδέεται, λείπει ${missing} (ρυθμίσεις της επέκτασης)`);
      crew.missing = missing;
    }
    chrome.storage.session.set({ status: { ...status, crew: 'λείπει ' + missing } });
    return { ...view, code: '' };
  }
  if (!Crew.serverOk(cfg.crewServer)) {
    if (crew.missing !== 'https') log('Crew: ο server πρέπει να είναι https:// (http μόνο για 127.0.0.1)');
    crew.missing = 'https';
    chrome.storage.session.set({ status: { ...status, crew: 'ο server δεν είναι https' } });
    return { ...view, code: '' };
  }
  crew.missing = '';
  await leaveOldCrew(code, cfg.crewServer, who);
  if (code !== crew.code) Object.assign(crew, { code, board: null, members: null, dirty: true, errors: 0 });

  const ms = Date.now();
  const m = await loadMember(cfg.name);
  const day = Crew.sessionDay(ms);
  if (m.day !== day) { Object.assign(m, { day, races: 0, roam: 0, best: {} }); crew.dirty = true; }
  const now = msg.active ? msg.now : { mode: 'idle' };
  m.now = now;
  const event = Crew.eventKey(now);
  const unsent = await unsentLog(cfg).catch(() => []);
  const adopt = `${cfg.crewServer}|${code}|${who.id}`;
  let packed = null, asked = false;
  try {
    // A request only when Crew.due says so: a PUT, which brings the crew back too. Between requests the board is
    // drawn again from the last answer. Live log lines go with the next request, they do not make one.
    asked = Crew.due({ last: crew.lastTry, board: crew.board, now, event: event !== crew.lastEvent,
                       lasting: crew.dirty || !crew.members || crew.adopted !== adopt, errors: crew.errors },
                     crew.pace, ms);
    if (asked) {
      crew.lastTry = ms;
      // The first time in this crew with this identity (a login on a new computer, say): take tonight's bests the
      // server already has for this player before sending this computer's.
      if (crew.adopted !== adopt) {
        const all = await Crew.pull(fetch, cfg.crewServer, code);
        if (Crew.mergeMember(m, all[who.id])) await saveMember();
        crew.adopted = adopt;
      }
      m.updated = ms;
      packed = Crew.packBody(m, unsent, ms, code);
      const got = await Crew.exchange(fetch, cfg.crewServer, code, who, m, packed.body);
      await markLogSent(unsent, packed.sent);
      Object.assign(crew, { lastPush: ms, lastEvent: event, dirty: false, errors: 0, pace: got.pace,
                            members: got.members || await Crew.pull(fetch, cfg.crewServer, code), seenAt: Date.now() });
      await chrome.storage.local.set({ crewJoined: { code, server: cfg.crewServer, who } });
      await saveMember();
      if (!crew.connected || crew.error) {
        log(`Crew ${code}: συνδέθηκε στο ${cfg.crewServer}, ${Object.keys(crew.members).length} μέλη`);
      }
      crew.error = false; crew.connected = true;
    }
    if (crew.members) {
      crew.board = Crew.buildBoard(crew.members, who.id, now, ms, { seenAt: crew.seenAt, onlineMs: crew.pace.online });
      const online = crew.board.playing.map((p) => p.name).sort().join(', ');
      if (online !== crew.online) { log(`Crew online: ${online || 'κανείς'}`); crew.online = online; }
    }
  } catch (e) {
    if (e && e.status === 409 && packed) await markLogSent(unsent, packed.sent).catch(() => {});   // kept all the same
    if (asked) crew.errors++;             // the next request waits longer: 30 s, 60 s, then every 2 minutes
    const text = String(e && e.message || e);
    if (!crew.error || text !== crew.errorText) log(`Crew: ΣΦΑΛΜΑ με τον server (${text})`);
    crew.error = true; crew.errorText = text;
  }
  chrome.storage.session.set({ status: { ...status, crew: crew.error ? 'σφάλμα: ' + crew.errorText : 'ok',
    lastPush: crew.lastPush, online: crew.online, board: crew.board } });
  return { ...view, board: crew.board, error: crew.error };
}

// ---- Discord webhook ----

// The personal best and the history are kept even without a webhook.
async function raceEnd(s, cfg) {
  const key = 'pb:' + F.trackKey(s);
  const got = await chrome.storage.local.get([key, 'history']);
  const pb = got[key] || 0;
  if (s.finished && F.better(s, pb)) await chrome.storage.local.set({ [key]: F.metric(s) });
  const history = (got.history || []).concat([{ ...s, at: new Date().toISOString() }]).slice(-HISTORY_MAX);
  await chrome.storage.local.set({ history });
  await chrome.storage.session.set({ lastRace: { s, pb, id: '' } });
  if (cfg.webhook && cfg.postEnd) {
    const file = cfg.attachJson ? { name: `nfsu2-race-${Date.now()}.json`, data: JSON.stringify(s) } : null;
    const r = await post(cfg, F.raceEnd(s, { ...ctxOf(cfg), pb }), file);
    if (r.id) await chrome.storage.session.set({ lastRace: { s, pb, id: r.id } });
  }
}

// The place changed after the race-end (passed by the ones still racing): fix the history and the Discord message.
async function racePlace(ev, cfg) {
  const { lastRace } = await chrome.storage.session.get('lastRace');
  if (!lastRace || lastRace.s.name !== ev.race) return;
  const s = { ...lastRace.s, place: ev.place, racers: ev.racers };
  await chrome.storage.session.set({ lastRace: { ...lastRace, s } });
  const { history = [] } = await chrome.storage.local.get('history');
  const h = history[history.length - 1];
  if (h && h.name === s.name && h.score === s.score && h.time === s.time) {
    h.place = ev.place; h.racers = ev.racers;
    await chrome.storage.local.set({ history });
  }
  if (cfg.webhook && lastRace.id) {
    const payload = F.raceEnd(s, { ...ctxOf(cfg), pb: lastRace.pb });
    queue = queue.then(async () => {
      const u = new URL(cfg.webhook);
      u.pathname += '/messages/' + lastRace.id;
      const res = await fetch(u, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                                   body: JSON.stringify({ content: payload.content, embeds: payload.embeds }) });
      log(res.ok ? `Discord: το μήνυμα διορθώθηκε, θέση ${ev.place}` : `Discord: ΣΦΑΛΜΑ ${res.status} στη διόρθωση`);
    }).catch((e) => log(`Discord: ΣΦΑΛΜΑ στη διόρθωση (${e.message})`));
  }
}

async function test() {
  const cfg = await settings();
  if (!cfg.webhook) return { ok: false, error: 'Δεν έχει webhook.' };
  const r = await post(cfg, F.raceEnd(globalThis.NFSU2Sample, { ...ctxOf(cfg), pb: 640000 }));
  return { ok: r.ok, status: r.status };
}

// One post at a time, waiting out Discord's rate limit (429 with retry_after in seconds).
let queue = Promise.resolve();
function post(cfg, payload, file) {
  const job = queue.then(() => send(cfg.webhook, payload, file));
  queue = job.catch(() => {});
  return job;
}

async function send(url, payload, file) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let body, headers = {};
    if (file) {
      body = new FormData();
      body.append('payload_json', JSON.stringify(payload));
      body.append('files[0]', new Blob([file.data], { type: 'application/json' }), file.name);
    } else {
      body = JSON.stringify(payload);
      headers = { 'Content-Type': 'application/json' };
    }
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'wait=true', { method: 'POST', headers, body });
    if (res.status !== 429) {
      log(res.ok ? `Discord: στάλθηκε (${payload.embeds && payload.embeds[0] ? payload.embeds[0].title : 'μήνυμα'})`
                 : `Discord: ΣΦΑΛΜΑ ${res.status}`);
      if (!res.ok) { console.warn('nfsu2: webhook', res.status, await res.text()); return { ok: false, status: res.status }; }
      let id = '';
      try { id = (await res.json()).id || ''; } catch (_) {}
      return { ok: true, status: res.status, id };
    }
    let wait = 2;
    try { wait = (await res.json()).retry_after || 2; } catch (_) {}
    await new Promise((r) => setTimeout(r, Math.min(30, wait) * 1000 + 250));
  }
  return { ok: false, status: 429 };
}
