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

module.exports = { keyHash, logsReachOnlyTheAdmin, logsKept, adminLockout };
