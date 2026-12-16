#!/usr/bin/env python3
"""Render the scoreboard widget outside the game, over a game screenshot, with a mock window.nfsu2Widget.

  python3 tools/preview.py BACKGROUND.png [OUTDIR]

Writes preview-<scene>.html and, with Chrome installed, preview-<scene>.png for three scenes: drift (mid-race),
final (the results card) and roam (free roam drift mode). The drift scene replays the banked drifts of the first
telemetry export (2026-12-15); the pending drift, the lost drift, place, laps, track name, personal best and team
record are made up for the picture.
"""
import json, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
W = ROOT / 'widget'

# Banked drifts of the export's race: (race clock in s, points). Race clock = export time - 8.74 s.
BANKS = [(2.30, 81), (19.44, 58151), (22.54, 5362), (25.36, 137), (27.46, 713), (36.94, 18284), (40.43, 58647),
         (51.23, 30519), (64.63, 50177), (68.17, 11235), (74.47, 38971), (85.74, 24506), (95.59, 39260),
         (102.40, 40048), (110.43, 19108), (133.08, 147521), (142.16, 11460), (167.79, 103815)]

MOCK = r"""
let NOW = 1000000; Date.now = () => NOW;
const KV = new Map(Object.entries(__KV__));
const L = {};
window.nfsu2Widget = {
  manifest: {}, settings: __SETTINGS__, hotkeys: {}, lang: 'el', kvLimit: 524288,
  on(ev, fn) { (L[ev] = L[ev] || []).push(fn);
    if (ev === 'layout') fn({ nfsu2: 'layout', width: 1920, height: 1080, dpr: 1, rect: [0, 0.0556, 1, 0.8889] });
    if (ev === 'car-info') fn({ nfsu2: 'car-info', carModel: 'SKYLINE', name: 'Nissan Skyline' });
    return () => {}; },
  asset: () => null, assetUrl: () => null,
  assetText: (p) => (p === 'records.json' ? __RECORDS__ : null),
  getKV: (k) => (KV.has(k) ? KV.get(k) : null), setKV: (k, v) => { KV.set(k, v); return true; }, kvBytes: () => 0,
  beep() {}, exportFile() {}, releaseFocus() {}, setInteractiveRects() { return true; }, observeInteractive() { return () => {}; },
};
const emit = (ev, m) => (L[ev] || []).forEach((f) => f(m));
"""

DRIVER = r"""
const SCENE = __SCENE__, BANKS = __BANKS__;
function car(o) {
  return { nfsu2: 'car', v: 1, time: o.t, dt: 1 / 30, car: true, carModel: 'SKYLINE', speed: 30, slipAngle: 0.5,
    district: o.district || '', drift: { on: !!o.driftOn },
    state: Object.assign({ world: true, race: true, roam: false, driving: true, countdown: false, finished: false,
      menu: false, network: true, replay: false }, o.state || {}),
    track: 4105,
    race: Object.assign({ kind: 'drift', name: 'City Lights', reverse: false, lap: 1, laps: 3, position: 2, racers: 5,
      raceTime: o.t, length: 2400, driftScore: 0, driftPending: 0, driftMultiplier: 0 }, o.race || {}),
    events: Object.assign({ resets: 0, impacts: 0, impactDv: 0, impactWith: 'none', raceFinishes: 0, finishTime: 0,
      finishPlace: 0 }, o.events || {}) };
}
function runRace(until, opt) {
  let score = 0, i = 0;
  emit('car', car({ t: 0, state: { countdown: true, driving: false } }));
  for (let t = 0; t <= until; t += 1 / 30) {
    NOW += 33;
    while (i < BANKS.length && BANKS[i][0] <= t) {
      if (opt.popLast && i === opt.popLast) break;
      score += BANKS[i][1]; i++;
    }
    const lap = 1 + Math.min(2, Math.floor(t / 60));
    let pending = 0, mult = 0;
    if (t > 58 && t < 60) { pending = Math.round((t - 58) * 6200); mult = 3; }        // a drift lost at 0:60
    if (opt.pendingAt && t > opt.pendingAt - 2.2) { pending = Math.round((t - opt.pendingAt + 2.2) * 10600); mult = 4; }
    const fin = opt.finishAt && t >= opt.finishAt;
    emit('car', car({ t, race: { driftScore: score, driftPending: pending, driftMultiplier: mult, lap },
      state: { finished: !!fin, menu: !!fin && t > opt.finishAt + 0.5 },
      events: fin ? { raceFinishes: 1, finishTime: opt.finishAt, finishPlace: 1 } : {} }));
  }
  return { score, i };
}
if (SCENE === 'drift') {
  const r = runRace(95.0, { popLast: 12, pendingAt: 95.0 });
  emit('settings', Object.assign({}, nfsu2Widget.settings, { pops: true }));
  setTimeout(() => {
    NOW += 33;
    emit('car', car({ t: 95.6, race: { driftScore: r.score + BANKS[12][1], lap: 2 } }));
    NOW += 33;
    emit('car', car({ t: 95.63, race: { driftScore: r.score + BANKS[12][1], driftPending: 23400, driftMultiplier: 4, lap: 2 } }));
  }, 1500);
} else if (SCENE === 'final') {
  runRace(170.5, { finishAt: 167.75 });
  NOW += 4000;
  emit('car', car({ t: 171, race: { driftScore: 657995, lap: 3 }, state: { finished: true, menu: true },
    events: { raceFinishes: 1, finishTime: 167.75, finishPlace: 1 } }));
} else {
  let score = 0;
  for (let t = 0; t < 40; t += 1 / 30) {
    NOW += 33;
    if (Math.abs(t - 12) < 0.017) score += 13664;
    if (Math.abs(t - 30) < 0.017) score += 29797;
    emit('car', car({ t, driftOn: true, district: 'Coal Harbor',
      state: { race: false, roam: true, network: false },
      race: { kind: 'none', name: '', laps: 0, racers: 0, position: 0, driftScore: score,
              driftPending: t > 37 ? 6200 : 0, driftMultiplier: t > 37 ? 3 : 0 } }));
  }
}
"""


def page(scene, background):
    html = (W / 'index.html').read_text()
    css = (W / 'style.css').read_text()
    pb_curve = [round(520000 * s / 180) for s in range(181)]
    kv = {'pb:4105|3|0': json.dumps({'v': 640000 if scene == 'final' else 520000, 'curve': pb_curve, 'car': 'Nissan Skyline'}),
          'roamBest': '20000'}
    settings = {'corner': 'mid-right', 'roamCorner': 'top-left', 'scale': 100, 'opacity': 78, 'accent': '#c8f088', 'pace': True,
                'pops': scene != 'drift', 'roam': True, 'races': False, 'finalCard': True}
    records = json.dumps([{'name': 'City Lights', 'laps': 3, 'holder': 'Dimitris', 'score': 702000}])
    mock = (MOCK.replace('__KV__', json.dumps(kv)).replace('__SETTINGS__', json.dumps(settings))
            .replace('__RECORDS__', json.dumps(records)))
    driver = DRIVER.replace('__SCENE__', json.dumps(scene)).replace('__BANKS__', json.dumps(BANKS))
    bg = f'<div style="position:fixed;inset:0;z-index:-1;background:#000 url(\'{background.as_uri()}\') center/cover"></div>'
    html = html.replace('<link rel="stylesheet" href="style.css">', f'<style>{css}</style>')
    html = html.replace('<script src="core.js"></script>',
                        f'<script>{mock}</script><script>{(ROOT / "core.js").read_text()}</script>')
    html = html.replace('<script src="main.js"></script>',
                        f'<script>{(W / "main.js").read_text()}</script><script>{driver}</script>')
    return html.replace('<body>', '<body>' + bg, 1)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    background = Path(sys.argv[1]).resolve()
    out = Path(sys.argv[2] if len(sys.argv) > 2 else ROOT / 'dist').resolve()
    out.mkdir(parents=True, exist_ok=True)
    chrome = shutil.which('google-chrome-stable') or shutil.which('google-chrome') or shutil.which('chromium')
    for scene in ('drift', 'final', 'roam'):
        f = out / f'preview-{scene}.html'
        f.write_text(page(scene, background))
        if chrome:
            png = out / f'preview-{scene}.png'
            subprocess.run([chrome, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1920,1080',
                            '--allow-file-access-from-files', '--virtual-time-budget=2600',
                            f'--screenshot={png}', f.as_uri()], check=True, capture_output=True, timeout=60)
            print(png)
        else:
            print(f)


if __name__ == '__main__':
    main()
