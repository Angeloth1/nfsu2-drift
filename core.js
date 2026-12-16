// Drift tracker: turns the game's read-only `car` feed messages into race and free-roam events.
// Pure logic with no browser APIs, so the same file runs as a content script and under Node for the tests.
(function (root) {
  'use strict';

  const FINALIZE_MS = 3000;  // after the finish, wait this long (wall clock) for the last drift to bank
  const LOST_WINDOW = 0.5;   // game seconds a finished drift has to show up in driftScore before it counts as lost
  const PLACE_STABLE_MS = 2000;   // a place after the finish counts once it holds this long (it can flicker 1-2-1)
  const MIN_QUIT_S = 3;       // race seconds: leaving before this (a restart, the countdown) is no quit worth telling
  const MIN_LOST = 100;      // points: every drift starts with pending under 10, and such a start that ends is no loss
  const HIT_DV = 6;          // m/s: smaller impacts are scrapes (the feed guide measured 6.4 m/s for a wall hit at 23 m/s)
  const EVENT_KINDS = new Set(['circuit', 'sprint', 'drag', 'drift', 'streetx', 'url']);

  function newScorer(score) {
    return {
      lastScore: score, prevPending: 0, peakPending: 0, peakMult: 0,
      driftStart: null, cand: null, bankedAt: -1e9,
      banks: [], lost: [], driftTime: 0, slipTime: 0,
    };
  }

  // One step of drift scoring; returns the bank or loss that happened on this message, if any.
  function scoreStep(sc, m, at) {
    const r = m.race || {};
    const s = r.driftScore || 0, mult = r.driftMultiplier || 0;
    let p = r.driftPending || 0;
    const t = m.time || 0;
    const out = [];
    if (sc.cand && t < sc.cand.t) sc.cand = null;            // clock went back (restart, new world)
    // On the frame of a bank driftPending still holds the banked points and drops to 0 on the next one (recorded
    // live, 2026-12-16). Those points belong to the drift just banked, not to the next one.
    let banked = false;
    if (s > sc.lastScore) {
      banked = true;
      const dur = sc.driftStart == null ? 0 : Math.max(0, t - sc.driftStart);
      const b = { points: s - sc.lastScore, at, dur: round2(dur), mult: sc.peakMult || mult, lap: r.lap || 0 };
      sc.banks.push(b); out.push({ bank: b });
      sc.cand = null; sc.bankedAt = t; sc.driftStart = null; sc.peakPending = 0; sc.peakMult = 0;
    } else if (s < sc.lastScore) {
      sc.cand = null;                                        // score was reset: new baseline, nothing to count
    }
    sc.lastScore = s;
    if (banked) p = 0;
    if (p > 0) {
      if (sc.driftStart == null) sc.driftStart = t;
      sc.peakPending = Math.max(sc.peakPending, p);
      sc.peakMult = Math.max(sc.peakMult, mult);
      sc.driftTime += m.dt || 0;
      sc.slipTime += Math.abs(m.slipAngle || 0) * (m.dt || 0);
    } else if (sc.prevPending > 0) {
      if (t - sc.bankedAt > LOST_WINDOW) {
        sc.cand = { pending: sc.peakPending || sc.prevPending, mult: sc.peakMult, t, at,
                    dur: round2(sc.driftStart == null ? 0 : t - sc.driftStart), lap: r.lap || 0 };
      } else {
        sc.driftStart = null; sc.peakPending = 0; sc.peakMult = 0;   // ended right after a bank: nothing to carry
      }
    }
    if (sc.cand && t - sc.cand.t > LOST_WINDOW) {
      const l = { points: Math.round(sc.cand.pending), at: sc.cand.at, dur: sc.cand.dur, mult: sc.cand.mult,
                  lap: sc.cand.lap };
      if (l.points >= MIN_LOST) { sc.lost.push(l); out.push({ lost: l }); }
      sc.cand = null; sc.driftStart = null; sc.peakPending = 0; sc.peakMult = 0;
    }
    sc.prevPending = p;
    return out;
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  class DriftTracker {
    constructor() {
      this.race = null;      // the event being driven, or the finished one until the player leaves it
      this.roam = null;      // free-roam drift scorer
      this.carInfo = null;
      this.last = null;      // previous message, for the event counters
    }

    setCarInfo(ci) { this.carInfo = ci; }

    // Feed one `car` message. nowMs is wall-clock milliseconds (Date.now() in the browser).
    feed(m, nowMs) {
      const ev = [];
      if (!m || m.nfsu2 !== 'car' || !m.state) return ev;
      if (m.state.replay) return ev;
      const st = m.state, r = m.race || {}, e = m.events || {};
      const inEvent = !!st.race && EVENT_KINDS.has(r.kind);

      // Leaving an event. A finish still waiting for its last drift is sent now.
      if (this.race && !inEvent) {
        const rc = this.race;
        if (rc.finished && !rc.done) ev.push({ type: 'race-end', summary: this.summary(rc, this.last || m) });
        else if (!rc.finished && rc.started && (rc.lastRaceTime >= MIN_QUIT_S || rc.sc.lastScore > rc.sc0)) {
          ev.push({ type: 'race-quit', summary: this.summary(rc, this.last || m) });
        }
        this.race = null;
      }
      // A finished event that starts again (Restart from the results) counts as a new one.
      if (this.race && this.race.finished && st.countdown) {
        if (!this.race.done) ev.push({ type: 'race-end', summary: this.summary(this.race, this.last || m) });
        this.race = null;
      }
      // An event restarted mid-way: its clock jumps back to the start.
      if (this.race && !this.race.finished && this.race.started && (r.raceTime || 0) + 2 < this.race.lastRaceTime) {
        this.race = null;
      }

      // An event starts once it has a name or a track: the game can show one frame of an event with neither
      // while it loads an online race (recorded live, 2026-12-16).
      if (inEvent && !this.race && (r.name || m.track)) this.race = this.newRace(m);
      const rc = this.race;

      // After the finish the others are still racing, and in a drift event they can pass the player's score: when
      // race.position moves after the finish, the place follows it until the player leaves the event. Before the
      // race-end it only goes into the summary; after it, a race-place event says what changed.
      // A position is taken once it has held for PLACE_STABLE_MS: on the results screen it can flicker (recorded
      // live: 1, 2, 1 within a second).
      if (rc && rc.finished && rc.kind === 'drift' && (r.racers || 0) > 1 && (r.position || 0) > 0) {
        if (r.position !== rc.posSeen) {
          rc.posSeen = r.position; rc.posSince = nowMs;
        } else if (nowMs - rc.posSince >= PLACE_STABLE_MS) {
          if (r.position !== rc.posAtFinish) rc.posMoved = true;
          if (rc.posMoved && r.position !== rc.place) {
            const was = rc.place;
            rc.place = r.position;
            rc.racers = r.racers;
            if (rc.done) ev.push({ type: 'race-place', race: rc.name, place: rc.place, was, racers: rc.racers });
          }
        }
      }

      if (rc && !rc.done) {
        rc.lastRaceTime = r.raceTime || 0;
        if (!rc.started && (st.countdown || st.driving)) {
          rc.started = true;
          Object.assign(rc, this.eventFacts(m));
          ev.push({ type: 'race-start', race: this.eventFacts(m) });
        }
        for (const x of scoreStep(rc.sc, m, round2(r.raceTime || 0))) {
          if (x.bank) ev.push({ type: 'race-drift', race: rc.name, ...x.bank });
          if (x.lost) ev.push({ type: 'race-lost', race: rc.name, ...x.lost });
        }
        this.countEvents(rc, m);
        if (st.driving) rc.topSpeed = Math.max(rc.topSpeed, (m.speed || 0) * 3.6);
        if ((r.lap || 0) > rc.lap) {
          if (rc.lap > 0) rc.lapScores.push(rc.sc.lastScore);
          rc.lap = r.lap;
        }
        if (!rc.finished && (e.raceFinishes || 0) > rc.finishesAtStart) {
          rc.finished = true;
          rc.finishWall = nowMs;
          rc.place = e.finishPlace || r.position || 0;
          rc.posAtFinish = r.position || 0;
          rc.posSeen = r.position || 0; rc.posSince = nowMs; rc.posMoved = false;
          rc.finishTime = e.finishTime || r.raceTime || 0;
          rc.racers = r.racers || rc.racers;
        }
        if (rc.finished && nowMs - rc.finishWall >= FINALIZE_MS) {
          rc.done = true;
          ev.push({ type: 'race-end', summary: this.summary(rc, m) });
        }
      }

      // Free roam's drift mode banks into the same driftScore.
      if (!inEvent && st.roam && m.car) {
        if (!this.roam) this.roam = newScorer(r.driftScore || 0);
        for (const x of scoreStep(this.roam, m, round2(m.time || 0))) {
          if (x.bank) ev.push({ type: 'roam-drift', points: x.bank.points, dur: x.bank.dur, mult: x.bank.mult,
                                car: m.carModel || '', carName: (this.carInfo && this.carInfo.name) || '',
                                district: m.district || '', map: m.map || '' });
          if (x.lost) ev.push({ type: 'roam-lost', points: x.lost.points, dur: x.lost.dur, mult: x.lost.mult });
        }
      } else if (inEvent) {
        this.roam = null;    // a new baseline when the player is back in free roam
      }

      this.last = m;
      return ev;
    }

    // Call when no message arrived for a while (the page stopped posting): finishes a race waiting to finalize.
    tick(nowMs) {
      const rc = this.race;
      if (rc && rc.finished && !rc.done && nowMs - rc.finishWall >= FINALIZE_MS && this.last) {
        rc.done = true;
        return [{ type: 'race-end', summary: this.summary(rc, this.last) }];
      }
      return [];
    }

    newRace(m) {
      const r = m.race || {}, e = m.events || {};
      return {
        started: false, finished: false, done: false,
        ...this.eventFacts(m),
        sc: newScorer(r.driftScore || 0), sc0: r.driftScore || 0,
        finishesAtStart: e.raceFinishes || 0,
        resets0: e.resets || 0, impacts0: e.impacts || 0,
        resets: 0, walls: 0, carHits: 0, otherHits: 0,
        topSpeed: 0, lap: 0, lapScores: [], lastRaceTime: r.raceTime || 0,
        place: 0, finishTime: 0, finishWall: 0,
      };
    }

    eventFacts(m) {
      const r = m.race || {};
      return {
        kind: r.kind || '', name: r.name || '', track: m.track || 0, reverse: !!r.reverse,
        laps: r.laps || 0, length: r.length || 0, racers: r.racers || 0, network: !!(m.state && m.state.network),
        car: m.carModel || '', carName: (this.carInfo && this.carInfo.name) || '',
      };
    }

    countEvents(rc, m) {
      const e = m.events || {}, p = (this.last && this.last.events) || null;
      rc.resets = Math.max(0, (e.resets || 0) - rc.resets0);
      if (p && (e.impacts || 0) > (p.impacts || 0) && (e.impactDv || 0) >= HIT_DV) {
        const n = (e.impacts || 0) - (p.impacts || 0);
        if (e.impactWith === 'wall') rc.walls += n;
        else if (e.impactWith === 'car') rc.carHits += n;
        else rc.otherHits += n;
      }
    }

    summary(rc, m) {
      const sc = rc.sc;
      const pts = sc.banks.map((b) => b.points).sort((a, b) => b - a);
      const score = sc.lastScore;
      const top3 = pts.slice(0, 3).reduce((a, b) => a + b, 0);
      const best = sc.banks.reduce((a, b) => (b.points > (a ? a.points : -1) ? b : a), null);
      const raceTime = rc.finishTime || (m.race && m.race.raceTime) || 0;
      const lapScores = rc.lapScores.slice();
      if (rc.lap > 0) lapScores.push(score);
      return {
        v: 1,
        kind: rc.kind, name: rc.name, track: rc.track, reverse: rc.reverse, laps: rc.laps, length: rc.length,
        network: rc.network, racers: rc.racers, car: rc.car, carName: rc.carName || (this.carInfo && this.carInfo.name) || '',
        finished: rc.finished, place: rc.place, time: round2(raceTime),
        score,
        drifts: sc.banks.length,
        best: best ? { points: best.points, at: best.at, lap: best.lap } : null,
        top3Share: score > 0 ? round2(top3 / score) : 0,
        lost: sc.lost.length,
        lostPoints: sc.lost.reduce((a, l) => a + l.points, 0),
        maxMult: sc.banks.concat(sc.lost).reduce((a, b) => Math.max(a, b.mult || 0), 0),
        driftShare: raceTime > 0 ? round2(Math.min(1, sc.driftTime / raceTime)) : 0,
        avgSlipDeg: sc.driftTime > 0 ? Math.round((sc.slipTime / sc.driftTime) * 180 / Math.PI) : 0,
        resets: rc.resets, walls: rc.walls, carHits: rc.carHits,
        topSpeedKmh: Math.round(rc.topSpeed),
        lapScores: lapScores.map((s, i) => s - (i ? lapScores[i - 1] : 0)),
        driftList: sc.banks.map((b) => [b.points, b.at, b.dur, b.lap]),
        lostList: sc.lost.map((l) => [l.points, l.at, l.dur, l.lap]),
      };
    }
  }

  const api = { DriftTracker, FINALIZE_MS, LOST_WINDOW, HIT_DV };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NFSU2Drift = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
