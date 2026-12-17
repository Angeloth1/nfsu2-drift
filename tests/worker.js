// The crew server on Cloudflare Workers (server/cloudflare), run locally with wrangler dev: the same rules as
// server/crew_server.py, through the extension's own client (crew.js).
//   cd server/cloudflare && npm install, then: node tests/worker.js
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const C = require('../crew.js');
const Admin = require('./admin_checks.js');

const DIR = path.join(__dirname, '..', 'server', 'cloudflare');
const ADMIN = 'test-admin-key-0123456789abcdef0123456789';
const PORT = 8789;
const base = `http://127.0.0.1:${PORT}`;
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok  ', name); } catch (e) { process.exitCode = 1; console.log('FAIL', name); console.log(e); }
}

function start(persist) {
  const args = ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(PORT), '--persist-to', persist,
    '--var', 'NAME_HOLD_DAYS:0.00002', '--var', 'BURST:100000', '--var', `ADMIN_KEY_HASH:${Admin.keyHash(ADMIN)}`, '--var', 'LOG_SAVE_MS:1000',
    '--var', `PACE:${JSON.stringify({ race: 15000, rest: 60000, online: 90000, nonsense: 'x' })}`, '--show-interactive-dev-session=false'];
  const proc = spawn('npx', args, { cwd: DIR, detached: true,
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1', NO_COLOR: '1' } });
  let out = '';
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('wrangler dev did not start:\n' + out)), 90000);
    const seen = (d) => {
      out += d;
      if (/Ready on/.test(out)) { clearTimeout(timer); resolve(proc); }
    };
    proc.stdout.on('data', seen);
    proc.stderr.on('data', seen);
    proc.on('exit', (c) => reject(new Error(`wrangler dev exited (${c}):\n${out}`)));
  });
}
function stop(proc) {
  return new Promise((r) => { proc.on('exit', r); try { process.kill(-proc.pid, 'SIGTERM'); } catch (_) { r(); } });
}

const put = (url, body, secret) => fetch(url, { method: 'PUT',
  headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Crew-Secret': secret } : {}) }, body });
const del = (url, secret) => fetch(url, { method: 'DELETE', headers: { 'X-Crew-Secret': secret } });
const member = (name, extra = {}) => ({ ...C.emptyMember(name, Date.now()), ...extra });

(async () => {
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), 'crew-worker-'));
  const ALEX = C.newIdentity(), DIMI = C.newIdentity(), EVE = C.newIdentity();
  const code = '7K2Q-M9XD';
  const url = (who, c = code) => `${base}/crews/${c}/members/${who.id}.json`;
  let proc = await start(persist);
  let logIds = null;
  try {
    await test('worker: two members push, both read the same crew, other crews stay apart', async () => {
      const T0 = Date.now();
      const a = C.emptyMember('Alex', T0);
      C.applyEvent(a, { type: 'race-end', summary: { finished: true, kind: 'drift', track: 4105, laps: 3, name: 'City Lights',
        score: 657995, carName: 'Nissan Skyline' } }, T0);
      const got1 = await C.push(fetch, base, code, ALEX, a);
      assert.deepStrictEqual(Object.values(got1).map((m) => m.name), ['Alex'], 'the push answers with the crew');
      // and with the pace, here the Worker variable PACE over the defaults (only the numbers of known keys)
      const { pace } = await C.exchange(fetch, base, code, ALEX, a);
      assert.deepStrictEqual(pace, { race: 15000, roam: 20000, rest: 60000, online: 90000 });
      await C.push(fetch, base + '/', code, DIMI, C.emptyMember('Dimitris', T0));
      await C.push(fetch, base, 'ZZZZ-ZZZZ', EVE, C.emptyMember('Other', T0));
      const got = await C.pull(fetch, base, code);
      assert.deepStrictEqual(Object.values(got).map((m) => m.name).sort(), ['Alex', 'Dimitris']);
      const b = C.buildBoard(got, DIMI.id, { mode: 'idle' }, Date.now());
      assert.deepStrictEqual(b.tonight[0].rows.map((r) => r.v), [657995]);
      assert.deepStrictEqual(await C.pull(fetch, base, 'AAAA-AAAA'), {});
      assert.deepStrictEqual(await (await fetch(base + '/')).json(), { ok: true });
    });
    await test('worker: only the owner of an entry can change or delete it', async () => {
      const fake = JSON.stringify(member('Alex', { roam: 99999999 }));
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
    // In ZZZZ-ZZZZ, where EVE is: a crew that is there already, as one address makes only 10 an hour.
    await test('worker: leaving takes the entry and its Live log; an empty crew leaves the admin\'s list', () =>
      Admin.leaveTakesEverything(base, ADMIN, 'ZZZZ-ZZZZ', [EVE]));
    await test('worker: feedback is kept without a name or an id, and only the admin reads it', () =>
      Admin.feedbackReachesOnlyTheAdmin(base, ADMIN));
    await test('worker: keeps only the fields of a member, cut short, with its own clock', async () => {
      const junk = { ...member('A'.repeat(100)), updated: 1, extra: 'x'.repeat(5000),
        now: { mode: 'roam', district: 'Coal Harbor', pos: [1, 2, 3] },
        best: JSON.parse('{"__proto__": {"s": 1}, "1|1|0": {"s": 5, "n": "T", "z": 1}}') };
      assert.strictEqual((await put(url(EVE), JSON.stringify(junk), EVE.secret)).status, 200);
      const m = (await (await fetch(`${base}/crews/${code}/members.json`)).json())[EVE.id];
      assert.deepStrictEqual(Object.keys(m).sort(), ['age', 'best', 'claimed', 'day', 'name', 'now', 'races', 'roam', 'updated', 'v']);
      assert.strictEqual(m.name.length, 24);
      assert.deepStrictEqual(m.now, { mode: 'roam', district: 'Coal Harbor' });
      assert.deepStrictEqual(Object.keys(m.best), ['1|1|0']);
      assert.ok(Math.abs(m.updated - Date.now()) < 5000, 'updated is the server\'s time');
      await C.leave(fetch, base, code, EVE);
    });
    await test('worker: refuses bad codes, ids, members, bodies and queries', async () => {
      const ok = JSON.stringify(member('Alex'));
      assert.strictEqual((await put(`${base}/crews/bad/members/${ALEX.id}.json`, ok, ALEX.secret)).status, 404);
      assert.strictEqual((await put(`${base}/crews/${code}/members/a.b.json`, ok, ALEX.secret)).status, 404);
      assert.strictEqual((await put(url(ALEX), '{"name":"A"}', ALEX.secret)).status, 400);
      assert.strictEqual((await put(url(ALEX), '{"v":1,"name":"A","updated":"x"}', ALEX.secret)).status, 400);
      assert.strictEqual((await put(url(ALEX), '['.repeat(5000), ALEX.secret)).status, 400);
      assert.strictEqual((await put(url(ALEX), 'x'.repeat(9000), ALEX.secret)).status, 413);
      assert.strictEqual((await fetch(`${base}/crews.json`)).status, 404);
      assert.strictEqual((await fetch(`${base}/crews/${code}/members.json?shallow=true`)).status, 404);
      assert.strictEqual((await fetch(`${base}/crews/${code}/members.json`, { method: 'POST', body: ok })).status, 405);
    });
    await test('worker: one name per crew, first come first served', async () => {
      const c2 = 'NAME-0001';
      await C.push(fetch, base, c2, ALEX, member('Nikolas'));
      for (const n of ['nikolas', 'NikoIas', 'Nikolаs', 'Niko_las']) {
        await assert.rejects(C.push(fetch, base, c2, EVE, member(n)), (e) => e.nameTaken === true, n);
      }
      await C.push(fetch, base, c2, ALEX, member('Nikolas', { roam: 5 }));
      let got = await C.pull(fetch, base, c2);
      assert.deepStrictEqual(Object.values(got).map((m) => [m.name, m.claimed, m.roam]), [['Nikolas', true, 5]]);
      await C.leave(fetch, base, c2, ALEX);
      await C.push(fetch, base, c2, EVE, member('nikolas'));
      got = await C.pull(fetch, base, c2);
      assert.deepStrictEqual(Object.values(got).map((m) => m.name), ['nikolas']);
    });
    await test('worker: a name is freed after its holder stops playing', async () => {
      await C.push(fetch, base, 'HOLD-0001', ALEX, member('Alex'));
      await assert.rejects(C.push(fetch, base, 'HOLD-0001', EVE, member('alex')), (e) => e.nameTaken);
      await new Promise((r) => setTimeout(r, 2000));
      await C.push(fetch, base, 'HOLD-0001', EVE, member('alex'));
      assert.deepStrictEqual(Object.keys(await C.pull(fetch, base, 'HOLD-0001')), [EVE.id]);
      await assert.rejects(C.push(fetch, base, 'HOLD-0001', ALEX, member('Alex')), (e) => e.nameTaken);
    });
    await test('worker: a login gets its entry back after a reinstall; wrong secrets lock an address out', async () => {
      const c4 = 'LOGN-0001';
      const first = await C.deriveLogin('Nikolas', 'hunter22');
      await C.push(fetch, base, c4, first, member('Nikolas', { roam: 7 }));
      const again = await C.deriveLogin('nikolas', 'hunter22');
      const got = await C.push(fetch, base, c4, again, member('Nikolas'));
      assert.deepStrictEqual(Object.keys(got), [first.id]);
      const u = `${base}/crews/${c4}/members/${first.id}.json`;
      const body = JSON.stringify(member('Nikolas'));
      for (let i = 0; i < 10; i++) assert.strictEqual((await put(u, body, C.newIdentity().secret)).status, 403);
      assert.strictEqual((await put(u, body, first.secret)).status, 429, 'locked out, even with the right secret');
      assert.strictEqual((await del(u, first.secret)).status, 429);
    });
    await test('worker: the admin key removes any member', async () => {
      const c3 = 'ADMN-0001', LOST = C.newIdentity();
      await C.push(fetch, base, c3, LOST, member('Nikolas'));
      await assert.rejects(C.push(fetch, base, c3, DIMI, member('nikolas')), (e) => e.nameTaken);
      const u = `${base}/crews/${c3}/members/${LOST.id}.json`;
      assert.strictEqual((await fetch(u, { method: 'DELETE', headers: { 'X-Admin-Key': 'x'.repeat(40) } })).status, 403);
      assert.strictEqual((await fetch(u, { method: 'DELETE', headers: { 'X-Admin-Key': ADMIN } })).status, 200);
      await C.push(fetch, base, c3, DIMI, member('nikolas'));
      assert.deepStrictEqual(Object.keys(await C.pull(fetch, base, c3)), [DIMI.id]);
    });
    await test('worker: Live logs go with the updates and only the admin reads them', async () => {
      logIds = await Admin.logsReachOnlyTheAdmin(base, ADMIN, 'LOGS-0001');
      await new Promise((r) => setTimeout(r, 2500));     // the alarm saves the lines of the one who could not join
    });
    await test('worker: a crew holds 16 members; one address adds at most 30 members an hour', async () => {
      const team = Array.from({ length: 17 }, () => C.newIdentity());
      const codes = [];
      for (let i = 0; i < 17; i++) {
        codes.push((await put(`${base}/crews/FULL-0001/members/${team[i].id}.json`,
          JSON.stringify(member(`P${i}`)), team[i].secret)).status);
      }
      assert.deepStrictEqual(codes, [...Array(16).fill(200), 409]);
      const more = [];
      for (let i = 0; i < 20; i++) {
        const who = C.newIdentity();
        more.push((await put(`${base}/crews/MORE-000${i % 2}/members/${who.id}.json`,
          JSON.stringify(member(`Q${i}`)), who.secret)).status);
      }
      assert.ok(more.includes(429), 'refused after 30 new members: ' + more.join(' '));
    });
  } finally {
    await stop(proc);
  }
  proc = await start(persist);
  try {
    await test('worker: after a restart the crews and their owners are still there', async () => {
      const got = await C.pull(fetch, base, 'FULL-0001');
      assert.strictEqual(Object.keys(got).length, 16);
      const r = await put(`${base}/crews/${code}/members/${ALEX.id}.json`, JSON.stringify(member('Thief')), EVE.secret);
      assert.strictEqual(r.status, 403);
    });
    await test('worker: after a restart the logs and the list of crews are still there', () =>
      Admin.logsKept(base, ADMIN, 'LOGS-0001', logIds));
    await test('worker: after a restart the feedback is still there', () => Admin.feedbackKept(base, ADMIN, 5));
    await test('worker: 10 wrong admin keys lock an address out', () => Admin.adminLockout(base, ADMIN));
    await test('worker: one address makes at most 10 crews an hour', async () => {
      const codes = [];
      for (let i = 0; i < 12; i++) {
        const who = C.newIdentity();
        const r = await put(`${base}/crews/N${String(i).padStart(3, '0')}-AAAA/members/${who.id}.json`,
          JSON.stringify(member('A')), who.secret);
        codes.push([r.status, (await r.json()).error]);
      }
      assert.ok(codes.filter(([c]) => c === 200).length <= 10);
      assert.deepStrictEqual(codes[11], [429, 'too many new crews from this address'], JSON.stringify(codes));
    });
  } finally {
    await stop(proc);
    fs.rmSync(persist, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
})();
