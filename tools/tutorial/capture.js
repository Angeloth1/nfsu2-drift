// The pictures of the install tutorial: node tools/tutorial/capture.js
// Into dist/tutorial/: bg.png (an original night street), ext-off.png / ext-on.png / ext-loaded.png
// (chrome://extensions in Greek: developer mode off, on, the extension loaded), opt-*.png (its settings while a
// player types in them, and after Save), and shots.json (the files, and where the buttons and fields are in each).
// The extension is the built zip in dist/ (python3 tools/build.py --crew-server …), pointed at a crew server of its
// own (server/crew_server.py on this computer, no file), so that the made-up player of the video joins no real crew.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync, spawn } = require('child_process');
const { start, box, sleep } = require('./chrome.js');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'dist', 'tutorial');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
const PORT = 8789;                                     // e2e uses 8788, a real test server 8787

const TOOLBAR = "document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot";

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const f of fs.readdirSync(OUT)) if (/^(ext-|opt-).*\.png$/.test(f)) fs.unlinkSync(path.join(OUT, f));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tutorial-'));
  const ext = path.join(tmp, 'nfsu2-drift');
  execFileSync('unzip', ['-q', path.join(ROOT, 'dist', `nfsu2-drift-reporter-${VERSION}.zip`), '-d', ext]);
  const cfgFile = path.join(ext, 'config.js');
  fs.writeFileSync(cfgFile, fs.readFileSync(cfgFile, 'utf8').replace(/CREW_SERVER: '[^']*'/, `CREW_SERVER: 'http://127.0.0.1:${PORT}'`));
  const manFile = path.join(ext, 'manifest.json');
  const man = JSON.parse(fs.readFileSync(manFile, 'utf8'));
  man.host_permissions.push('http://127.0.0.1/*');
  fs.writeFileSync(manFile, JSON.stringify(man));
  const server = spawn('python3', [path.join(ROOT, 'server', 'crew_server.py'), '--host', '127.0.0.1', '--port', String(PORT),
    '--file', ''], { stdio: 'ignore' });
  const cdp = start({ profile: path.join(tmp, 'profile'), lang: 'el' });
  const shots = { version: VERSION, ext: {}, opt: [] };
  try {
    await sleep(1000);
    let t = await cdp.open('file://' + path.join(__dirname, 'bg.html'));
    await sleep(800);
    await cdp.shot(t.sessionId, path.join(OUT, 'bg.png'));

    // chrome://extensions: developer mode off, then on, then the extension loaded (Load unpacked).
    t = await cdp.open('chrome://extensions');
    await sleep(2000);
    await cdp.shot(t.sessionId, path.join(OUT, 'ext-off.png'));
    shots.ext.devMode = await box(cdp, t.sessionId, { id: 'devMode' });
    await cdp.eval(t.sessionId, `${TOOLBAR}.querySelector('#devMode').click()`);
    await sleep(1200);
    await cdp.shot(t.sessionId, path.join(OUT, 'ext-on.png'));
    shots.ext.loadUnpacked = await box(cdp, t.sessionId, { id: 'loadUnpacked' });
    const { id } = await cdp('Extensions.loadUnpacked', { path: ext });
    await sleep(2000);
    await cdp('Target.activateTarget', { targetId: t.targetId });
    await sleep(500);
    await cdp.shot(t.sessionId, path.join(OUT, 'ext-loaded.png'));
    shots.ext.card = await box(cdp, t.sessionId, { tag: 'extensions-item' });

    // The settings, typed in letter by letter, then saved.
    t = await cdp.open(`chrome-extension://${id}/options.html`);
    await sleep(1500);
    let n = 0;
    const snap = async (what) => {
      await sleep(120);
      const { cssContentSize } = await cdp('Page.getLayoutMetrics', {}, t.sessionId);
      const height = Math.ceil(cssContentSize.height);
      const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: 1920, height, scale: 1 } }, t.sessionId);
      const file = `opt-${String(n++).padStart(2, '0')}.png`;
      fs.writeFileSync(path.join(OUT, file), Buffer.from(data, 'base64'));
      const s = { file, what, height };
      for (const k of ['welcome', 'name', 'crewPassword', 'crewCode', 'newCrew', 'save', 'msg', 'loginState']) {
        s[k] = await box(cdp, t.sessionId, { id: k });
      }
      shots.opt.push(s);
    };
    const type = async (field, text, every = 1) => {
      await cdp.eval(t.sessionId, `document.getElementById('${field}').focus()`);
      for (let i = 0; i < text.length; i++) {
        await cdp('Input.insertText', { text: text[i] }, t.sessionId);
        if ((i + 1) % every === 0 || i === text.length - 1) await snap(field);
      }
    };
    await snap('start');
    await type('name', 'Alex');
    await type('crewPassword', 'nightrun', 2);
    await type('crewCode', '7K2Q-M9XD');
    await cdp.eval(t.sessionId, "document.activeElement.blur(); document.getElementById('save').click()");
    await sleep(2500);
    await snap('saved');

    fs.writeFileSync(path.join(OUT, 'shots.json'), JSON.stringify(shots, null, 1));
    console.log(`${shots.opt.length} settings pictures; devMode ${JSON.stringify(shots.ext.devMode)} card ${JSON.stringify(shots.ext.card)}`);
    console.log('saved:', JSON.stringify(shots.opt[shots.opt.length - 1].msg));
  } finally {
    cdp.close();
    server.kill();
    await sleep(500);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
