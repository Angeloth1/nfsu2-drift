// Tests for crew.js, then server/crew_server.py: round trip, refusals, limits, saving across a restart.
// Run:  node tests/crew.js
'use strict';
const assert = require('assert');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const C = require('../crew.js');
const Admin = require('./admin_checks.js');

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok  ', name); }
  catch (e) { console.log('FAIL', name); console.log(e.stack); process.exitCode = 1; }
}

const T0 = new Date(2026, 11, 15, 22, 0, 0).getTime();   // 15/12 22:00 local
const race = (o = {}) => ({ mode: 'race', kind: 'drift', track: 4105, name: 'City Lights', laps: 3, lap: 2,
                            score: 300000, finished: false, network: true, started: T0, ...o });
const end = (score, o = {}) => ({ type: 'race-end', summary: { kind: 'drift', name: 'City Lights', track: 4105,
  laps: 3, reverse: false, finished: true, score, time: 170, carName: 'Nissan Skyline', ...o } });

(async () => {
  await test('codes: new ones are 8 characters, typing mistakes are forgiven', () => {
    let i = 0;
    const seq = [0, 0.1, 0.2, 0.3, 0.5, 0.6, 0.7, 0.99];
    assert.strictEqual(C.newCode(() => seq[i++]), '0369-GKPZ');
    assert.strictEqual(C.normCode(' 7k2q m9xd '), '7K2Q-M9XD');
    assert.strictEqual(C.normCode('7K2Q-M9XO'), '7K2Q-M9X0');
    assert.strictEqual(C.normCode('7K2Q'), '');
    assert.ok(C.codeOk('7K2Q-M9XD'));
  });

  await test('identity: a random id and secret; http only to this computer', () => {
    const a = C.newIdentity(), b = C.newIdentity();
    assert.ok(C.identityOk(a) && C.identityOk(b));
    assert.notStrictEqual(a.id, b.id);
    assert.notStrictEqual(a.secret, b.secret);
    assert.ok(!C.identityOk({ id: 'x', secret: a.secret }));
    assert.ok(C.serverOk('https://crew.example.org'));
    assert.ok(C.serverOk('http://127.0.0.1:8787/'));
    assert.ok(!C.serverOk('http://crew.example.org'));
    assert.ok(!C.serverOk('https://user:pw@crew.example.org'));
    assert.ok(!C.serverOk('javascript:alert(1)'));
  });

  const SAME_NAMES = [['Nikolas', ' nikolas ', 'NIKOLAS', 'Niko_las', 'Niko las', 'NikoIas', 'Nikolаs', 'Nikolαs', 'NIKOL4S'],
    ['Ζήσης', 'ΖΗΣΗΣ', 'ζησης', 'Ζησης!'], ['Dimitris', 'DlMlTRlS', 'Dimitris!'], ['Dimitri']];
  await test('names: one per crew, the same despite case, accents, symbols and look-alike letters', () => {
    for (const group of SAME_NAMES.slice(0, 3)) {
      const k = C.nameKey(group[0]);
      for (const n of group) if (n !== 'NIKOL4S') assert.strictEqual(C.nameKey(n), k, n);
    }
    assert.notStrictEqual(C.nameKey('NIKOL4S'), C.nameKey('Nikolas'));
    assert.notStrictEqual(C.nameKey('Dimitri'), C.nameKey('Dimitris'));
    const members = { a: { name: 'Nikolas', claimed: true }, b: { name: 'Maria', claimed: false } };
    assert.strictEqual(C.nameHolder(members, 'nikoIas', 'me').name, 'Nikolas');
    assert.strictEqual(C.nameHolder(members, 'nikolas', 'a'), null, 'my own entry');
    assert.strictEqual(C.nameHolder(members, 'maria', 'me'), null, 'an entry that does not hold its name');
  });

  await test('login: the same name and password give the same identity, anywhere', async () => {
    const a = await C.deriveLogin('Nikolas', 'hunter22');
    const b = await C.deriveLogin(' NikoIas ', 'hunter22');           // the same name by nameKey
    const c = await C.deriveLogin('Nikolas', 'hunter23');
    const d = await C.deriveLogin('Dimitris', 'hunter22');
    assert.ok(C.identityOk(a));
    assert.deepStrictEqual([b.id, b.secret], [a.id, a.secret]);
    assert.notStrictEqual(c.id, a.id);
    assert.notStrictEqual(d.id, a.id);
    assert.ok(!a.secret.includes('hunter'));
  });

  await test('login: tonight\'s bests from the server join this computer\'s', () => {
    const local = C.emptyMember('Nikolas', T0);
    C.applyEvent(local, end(500000), T0);
    const remote = { day: local.day, races: 4, roam: 9000,
      best: { '4105|3|0': { n: 'City Lights', l: 3, k: 'drift', s: 640000, c: 'Skyline', t: T0 },
              '9001|2|0': { n: 'Bayview Docks', l: 2, k: 'drift', s: 120000, c: 'Skyline', t: T0 } } };
    assert.ok(C.mergeMember(local, remote));
    assert.deepStrictEqual([local.races, local.roam, local.best['4105|3|0'].s, local.best['9001|2|0'].s], [4, 9000, 640000, 120000]);
    assert.ok(!C.mergeMember(local, { ...remote, day: '2001-01-01' }), 'another evening is not merged');
  });

  await test('the same server written differently is one server; another server is not', () => {
    const S = 'https://nfsu2-crew.example.workers.dev';
    for (const same of [S, S + '/', S + '//', ' ' + S + '/ ', 'https://NFSU2-Crew.Example.workers.dev/']) {
      assert.ok(C.sameServer(same, S), same);
    }
    for (const other of ['https://nfsu2-crew-test.example.workers.dev', 'http://nfsu2-crew.example.workers.dev',
                         S + ':8443', S + '/x', '', null, 'not a url']) {
      assert.ok(!C.sameServer(other, S), String(other));
    }
    assert.ok(!C.sameServer('', ''), 'no address is no server');
  });

  await test('login: the admin tool makes the same key from a name and a password as the extension', async () => {
    const py = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); from crew_admin import derive_key;'
      + ' print(derive_key(sys.argv[2], sys.argv[3]))', path.join(__dirname, '..', 'tools'), 'Νίκος-admin', 'σωστό άλογο μπαταρία'],
      { encoding: 'utf8' });
    assert.strictEqual(py.stdout.trim(), (await C.deriveLogin('Νίκος-admin', 'σωστό άλογο μπαταρία')).secret, py.stderr);
  });

  await test('admin: the server is given only the SHA-256 of the key, the same in the tool and in the tests', () => {
    const key = 'k'.repeat(43);
    const py = spawnSync('python3', ['-c', 'import sys; sys.path.insert(0, sys.argv[1]); from crew_admin import key_hash;'
      + ' print(key_hash(sys.argv[2]))', path.join(__dirname, '..', 'tools'), key], { encoding: 'utf8' });
    assert.strictEqual(py.stdout.trim(), Admin.keyHash(key), py.stderr);
    assert.match(py.stdout.trim(), /^[0-9a-f]{64}$/);
  });

  await test('log lines: as many as fit in one update, webhooks and other crews\' codes taken out', () => {
    const m = C.emptyMember('Alex', T0);
    const lines = Array.from({ length: 80 }, (_, i) => ({ t: T0 - i, text: 'Ο πίνακας της crew '.repeat(12) + i }));
    const { body, sent } = C.packBody(m, lines, T0, '7K2Q-M9XD');
    assert.ok(sent > 5 && sent <= 30, String(sent));
    assert.ok(new TextEncoder().encode(body).length <= 8000);
    assert.deepStrictEqual(JSON.parse(body).logs.length, sent);
    assert.strictEqual(C.packBody(m, [], T0, '7K2Q-M9XD').body, JSON.stringify(m));
    assert.strictEqual(C.scrubLog('crew 7K2Q-M9XD, old AAAA-BBBB, https://discordapp.com/api/webhooks/1/x?y', '7K2Q-M9XD'),
      'crew 7K2Q-M9XD, old ****-****, [webhook]');
  });

  await test('names: the extension and the server compare names the same way', () => {
    const names = SAME_NAMES.flat().concat(['!!!', 'Ηλίας', 'Ölaf', 'straße', 'Strasse', 'ΑΒΓ', 'абв']);
    const py = spawnSync('python3', ['-c', 'import json,sys; sys.path.insert(0, sys.argv[1]); import crew_server as c; '
      + 'print(json.dumps([c.name_key(n) for n in json.load(sys.stdin)]))', path.join(__dirname, '..', 'server')],
      { input: JSON.stringify(names), encoding: 'utf8' });
    assert.deepStrictEqual(JSON.parse(py.stdout), names.map(C.nameKey), py.stderr);
  });

  await test('board: whatever another member wrote cannot break it or the page', () => {
    const evil = JSON.parse(`{
      "__proto__": {"name": "Proto"},
      "bad key!": {"name": "X", "updated": ${T0}},
      "Eve": {"name": {"x": 1}, "updated": ${T0}},
      "Mal": {"name": "  Mallory with a very very long name  ", "day": "2026-12-15", "updated": ${T0},
              "now": {"mode": "race", "kind": "<img>", "score": "999", "lap": 1e99, "name": 5},
              "roam": -5,
              "best": {"__proto__": {"s": 1}, "constructor": {"s": 2}, "9001|2|0": {"n": "Docks", "l": 2, "s": 1000, "t": 1},
                       "1|1|0": {"s": "lots"}}}
    }`);
    const b = C.buildBoard(evil, 'me', { mode: 'idle' }, T0);
    assert.deepStrictEqual(b.playing.map((p) => p.name), ['Mallory with a very very']);
    assert.deepStrictEqual(b.playing[0], { name: 'Mallory with a very very', me: false, mode: 'race', kind: 'drift',
      track: '', lap: 99, laps: 0, score: 0, same: false, finished: false });
    assert.deepStrictEqual(b.tonight.map((t) => [t.name, t.rows[0].v]), [['Docks', 1000]]);
    assert.deepStrictEqual(b.roam, []);
    assert.strictEqual(({}).name, undefined);
  });

  await test('board: a member whose clock is 10 minutes wrong is online and in the same race', () => {
    const now = Date.now();
    const skew = -600000;     // the server's clock is 10 minutes behind this computer's
    const raw = { D: { name: 'Dimitris', day: C.sessionDay(now), updated: now + skew - 2000, age: 2000,
                       now: { mode: 'race', kind: 'drift', track: 4105, laps: 3, lap: 2, score: 1, network: true,
                              started: now + skew - 90000 } } };
    const got = C.cleanMembers(C.toLocalClock(raw, now));
    assert.ok(Math.abs(got.D.updated - (now - 2000)) < 5);
    const mine = { mode: 'race', kind: 'drift', track: 4105, laps: 3, lap: 2, score: 5, network: true, started: now - 85000 };
    const b = C.buildBoard(got, 'me', mine, now);
    assert.deepStrictEqual(b.playing.map((p) => [p.name, p.same]), [['Dimitris', true]]);
  });

  await test('an evening runs until 06:00', () => {
    assert.strictEqual(C.sessionDay(T0), '2026-12-15');
    assert.strictEqual(C.sessionDay(new Date(2026, 11, 16, 3, 0).getTime()), '2026-12-15');
    assert.strictEqual(C.sessionDay(new Date(2026, 11, 16, 7, 0).getTime()), '2026-12-16');
  });

  await test('the evening keeps the best per track and the free roam best', () => {
    const m = C.emptyMember('Alex', T0);
    assert.ok(C.applyEvent(m, end(600000), T0));
    assert.ok(C.applyEvent(m, end(550000), T0 + 1000));
    assert.strictEqual(m.best['4105|3|0'].s, 600000);
    C.applyEvent(m, end(657995), T0 + 2000);
    assert.strictEqual(m.best['4105|3|0'].s, 657995);
    assert.strictEqual(m.races, 3);
    assert.ok(C.applyEvent(m, { type: 'roam-drift', points: 13664 }, T0));
    assert.ok(!C.applyEvent(m, { type: 'roam-drift', points: 9000 }, T0));
    assert.strictEqual(m.roam, 13664);
    assert.ok(!C.applyEvent(m, end(700000, { finished: false }), T0));
  });

  await test('a new evening starts empty', () => {
    const m = C.emptyMember('Alex', T0);
    C.applyEvent(m, end(600000), T0);
    C.applyEvent(m, { type: 'roam-drift', points: 5000 }, T0 + 24 * 3600 * 1000);
    assert.deepStrictEqual([m.day, m.races, Object.keys(m.best).length, m.roam], ['2026-12-16', 0, 0, 5000]);
  });

  await test('the board: online first by what they do, offline members drop out, scores hidden in the same race', () => {
    const members = {
      Alex: { name: 'Alex', day: '2026-12-15', updated: T0 - 999999, now: { mode: 'idle' }, best: {} },
      Dimitris: { name: 'Dimitris', day: '2026-12-15', updated: T0 - 2000, now: race({ score: 412550, started: T0 + 3000 }), best: {} },
      Ravi: { name: 'Ravi', day: '2026-12-15', updated: T0 - 5000, now: { mode: 'roam', district: 'Coal Harbor' }, best: {} },
      Nikos: { name: 'Nikos', day: '2026-12-15', updated: T0 - 60000, now: race(), best: {} },
      Maria: { name: 'Maria', day: '2026-12-15', updated: T0 - 1000, now: race({ track: 4110, name: 'Bayview', score: 188020 }), best: {} },
    };
    const b = C.buildBoard(members, 'Alex', race({ score: 250000 }), T0);
    assert.deepStrictEqual(b.playing.map((p) => p.name), ['Alex', 'Dimitris', 'Maria', 'Ravi']);
    const by = Object.fromEntries(b.playing.map((p) => [p.name, p]));
    assert.strictEqual(by.Dimitris.score, null);          // same online race: hidden
    assert.strictEqual(by.Dimitris.same, true);
    assert.strictEqual(by.Maria.score, 188020);         // another race: shown
    assert.strictEqual(by.Alex.score, 250000);
    const done = C.buildBoard({ ...members, Dimitris: { ...members.Dimitris, now: race({ score: 640100, finished: true }) } },
      'Alex', race({ score: 657995, finished: true }), T0);
    assert.strictEqual(done.playing.find((p) => p.name === 'Dimitris').score, 640100);   // both finished: shown
  });

  await test('the board: tonight per track (drift high first, races low first) and free roam', () => {
    const best = (s, t, k = 'drift', key = '4105|3|0', n = 'City Lights') => ({ [key]: { n, l: 3, k, s, c: 'x', t } });
    const members = {
      A: { name: 'A', day: '2026-12-15', updated: T0, roam: 29797, best: { ...best(657995, 5), ...best(81.2, 9, 'sprint', '4200|1|0', 'Sprint X') } },
      B: { name: 'B', day: '2026-12-15', updated: T0, roam: 31200, best: { ...best(640100, 6), ...best(79.9, 8, 'sprint', '4200|1|0', 'Sprint X') } },
      C: { name: 'C', day: '2026-12-14', updated: T0, roam: 99999, best: best(999999, 7) },
    };
    const b = C.buildBoard(members, 'A', { mode: 'idle' }, T0);
    assert.deepStrictEqual(b.tonight.map((t) => t.name), ['Sprint X', 'City Lights']);
    assert.deepStrictEqual(b.tonight[1].rows.map((r) => [r.name, r.v]), [['A', 657995], ['B', 640100]]);
    assert.deepStrictEqual(b.tonight[0].rows.map((r) => r.name), ['B', 'A']);
    assert.deepStrictEqual(b.roam.map((r) => [r.name, r.v]), [['B', 31200], ['A', 29797]]);
  });

  await test('to the widget: only names, tracks, laps and scores; a same-race score stays out', async () => {
    const members = {
      Alex: { name: 'Alex', day: '2026-12-15', updated: T0, now: race({ score: 250000 }), best: {}, roam: 0 },
      Dimitris: { name: 'Dimitris', day: '2026-12-15', updated: T0, now: race({ score: 412550 }), best: {}, roam: 0 },
    };
    const b = C.buildBoard(members, 'Alex', race({ score: 250000 }), T0);
    const msg = C.forWidget(b, true, false);
    const text = JSON.stringify(msg);
    assert.strictEqual(msg[C.WIDGET_MSG], 1);
    assert.doesNotMatch(text, /412550/);
    assert.doesNotMatch(text, /updated|day|started|network|code|server|key/);
    assert.deepStrictEqual(msg.board.playing.map((p) => [p.name, p.score, p.same]),
      [['Alex', 250000, false], ['Dimitris', null, true]]);
    assert.strictEqual(C.forWidget(null, false, true).board, null);
  });

  await test('to the widget: up to 12 of tonight\'s tracks, for the board\'s pages of 4 (not only the first 4)', () => {
    const best = {};
    for (let i = 0; i < 14; i++) best[`${4100 + i}|3|0`] = { n: `Track ${i}`, l: 3, k: 'drift', s: 1000 + i, c: 'x', t: i };
    const b = C.buildBoard({ A: { name: 'A', day: '2026-12-15', updated: T0, roam: 0, best } }, 'A', { mode: 'idle' }, T0);
    assert.strictEqual(b.tonight.length, 14);
    const sent = C.forWidget(b, false, false).board.tonight;
    assert.strictEqual(sent.length, C.TONIGHT_MAX);
    assert.strictEqual(C.TONIGHT_MAX, 12);
    assert.deepStrictEqual(sent.slice(0, 2).map((t) => t.name), ['Track 13', 'Track 12']);   // the latest first
  });

  await test('between two requests the board keeps who was online when the crew was fetched', async () => {
    const members = { me: { name: 'Me', day: '2026-12-15', updated: T0, best: {}, roam: 0 },
                      d: { name: 'Dimitris', day: '2026-12-15', updated: T0 - 40000, now: race({}), best: {}, roam: 0 } };
    const later = T0 + 30000;          // drawn again 30 s after the answer, with no new request
    assert.deepStrictEqual(C.buildBoard(members, 'me', { mode: 'idle' }, later, { seenAt: T0 }).playing.map((p) => p.name),
      ['Dimitris', 'Me']);
    assert.deepStrictEqual(C.buildBoard(members, 'me', { mode: 'idle' }, later).playing.map((p) => p.name), ['Me']);
    // The server's online: 90 s keeps a member seen 60 s before the answer.
    const old = { ...members, d: { ...members.d, updated: T0 - 60000 } };
    assert.strictEqual(C.buildBoard(old, 'me', { mode: 'idle' }, T0, { seenAt: T0, onlineMs: 90000 }).online, 2);
  });

  await test('the next request: soon for the crew, rarely when nobody else is there, later after errors', async () => {
    const alone = { playing: [{ name: 'Me', me: true, mode: 'race' }] };
    const crewRacing = { playing: [...alone.playing, { name: 'D', me: false, mode: 'race' }] };
    const due = (s, since) => C.due({ now: { mode: 'race' }, ...s, last: T0 }, C.PACE, T0 + since);
    assert.ok(C.due({ last: 0, board: null, now: { mode: 'idle' } }, C.PACE, T0), 'the first request at once');
    assert.ok(!due({ board: alone }, 30000) && due({ board: alone }, 35000), 'alone: the heartbeat');
    assert.ok(!due({ board: alone, event: true }, 10000), 'alone: a new lap waits for the heartbeat');
    assert.ok(due({ board: alone, lasting: true }, 2000), 'a new best goes at once, even alone');
    assert.ok(!due({ board: crewRacing }, 10000) && due({ board: crewRacing }, 12000), 'the crew races: every 12 s');
    assert.ok(due({ board: crewRacing, event: true }, 2000), 'the crew sees a new lap soon');
    assert.ok(!due({ board: crewRacing, errors: 1 }, 25000) && due({ board: crewRacing, errors: 1 }, 30000), '30 s after an error');
    assert.ok(!due({ board: crewRacing, errors: 9 }, 100000) && due({ board: crewRacing, errors: 9 }, 120000), 'then 2 minutes');
    assert.notStrictEqual(C.eventKey(race({ lap: 1 })), C.eventKey(race({ lap: 2 })));
    assert.strictEqual(C.eventKey(race({ score: 1 })), C.eventKey(race({ score: 99999 })), 'the score is no event');
  });

  // ---- The server ----
  const SERVER = path.join(__dirname, '..', 'server', 'crew_server.py');
  function startServer(args) {
    const proc = spawn('python3', [SERVER, '--host', '127.0.0.1', '--port', '0', ...args]);
    return new Promise((resolve, reject) => {
      proc.stdout.on('data', (d) => { const m = String(d).match(/http:\/\/[\d.]+:\d+/); if (m) resolve({ proc, base: m[0] }); });
      proc.on('error', reject);
      setTimeout(() => reject(new Error('server did not start')), 5000);
    });
  }
  const ALEX = C.newIdentity(), DIMI = C.newIdentity(), EVE = C.newIdentity();
  const put = (url, body, secret = ALEX.secret) => fetch(url, { method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Crew-Secret': secret } : {}) }, body });
  const del = (url, secret) => fetch(url, { method: 'DELETE', headers: { 'X-Crew-Secret': secret } });
  const stop = (proc) => new Promise((r) => { proc.on('exit', r); proc.kill('SIGINT'); });
  // A request written by hand, for what fetch will not send (a bad Content-Length, a client that says nothing).
  function raw(base, text, waitMs = 3000) {
    const u = new URL(base);
    return new Promise((resolve) => {
      const sock = net.connect(Number(u.port), u.hostname, () => { if (text) sock.write(text); });
      let got = '';
      const t0 = Date.now();
      sock.on('data', (d) => { got += d; });
      sock.on('close', () => resolve({ got, closedAfter: Date.now() - t0 }));
      sock.setTimeout(waitMs, () => { sock.destroy(); resolve({ got, closedAfter: null }); });
      sock.on('error', () => {});
    });
  }

  const ADMIN = 'test-admin-key-0123456789abcdef0123456789';
  process.env.CREW_ADMIN_HASH = Admin.keyHash(ADMIN);      // the servers below inherit it: the hash, not the key
  let { proc, base } = await startServer(['--file', '', '--timeout', '1', '--burst', '1000']);
  try {
    const code = '7K2Q-M9XD';
    const url = (who, c = code) => `${base}/crews/${c}/members/${who.id}.json`;
    await test('server: two members push, both read the same crew, other crews stay apart', async () => {
      const a = C.emptyMember('Alex', T0); C.applyEvent(a, end(657995), T0); a.now = race({ finished: true });
      const d = C.emptyMember('Dimitris', T0); C.applyEvent(d, end(640100), T0);
      await C.push(fetch, base, code, ALEX, a);
      await C.push(fetch, base + '/', code, DIMI, d);
      await C.push(fetch, base, 'ZZZZ-ZZZZ', EVE, C.emptyMember('Other', T0));
      const got = await C.pull(fetch, base, code);
      assert.deepStrictEqual(Object.values(got).map((m) => m.name).sort(), ['Alex', 'Dimitris']);
      const b = C.buildBoard(got, DIMI.id, { mode: 'idle' }, T0 + 1000);
      assert.deepStrictEqual(b.tonight[0].rows.map((r) => r.v), [657995, 640100]);
      assert.deepStrictEqual(await C.pull(fetch, base, 'AAAA-AAAA'), {});
      assert.deepStrictEqual(await (await fetch(base + '/')).json(), { ok: true });
    });
    await test('server: its answer to a PUT carries the crew and the pace the extension uses', async () => {
      const got = await C.exchange(fetch, base, code, ALEX, C.emptyMember('Alex', T0));
      assert.deepStrictEqual(Object.values(got.members).map((m) => m.name).sort(), ['Alex', 'Dimitris']);
      assert.deepStrictEqual(got.pace, C.PACE, 'the server and the extension start from the same pace');
      process.env.CREW_PACE = JSON.stringify({ race: 15000, rest: 60000, online: 90000, nonsense: 'x' });
      const slow = await startServer(['--file', '']);
      delete process.env.CREW_PACE;
      try {
        const p = (await C.exchange(fetch, slow.base, code, ALEX, C.emptyMember('Alex', T0))).pace;
        assert.deepStrictEqual(p, { race: 15000, roam: 20000, rest: 60000, online: 90000 });
      } finally { await stop(slow.proc); }
    });
    await test('server: only the owner of an entry can change or delete it', async () => {
      const fake = JSON.stringify({ ...C.emptyMember('Alex', T0), roam: 99999999 });
      assert.strictEqual((await put(url(ALEX), fake, EVE.secret)).status, 403);
      assert.strictEqual((await del(url(ALEX), EVE.secret)).status, 403);
      assert.strictEqual((await put(url(ALEX), fake, null)).status, 401);
      assert.strictEqual((await put(url(ALEX), fake, 'short')).status, 401);
      let got = await (await fetch(`${base}/crews/${code}/members.json`)).json();
      assert.strictEqual(got[ALEX.id].roam, 0);
      assert.ok(!JSON.stringify(got).includes(ALEX.secret), 'the secret is never sent back');
      await C.leave(fetch, base, code, DIMI);
      got = await C.pull(fetch, base, code);
      assert.deepStrictEqual(Object.values(got).map((m) => m.name), ['Alex']);
    });
    await test('server: keeps only the fields of a member, cut short, with its own clock', async () => {
      const junk = { ...C.emptyMember('A'.repeat(100), T0), updated: 1, extra: 'x'.repeat(5000), now: { mode: 'roam',
        district: 'Coal Harbor', pos: [1, 2, 3] }, best: { '__proto__': { s: 1 }, '1|1|0': { s: 5, n: 'T', z: 1 } } };
      assert.strictEqual((await put(url(EVE), JSON.stringify(junk), EVE.secret)).status, 200);
      const m = (await (await fetch(`${base}/crews/${code}/members.json`)).json())[EVE.id];
      assert.deepStrictEqual(Object.keys(m).sort(), ['age', 'best', 'claimed', 'day', 'name', 'now', 'races', 'roam', 'updated', 'v']);
      assert.strictEqual(m.name.length, 24);
      assert.deepStrictEqual(m.now, { mode: 'roam', district: 'Coal Harbor' });
      assert.deepStrictEqual(Object.keys(m.best), ['1|1|0']);
      assert.ok(Math.abs(m.updated - Date.now()) < 5000, 'updated is the server\'s time, not the member\'s');
      assert.ok(m.age >= 0 && m.age < 5000);
    });
    await test('server: refuses bad codes, ids, members, bodies and lengths', async () => {
      assert.strictEqual((await put(`${base}/crews/bad/members/A.json`, '{}')).status, 404);
      assert.strictEqual((await put(`${base}/crews/${code}/members/a.b.json`, '{}')).status, 404);
      assert.strictEqual((await put(url(ALEX), '{"name":"A"}')).status, 400);
      assert.strictEqual((await put(url(ALEX), '{"v":1,"name":"A","updated":"x"}')).status, 400);
      assert.strictEqual((await put(url(ALEX), '['.repeat(5000))).status, 400);
      assert.strictEqual((await put(url(ALEX), 'x'.repeat(9000))).status, 413);
      assert.strictEqual((await fetch(`${base}/crews.json`)).status, 404);
      const neg = await raw(base, `PUT /crews/${code}/members/${ALEX.id}.json HTTP/1.1\r\nHost: x\r\n`
        + `X-Crew-Secret: ${ALEX.secret}\r\nContent-Length: -1\r\n\r\n{}`);
      assert.match(neg.got, /^HTTP\/1\.[01] 411/);
    });
    await test('server: one name per crew, first come first served', async () => {
      const c2 = 'NAME-0001';
      await C.push(fetch, base, c2, ALEX, C.emptyMember('Nikolas', Date.now()));
      for (const n of ['nikolas', 'NikoIas', 'Nikolаs', 'Niko_las']) {
        await assert.rejects(C.push(fetch, base, c2, EVE, C.emptyMember(n, Date.now())), (e) => e.nameTaken === true, n);
      }
      await C.push(fetch, base, c2, ALEX, { ...C.emptyMember('Nikolas', Date.now()), roam: 5 });   // the holder: fine
      let got = await C.pull(fetch, base, c2);
      assert.deepStrictEqual(Object.values(got).map((m) => [m.name, m.claimed, m.roam]), [['Nikolas', true, 5]]);
      await C.leave(fetch, base, c2, ALEX);
      await C.push(fetch, base, c2, EVE, C.emptyMember('nikolas', Date.now()));                  // freed by leaving
      got = await C.pull(fetch, base, c2);
      assert.deepStrictEqual(Object.values(got).map((m) => m.name), ['nikolas']);
    });
    await test('server: a login gets its entry back after a reinstall; wrong secrets lock an address out', async () => {
      const c4 = 'LOGN-0001';
      const first = await C.deriveLogin('Nikolas', 'hunter22');
      await C.push(fetch, base, c4, first, { ...C.emptyMember('Nikolas', Date.now()), roam: 7 });
      const again = await C.deriveLogin('nikolas', 'hunter22');        // a new install: the same name and password
      const got = await C.push(fetch, base, c4, again, C.emptyMember('Nikolas', Date.now()));
      assert.deepStrictEqual(Object.keys(got), [first.id]);
      const u = `${base}/crews/${c4}/members/${first.id}.json`;
      const body = JSON.stringify(C.emptyMember('Nikolas', Date.now()));
      for (let i = 0; i < 10; i++) assert.strictEqual((await put(u, body, C.newIdentity().secret)).status, 403);
      assert.strictEqual((await put(u, body, first.secret)).status, 429, 'locked out, even with the right secret');
      assert.strictEqual((await del(u, first.secret)).status, 429);
    });
    await test('server: the admin key removes any member (a name held by a removed install)', async () => {
      const c3 = 'ADMN-0001', LOST = C.newIdentity(), GONE = C.newIdentity();
      await C.push(fetch, base, c3, LOST, C.emptyMember('Nikolas', Date.now()));
      await C.push(fetch, base, c3, GONE, C.emptyMember('Petros', Date.now()));
      await assert.rejects(C.push(fetch, base, c3, ALEX, C.emptyMember('Nikolas', Date.now())), (e) => e.nameTaken);
      const u = `${base}/crews/${c3}/members/${LOST.id}.json`;
      assert.strictEqual((await fetch(u, { method: 'DELETE', headers: { 'X-Admin-Key': 'x'.repeat(40) } })).status, 403);
      const tool = (...args) => spawnSync('python3', [path.join(__dirname, '..', 'tools', 'crew_admin.py'), base, c3, ...args],
        { encoding: 'utf8', env: { ...process.env, CREW_ADMIN_KEY: ADMIN } });
      assert.match(tool().stdout, new RegExp(`${LOST.id}\\s+Nikolas\\s+seen .* holds the name`));
      const r = tool('--remove', 'Nikolas', GONE.id);       // several at once, by name or id
      assert.match(r.stdout, /removed Nikolas[^]*removed Petros/, r.stderr);
      await C.push(fetch, base, c3, ALEX, C.emptyMember('Nikolas', Date.now()));        // the name is free again
      assert.deepStrictEqual(Object.keys(await C.pull(fetch, base, c3)), [ALEX.id]);
      assert.strictEqual((await fetch(u, { method: 'DELETE', headers: { 'X-Admin-Key': ADMIN } })).status, 404);
    });
    await test('server: Live logs go with the updates and only the admin reads them; the admin tool shows them', async () => {
      const ids = await Admin.logsReachOnlyTheAdmin(base, ADMIN, 'LOGS-0001');
      const tool = (...args) => spawnSync('python3', [path.join(__dirname, '..', 'tools', 'crew_admin.py'), base, ...args],
        { encoding: 'utf8', env: { ...process.env, CREW_ADMIN_KEY: ADMIN } });
      assert.match(tool().stdout, /LOGS-0001\s+1 members\s+2 logs/);
      const out = tool('LOGS-0001', '--logs', 'Logger').stdout;
      assert.match(out, new RegExp(`== Logger \\(${ids.A.id}\\)\\n.*Crew: ΣΦΑΛΜΑ με τον server`));
      assert.doesNotMatch(out, /cannot join/);
    });
    await test('server: leaving takes the entry and its Live log; an empty crew leaves the admin\'s list', () =>
      Admin.leaveTakesEverything(base, ADMIN, 'GONE-0001'));
    await test('server: feedback is kept without a name or an id, and only the admin reads it', () =>
      Admin.feedbackReachesOnlyTheAdmin(base, ADMIN));
    await test('server: 10 wrong admin keys lock an address out', () => Admin.adminLockout(base, ADMIN));
    await test('server: a client that says nothing is cut off', async () => {
      const r = await raw(base, '', 4000);
      assert.ok(r.closedAfter !== null && r.closedAfter < 3000, `closed after ${r.closedAfter} ms`);
      const half = await raw(base, `PUT /crews/${code}/members/${ALEX.id}.json HTTP/1.1\r\nHost: x\r\n`
        + `X-Crew-Secret: ${ALEX.secret}\r\nContent-Length: 500\r\n\r\n{`, 4000);
      assert.ok(half.closedAfter !== null && half.closedAfter < 3000, `closed after ${half.closedAfter} ms`);
    });
  } finally {
    await stop(proc);
  }

  const legacy = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-')), 'crews.json');
  fs.writeFileSync(legacy, JSON.stringify({ 'LEGA-CY00': { Nikolas: { v: 1, name: 'Nikolas', updated: Date.now() } } }));
  ({ proc, base } = await startServer(['--file', legacy, '--name-hold-days', '0.00002']));
  try {
    await test('server: a name is freed after its holder stops playing; an entry of the first format holds none', async () => {
      await C.push(fetch, base, 'LEGA-CY00', DIMI, C.emptyMember('Nikolas', Date.now()));
      assert.deepStrictEqual(Object.keys(await C.pull(fetch, base, 'LEGA-CY00')), [DIMI.id]);
      await C.push(fetch, base, 'HOLD-0001', ALEX, C.emptyMember('Alex', Date.now()));
      await assert.rejects(C.push(fetch, base, 'HOLD-0001', EVE, C.emptyMember('alex', Date.now())), (e) => e.nameTaken);
      await new Promise((r) => setTimeout(r, 2000));
      await C.push(fetch, base, 'HOLD-0001', EVE, C.emptyMember('alex', Date.now()));
      assert.deepStrictEqual(Object.keys(await C.pull(fetch, base, 'HOLD-0001')), [EVE.id]);
      await assert.rejects(C.push(fetch, base, 'HOLD-0001', ALEX, C.emptyMember('Alex', Date.now())), (e) => e.nameTaken);
    });
  } finally {
    await stop(proc);
    fs.rmSync(path.dirname(legacy), { recursive: true, force: true });
  }

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crew-')), 'crews.json');
  ({ proc, base } = await startServer(['--file', file]));
  const team = Array.from({ length: 17 }, () => C.newIdentity());
  let logIds = null;
  try {
    await test('server: logs are kept in the file', async () => {
      logIds = await Admin.logsReachOnlyTheAdmin(base, ADMIN, 'LOGS-0002');
      await Admin.feedbackReachesOnlyTheAdmin(base, ADMIN);
      await new Promise((r) => setTimeout(r, 5500));                 // saved every 5 s
    });
    await test('server: a crew holds 16 members', async () => {
      for (let i = 0; i < 16; i++) {
        const r = await put(`${base}/crews/7K2Q-M9XD/members/${team[i].id}.json`,
          JSON.stringify(C.emptyMember(`P${i}`, Date.now())), team[i].secret);
        assert.strictEqual(r.status, 200);
      }
      const r = await put(`${base}/crews/7K2Q-M9XD/members/${team[16].id}.json`,
        JSON.stringify(C.emptyMember('P16', Date.now())), team[16].secret);
      assert.strictEqual(r.status, 409);
    });
    await test('server: one address makes at most 10 crews an hour', async () => {
      const codes = [];
      for (let i = 0; i < 11; i++) {
        codes.push((await put(`${base}/crews/NEW${i}-AAAA/members/${ALEX.id}.json`.replace(/NEW(\d+)/, (_, n) =>
          `N${String(n).padStart(3, '0')}`), JSON.stringify(C.emptyMember('A', Date.now())))).status);
      }
      // the crews of the tests above (LOGS-0002, 7K2Q-M9XD) were this address's first two: 8 more, then no
      assert.deepStrictEqual(codes, [...Array(8).fill(200), 429, 429, 429]);
    });
    await test('server: too many requests from one address get 429', async () => {
      const codes = await Promise.all(Array.from({ length: 60 }, () => fetch(`${base}/`).then((r) => r.status)));
      assert.ok(codes.includes(429), 'some refused');
      assert.ok(codes.includes(200), 'some served');
    });
  } finally {
    await stop(proc);
  }
  ({ proc, base } = await startServer(['--file', file]));
  try {
    await test('server: after a restart the crews and their owners are still there; the file is private', async () => {
      const got = await C.pull(fetch, base, '7K2Q-M9XD');
      assert.strictEqual(Object.keys(got).length, 16);
      const r = await put(`${base}/crews/7K2Q-M9XD/members/${team[0].id}.json`,
        JSON.stringify(C.emptyMember('Thief', Date.now())), EVE.secret);
      assert.strictEqual(r.status, 403);
      assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
      assert.ok(!fs.readFileSync(file, 'utf8').includes(team[0].secret), 'the file keeps hashes, not secrets');
      await Admin.logsKept(base, ADMIN, 'LOGS-0002', logIds);
      await Admin.feedbackKept(base, ADMIN, 5);
    });
  } finally {
    await stop(proc);
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
