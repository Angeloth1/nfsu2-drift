// The Live logs and the admin, checked the same way on both crew servers (tests/crew.js: crew_server.py,
// tests/worker.js: the Cloudflare Worker).
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const C = require('../crew.js');

// What the server keeps of the admin key (CREW_ADMIN_HASH, the Worker secret ADMIN_KEY_HASH).
const keyHash = (key) => crypto.createHash('sha256').update(key).digest('hex');

const adminGet = (base, p, key) => fetch(base + p, { headers: key ? { 'X-Admin-Key': key } : {} });

// Log lines go with an update; only the admin reads them; a player who cannot join still gets theirs through.
async function logsReachOnlyTheAdmin(base, ADMIN, code) {
  const A = C.newIdentity(), B = C.newIdentity(), now = Date.now();
  const lines = [{ t: now - 2000, text: 'Crew: ΣΦΑΛΜΑ με τον server (x)' },
                 { t: now - 1000, text: `hook https://discord.com/api/webhooks/123/abc, crews ZZZZ-9999 and ${code}\u0007` },
                 { t: now, text: 'x'.repeat(500) }];
  const m = C.emptyMember('Logger', now);
  const packed = C.packBody(m, lines, now, code);
  assert.strictEqual(packed.sent, 3);
  await C.push(fetch, base, code, A, m, packed.body);
  const m2 = C.emptyMember('logger', Date.now());
  await assert.rejects(C.push(fetch, base, code, B, m2, C.packBody(m2, [{ t: Date.now(), text: 'cannot join' }], Date.now(), code).body),
    (e) => e.nameTaken && e.status === 409);

  const p = `/crews/${code}/logs.json`;
  assert.strictEqual((await adminGet(base, p)).status, 403, 'no key');
  assert.strictEqual((await adminGet(base, p, 'y'.repeat(40))).status, 403, 'a wrong key');
  assert.strictEqual((await adminGet(base, p, keyHash(ADMIN))).status, 403, 'what the server keeps is not a key');
  const logs = await (await adminGet(base, p, ADMIN)).json();
  assert.deepStrictEqual(Object.keys(logs).sort(), [A.id, B.id].sort());
  const a = logs[A.id], texts = a.lines.map(([, x]) => x);
  assert.deepStrictEqual([a.name, a.member], ['Logger', true]);
  assert.strictEqual(texts[0], 'Crew: ΣΦΑΛΜΑ με τον server (x)');
  assert.ok(texts[1].includes('[webhook]') && !texts[1].includes('discord.com'), texts[1]);
  assert.ok(texts[1].includes('****-****') && texts[1].includes(code) && !texts[1].includes('\u0007'), texts[1]);
  assert.strictEqual(texts[2].length, 200);
  assert.ok(a.lines[0][0] >= 1500 && a.lines[0][0] < 15000, 'ms ago: ' + a.lines[0][0]);
  assert.deepStrictEqual([logs[B.id].lines.map(([, x]) => x), logs[B.id].member], [['cannot join'], false]);

  // Into someone else's log, nothing goes (the update itself is refused).
  await assert.rejects(C.push(fetch, base, code, { id: A.id, secret: B.secret }, m,
    C.packBody(m, [{ t: Date.now(), text: 'forged' }], Date.now(), code).body));
  const again = await (await adminGet(base, p, ADMIN)).json();
  assert.ok(!again[A.id].lines.some(([, x]) => x === 'forged'));

  const crews = await (await adminGet(base, '/admin/crews.json', ADMIN)).json();
  assert.deepStrictEqual([crews[code].members, crews[code].logs], [1, 2], JSON.stringify(crews));
  assert.strictEqual((await adminGet(base, '/admin/crews.json')).status, 403);
  return { A, B };
}

// The logs are still there after a restart.
async function logsKept(base, ADMIN, code, ids) {
  const logs = await (await adminGet(base, `/crews/${code}/logs.json`, ADMIN)).json();
  assert.deepStrictEqual(Object.keys(logs).sort(), [ids.A.id, ids.B.id].sort(), JSON.stringify(logs));
  assert.strictEqual(logs[ids.A.id].lines.length, 3);
  assert.ok(code in (await (await adminGet(base, '/admin/crews.json', ADMIN)).json()));
}

// 10 wrong admin keys in an hour lock an address out, even from the right key.
async function adminLockout(base, ADMIN) {
  let status = 0;
  for (let i = 0; i < 15 && status !== 429; i++) status = (await adminGet(base, '/admin/crews.json', 'z'.repeat(40))).status;
  assert.strictEqual(status, 429);
  assert.strictEqual((await adminGet(base, '/admin/crews.json', ADMIN)).status, 429, 'locked out, even with the right key');
}

// Leaving takes everything under the id, the entry and its Live log, so the admin page has nothing left of the
// player. Leaving again, or leaving a crew one never joined, is fine (the nuke asks every crew it knows). others: the
// ids already in this crew, which leave at the end: an empty crew is gone from the admin's list.
async function leaveTakesEverything(base, ADMIN, code, others = []) {
  const A = C.newIdentity(), B = C.newIdentity(), T = C.newIdentity();
  const with1 = (who, name, text) => {
    const m = C.emptyMember(name, Date.now());
    return C.push(fetch, base, code, who, m, C.packBody(m, [{ t: Date.now(), text }], Date.now(), code).body);
  };
  await with1(A, 'Leaver', 'hello');
  await with1(B, 'Stayer', 'still here');
  await assert.rejects(with1(T, 'stayer', 'cannot join'), (e) => e.nameTaken);      // a log, and no entry
  const p = `/crews/${code}/logs.json`;
  assert.deepStrictEqual(Object.keys(await (await adminGet(base, p, ADMIN)).json()).sort(), [A.id, B.id, T.id].sort());

  // "Download my data" first: each player gets their own entry and Live log, with the secret only.
  const mineA = await C.mine(fetch, base, code, A);
  assert.deepStrictEqual([mineA.member.name, mineA.member.claimed], ['Leaver', true]);
  assert.deepStrictEqual(mineA.log.lines.map(([, x]) => x), ['hello']);
  assert.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(mineA.log.lines[0][0]), mineA.log.lines[0][0]);
  const text = JSON.stringify(mineA);
  assert.ok(!text.includes('Stayer') && !text.includes('still here') && !text.includes(A.secret), text);
  const mineT = await C.mine(fetch, base, code, T);
  assert.deepStrictEqual([mineT.member, mineT.log.lines.map(([, x]) => x)], [null, ['cannot join']]);
  await assert.rejects(C.mine(fetch, base, code, { id: A.id, secret: B.secret }), (e) => e.status === 403);
  assert.strictEqual((await fetch(`${base}/crews/${code}/members/${A.id}.json`)).status, 401, 'no secret');
  assert.deepStrictEqual(await C.mine(fetch, base, 'NONE-0002', A), { member: null, log: null });

  await assert.rejects(C.leave(fetch, base, code, { id: A.id, secret: B.secret }), (e) => e.status === 403);
  await assert.rejects(C.leave(fetch, base, code, { id: T.id, secret: B.secret }), (e) => e.status === 403);
  await C.leave(fetch, base, code, A);
  await C.leave(fetch, base, code, T);
  assert.deepStrictEqual(Object.keys(await (await adminGet(base, p, ADMIN)).json()), [B.id]);
  assert.ok(!(A.id in (await C.pull(fetch, base, code))), 'the entry is gone');
  await C.leave(fetch, base, code, A);
  await C.leave(fetch, base, 'NONE-0001', A);

  for (const who of [B, ...others]) await C.leave(fetch, base, code, who);
  assert.deepStrictEqual(await C.pull(fetch, base, code), {});
  assert.ok(!(code in (await (await adminGet(base, '/admin/crews.json', ADMIN)).json())), 'the empty crew is gone');
}

// Feedback: kept without a name, an id or an address; only its text (lines kept, cut short) and the version.
const postFeedback = (base, body) => fetch(base + '/feedback', { method: 'POST',
  headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
async function feedbackReachesOnlyTheAdmin(base, ADMIN) {
  assert.strictEqual((await postFeedback(base, { text: ' \n ' })).status, 400);
  assert.strictEqual((await postFeedback(base, 'not json')).status, 400);
  assert.strictEqual((await postFeedback(base, { text: 'x'.repeat(9000) })).status, 413);
  assert.strictEqual((await postFeedback(base, { text: ` Πολλά αιτήματα\r\n\r\n\r\n\r\nτέλος\u0007${'y'.repeat(2000)}`,
    v: '0.8.0', name: 'Alex', id: 'abcdefgh' })).status, 200);
  assert.strictEqual((await postFeedback(base, { text: 'second', v: '<b>' })).status, 200);
  assert.strictEqual((await fetch(base + '/feedback')).status, 404);
  assert.strictEqual((await adminGet(base, '/admin/feedback.json')).status, 403);
  assert.strictEqual((await adminGet(base, '/admin/feedback.json', 'y'.repeat(40))).status, 403);
  const got = await (await adminGet(base, '/admin/feedback.json', ADMIN)).json();
  assert.deepStrictEqual(got.map((f) => [f.text.slice(0, 22), f.text.length, f.v]),
    [['second', 6, ''], ['Πολλά αιτήματα\n\nτέλος ', 1000, '0.8.0']]);
  assert.deepStrictEqual(Object.keys(got[1]).sort(), ['age', 'text', 'v']);
  assert.ok(got[1].age >= 0 && got[1].age < 15000);
  const more = [];
  for (let i = 0; i < 4; i++) more.push((await postFeedback(base, { text: 'more ' + i })).status);
  assert.deepStrictEqual(more, [200, 200, 200, 429], 'five an hour from one address');
}

// The feedback is still there after a restart.
async function feedbackKept(base, ADMIN, count) {
  const got = await (await adminGet(base, '/admin/feedback.json', ADMIN)).json();
  assert.strictEqual(got.length, count, JSON.stringify(got));
}

module.exports = { keyHash, logsReachOnlyTheAdmin, logsKept, adminLockout, leaveTakesEverything,
                   feedbackReachesOnlyTheAdmin, feedbackKept };
