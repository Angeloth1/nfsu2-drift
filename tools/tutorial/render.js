// The install tutorial, from film.html to an MP4: node tools/tutorial/render.js [--stills 3,12.5,…]
// Needs the pictures of capture.js and game_scene.py, and the music of music.js, in dist/tutorial/.
// Every frame is drawn by render(t) in headless Chrome and piped to ffmpeg with the music:
// dist/tutorial/nfsu2-drift-install.mp4. With --stills, only those moments, as PNGs in dist/tutorial/stills/.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { start, sleep } = require('./chrome.js');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'dist', 'tutorial');
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };

(async () => {
  const shots = JSON.parse(fs.readFileSync(path.join(OUT, 'shots.json'), 'utf8'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorial-render-'));
  const cdp = start({ profile: tmp });
  let ff = null;
  try {
    await sleep(800);
    const { sessionId } = await cdp.open('file://' + path.join(__dirname, 'film.html'));
    await sleep(1200);
    const info = await cdp.eval(sessionId, `init(${JSON.stringify(shots)})`);
    if (!info || !info.frames) throw new Error('the film did not start: ' + JSON.stringify(info));
    const shot = async (format) => Buffer.from((await cdp('Page.captureScreenshot',
      { format, quality: format === 'jpeg' ? 92 : undefined, optimizeForSpeed: format === 'jpeg' }, sessionId)).data, 'base64');

    const stills = arg('--stills');
    if (stills) {
      const dir = path.join(OUT, 'stills');
      fs.mkdirSync(dir, { recursive: true });
      for (const t of stills.split(',').map(Number)) {
        const id = await cdp.eval(sessionId, `render(${t})`);
        fs.writeFileSync(path.join(dir, `t${t.toFixed(2)}.png`), await shot('png'));
        console.log(t, id);
      }
      return;
    }

    const music = path.join(OUT, 'music.wav'), mp4 = path.join(OUT, 'nfsu2-drift-install.mp4');
    const part = mp4.replace(/\.mp4$/, '.part.mp4');           // the finished file appears only when it is whole
    ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(info.fps), '-c:v', 'mjpeg', '-i', '-',
      '-i', music, '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'slow', '-crf', '19', '-pix_fmt', 'yuv420p',
      '-tune', 'animation', '-c:a', 'aac', '-b:a', '192k', '-t', String(info.end), '-movflags', '+faststart', part],
      { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((res, rej) => ff.on('exit', (c) => (c ? rej(new Error('ffmpeg exit ' + c)) : res())));
    const t0 = Date.now();
    for (let f = 0; f < info.frames; f++) {
      await cdp.eval(sessionId, `render(${f / info.fps})`);
      const img = await shot('jpeg');
      if (!ff.stdin.write(img)) await new Promise((r) => ff.stdin.once('drain', r));
      if (f % 150 === 0) console.log(`frame ${f}/${info.frames}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    ff.stdin.end();
    await done;
    fs.renameSync(part, mp4);
    console.log(mp4);
  } finally {
    cdp.close();
    await sleep(400);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
