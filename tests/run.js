// Tests for core.js and format.js.  Run:  node tests/run.js [path/to/rig-telemetry.jsonl] [--write-sample]
// Synthetic cases always run. With a JSONL exported from Mods > Widgets, its race is replayed through the
// tracker as feed messages; with --write-sample that race's summary becomes sample.js (the options' test message).
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { DriftTracker, FINALIZE_MS } = require('../core.js');
const F = require('../format.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok  ', name); }
  catch (e) { console.log('FAIL', name); console.log(e.stack); process.exitCode = 1; }
}

// A minimal car message; override what a case needs.
function msg(o = {}) {
  return {
    nfsu2: 'car', v: 1, frame: o.frame || 0, time: o.time || 0, dt: o.dt ?? 1 / 60,
    state: { world: true, race: true, roam: false, driving: true, countdown: false, finished: false,
             network: false, replay: false, menu: false, ...(o.state || {}) },
    car: true, carModel: 'SKYLINE', speed: o.speed ?? 30, slipAngle: o.slip ?? 0, track: o.track ?? 4105,
    race: { kind: 'drift', name: 'Test Track', reverse: false, lap: 1, laps: 2, position: 1, racers: 3,
            raceTime: o.raceTime ?? o.time ?? 0, length: 3000, driftScore: 0, driftPending: 0, driftMultiplier: 0,
            ...(o.race || {}) },
    events: { resets: 0, impacts: 0, impactDv: 0, impactWith: 'none', raceFinishes: 0, finishTime: 0, finishPlace: 0,
              ...(o.events || {}) },
  };
}

// Drive a tracker through a list of [time, raceFields, extra] steps; returns all events.
function drive(steps, tr = new DriftTracker()) {
  const out = [];
  for (const [time, race, extra] of steps) {
    out.push(...tr.feed(msg({ time, race, ...(extra || {}) }), time * 1000));
  }
  return { out, tr };
}

test('a drift banked on the frame it ends is a bank, not a loss', () => {
  const { out, tr } = drive([
    [1, {}], [1.1, { driftPending: 500 }], [1.2, { driftPending: 1500 }],
    [1.3, { driftPending: 0, driftScore: 1500 }], [2.5, { driftScore: 1500 }],
  ]);
  assert.deepStrictEqual(out.filter((e) => e.type === 'race-drift').map((e) => e.points), [1500]);
  assert.strictEqual(tr.race.sc.lost.length, 0);
});

test('a drift banked a frame later is still a bank', () => {
  const { tr } = drive([
    [1, {}], [1.1, { driftPending: 800 }], [1.2, { driftPending: 0 }],
    [1.25, { driftScore: 2400 }], [2.5, { driftScore: 2400 }],
  ]);
  assert.strictEqual(tr.race.sc.banks.length, 1);
  assert.strictEqual(tr.race.sc.lost.length, 0);
});

test('a drift that ends without points is lost, with its peak pending', () => {
  const { tr } = drive([
    [1, {}], [1.1, { driftPending: 3000, driftMultiplier: 2 }], [1.2, { driftPending: 4200, driftMultiplier: 3 }],
    [1.3, { driftPending: 0 }], [1.5, {}], [2.0, {}],
  ]);
  assert.strictEqual(tr.race.sc.banks.length, 0);
  assert.deepStrictEqual(tr.race.sc.lost.map((l) => [l.points, l.mult]), [[4200, 3]]);
});

test('the bank frame still shows the banked points: they are not the start of the next drift', () => {
  // As recorded live: pending holds the drift on the frame the score banks it, is 0 on the next frame, and a new
  // drift starts below 1 point. Before the fix this showed as "+4,737" and then "lost 4,737".
  const { out } = drive([
    [1, {}], [1.1, { driftPending: 2000, driftMultiplier: 3 }], [1.5, { driftPending: 4678, driftMultiplier: 3 }],
    [1.6, { driftPending: 4737.46, driftScore: 4737, driftMultiplier: 3 }],
    [1.61, { driftPending: 0, driftScore: 4737, driftMultiplier: 3 }],
    [2.4, { driftPending: 0.998, driftScore: 4737, driftMultiplier: 3 }],
    [2.8, { driftPending: 0, driftScore: 4737, driftMultiplier: 3 }], [4, { driftScore: 4737 }],
  ]);
  assert.deepStrictEqual(out.filter((e) => e.type !== 'race-start').map((e) => [e.type, e.points]), [['race-drift', 4737]]);
});

test('a new drift right after a bank is followed, and lost if it never banks', () => {
  const { tr } = drive([
    [1, {}], [1.2, { driftPending: 5000 }], [1.3, { driftPending: 5000, driftScore: 5000 }],
    [1.6, { driftPending: 300, driftScore: 5000 }], [1.7, { driftPending: 900, driftScore: 5000 }],
    [2.4, { driftPending: 2600, driftScore: 5000, driftMultiplier: 2 }],
    [2.5, { driftPending: 0, driftScore: 5000 }], [3.5, { driftScore: 5000 }],
  ]);
  assert.strictEqual(tr.race.sc.banks.length, 1);
  assert.deepStrictEqual(tr.race.sc.lost.map((l) => l.points), [2600]);
});

test('a broken drift (multiplier back to 1, then pending 0) right after a bank is lost with its own points', () => {
  const { out } = drive([
    [1, {}], [1.2, { driftPending: 298637, driftScore: 298637, driftMultiplier: 5 }],
    [1.21, { driftPending: 0, driftScore: 298637, driftMultiplier: 5 }],
    [1.3, { driftPending: 6.2, driftScore: 298637, driftMultiplier: 5 }],
    [8.7, { driftPending: 36841.6, driftScore: 298637, driftMultiplier: 1 }],
    [8.72, { driftPending: 0, driftScore: 298637, driftMultiplier: 1 }], [10, { driftScore: 298637 }],
  ]);
  assert.deepStrictEqual(out.filter((e) => e.type !== 'race-start').map((e) => [e.type, e.points]),
    [['race-drift', 298637], ['race-lost', 36842]]);
});

test('the finish waits for the last drift, then sends one race-end', () => {
  const tr = new DriftTracker();
  const ev = [];
  const fin = { raceFinishes: 1, finishTime: 100.5, finishPlace: 2 };
  ev.push(...tr.feed(msg({ time: 1, race: { driftScore: 0 } }), 1000));
  ev.push(...tr.feed(msg({ time: 100, race: { driftScore: 5000 } }), 100000));
  ev.push(...tr.feed(msg({ time: 100.5, race: { driftScore: 5000, driftPending: 900 }, events: fin }), 100500));
  ev.push(...tr.feed(msg({ time: 100.6, race: { driftScore: 6800 }, events: fin }), 100600));
  ev.push(...tr.feed(msg({ time: 101, race: { driftScore: 6800 }, events: fin }), 100500 + FINALIZE_MS - 1));
  assert.strictEqual(ev.filter((e) => e.type === 'race-end').length, 0);
  ev.push(...tr.feed(msg({ time: 104, race: { driftScore: 6800 }, events: fin }), 100500 + FINALIZE_MS));
  ev.push(...tr.feed(msg({ time: 105, race: { driftScore: 6800 }, events: fin }), 200000));
  const ends = ev.filter((e) => e.type === 'race-end');
  assert.strictEqual(ends.length, 1);
  assert.strictEqual(ends[0].summary.score, 6800);
  assert.strictEqual(ends[0].summary.place, 2);
  assert.strictEqual(ends[0].summary.time, 100.5);
});

test('leaving the results within the wait still sends the race-end', () => {
  const tr = new DriftTracker();
  const fin = { raceFinishes: 1, finishTime: 50, finishPlace: 1 };
  tr.feed(msg({ time: 1 }), 1000);
  tr.feed(msg({ time: 50, race: { driftScore: 4000 }, events: fin }), 50000);
  const ev = tr.feed(msg({ time: 51, state: { race: false, roam: true }, race: { kind: 'none' }, events: fin }), 51000);
  assert.deepStrictEqual(ev.map((e) => e.type), ['race-end']);
  assert.strictEqual(ev[0].summary.score, 4000);
});

test('the place follows the ones still racing after the finish', () => {
  const tr = new DriftTracker();
  const fin = { raceFinishes: 1, finishTime: 90, finishPlace: 1 };
  const all = [];
  const at = (time, wall, race, extra) => all.push(...tr.feed(msg({ time, race: { driftScore: 9000, ...race }, events: fin,
    state: { finished: true, menu: true }, ...extra }), wall));
  tr.feed(msg({ time: 1, race: { position: 1, racers: 4 } }), 1000);
  at(90, 90000, { position: 1, racers: 4 });
  at(91, 91000, { position: 2, racers: 4 });                 // passed while the finish waits: no event of its own
  at(93, 93000 + FINALIZE_MS, { position: 2, racers: 4 });
  at(99, 99000 + FINALIZE_MS, { position: 3, racers: 4 });   // passed again on the results screen
  at(99.5, 99500 + FINALIZE_MS, { position: 3, racers: 4 });
  at(100, 100000 + FINALIZE_MS, { position: 0, racers: 4 }); // 0 means no place: ignored
  at(101, 101500 + FINALIZE_MS, { position: 3, racers: 4 }); // 3 held for 2.5 s: taken
  all.push(...tr.feed(msg({ time: 101, state: { race: false, roam: true }, race: { kind: 'none' }, events: fin }), 110000));
  assert.deepStrictEqual(all.map((e) => e.type).filter((t) => t !== 'race-drift'), ['race-end', 'race-place']);
  all.splice(0, all.findIndex((e) => e.type === 'race-end'));
  assert.strictEqual(all[0].summary.place, 2);
  assert.deepStrictEqual([all[1].was, all[1].place, all[1].racers], [2, 3, 4]);
});

test('a place that flickers on the results screen (1, 2, 1 within a second) does not change', () => {
  const tr = new DriftTracker();
  const fin = { raceFinishes: 1, finishTime: 90, finishPlace: 1 };
  const all = [];
  const at = (wall, position) => all.push(...tr.feed(msg({ time: wall / 1000, race: { driftScore: 9000, position, racers: 3 },
    events: fin, state: { finished: true, menu: true } }), wall));
  tr.feed(msg({ time: 1, race: { position: 1, racers: 3 } }), 1000);
  at(90000, 1); at(94000, 1); at(100000, 1); at(100300, 2); at(100700, 1); at(104000, 1); at(108000, 1);
  assert.deepStrictEqual(all.filter((e) => e.type.startsWith('race-') && e.type !== 'race-drift').map((e) => e.type), ['race-end']);
  assert.strictEqual(all.find((e) => e.type === 'race-end').summary.place, 1);
});

test('a circuit race keeps the place of its finish', () => {
  const tr = new DriftTracker();
  const fin = { raceFinishes: 1, finishTime: 80, finishPlace: 2 };
  const circuit = (position) => ({ kind: 'circuit', position, racers: 4 });
  tr.feed(msg({ time: 1, race: circuit(3) }), 1000);
  const ev = [];
  ev.push(...tr.feed(msg({ time: 80, race: circuit(2), events: fin }), 80000));
  ev.push(...tr.feed(msg({ time: 81, race: circuit(4), events: fin }), 80000 + FINALIZE_MS));
  ev.push(...tr.feed(msg({ time: 82, race: circuit(1), events: fin }), 90000));
  assert.deepStrictEqual(ev.map((e) => [e.type, e.summary && e.summary.place]), [['race-end', 2]]);
});

test('alone in an event the place does not move', () => {
  const tr = new DriftTracker();
  const fin = { raceFinishes: 1, finishTime: 50, finishPlace: 1 };
  tr.feed(msg({ time: 1, race: { racers: 1 } }), 1000);
  const ev = [];
  ev.push(...tr.feed(msg({ time: 50, race: { racers: 1, position: 1 }, events: fin }), 50000));
  ev.push(...tr.feed(msg({ time: 55, race: { racers: 1, position: 0 }, events: fin }), 50000 + FINALIZE_MS));
  assert.deepStrictEqual(ev.map((e) => [e.type, e.summary && e.summary.place]), [['race-end', 1]]);
});

test('leaving a race before the finish sends race-quit', () => {
  const tr = new DriftTracker();
  tr.feed(msg({ time: 1 }), 1000);
  tr.feed(msg({ time: 2, race: { driftScore: 3000 } }), 2000);
  const ev = tr.feed(msg({ time: 3, state: { race: false, roam: true }, race: { kind: 'none' } }), 3000);
  assert.deepStrictEqual(ev.map((e) => e.type), ['race-quit']);
  assert.strictEqual(ev[0].summary.finished, false);
});

test('walls and resets are counted from the event counters', () => {
  const { tr } = drive([
    [1, {}, { events: { impacts: 4, resets: 2 } }],
    [2, {}, { events: { impacts: 5, impactDv: 9, impactWith: 'wall', resets: 2 } }],
    [3, {}, { events: { impacts: 6, impactDv: 2, impactWith: 'wall', resets: 3 } }],
    [4, {}, { events: { impacts: 7, impactDv: 12, impactWith: 'car', resets: 3 } }],
  ]);
  assert.deepStrictEqual([tr.race.walls, tr.race.carHits, tr.race.resets], [1, 1, 1]);
});

test('free roam drifts are reported, the baseline resets with the score', () => {
  const roam = { state: { race: false, roam: true } };
  const { out } = drive([
    [1, { kind: 'none', driftScore: 1000 }, roam], [2, { kind: 'none', driftScore: 1600 }, roam],
    [3, { kind: 'none', driftScore: 0 }, roam], [4, { kind: 'none', driftScore: 900 }, roam],
  ]);
  assert.deepStrictEqual(out.filter((e) => e.type === 'roam-drift').map((e) => e.points), [600, 900]);
});

test('personal best comparison: drift by points, the rest by time', () => {
  assert.strictEqual(F.better({ kind: 'drift', score: 10 }, 9), true);
  assert.strictEqual(F.better({ kind: 'drift', score: 8 }, 9), false);
  assert.strictEqual(F.better({ kind: 'sprint', time: 80 }, 81), true);
  assert.strictEqual(F.better({ kind: 'sprint', time: 82 }, 81), false);
  assert.strictEqual(F.t(167.7515), '2:47.75');
});

// ---- Replay of a live recording by the extension (Live log > Καταγραφή) ----
// tests/fixtures/lighthouse-online.jsonl.gz: free roam, then an online drift race (Lighthouse, 1 lap, 6 racers).
// What the game showed: 8 drifts for 891,643, finished 1st, passed to 2nd on the results screen.
{
  const zlib = require('zlib');
  const rec = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'lighthouse-online.jsonl.gz')))
    .toString().trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const tr = new DriftTracker();
  const events = [];
  for (const f of rec) events.push(...tr.feed({ nfsu2: 'car', v: 1, ...f }, f.w));
  const race = events.slice(events.findIndex((e) => e.type === 'race-start'),
                            events.findIndex((e) => e.type === 'race-place') + 1);

  test('live race: 8 drifts, 891,643 points, the same as the game', () => {
    const end = race.find((e) => e.type === 'race-end').summary;
    assert.deepStrictEqual(race.filter((e) => e.type === 'race-drift').map((e) => e.points),
      [4737, 3889, 298637, 234250, 73781, 74387, 172201, 29761]);
    assert.strictEqual(end.score, 891643);
    assert.strictEqual(end.drifts, 8);
    assert.strictEqual(end.time, 168.01);
    assert.strictEqual(end.network, true);
  });
  test('live race: only the two broken drifts are lost, no banked drift counts as lost', () => {
    assert.deepStrictEqual(race.filter((e) => e.type === 'race-lost').map((e) => e.points), [695, 36842]);
    const banked = new Set(race.filter((e) => e.type === 'race-drift').map((e) => e.points));
    const all = events.filter((e) => e.type === 'race-lost' || e.type === 'roam-lost');
    assert.ok(all.every((e) => !banked.has(e.points)), 'a lost drift with the points of a banked one');
  });
  test('live race: 1st at the finish, 2nd once another racer passed on the results screen', () => {
    const end = race.find((e) => e.type === 'race-end').summary;
    assert.deepStrictEqual([end.place, end.racers], [1, 6]);
    const moved = race.find((e) => e.type === 'race-place');
    assert.deepStrictEqual([moved.was, moved.place, moved.racers], [1, 2, 6]);
  });
}

// tests/fixtures/city-lights-online-solo.jsonl.gz: two quick restarts, then an online run that the feed reports
// with no opponents (racers 1), after one nameless loading frame.
{
  const zlib = require('zlib');
  const rec = zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'city-lights-online-solo.jsonl.gz')))
    .toString().trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const tr = new DriftTracker();
  const events = [];
  for (const f of rec) events.push(...tr.feed({ nfsu2: 'car', v: 1, ...f }, f.w));
  const types = (t) => events.filter((e) => e.type === t);

  test('live: restarts in the countdown or in the first second are no quits, the loading frame no race', () => {
    assert.strictEqual(types('race-quit').length, 0);
    assert.deepStrictEqual(types('race-start').map((e) => [e.race.name, e.race.track]),
      [['City Lights', 4179], ['City Lights', 4179], ['City Lights', 4179]]);
  });
  test('live: the online run with no opponents in the feed, 14 drifts, 644,212, no place shown', () => {
    const ends = types('race-end');
    assert.strictEqual(ends.length, 1);
    const s = ends[0].summary;
    assert.deepStrictEqual([s.score, s.drifts, s.lost, s.network, s.racers], [644212, 14, 0, true, 1]);
    const text = JSON.stringify(F.raceEnd(s, { name: 'Alex', pb: 0, version: 't' }));
    assert.doesNotMatch(text, /1ος/);
  });
}

// ---- Replay of a real export (rig-telemetry JSONL from Mods > Widgets) ----
// The export has no pending points, event counters, track name or finish event, so they are filled in here:
// the finish is the first frame with progress >= 1, and a reset is a jump of 5–100 m that leaves the car standing
// (under 0.5 m/s; the bigger jumps are the moves to the grid and back to free roam).
function replay(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const head = lines[0], rows = lines.slice(1);
  assert.strictEqual(head.trace, 'rig-telemetry');
  const tr = new DriftTracker();
  tr.setCarInfo({ name: head.carInfo && head.carInfo.name });
  let resets = 0, finishes = 0, finishTime = 0, prev = null, wall = 0;
  const events = [];
  for (const r of rows) {
    const inRace = r.race_kind !== 'none';
    const jump = prev ? Math.hypot(r.pos[0] - prev.pos[0], r.pos[1] - prev.pos[1]) : 0;
    if (jump > 5 && jump < 100 && r.speed < 0.5) resets++;
    if (inRace && !finishes && r.race_progress >= 0.9999) { finishes = 1; finishTime = r.lap_time; }
    wall += Math.max(0, (r.dt || 0)) * 1000;
    const m = {
      nfsu2: 'car', v: 1, frame: r.frame, time: r.time, dt: r.dt,
      state: { world: true, race: inRace, roam: !inRace, driving: true, countdown: false, finished: !!finishes,
               network: false, replay: false, menu: false },
      car: true, carModel: r.car_model, speed: r.speed, slipAngle: r.slip_angle, track: inRace ? 4999 : 4000,
      race: { kind: r.race_kind, name: inRace ? '(replay)' : '', reverse: false, lap: r.lap, laps: inRace ? 1 : 0,
              position: 1, racers: 1, raceTime: r.lap_time, length: 0,
              driftScore: r.drift_score, driftPending: 0, driftMultiplier: 0 },
      events: { resets, impacts: 0, impactDv: 0, impactWith: 'none',
                raceFinishes: finishes, finishTime, finishPlace: finishes ? 1 : 0 },
    };
    events.push(...tr.feed(m, wall));
    prev = r;
  }
  return events;
}

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (file) {
  const events = replay(path.resolve(file));
  const ends = events.filter((e) => e.type === 'race-end');
  const roam = events.filter((e) => e.type === 'roam-drift').map((e) => e.points);
  test('replay: one race-end with the final score, all 18 drifts and the 5 resets', () => {
    assert.strictEqual(ends.length, 1);
    const s = ends[0].summary;
    assert.strictEqual(s.score, 657995);
    assert.strictEqual(s.drifts, 18);
    assert.strictEqual(s.best.points, 147521);
    assert.strictEqual(s.resets, 5);
    assert.strictEqual(s.time, 167.75);
  });
  test('replay: the 9 free-roam drifts before the race, best 13,664', () => {
    assert.strictEqual(roam.length, 9);
    assert.strictEqual(Math.max(...roam), 13664);
  });
  if (ends.length) {
    const s = ends[0].summary;
    console.log('\nsummary:', JSON.stringify({ ...s, driftList: `[${s.driftList.length} drifts]` }));
    const p = F.raceEnd({ ...s, name: 'City Lights' }, { name: 'Alex', pb: 640000, version: '0.1.0', when: '2026-12-15T22:41:34Z' });
    console.log('\ndiscord payload:', JSON.stringify(p, null, 1));
    if (args.includes('--write-sample')) {
      const sample = { ...s, name: 'City Lights', track: 4105 };
      fs.writeFileSync(path.join(__dirname, '..', 'sample.js'),
        '// The test message of the options page: the drift race of the first telemetry export (2026-12-15),\n' +
        '// written by `node tests/run.js <export.jsonl> --write-sample`. Track name and number are placeholders.\n' +
        `globalThis.NFSU2Sample = ${JSON.stringify(sample)};\n`);
      console.log('\nwrote sample.js');
    }
  }
}
console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
