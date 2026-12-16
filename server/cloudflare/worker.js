// NFSU2 crew server on Cloudflare Workers: the same API and the same rules as ../crew_server.py, on the Workers
// Free plan (no card): always on, https on its own workers.dev address, nothing to restart. Each crew is one
// Durable Object (SQLite storage), so everything one crew does happens in one place, one request at a time.
//
//   GET    /                                   -> {"ok": true}
//   GET    /crews/{code}/members.json          -> the crew's members, each with "age" (ms) and "claimed"
//   PUT    /crews/{code}/members/{id}.json     <- one member; header X-Crew-Secret -> {"ok": true, "members": ...}
//   DELETE /crews/{code}/members/{id}.json     -> leave the crew; header X-Crew-Secret
//                                                 (or X-Admin-Key: whoever runs the server removes any member)
//
// Security model: see ../README.md. The crew code lets someone read and join a crew; an entry can be changed only
// with the secret that first wrote it (the server keeps its SHA-256); one name per crew, first come first served;
// members are rebuilt from known fields only; the times are the server's.
import { DurableObject } from 'cloudflare:workers';
import Crew from '../../crew.js';

const CODE = '[0-9A-Z]{4}-[0-9A-Z]{4}';
const LIST_RE = new RegExp(`^/crews/(${CODE})/members\\.json$`);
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
const NAME_HOLD_DAYS = 7;        // a name stays its first holder's until they leave or go this long without playing
const SAVE_MS = 10 * 60 * 1000;  // live state (what a member is doing now) is saved at least this often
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
    this.ready = ctx.blockConcurrencyWhile(async () => {
      this.members = (await ctx.storage.get('members')) || {};
      this.owners = (await ctx.storage.get('owners')) || {};
      this.savedAt = Date.now();
    });
  }

  holdsName(id, m, at) {
    return !!this.owners[id] && at - (m.updated || 0) < this.holdMs;
  }

  // Saved now when something lasting changed (a best, a name, an owner); what a member is doing right now is
  // saved at most every 10 minutes: it is sent again every few seconds anyway.
  async save(lasting, at) {
    if (!Object.keys(this.members).length) {
      this.members = {}; this.owners = {};
      await this.ctx.storage.deleteAll();
      return;
    }
    if (!lasting && at - this.savedAt < SAVE_MS) return;
    await this.ctx.storage.put({ members: this.members, owners: this.owners });
    this.savedAt = at;
  }

  prune(at) {
    let gone = false;
    for (const [id, m] of Object.entries(this.members)) {
      if ((m.updated || 0) < at - KEEP_DAYS * DAY_MS) { delete this.members[id]; delete this.owners[id]; gone = true; }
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
  async put(id, member, hash, addr) {
    await this.ready;
    if (this.locked(addr, id)) return [429, { error: 'too many wrong secrets for this member, try again in an hour' }];
    let v = this.check(id, member, hash, Date.now());
    if (v.refused) {
      if (v.refused[0] === 403) this.wrong(addr, id);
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
    await this.save(lasting, at);
    return [200, { ok: true, members: this.listing(at) }];
  }

  async adminRemove(id) {
    await this.ready;
    if (!(id in this.members)) return [404, { error: 'no such member' }];
    delete this.members[id];
    delete this.owners[id];
    await this.save(true, Date.now());
    return [200, { ok: true }];
  }

  async remove(id, hash, addr) {
    await this.ready;
    if (this.locked(addr, id)) return [429, { error: 'too many wrong secrets for this member, try again in an hour' }];
    if (!(id in this.members)) return [200, { ok: true }];
    if (!this.owners[id] || !sameHash(this.owners[id], hash)) {
      this.wrong(addr, id);
      return [403, { error: 'this entry belongs to someone else' }];
    }
    delete this.members[id];
    delete this.owners[id];
    await this.save(true, Date.now());
    return [200, { ok: true }];
  }
}

// ---- What one address made in the last hour ----

export class Gate extends DurableObject {
  async allow(what, perHour) {
    const at = Date.now();
    const made = ((await this.ctx.storage.get(what)) || []).filter((t) => at - t < 3600 * 1000);
    if (made.length >= perHour) return false;
    made.push(at);
    await this.ctx.storage.put(what, made);
    await this.ctx.storage.setAlarm(at + 3600 * 1000);     // then forget this address
    return true;
  }
  async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

// ---- HTTP ----

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS',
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

    if (request.method === 'GET' || request.method === 'HEAD') {
      if (path === '/' || path === '/health') return reply(200, { ok: true });
      const m = LIST_RE.exec(path);
      if (!m) return reply(404, { error: 'not found' });
      return reply(200, await room(m[1]).list());
    }
    if (request.method !== 'PUT' && request.method !== 'DELETE') return reply(405, { error: 'not allowed' });

    const m = MEMBER_RE.exec(path);
    if (!m) return reply(404, { error: 'not found' });
    // The admin key (a Worker secret, `wrangler secret put ADMIN_KEY`) removes any member: a name held by an install
    // that was removed, or someone who should not be in a crew. Without the secret set, nobody can.
    const adminKey = request.headers.get('X-Admin-Key');
    if (adminKey !== null && request.method === 'DELETE') {
      const ok = !!env.ADMIN_KEY && env.ADMIN_KEY.length >= 32 && sameHash(await sha256(adminKey), await sha256(env.ADMIN_KEY));
      if (!ok) return reply(403, { error: 'wrong admin key' });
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

    const length = request.headers.get('Content-Length');
    if (!length || !/^\d+$/.test(length)) return reply(411, { error: 'needs Content-Length' });
    if (Number(length) > MAX_BODY) return reply(413, { error: 'too big' });
    const text = await request.text();
    if (text.length > MAX_BODY) return reply(413, { error: 'too big' });
    let member;
    try {
      member = cleanMember(JSON.parse(text), Date.now());
    } catch (_) {
      return reply(400, { error: 'not json' });
    }
    if (!member) return reply(400, { error: 'needs v, name and updated' });
    const [status, body] = await room(code).put(id, member, hash, addr);
    return reply(status, body);
  },
};
