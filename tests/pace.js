// How many requests one player's extension makes in an hour of play: node tests/pace.js
// The extension's own decision (crew.js: Crew.due, Crew.eventKey) is driven as background.js drives it: once per
// tick of the game page (every 5 s), with the board of the last answer. The hour is made up the same way each time:
// 3-lap drift races of 3 minutes (a lap a minute, a new best at each finish), with a minute in the menus between
// them, or free roam (with no new best in the hour: each one is a request more), or the menus. Prints the table
// and checks it against the limits below.
'use strict';
const assert = require('assert');
const C = require('../crew.js');

const TICK = 5000, HOUR = 3600 * 1000;

// This player's state at time t (ms) in an hour of the given kind.
function mine(kind, t) {
  if (kind === 'roam') return { mode: 'roam', district: 'Coal Harbor' };
  if (kind === 'menu') return { mode: 'idle' };
  const cycle = 4 * 60000, i = Math.floor(t / cycle), x = t % cycle;       // a race of 3 min, a minute in the menus
  if (x >= 3 * 60000) return { mode: 'idle' };
  return { mode: 'race', kind: 'drift', track: 4105, name: 'City Lights', laps: 3, lap: 1 + Math.floor(x / 60000),
           score: Math.floor(x / 10), finished: false, network: false, started: i * cycle };
}
// The others on the board: [] (alone) or their modes for the hour.
const board = (others) => ({ playing: [{ name: 'me', me: true, mode: 'race' },
  ...others.map((mode, i) => ({ name: 'p' + i, me: false, mode }))] });

function hour(kind, others, pace = C.PACE) {
  let last = 0, lastEvent = '', lastBest = -1, n = 0;
  for (let t = 0; t < HOUR; t += TICK) {
    const now = mine(kind, t), ev = C.eventKey(now);
    const race = Math.floor(t / (4 * 60000));
    const finishedRace = kind === 'race' && t % (4 * 60000) >= 3 * 60000 ? race : -1;
    const lasting = finishedRace >= 0 && finishedRace !== lastBest;          // a best kept at each finish
    const ask = C.due({ last, board: board(others), now, event: ev !== lastEvent, lasting, errors: 0 }, pace, t + 1);
    if (ask) { n++; last = t + 1; lastEvent = ev; if (lasting) lastBest = finishedRace; }
  }
  return n;
}

// A server that does not answer: how many tries in an hour (30 s, 60 s, then every 2 minutes).
function down() {
  let last = 0, errors = 0, n = 0;
  for (let t = 0; t < HOUR; t += TICK) {
    if (C.due({ last, board: null, now: { mode: 'race' }, event: false, lasting: true, errors }, C.PACE, t + 1)) {
      n++; last = t + 1; errors++;
    }
  }
  return n;
}

const rows = [
  ['0.6.5: every 5 s, whatever happens', 720, 720],
  ['alone in the crew, racing', hour('race', []), 120],
  ['alone in the crew, free roam', hour('roam', []), 110],
  ['alone in the crew, in the menus', hour('menu', []), 110],
  ['3 others online in the menus, racing', hour('race', ['idle', 'idle', 'idle']), 230],
  ['3 others online racing, racing too', hour('race', ['race', 'race', 'race']), 260],
  ['3 others online racing, in the menus', hour('menu', ['race', 'race', 'race']), 260],
  ['3 others in free roam, free roam too', hour('roam', ['roam', 'roam', 'roam']), 200],
  ['the server does not answer', down(), 40],
];
console.log('requests in an hour of play, per player (Cloudflare Free plan: 100,000 a day for everyone)');
for (const [what, n, max] of rows) {
  console.log(`  ${String(n).padStart(4)}  ${(100 * n / 720).toFixed(0).padStart(3)} %  ${what}`);
  assert.ok(n <= max, `${what}: ${n} > ${max}`);
}
// The heartbeat must keep a player online for the others, 0.6.5 extensions included (45 s on their side).
assert.ok(C.PACE.rest + TICK < C.ONLINE_MS, 'the heartbeat and a tick fit in 45 s');
// The two servers start from the extension's pace (each sends its own; this keeps them the same).
const fs = require('fs'), path = require('path');
const literal = (file, re) => {
  const m = re.exec(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'));
  assert.ok(m, `no PACE in ${file}`);
  return JSON.parse(m[1].replace(/'/g, '"').replace(/(\w+):/g, '"$1":'));
};
assert.deepStrictEqual(literal('server/cloudflare/worker.js', /^const PACE = (\{[^}]*\});/m), C.PACE, 'worker.js PACE');
assert.deepStrictEqual(literal('server/crew_server.py', /^PACE = (\{[^}]*\})/m), C.PACE, 'crew_server.py PACE');
// A pace from the server is kept within bounds, and online always outlasts the heartbeat.
assert.deepStrictEqual(C.cleanPace({ race: 1, rest: 90000, online: 1000, x: 5 }),
  { race: 5000, roam: 20000, rest: 90000, online: 100000 });
assert.deepStrictEqual(C.cleanPace('nonsense'), C.PACE);
console.log('ok');
