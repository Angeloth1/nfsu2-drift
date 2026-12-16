// The install tutorial's timeline, shared by the picture (film.html) and the music (music.js): scenes start on bars
// of the music, and the sounds of the picture (clicks, typing, whooshes) fall where the picture has them.
(function (root) {
  const BPM = 128, BEAT = 60 / BPM, BAR = 4 * BEAT, FPS = 30;
  const at = (bar) => bar * BAR;
  // id, first bar, bars, step number (0 = none)
  const SCENES = [
    ['intro', 0, 4, 0],
    ['download', 4, 6, 1],
    ['devmode', 10, 6, 2],
    ['unpacked', 16, 6, 3],
    ['settings', 22, 10, 4],
    ['widget', 32, 6, 5],
    ['finish', 38, 8, 0],
    ['outro', 46, 2, 0],
  ].map(([id, bar, bars, step]) => ({ id, bar, bars, step, t0: at(bar), t1: at(bar + bars) }));
  const END = SCENES[SCENES.length - 1].t1;

  // Moments inside the scenes, in seconds from the start of the video.
  const s = Object.fromEntries(SCENES.map((x) => [x.id, x.t0]));
  const CUES = {
    // the address typed into the browser
    urlType: [s.devmode + 0.9, 1.0],
    devClick: s.devmode + 5.4,
    loadClick: s.unpacked + 1.9,
    folderPick: s.unpacked + 4.4,
    folderOk: s.unpacked + 5.4,
    // the settings: [start, seconds] of each field typed in, then Save
    typeName: [s.settings + 1.6, 0.9],
    typePass: [s.settings + 4.3, 1.0],
    typeCode: [s.settings + 7.2, 2.0],
    newCrew: s.settings + 10.3,
    saveClick: s.settings + 14.0,
    widgetSteps: [s.widget + 1.0, 0.75],          // the path to Add widget, one chip after another
    finishSwap: s.finish + 7.5,                   // from the race to free roam
  };
  // Every sound of the picture: [time, kind]
  const SOUNDS = [];
  for (const x of SCENES.slice(1)) SOUNDS.push([x.t0 - 0.28, 'whoosh']);
  const typing = ([t, d], n) => { for (let i = 0; i < n; i++) SOUNDS.push([t + (d * i) / Math.max(1, n - 1), 'key']); };
  typing(CUES.urlType, 19);
  typing(CUES.typeName, 4);
  typing(CUES.typePass, 8);
  typing(CUES.typeCode, 9);
  for (const t of [CUES.devClick, CUES.loadClick, CUES.folderOk, CUES.saveClick]) SOUNDS.push([t, 'click']);
  for (let i = 0; i < 5; i++) SOUNDS.push([CUES.widgetSteps[0] + i * CUES.widgetSteps[1], 'tick']);
  SOUNDS.push([s.download, 'impact'], [s.finish, 'impact'], [CUES.finishSwap, 'tick']);
  SOUNDS.sort((a, b) => a[0] - b[0]);

  const T = { BPM, BEAT, BAR, FPS, SCENES, END, CUES, SOUNDS };
  if (typeof module !== 'undefined') module.exports = T; else root.TIMELINE = T;
})(this);
