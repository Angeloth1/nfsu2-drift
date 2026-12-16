// A short check of a crew server that is up, after a deploy: node tests/smoke.js https://nfsu2-crew-test.….workers.dev
// It joins a new crew of its own with a random code, checks that the rules hold there, and leaves it, so that nothing
// of it stays on the server. Run by .github/workflows/pre-release.yml (test server) and release.yml (the real one).
'use strict';
const assert = require('assert');
const crypto = require('crypto');
const C = require('../crew.js');

const base = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^https?:\/\/[^/]+$/.test(base)) {
  console.error('usage: node tests/smoke.js https://crew-server');
  process.exit(2);
}
// Cloudflare refuses some clients' own User-Agent before the Worker sees the request (error 1010).
const get = (url, opts = {}) => fetch(url, { ...opts, headers: { 'User-Agent': 'nfsu2-crew-smoke', ...(opts.headers || {}) } });

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok  ', name); } catch (e) { process.exitCode = 1; console.log('FAIL', name); console.log(e); }
}

(async () => {
  const letters = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const code = 'SMK' + Array.from(crypto.randomBytes(5), (b) => letters[b % 32]).join('').replace(/^(.)(.{4})$/, '$1-$2');
  const A = C.newIdentity(), B = C.newIdentity();
  console.log(`${base}, crew ${code}`);

  await test('the server answers', async () => {
    const r = await get(base + '/');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(await r.json(), { ok: true });
  });
  try {
    await test('a member joins and is in the crew', async () => {
      await C.push(get, base, code, A, C.emptyMember('Smoke', Date.now()));
      const crew = await C.pull(get, base, code);
      assert.deepStrictEqual(Object.keys(crew), [A.id]);
      assert.strictEqual(crew[A.id].name, 'Smoke');
    });
    await test('nobody else changes that entry', async () => {
      await assert.rejects(C.push(get, base, code, { id: A.id, secret: B.secret }, C.emptyMember('Smoke', Date.now())));
      assert.strictEqual((await C.pull(get, base, code))[A.id].name, 'Smoke');
    });
    await test('nobody else takes that name', async () => {
      await assert.rejects(C.push(get, base, code, B, C.emptyMember('smoke', Date.now())), (e) => e.nameTaken);
    });
    await test('the crews and the Live logs need the admin key', async () => {
      for (const p of ['/admin/crews.json', `/crews/${code}/logs.json`]) {
        assert.strictEqual((await get(base + p)).status, 403, p);
      }
    });
  } finally {
    await test('the member leaves and the crew is empty again', async () => {
      await C.leave(get, base, code, A);
      assert.deepStrictEqual(Object.keys(await C.pull(get, base, code)), []);
    });
  }
  console.log(`\n${passed} passed`);
})();
