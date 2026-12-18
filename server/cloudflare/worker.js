// NFSU2 crew server on Cloudflare Workers: the same API and the same rules as ../crew_server.py, on the Workers
// Free plan (no card): always on, https on its own workers.dev address, nothing to restart. Each crew is one
// Durable Object (SQLite storage), so everything one crew does happens in one place, one request at a time.
//
//   GET    /                                   -> {"ok": true}
//   GET    /crews/{code}/members.json          -> the crew's members, each with "age" (ms) and "claimed"
//   PUT    /crews/{code}/members/{id}.json     <- one member; header X-Crew-Secret -> {"ok": true, "members": ...}
//   GET    /crews/{code}/members/{id}.json     -> what the server keeps under this id ("Download my data"):
//                                                 {"member": ..., "log": ...}; header X-Crew-Secret
//   DELETE /crews/{code}/members/{id}.json     -> leave the crew: the entry and its Live log go; header X-Crew-Secret
//                                                 (or X-Admin-Key: whoever runs the server removes any member)
//   POST   /feedback                           <- {"text": ..., "v": "0.8.0"}: why a player pressed the nuke, kept
//                                                 without a name, an id or an address
//   GET    /admin/crews.json                   -> the crews, with X-Admin-Key
//   GET    /crews/{code}/logs.json             -> the Live logs the crew's extensions sent, with X-Admin-Key
//   GET    /admin/feedback.json                -> the feedback, newest first, with X-Admin-Key
//
// The admin key is made on the admin's computer from an admin name and a password (PBKDF2, as a player's login); the
// server keeps only its SHA-256, the Worker secret ADMIN_KEY_HASH (tools/crew_admin.py set-password puts it there).
// So neither the password nor the key is stored here. Without it nobody is admin. An address that gives 10 wrong
// admin keys in an hour is locked out.
//
// Security model: see ../README.md. The crew code lets someone read and join a crew; an entry can be changed only
// with the secret that first wrote it (the server keeps its SHA-256); one name per crew, first come first served;
// members are rebuilt from known fields only; the times are the server's.
import { DurableObject } from 'cloudflare:workers';
import Crew from '../../crew.js';

const CODE = '[0-9A-Z]{4}-[0-9A-Z]{4}';
const LIST_RE = new RegExp(`^/crews/(${CODE})/members\\.json$`);
const LOGS_RE = new RegExp(`^/crews/(${CODE})/logs\\.json$`);
const MEMBER_RE = new RegExp(`^/crews/(${CODE})/members/([A-Za-z0-9_-]{1,32})\\.json$`);
const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;
const KINDS = new Set(['circuit', 'sprint', 'drag', 'drift', 'streetx', 'url']);
const BEST_KEY_RE = /^\d{1,7}\|\d{1,2}\|[01]$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const MAX_BODY = 8 * 1024;
const MAX_MEMBERS = 16;          // per crew
const MAX_BEST = 20;             // tracks per member per evening
const NEW_CREWS_PER_HOUR = 10;   // per address
const NEW_ENTRIES_PER_HOUR = 30; // per address: members added to any crew
const WRONG_SECRETS_PER_HOUR = 10; // per address and member: then that address is locked out of that member for the hour
const KEEP_DAYS = 30;
const LOG_KEEP_DAYS = 7;         // Live log lines sent by the extensions
const LOG_LINES = 200;           // kept per member
const LOG_LINE_CHARS = 200;
const LOG_LINES_PER_PUT = 30;
const LOG_IDS = 24;              // members (or would-be members) with a log, per crew
const LOG_SAVE_MS = 60 * 1000;   // new log lines are saved within a minute
const WRONG_ADMIN_PER_HOUR = 10; // per address
const FEEDBACK_CHARS = 1000;
const FEEDBACK_KEEP = 200;       // the newest ones
const FEEDBACK_DAYS = 90;
const FEEDBACK_PER_HOUR = 5;     // per address
const NAME_HOLD_DAYS = 7;       // a name stays its first holder's until they leave or go this long without playing
const SAVE_MS = 10 * 60 * 1000;  // live state (what a member is doing now) is saved at least this often
// How often the extensions ask (crew.js, Crew.due), in ms: race and roam while the crew is racing or roaming, rest
// otherwise (the heartbeat), online: how long a member counts as online. The Worker variable PACE, JSON such as
// {"race":15000,"rest":60000,"online":90000} (Cloudflare dashboard → the Worker → Settings → Variables), slows
// everyone down without a new extension.
const PACE = { race: 12000, roam: 20000, rest: 35000, online: 45000 };
function pace(env) {
  let given = {};
  try { given = JSON.parse((env && env.PACE) || '{}'); } catch (_) { /* a broken PACE: the defaults */ }
  const out = { ...PACE };
  if (obj(given)) for (const k of Object.keys(PACE)) if (typeof given[k] === 'number' && Number.isFinite(given[k])) out[k] = Math.round(given[k]);
  return out;
}
const RATE = 5;                  // requests per second per address (per Worker instance), with bursts up to BURST
const BURST = 30;
const DAY_MS = 86400 * 1000;

// ---- What a member may hold (as clean_member in crew_server.py) ----

function num(x, lo, hi) {
  return typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null;
}
const int = (x, lo, hi) => { const v = num(x, lo, hi); return v === null ? 0 : Math.trunc(v); };
const str = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
const obj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);

function cleanNow(n, skew) {
  if (!obj(n)) return { mode: 'idle' };
  if (n.mode === 'race') {
    const started = int(n.started, 0, 1e14);
    return { mode: 'race', kind: KINDS.has(n.kind) ? n.kind : 'drift', track: int(n.track, 0, 1e7),
             name: str(n.name, 40), laps: int(n.laps, 0, 99), lap: int(n.lap, 0, 99), score: int(n.score, 0, 1e10),
             finished: n.finished === true, network: n.network === true, started: started ? started + skew : 0 };
  }
  if (n.mode === 'roam') return { mode: 'roam', district: str(n.district, 40) };
  return { mode: 'idle' };
}

function cleanBest(b, skew) {
  const out = {};
  if (!obj(b)) return out;
  for (const key of Object.keys(b)) {
    if (Object.keys(out).length >= MAX_BEST) break;
    const e = b[key];
    if (!BEST_KEY_RE.test(key) || !obj(e)) continue;
    const s = num(e.s, 0, 1e10);
    if (s === null) continue;
    const t = int(e.t, 0, 1e14);
    out[key] = { n: str(e.n, 40), l: int(e.l, 0, 99), k: KINDS.has(e.k) ? e.k : 'drift', s, c: str(e.c, 40),
                 t: t ? t + skew : 0 };
  }
  return out;
}

function cleanMember(m, arrived) {
  if (!obj(m)) return null;
  const name = str(m.name, 24), updated = num(m.updated, 0, 1e14);
  if (!name || updated === null || num(m.v, 0, 1000) === null) return null;
  const skew = updated ? arrived - Math.trunc(updated) : 0;     // this member's clock against the server's
  return { v: Math.trunc(m.v), name, day: typeof m.day === 'string' && DAY_RE.test(m.day) ? m.day : '',
           updated: arrived, races: int(m.races, 0, 100000), roam: int(m.roam, 0, 1e10),
           now: cleanNow(m.now, skew), best: cleanBest(m.best, skew) };
}

// Live log lines sent with a member: [{ a: ms ago, x: text }] -> [[server time, text]] (as clean_logs).
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function cleanLogs(raw, arrived) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const e of raw.slice(0, LOG_LINES_PER_PUT)) {
    if (!obj(e) || typeof e.x !== 'string') continue;
    const text = e.x.replace(CONTROL, ' ').trim().slice(0, LOG_LINE_CHARS);
    if (text) out.push([arrived - int(e.a, 0, DAY_MS), text]);
  }
  return out;
}

// Feedback as it is kept (as clean_feedback): the text, its lines kept, cut short; the extension's version.
const FEEDBACK_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
function cleanFeedback(sent) {
  if (!obj(sent) || typeof sent.text !== 'string') return null;
  const text = sent.text.replace(/\r\n?/g, '\n').replace(FEEDBACK_CONTROL, ' ').replace(/\n{3,}/g, '\n\n').trim()
    .slice(0, FEEDBACK_CHARS);
  if (!text) return null;
  return { text, v: typeof sent.v === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(sent.v) ? sent.v : '' };
}

async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function sameHash(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}

// ---- One crew ----

export class CrewRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.holdMs = (parseFloat(env.NAME_HOLD_DAYS) || NAME_HOLD_DAYS) * DAY_MS;
    this.wrongs = new Map();         // `${address}|${id}` -> times of wrong secrets (a login guessed at, say)
    this.logDirty = new Set();       // ids whose log changed since it was last saved
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.members = (await ctx.storage.get('members')) || {};
      this.owners = (await ctx.storage.get('owners')) || {};
      this.code = (await ctx.storage.get('code')) || '';
      this.logs = {};                // id -> { h: owner hash, n: name, u: last line's arrival, lines: [[t, text]] }
      for (const [k, v] of await ctx.storage.list({ prefix: 'log:' })) this.logs[k.slice(4)] = v;
      this.savedAt = Date.now();
    });
  }

  directory() {
    return this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('all'));
  }

  holdsName(id, m, at) {
    return !!this.owners[id] && at - (m.updated || 0) < this.holdMs;
  }

  // Saved now when something lasting changed (a best, a name, an owner); what a member is doing right now is
  // saved at most every 10 minutes: it is sent again every few seconds anyway.
  async save(lasting, at) {
    if (!Object.keys(this.members).length && !Object.keys(this.logs).length) {
      const code = this.code;
      this.members = {}; this.owners = {}; this.code = ''; this.logDirty.clear();
      await this.ctx.storage.deleteAll();
      if (code) await this.directory().remove(code);
      return;
    }
    if (!lasting && at - this.savedAt < SAVE_MS) return;
    await this.ctx.storage.put({ members: this.members, owners: this.owners });
    await this.saveLogs();
    this.savedAt = at;
  }

  async saveLogs() {
    if (!this.logDirty.size) return;
    const puts = {}, dels = [];
    for (const id of this.logDirty) {
      if (this.logs[id]) puts['log:' + id] = this.logs[id]; else dels.push('log:' + id);
    }
    this.logDirty.clear();
    if (Object.keys(puts).length) await this.ctx.storage.put(puts);
    if (dels.length) await this.ctx.storage.delete(dels);
  }

  async alarm() {
    await this.ready;
    this.alarmSet = false;
    await this.saveLogs();
  }

  // Live log lines under this id, if this secret wrote its log before (or it has none yet).
  async keepLogs(code, id, name, lines, hash, at) {
    if (!lines.length) return;
    const e = this.logs[id];
    if (e && !sameHash(e.h, hash)) return;
    if (!e) {
      const ids = Object.keys(this.logs);
      if (ids.length >= LOG_IDS) {
        const oldest = ids.reduce((a, b) => (this.logs[a].u <= this.logs[b].u ? a : b));
        delete this.logs[oldest];
        this.logDirty.add(oldest);
      }
    }
    const entry = e || { h: hash, n: name, u: at, lines: [] };
    entry.n = name; entry.u = at;
    entry.lines = entry.lines.concat(lines).slice(-LOG_LINES);
    this.logs[id] = entry;
    this.logDirty.add(id);
    if (this.code !== code) {                     // the first time this crew has something: the admin's list
      this.code = code;
      await this.ctx.storage.put('code', code);
      await this.directory().add(code);
    }
    if (!this.alarmSet) {
      this.alarmSet = true;
      await this.ctx.storage.setAlarm(at + (parseInt(this.env.LOG_SAVE_MS, 10) || LOG_SAVE_MS));
    }
  }

  prune(at) {
    let gone = false;
    for (const [id, m] of Object.entries(this.members)) {
      if ((m.updated || 0) < at - KEEP_DAYS * DAY_MS) { delete this.members[id]; delete this.owners[id]; gone = true; }
    }
    for (const [id, e] of Object.entries(this.logs)) {
      if (e.u < at - LOG_KEEP_DAYS * DAY_MS) { delete this.logs[id]; this.logDirty.add(id); gone = true; }
    }
    return gone;
  }

  listing(at) {
    if (!Object.keys(this.members).length) return null;
    const out = JSON.parse(JSON.stringify(this.members));
    for (const [id, m] of Object.entries(out)) {
      m.age = Math.max(0, at - (m.updated || 0));
      m.claimed = this.holdsName(id, this.members[id], at);
      if (m.now && m.now.started) m.now.startedAgo = Math.max(0, at - m.now.started);
    }
    return out;
  }

  async list() {
    await this.ready;
    const at = Date.now();
    if (this.prune(at)) await this.save(true, at);
    return this.listing(at);
  }

  // For the admin.
  async crewLogs() {
    await this.ready;
    const at = Date.now(), out = {};
    for (const [id, e] of Object.entries(this.logs)) {
      out[id] = { name: e.n, age: Math.max(0, at - e.u), member: id in this.members,
                  lines: e.lines.map(([t, x]) => [Math.max(0, at - t), x]) };
    }
    return out;
  }
  async summary() {
    await this.ready;
    const at = Date.now();
    if (this.prune(at)) await this.save(true, at);
    const last = Math.max(0, ...Object.values(this.members).map((m) => m.updated || 0),
                          ...Object.values(this.logs).map((e) => e.u));
    return { members: Object.keys(this.members).length, logs: Object.keys(this.logs).length, age: Math.max(0, at - last) };
  }

  locked(addr, id) {
    const key = `${addr}|${id}`, at = Date.now();
    const list = (this.wrongs.get(key) || []).filter((t) => at - t < 3600 * 1000);
    if (list.length) this.wrongs.set(key, list); else this.wrongs.delete(key);
    return list.length >= WRONG_SECRETS_PER_HOUR;
  }
  wrong(addr, id) {
    if (this.wrongs.size > 10000) this.wrongs.clear();
    const key = `${addr}|${id}`;
    this.wrongs.set(key, (this.wrongs.get(key) || []).concat(Date.now()));
  }

  // Whether this member may be stored as it is now: { refused: [status, body] } or { gone, newCrew, newEntry }.
  check(id, member, hash, at) {
    this.prune(at);
    const owner = this.owners[id];
    if (owner && !sameHash(owner, hash)) return { refused: [403, { error: 'this entry belongs to someone else' }] };
    // One name per crew, first come first served (as in crew_server.py).
    const nk = Crew.nameKey(member.name), gone = [];
    for (const [other, m] of Object.entries(this.members)) {
      if (other !== id && Crew.nameKey(m.name || '') === nk) {
        if (this.holdsName(other, m, at)) return { refused: [409, { error: 'name taken' }] };
        gone.push(other);
      }
    }
    const count = Object.keys(this.members).length;
    if (!(id in this.members) && count - gone.length >= MAX_MEMBERS) return { refused: [409, { error: 'the crew is full' }] };
    return { gone, newCrew: count === 0, newEntry: !(id in this.members) };
  }

  // Returns [status, body].
  async put(code, id, member, hash, addr, lines = []) {
    await this.ready;
    if (this.locked(addr, id)) return [429, { error: 'too many wrong secrets for this member, try again in an hour' }];
    let v = this.check(id, member, hash, Date.now());
    if (v.refused) {
      if (v.refused[0] === 403) this.wrong(addr, id);
      // A player who cannot join (the name is taken, the crew is full) is what the logs are for.
      if (v.refused[0] === 409) await this.keepLogs(code, id, member.name, lines, hash, Date.now());
      return v.refused;
    }
    if (v.newCrew || v.newEntry) {
      const gate = this.env.GATES.get(this.env.GATES.idFromName(addr || 'unknown'));
      if (v.newCrew && !(await gate.allow('crew', NEW_CREWS_PER_HOUR))) {
        return [429, { error: 'too many new crews from this address' }];
      }
      if (v.newEntry && !(await gate.allow('entry', NEW_ENTRIES_PER_HOUR))) {
        return [429, { error: 'too many new members from this address' }];
      }
      v = this.check(id, member, hash, Date.now());        // the crew may have changed while the gate answered
      if (v.refused) return v.refused;
    }
    const at = Date.now();
    for (const other of v.gone) { delete this.members[other]; delete this.owners[other]; }
    const old = this.members[id];
    const lasting = !old || !this.owners[id] || v.gone.length > 0 || old.name !== member.name || old.day !== member.day
      || old.races !== member.races || old.roam !== member.roam || JSON.stringify(old.best) !== JSON.stringify(member.best);
    this.members[id] = member;
    this.owners[id] = hash;
    await this.keepLogs(code, id, member.name, lines, hash, at);
    if (this.code !== code) {
      this.code = code;
      await this.ctx.storage.put('code', code);
      await this.directory().add(code);
    }
    await this.save(lasting, at);
    return [200, { ok: true, members: this.listing(at), pace: pace(this.env) }];
  }

  async adminRemove(id) {
    await this.ready;
    if (!(id in this.members)) return [404, { error: 'no such member' }];
    delete this.members[id];
    delete this.owners[id];
    await this.save(true, Date.now());
    return [200, { ok: true }];
  }

  // Everything kept under this id in this crew, for the player who has its secret ("Download my data"). Each part
  // only with the secret that wrote it; nothing there is fine too.
  async mine(id, hash, addr) {
    await this.ready;
    if (this.locked(addr, id)) return [429, { error: 'too many wrong secrets for this member, try again in an hour' }];
    const at = Date.now();
    if (this.prune(at)) await this.save(true, at);
    const member = this.members[id], log = this.logs[id];
    if ((member && !(this.owners[id] && sameHash(this.owners[id], hash))) || (log && !sameHash(log.h, hash))) {
      this.wrong(addr, id);
      return [403, { error: 'this entry belongs to someone else' }];
    }
    return [200, { member: member ? { ...JSON.parse(JSON.stringify(member)), claimed: this.holdsName(id, member, at) } : null,
                   log: log ? { name: log.n, lines: log.lines.map(([t, x]) => [new Date(t).toISOString(), x]) } : null }];
  }

  // Leaving deletes everything under this id in this crew: the entry and its Live log, each only with the secret
  // that wrote it. Nothing there is fine too: a player who left already, or a nuke that asks every crew it knows.
  async remove(id, hash, addr) {
    await this.ready;
    if (this.locked(addr, id)) return [429, { error: 'too many wrong secrets for this member, try again in an hour' }];
    const member = id in this.members, log = this.logs[id];
    if (!member && !log) return [200, { ok: true }];
    if ((member && !(this.owners[id] && sameHash(this.owners[id], hash))) || (log && !sameHash(log.h, hash))) {
      this.wrong(addr, id);
      return [403, { error: 'this entry belongs to someone else' }];
    }
    delete this.members[id];
    delete this.owners[id];
    if (log) { delete this.logs[id]; this.logDirty.add(id); }
    await this.save(true, Date.now());
    return [200, { ok: true }];
  }
}

// ---- What one address made in the last hour ----

export class Gate extends DurableObject {
  async recent(what, at) {
    return ((await this.ctx.storage.get(what)) || []).filter((t) => at - t < 3600 * 1000);
  }
  async add(what, made, at) {
    made.push(at);
    await this.ctx.storage.put(what, made);
    await this.ctx.storage.setAlarm(at + 3600 * 1000);     // then forget this address
  }
  async allow(what, perHour) {
    const at = Date.now(), made = await this.recent(what, at);
    if (made.length >= perHour) return false;
    await this.add(what, made, at);
    return true;
  }
  async over(what, perHour) {
    return (await this.recent(what, Date.now())).length >= perHour;
  }
  async fail(what) {
    const at = Date.now();
    await this.add(what, await this.recent(what, at), at);
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

// ---- The crews, for the admin ----

export class Directory extends DurableObject {
  async add(code) { await this.ctx.storage.put('c:' + code, Date.now()); }
  async remove(code) { await this.ctx.storage.delete('c:' + code); }
  async list() {
    return [...(await this.ctx.storage.list({ prefix: 'c:', limit: 500 })).keys()].map((k) => k.slice(2));
  }
}

// ---- Feedback: why players pressed the nuke. Only the text and the extension's version: no name, id or address ----

export class Feedback extends DurableObject {
  async add(text, v) {
    const at = Date.now();
    // Keys sort by time, so a list is oldest first.
    await this.ctx.storage.put(`f:${String(at).padStart(15, '0')}:${crypto.randomUUID().slice(0, 8)}`, { t: at, x: text, v });
    const all = [...(await this.ctx.storage.list({ prefix: 'f:' })).entries()];
    const old = all.filter(([, e], i) => i < all.length - FEEDBACK_KEEP || e.t < at - FEEDBACK_DAYS * DAY_MS).map(([k]) => k);
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));   // 128 at most a call
  }
  async list() {
    const at = Date.now();
    return [...(await this.ctx.storage.list({ prefix: 'f:', reverse: true })).values()]
      .filter((e) => e.t >= at - FEEDBACK_DAYS * DAY_MS)
      .map((e) => ({ age: Math.max(0, at - e.t), text: e.x, v: e.v }));
  }
}

// ---- HTTP ----

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Crew-Secret, X-Admin-Key',
  'Access-Control-Max-Age': '600',
};
function reply(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, 'Content-Type': 'application/json',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}

// A token bucket per address. It lives in one Worker instance, so it only slows down one busy client; the
// Durable Objects and Cloudflare's own protection do the rest.
const buckets = new Map();
function allowed(addr, burst) {
  const t = Date.now();
  if (buckets.size > 20000) buckets.clear();
  const [tokens0, last] = buckets.get(addr) || [burst, t];
  const tokens = Math.min(burst, tokens0 + ((t - last) / 1000) * RATE);
  const ok = tokens >= 1;
  buckets.set(addr, [ok ? tokens - 1 : tokens, t]);
  return ok;
}

// The body of a PUT or a POST as text: { text }, or { refused: the reply to send }.
async function readBody(request) {
  const length = request.headers.get('Content-Length');
  if (!length || !/^\d+$/.test(length)) return { refused: reply(411, { error: 'needs Content-Length' }) };
  if (Number(length) > MAX_BODY) return { refused: reply(413, { error: 'too big' }) };
  const text = await request.text();
  if (text.length > MAX_BODY) return { refused: reply(413, { error: 'too big' }) };
  return { text };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
    // https only, so that no code or secret ever crosses the internet in clear (http is left for wrangler dev).
    if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) {
      return reply(403, { error: 'https only' });
    }
    const addr = request.headers.get('CF-Connecting-IP') || '';
    if (!allowed(addr, parseInt(env.BURST, 10) || BURST)) return reply(429, { error: 'slow down' });
    const path = url.search ? '' : url.pathname;
    const room = (code) => env.CREWS.get(env.CREWS.idFromName(code));
    const feedbackBox = () => env.FEEDBACK.get(env.FEEDBACK.idFromName('all'));
    // The admin key: its SHA-256 must be the Worker secret ADMIN_KEY_HASH (tools/crew_admin.py set-password).
    // null when the request carries it, else the refusal.
    const adminRefused = async () => {
      const gate = env.GATES.get(env.GATES.idFromName(addr || 'unknown'));
      if (await gate.over('admin', WRONG_ADMIN_PER_HOUR)) {
        return reply(429, { error: 'too many wrong admin keys, try again in an hour' });
      }
      const given = request.headers.get('X-Admin-Key') || '';
      const want = String(env.ADMIN_KEY_HASH || '').trim().toLowerCase();
      const ok = /^[0-9a-f]{64}$/.test(want) && given.length >= 32 && sameHash(await sha256(given), want);
      if (ok) return null;
      await gate.fail('admin');
      return reply(403, { error: 'wrong admin key' });
    };

    if (request.method === 'GET' || request.method === 'HEAD') {
      if (path === '/' || path === '/health') return reply(200, { ok: true });
      const m = LIST_RE.exec(path);
      if (m) return reply(200, await room(m[1]).list());
      const own = MEMBER_RE.exec(path);
      if (own) {
        const secret = request.headers.get('X-Crew-Secret') || '';
        if (!SECRET_RE.test(secret)) return reply(401, { error: 'needs X-Crew-Secret' });
        const [status, body] = await room(own[1]).mine(own[2], await sha256(secret), addr);
        return reply(status, body);
      }
      const logs = LOGS_RE.exec(path);
      if (!logs && path !== '/admin/crews.json' && path !== '/admin/feedback.json') return reply(404, { error: 'not found' });
      const refused = await adminRefused();
      if (refused) return refused;
      if (logs) return reply(200, await room(logs[1]).crewLogs());
      if (path === '/admin/feedback.json') return reply(200, await feedbackBox().list());
      const out = {};
      const codes = (await env.DIRECTORY.get(env.DIRECTORY.idFromName('all')).list()).slice(0, 200);
      await Promise.all(codes.map(async (code) => { out[code] = await room(code).summary(); }));
      return reply(200, out);
    }
    if (request.method === 'POST' && path === '/feedback') {
      const got = await readBody(request);
      if (got.refused) return got.refused;
      let sent;
      try { sent = cleanFeedback(JSON.parse(got.text)); } catch (_) { return reply(400, { error: 'not json' }); }
      if (!sent) return reply(400, { error: 'needs text' });
      // The address only counts against the limit, in its Gate for an hour: it is not kept with the text.
      const gate = env.GATES.get(env.GATES.idFromName(addr || 'unknown'));
      if (!(await gate.allow('feedback', FEEDBACK_PER_HOUR))) return reply(429, { error: 'too much feedback from this address' });
      await feedbackBox().add(sent.text, sent.v);
      return reply(200, { ok: true });
    }
    if (request.method !== 'PUT' && request.method !== 'DELETE') return reply(405, { error: 'not allowed' });

    const m = MEMBER_RE.exec(path);
    if (!m) return reply(404, { error: 'not found' });
    // The admin removes any member: a name held by an install that was removed, or someone who should not be in a
    // crew. Without the secret set, nobody can.
    if (request.headers.get('X-Admin-Key') !== null && request.method === 'DELETE') {
      const refused = await adminRefused();
      if (refused) return refused;
      const [status, body] = await room(m[1]).adminRemove(m[2]);
      return reply(status, body);
    }
    const secret = request.headers.get('X-Crew-Secret') || '';
    if (!SECRET_RE.test(secret)) return reply(401, { error: 'needs X-Crew-Secret' });
    const hash = await sha256(secret);
    const [, code, id] = m;
    if (request.method === 'DELETE') {
      const [status, body] = await room(code).remove(id, hash, addr);
      return reply(status, body);
    }

    const got = await readBody(request);
    if (got.refused) return got.refused;
    let member, lines;
    try {
      const sent = JSON.parse(got.text);
      member = cleanMember(sent, Date.now());
      lines = member ? cleanLogs(obj(sent) ? sent.logs : null, member.updated) : [];
    } catch (_) {
      return reply(400, { error: 'not json' });
    }
    if (!member) return reply(400, { error: 'needs v, name and updated' });
    const [status, body] = await room(code).put(code, id, member, hash, addr, lines);
    return reply(status, body);
  },
};
