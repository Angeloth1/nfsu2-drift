// End to end: the real extension in headless Chrome, on a stand-in for the game's page (site/game.html) served as
// https://nfsu2.xyz, with server/crew_server.py as the crew server and three other members in the crew.
//   node tests/e2e/run.js [background.png] [out.png]
// Needs Chrome (Extensions.loadUnpacked over --remote-debugging-pipe), python3 and openssl.
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const CODE = '7K2Q-M9XD', CREW_PORT = 8788, WEB_PORT = 8443;   // 8787 stays free for a real test server
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nfsu2-e2e-'));
const procs = [];
let refresh = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extensionCopy() {
  const dir = path.join(tmp, 'ext');
  fs.mkdirSync(dir);
  for (const f of ['manifest.json', 'config.js', 'core.js', 'crew.js', 'overlay.js', 'content.js', 'background.js',
                   'format.js', 'sample.js', 'ext.js', 'options.html', 'options.js', 'nuke.js', 'nuke-film.js', 'log.html', 'log.js',
                   'admin.html', 'admin.js']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  // The settings a player would type in the options page, and access to the local crew server. That server is also
  // the one this build has in it (tools/build.py --crew-server), and the saved address is the same one with a '/' at
  // the end: it must count as the build's own server, not as one of the player's (a tester's test build went to the
  // real server that way).
  const cfg = fs.readFileSync(path.join(dir, 'config.js'), 'utf8')
    .replace("CREW_SERVER: ''", `CREW_SERVER: 'http://127.0.0.1:${CREW_PORT}'`)
    .replace("name: '', crewCode: '', crewServer: ''", `name: 'Alex', crewCode: '${CODE}', crewServer: 'http://127.0.0.1:${CREW_PORT}/'`)
    .replace('shareLog: false', 'shareLog: true');        // this player sends the Live log: it is off unless turned on
  fs.writeFileSync(path.join(dir, 'config.js'), cfg);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  man.host_permissions.push('http://127.0.0.1/*');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(man));
  return dir;
}

function site(bg) {
  const dir = path.join(tmp, 'site');
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(__dirname, 'site', 'game.html'), path.join(dir, 'game.html'));
  fs.copyFileSync(path.join(__dirname, 'site', 'widget-frame.html'), path.join(dir, 'widget-frame.html'));
  fs.mkdirSync(path.join(dir, 'widget'));
  for (const f of ['style.css', 'main.js']) fs.copyFileSync(path.join(ROOT, 'widget', f), path.join(dir, 'widget', f));
  fs.copyFileSync(path.join(ROOT, 'core.js'), path.join(dir, 'widget', 'core.js'));
  if (bg) fs.copyFileSync(bg, path.join(dir, 'bg.png'));
  // The extension's pages as a player might add them to the game as widgets: a single .html each, no scripts.
  for (const f of ['options.html', 'log.html', 'admin.html']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, 'as-widget-' + f));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(tmp, 'key.pem'),
    '-out', path.join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=nfsu2.xyz', '-addext', 'subjectAltName=DNS:nfsu2.xyz'],
    { stdio: 'ignore' });
  const py = `import http.server, ssl, functools
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=${JSON.stringify(dir)})
h.log_message = lambda *a: None
s = http.server.ThreadingHTTPServer(('127.0.0.1', ${WEB_PORT}), h)
c = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(${JSON.stringify(path.join(tmp, 'cert.pem'))}, ${JSON.stringify(path.join(tmp, 'key.pem'))})
s.socket = c.wrap_socket(s.socket, server_side=True)
s.serve_forever()`;
  procs.push(spawn('python3', ['-c', py], { stdio: 'ignore' }));
}

const ADMIN_NAME = 'e2e-admin', ADMIN_PASSWORD = 'e2e admin password';
let ADMIN_KEY = '';
async function seedCrew() {
  ADMIN_KEY = (await require(path.join(ROOT, 'crew.js')).deriveLogin(ADMIN_NAME, ADMIN_PASSWORD)).secret;
  procs.push(spawn('python3', [path.join(ROOT, 'server', 'crew_server.py'), '--host', '127.0.0.1', '--port', String(CREW_PORT),
    '--file', ''], { stdio: 'ignore', env: { ...process.env, CREW_ADMIN_HASH: require('crypto').createHash('sha256').update(ADMIN_KEY).digest('hex') } }));
  await sleep(800);
  const now = Date.now();
  const day = require(path.join(ROOT, 'crew.js')).sessionDay(now);
  const best = (s, t) => ({ '4105|3|0': { n: 'City Lights', l: 3, k: 'drift', s, c: 'Nissan Skyline', t } });
  const members = {
    Dimitris: { v: 1, name: 'Dimitris', day, updated: now, races: 3, roam: 0, best: best(640100, now - 9e5),
      now: { mode: 'race', kind: 'drift', track: 4105, name: 'City Lights', laps: 3, lap: 2, score: 412550,
             finished: false, network: true, started: now } },
    // Ravi also drifted on five more tracks tonight: with City Lights that is 6, two pages of the board.
    Ravi: { v: 1, name: 'Ravi', day, updated: now, races: 6, roam: 31200, best: { ...best(598000, now - 3e6),
      ...Object.fromEntries(['Stadium Drift 1', 'Stadium Drift 4', 'Stadium Drift 5', 'Parkade Drift 4', 'Lighthouse']
        .map((n, i) => [`${4120 + i}|3|0`, { n, l: 3, k: 'drift', s: 200000 + i, c: 'Mazda RX-8', t: now - 4e6 - i * 6e4 }])) },
      now: { mode: 'roam', district: 'Coal Harbor' } },
    Maria: { v: 1, name: 'Maria', day, updated: now, races: 2, roam: 12000, best: {},
      now: { mode: 'race', kind: 'drift', track: 4110, name: 'Bayview Docks', laps: 2, lap: 1, score: 188020,
             finished: false, network: true, started: now - 4e5 } },
  };
  // Like real crew mates, they send their state every few seconds: a member not heard from in 45 s is offline.
  const put = () => Promise.all(Object.entries(members).map(([k, m]) => fetch(
    `http://127.0.0.1:${CREW_PORT}/crews/${CODE}/members/${k}.json`,
    { method: 'PUT', headers: { 'X-Crew-Secret': `e2e-secret-of-${k}-0123456789abcdef` },
      body: JSON.stringify({ ...m, updated: Date.now() }) })));
  await put();
  refresh = setInterval(() => put().catch(() => {}), 5000);
}

function chrome() {
  const p = spawn('google-chrome-stable', ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--window-size=1920,1080', '--hide-scrollbars',
    '--host-resolver-rules=MAP nfsu2.xyz 127.0.0.1', '--ignore-certificate-errors',
    ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'],     // CI runners often allow no sandbox
    { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  procs.push(p);
  let id = 0, buf = '';
  const waiting = new Map();
  p.stdio[4].on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const m = { id: ++id, method, params };
    if (sessionId) m.sessionId = sessionId;
    waiting.set(m.id, (r) => (r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result)));
    p.stdio[3].write(JSON.stringify(m) + '\0');
  });
}

(async () => {
  const bg = process.argv[2], out = process.argv[3] || path.join(tmp, 'e2e.png');
  try {
    const ext = extensionCopy();
    site(bg);
    await seedCrew();
    const cdp = chrome();
    await sleep(1000);
    const { id } = await cdp('Extensions.loadUnpacked', { path: ext });
    console.log('extension loaded:', id);
    const { targetId } = await cdp('Target.createTarget', { url: `https://nfsu2.xyz:${WEB_PORT}/game.html` });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await sleep(16000);    // the race runs (its last score comes at 15 s), the extension ticks every 3 s

    // The crew board inside the widget frame. A sandboxed frame runs in its own process (its own CDP target).
    await cdp('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId);
    let wt = null, targets = [];
    for (let i = 0; i < 40 && !wt; i++) {
      await sleep(500);
      targets = (await cdp('Target.getTargets')).targetInfos;
      wt = targets.find((t) => t.type === 'iframe' && /widget-frame\.html$/.test(t.url));
    }
    assert.ok(wt, 'the widget frame is there: ' + targets.map((t) => t.type + ' ' + t.url).join(', '));
    const ws = await cdp('Target.attachToTarget', { targetId: wt.targetId, flatten: true });
    const { executionContextId } = await cdp('Page.createIsolatedWorld',
      { frameId: wt.targetId, worldName: 'e2e' }, ws.sessionId);
    // A slower computer (a CI runner) is further behind: wait for the whole race, up to a minute more.
    const alexDone = /Alex[\s\S]*City Lights 2\/3[\s\S]*215,778/;
    let crewText = '';
    for (let i = 0; i < 60 && !alexDone.test(crewText); i++) {
      if (i) await sleep(1000);
      crewText = (await cdp('Runtime.evaluate', { contextId: executionContextId, returnByValue: true,
        expression: "(() => { const c = document.getElementById('crew'); return c.classList.contains('hidden') ? 'HIDDEN' : c.innerText; })()" },
        ws.sessionId)).result.value;
    }
    const shot = await cdp('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
    console.log('screenshot:', out);
    console.log('--- crew board in the widget ---\n' + crewText);
    assert.match(crewText, alexDone);
    assert.match(crewText, /Dimitris[\s\S]*ίδιος αγώνας/);
    assert.doesNotMatch(crewText, /412,550/, 'Dimitris\'s score is hidden in the same race');
    assert.doesNotMatch(crewText, /7K2Q/, 'the crew code does not go to the widget');
    console.log('ok   the widget shows the crew board, with the same-race score hidden');

    // The Live log page of the extension, read from its own storage.
    const page = await cdp('Target.createTarget', { url: `chrome-extension://${id}/log.html` });
    const ps = await cdp('Target.attachToTarget', { targetId: page.targetId, flatten: true });
    await sleep(1500);
    const read = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true }, ps.sessionId)).result.value;
    const status = await read("document.getElementById('status').innerText");
    const logText = await read("document.getElementById('log').innerText");
    console.log('--- log page status ---\n' + status + '\n--- log ---\n' + logText);
    assert.deepStrictEqual(await read("[getComputedStyle(document.querySelector('.not-ext')).display, getComputedStyle(document.querySelector('.page')).display]"),
      ['none', 'block'], 'in the extension the page shows, not the note');
    assert.match(status, /συνδεδεμένο/);
    assert.match(logText, /Το παιχνίδι απάντησε/);
    assert.match(logText, /Αγώνας ξεκίνησε: drift «City Lights»/);
    assert.match(logText, /drift \+58,151/);
    assert.match(logText, /Crew online: .*Alex/);
    assert.ok(logText.includes(`συνδέθηκε στο http://127.0.0.1:${CREW_PORT}, `), 'the build\'s own server, not a saved "…/"');
    assert.match(logText, /Το widget δείχνει τον πίνακα της crew/);
    await read("document.getElementById('recBtn').click()");
    await sleep(8000);
    const recInfo = await read("document.getElementById('recInfo').textContent");
    assert.match(recInfo, /^γράφει · καταγραφή: \d\d:\d\d \([\d,]+ frames\)$/, 'the recording has frames: ' + recInfo);
    console.log('ok   the recording runs:', recInfo);

    // An extension page added to the game as a widget: only a short note on a transparent background, so the game
    // is not covered (a tester saw the whole options page over the game and thought it froze).
    for (const f of ['options.html', 'log.html', 'admin.html']) {
      const t = await cdp('Target.createTarget', { url: `https://nfsu2.xyz:${WEB_PORT}/as-widget-${f}` });
      const s = await cdp('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await sleep(800);
      const v = (await cdp('Runtime.evaluate', { returnByValue: true, expression: `(() => {
        const n = document.querySelector('.not-ext'), p = document.querySelector('.page'), r = n.getBoundingClientRect();
        return [getComputedStyle(n).display, getComputedStyle(p).display, getComputedStyle(document.body).backgroundColor,
                getComputedStyle(document.documentElement).backgroundColor, r.width * r.height < innerWidth * innerHeight / 8, n.innerText];
      })()` }, s.sessionId)).result.value;
      assert.deepStrictEqual(v.slice(0, 5), ['block', 'none', 'rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)', true], f + ': ' + JSON.stringify(v));
      assert.match(v[5], /δεν είναι widget/);
      await cdp('Target.closeTarget', { targetId: t.targetId });
    }
    console.log('ok   an extension page added to the game as a widget shows only a short note, the game stays visible');

    const crew = await (await fetch(`http://127.0.0.1:${CREW_PORT}/crews/${CODE}/members.json`)).json();
    const me = Object.values(crew).find((m) => m.name === 'Alex');
    assert.ok(me, 'the extension pushed this player into the crew');
    assert.strictEqual(me.now.mode, 'race');
    assert.strictEqual(me.now.name, 'City Lights');
    assert.strictEqual(me.now.score, 215778);
    console.log('ok   the extension pushed: race City Lights, score', me.now.score);

    // A login: a password for the name in the options page moves this player's entry from the random identity to
    // the one made from the name and the password, and the old entry leaves the crew.
    const before = Object.keys(crew).find((k) => crew[k].name === 'Alex');
    const opt = await cdp('Target.createTarget', { url: `chrome-extension://${id}/options.html` });
    const os2 = await cdp('Target.attachToTarget', { targetId: opt.targetId, flatten: true });
    await sleep(1500);
    const inOptions = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true,
      awaitPromise: true, userGesture: true }, os2.sessionId)).result.value;
    await inOptions("document.getElementById('crewPassword').value = 'hunter22'; document.getElementById('save').click()");
    let saved = '';
    for (let i = 0; i < 40 && !/Αποθηκεύτηκε|err/.test(saved); i++) {
      await sleep(250);
      saved = await inOptions("document.getElementById('msg').textContent + ' ' + document.getElementById('msg').className");
    }
    assert.match(saved, /Αποθηκεύτηκε/, saved);
    assert.strictEqual(await inOptions("chrome.storage.sync.get('crewServer').then((c) => c.crewServer)"), '',
      'the build\'s own server is saved as no address');
    assert.strictEqual(await inOptions("document.getElementById('serverNote').hidden"), true);
    assert.match(await inOptions("const f = document.getElementById('crewServer'); f.value = 'https://elsewhere.example';"
      + " f.dispatchEvent(new Event('input')); document.getElementById('serverNote').hidden ? '' : document.getElementById('serverNote').textContent"),
      /Δικός σου server.*127\.0\.0\.1/, 'another server is shown as the player\'s own');
    assert.match(await inOptions("document.getElementById('loginState').textContent"), /κατοχυρωμένο με κωδικό/);
    const login = await require(path.join(ROOT, 'crew.js')).deriveLogin('Alex', 'hunter22');
    let after = {};
    for (let i = 0; i < 30 && !(after[login.id] && !after[before]); i++) {
      await sleep(1000);
      after = (await (await fetch(`http://127.0.0.1:${CREW_PORT}/crews/${CODE}/members.json`)).json()) || {};
    }
    assert.ok(after[login.id], 'the entry is now the login\'s');
    assert.ok(!after[before], 'the random entry left the crew');
    assert.strictEqual(after[login.id].now.score, 215778);
    console.log('ok   a password for the name moves the entry to the login, and the old entry leaves');

    // Out of the race, in free roam, the board shows tonight: 6 tracks, 4 on the first page, and the crewPage hotkey
    // (Alt+0) shows the other 2; crewPagePrev (Alt+9) goes back, and round from the first page to the last.
    await cdp('Runtime.evaluate', { expression: 'window.e2eRoam = true' }, sessionId);
    const crewNow = async () => (await cdp('Runtime.evaluate', { contextId: executionContextId, returnByValue: true,
      expression: "document.getElementById('crew').innerText" }, ws.sessionId)).result.value;
    let page1 = '';
    for (let i = 0; i < 30 && !/Alt\+9 ◂ 1\/2 ▸ Alt\+0/.test(page1); i++) { if (i) await sleep(1000); page1 = await crewNow(); }
    console.log('--- tonight, page 1 ---\n' + page1);
    assert.match(page1, /Alt\+9 ◂ 1\/2 ▸ Alt\+0[\s\S]*City Lights · [\s\S]*Stadium Drift 5/);
    assert.doesNotMatch(page1, /Lighthouse/, 'the oldest track is on page 2');
    await cdp('Runtime.evaluate', { expression: "handlers.hotkey.forEach((f) => f('crewPage'))" }, ws.sessionId);
    const page2 = await crewNow();
    assert.match(page2, /Alt\+9 ◂ 2\/2 ▸ Alt\+0[\s\S]*Parkade Drift 4[\s\S]*Lighthouse/);
    assert.doesNotMatch(page2, /City Lights · /, 'City Lights is on page 1');
    const back = (id) => cdp('Runtime.evaluate', { expression: `handlers.hotkey.forEach((f) => f('${id}'))` }, ws.sessionId);
    await back('crewPagePrev');
    assert.match(await crewNow(), /1\/2 ▸[\s\S]*City Lights · /, 'Alt+9 goes back to page 1');
    await back('crewPagePrev');
    assert.match(await crewNow(), /2\/2 ▸[\s\S]*Lighthouse/, 'Alt+9 on page 1 goes round to the last page');
    console.log('ok   the widget pages through tonight\'s 6 tracks, 4 at a time, forward with Alt+0 and back with Alt+9');

    // The crewToggle hotkey (Alt+C) hides the crew board alone, and shows it again; the scoreboard is not touched.
    const crewHidden = async () => (await cdp('Runtime.evaluate', { contextId: executionContextId, returnByValue: true,
      expression: "document.getElementById('crew').classList.contains('hidden')" }, ws.sessionId)).result.value;
    const press = (id) => cdp('Runtime.evaluate', { expression: `handlers.hotkey.forEach((f) => f('${id}'))` }, ws.sessionId);
    assert.strictEqual(await crewHidden(), false);
    await press('crewToggle');
    assert.strictEqual(await crewHidden(), true, 'Alt+C hides the crew board');
    await sleep(3500);                      // a crew tick from the extension does not bring it back
    assert.strictEqual(await crewHidden(), true, 'it stays hidden');
    await press('crewToggle');
    assert.strictEqual(await crewHidden(), false, 'a second Alt+C shows it again');
    console.log('ok   Alt+C hides and shows the widget\'s crew board');

    // Without the widget, the extension's own board shows; it is a window: dragged with the mouse, resized from
    // its corner, kept where it was left, and its clicks do not reach the game.
    await cdp('Runtime.evaluate', { expression: "document.querySelector('#widget-layer iframe').remove();"
      + " window.e2eClicks = 0; window.addEventListener('mousedown', () => window.e2eClicks++);" }, sessionId);
    await sleep(10000);                     // the widget's last ack runs out, and a crew tick draws the board
    const findBox = async (cls) => {
      const { root } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
      const walk = (n) => {
        const a = n.attributes || [];
        const i = a.indexOf('class');
        if (i >= 0 && a[i + 1].split(' ')[0] === cls) return n;
        for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) { const f = walk(c); if (f) return f; }
        return null;
      };
      const node = walk(root);
      if (!node) return null;
      const a = node.attributes, shown = !/\bhidden\b/.test(a[a.indexOf('class') + 1]);
      const q = (await cdp('DOM.getBoxModel', { backendNodeId: node.backendNodeId }, sessionId)).model.border;
      return { x: q[0], y: q[1], w: q[2] - q[0], h: q[5] - q[1], shown };
    };
    const mouse = async (from, to) => {
      const ev = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
        clickCount: 1 }, sessionId);
      await ev('mousePressed', from.x, from.y);
      for (let k = 1; k <= 10; k++) await ev('mouseMoved', from.x + (to.x - from.x) * k / 10, from.y + (to.y - from.y) * k / 10);
      await ev('mouseReleased', to.x, to.y);
      await sleep(500);
    };
    let b0 = null;
    for (let i = 0; i < 30 && !(b0 && b0.shown && b0.w > 300); i++) {    // a slower computer: up to 30 s more
      if (i) await sleep(1000);
      b0 = await findBox('board').catch(() => null);
    }
    assert.ok(b0 && b0.shown && b0.w > 300 && b0.x > 1500, 'the board is at the top right: ' + JSON.stringify(b0));
    await mouse({ x: b0.x + 40, y: b0.y + 20 }, { x: b0.x + 40 - 900, y: b0.y + 20 + 250 });
    const b1 = await findBox('board');
    assert.ok(Math.abs(b1.x - (b0.x - 900)) < 2 && Math.abs(b1.y - (b0.y + 250)) < 2, 'dragged: ' + JSON.stringify([b0, b1]));
    const sz = await findBox('sizer');
    await mouse({ x: sz.x + 8, y: sz.y + 8 }, { x: sz.x + 8 + b1.w / 2, y: sz.y + 8 });
    const b2 = await findBox('board');
    assert.ok(Math.abs(b2.w - b1.w * 1.5) < 4 && Math.abs(b2.x - b1.x) < 2, 'resized to 150 %: ' + JSON.stringify([b1, b2]));
    const kept = await inOptions("chrome.storage.sync.get(['crewCorner', 'crewPos', 'crewScale'])");
    assert.strictEqual(kept.crewCorner, 'custom');
    assert.strictEqual(kept.crewScale, 150);
    const [vw, vh] = (await cdp('Runtime.evaluate', { expression: '[innerWidth, innerHeight]', returnByValue: true }, sessionId)).result.value;
    assert.ok(Math.abs(kept.crewPos.x * vw - b1.x) < 3 && Math.abs(kept.crewPos.y * vh - b1.y) < 3, JSON.stringify(kept));
    await sleep(6000);                      // a crew tick, now with the saved place: the board stays
    const b3 = await findBox('board');
    assert.ok(Math.abs(b3.x - b2.x) < 2 && Math.abs(b3.y - b2.y) < 2 && Math.abs(b3.w - b2.w) < 2, 'it stays: ' + JSON.stringify([b2, b3]));
    const clicks = (await cdp('Runtime.evaluate', { expression: 'window.e2eClicks', returnByValue: true }, sessionId)).result.value;
    assert.strictEqual(clicks, 0, 'the game page saw no clicks');
    const shot2 = await cdp('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(out.replace(/\.png$/, '-moved.png'), Buffer.from(shot2.data, 'base64'));
    console.log('ok   the board is a window: dragged, resized to', kept.crewScale + '%, kept there; the game saw no clicks');

    // Its «1/2 ▸» shows the next page of tonight's tracks, with a click that the game does not see either.
    const pageText = async () => {
      const { root } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
      const walk = (n) => {
        const a = n.attributes || [];
        if (a.indexOf('class') >= 0 && a[a.indexOf('class') + 1] === 'page') return n;
        for (const c of [...(n.children || []), ...(n.shadowRoots || [])]) { const f = walk(c); if (f) return f; }
        return null;
      };
      const node = walk(root);
      return node && node.children && node.children[0] ? node.children[0].nodeValue : null;
    };
    assert.strictEqual(await pageText(), '1/2 ▸');
    const pg = await findBox('page');
    await mouse({ x: pg.x + pg.w / 2, y: pg.y + pg.h / 2 }, { x: pg.x + pg.w / 2, y: pg.y + pg.h / 2 });
    assert.strictEqual(await pageText(), '2/2 ▸');
    const b4 = await findBox('board');
    assert.ok(Math.abs(b4.x - b3.x) < 2 && Math.abs(b4.y - b3.y) < 2, 'a click on the page does not move the board');
    const clicks2 = (await cdp('Runtime.evaluate', { expression: 'window.e2eClicks', returnByValue: true }, sessionId)).result.value;
    assert.strictEqual(clicks2, 0, 'the game page saw no clicks');
    console.log('ok   the extension\'s board pages with a click on «1/2 ▸»');

    // The Live log goes with the updates to the crew server, where only the admin reads it: through the admin page.
    // The entry that left for the login took its Live log with it: what is there came under the login's id.
    let mine = [], logIds = [];
    for (let i = 0; i < 25 && !mine.some((x) => /μετακινήθηκε/.test(x)); i++) {
      await sleep(1000);
      const logs = await (await fetch(`http://127.0.0.1:${CREW_PORT}/crews/${CODE}/logs.json`,
        { headers: { 'X-Admin-Key': ADMIN_KEY } })).json();
      logIds = Object.keys(logs).filter((k) => logs[k].name === 'Alex');
      mine = logIds.flatMap((k) => logs[k].lines.map(([, x]) => x));
    }
    assert.ok(mine.some((x) => /βγήκες, η εγγραφή σου σβήστηκε/.test(x)), 'the log reached the server: ' + mine.join(' | '));
    assert.ok(mine.some((x) => /μετακινήθηκε/.test(x)), 'and keeps coming');
    assert.deepStrictEqual(logIds, [login.id], 'the log of the entry that left went with it');
    const adm = await cdp('Target.createTarget', { url: `chrome-extension://${id}/admin.html` });
    const as = await cdp('Target.attachToTarget', { targetId: adm.targetId, flatten: true });
    await sleep(1000);
    const inAdmin = async (expr) => (await cdp('Runtime.evaluate', { expression: expr, returnByValue: true,
      awaitPromise: true, userGesture: true }, as.sessionId)).result.value;
    await inAdmin(`document.getElementById('server').value = 'http://127.0.0.1:${CREW_PORT}';
      document.getElementById('adminName').value = ${JSON.stringify(ADMIN_NAME)};
      document.getElementById('adminPassword').value = ${JSON.stringify(ADMIN_PASSWORD)};
      document.querySelector('#login button').click()`);
    let crewsText = '';
    for (let i = 0; i < 20 && !crewsText.includes(CODE); i++) {
      await sleep(250);
      crewsText = await inAdmin("document.getElementById('main').hidden ? document.getElementById('msg').textContent : document.getElementById('crews').innerText");
    }
    assert.match(crewsText, new RegExp(CODE), crewsText);
    await inAdmin(`[...document.querySelectorAll('#crews tbody tr')].find((r) => r.cells[0].textContent === '${CODE}').click()`);
    await sleep(800);
    const people = await inAdmin("document.getElementById('people').innerText");
    assert.match(people, /Alex[\s\S]*Dimitris|Dimitris[\s\S]*Alex/, people);
    await inAdmin(`[...document.querySelectorAll('#people tbody tr')].find((r) => r.cells[0].textContent === 'Alex' && !/0 γραμμές/.test(r.innerText)).click()`);
    await sleep(300);
    const shown = await inAdmin("document.getElementById('lines').innerText");
    assert.match(shown, /Ο πίνακας της crew μετακινήθηκε/, shown);       // logged after the login, so under its id
    const shot3 = await cdp('Page.captureScreenshot', { format: 'png' }, as.sessionId);
    fs.writeFileSync(out.replace(/\.png$/, '-admin.png'), Buffer.from(shot3.data, 'base64'));
    console.log('ok   the Live log reaches the server, and the admin page shows it after the admin logs in');

    // The nuke. The game tab is closed first: this test build has Alex and the crew code as its defaults, so with the
    // game open it would join again at once, as a new player. The options page asks for the detonation code; the
    // background deletes Alex's entries and Live logs (the random identity's and the login's) and clears the browser;
    // what is left of the page sends the feedback; the admin page has nothing left of Alex.
    await cdp('Target.closeTarget', { targetId });

    // Download my data, first: the file has Alex's entry and Live log from the crew server, and what the browser
    // keeps, and none of the secrets.
    const secrets = await inOptions(`chrome.storage.sync.get(['crewIdentity', 'crewLogin'])
      .then((s) => [s.crewIdentity, s.crewLogin].filter(Boolean).map((w) => w.secret))`);
    assert.ok(secrets.length >= 1, 'there are secrets to keep out');
    const downloads = path.join(tmp, 'downloads');
    fs.mkdirSync(downloads);
    await cdp('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await inOptions("document.getElementById('exportData').click()");
    let file = '';
    for (let i = 0; i < 40 && !file; i++) {
      await sleep(250);
      file = fs.readdirSync(downloads).find((f) => /^nfsu2-drift-data-\d{4}-\d{2}-\d{2}\.json$/.test(f)) || '';
    }
    assert.ok(file, 'the file is downloaded: ' + await inOptions("document.getElementById('exportMsg').textContent"));
    const raw = fs.readFileSync(path.join(downloads, file), 'utf8'), myData = JSON.parse(raw);
    for (const secret of secrets) assert.ok(!raw.includes(secret), 'no secret in the file');
    const alex = myData.crewServers.filter((e) => e.entry && e.entry.name === 'Alex');
    assert.strictEqual(alex.length, 1, JSON.stringify(myData.crewServers));
    assert.strictEqual(alex[0].crew, CODE);
    assert.ok(myData.crewServers.some((e) => e.liveLog && e.liveLog.lines.length > 0), 'and the Live log');
    assert.ok(myData.crewServers.every((e) => !e.error), JSON.stringify(myData.crewServers));
    assert.ok(myData.thisBrowser.settings.crewIdentity && myData.thisBrowser.kept, 'and the browser\'s part');
    assert.match(await inOptions("document.getElementById('exportMsg').textContent"), /^Κατέβηκε/);
    console.log('ok   Download my data: the entry and the Live log from the server, the browser\'s part, no secrets');

    await inOptions("document.getElementById('nuke').click()");
    const det = await inOptions("document.getElementById('nukeCode').textContent");
    assert.match(det, /^[A-Z0-9]{3}-[A-Z0-9]{3}$/);
    const typeCode = (text) => inOptions(`(() => { const i = document.getElementById('nukeInput'); i.value = ${JSON.stringify(text)};
      i.dispatchEvent(new Event('input')); return document.getElementById('nukeGo').disabled; })()`);
    assert.strictEqual(await typeCode('ABC-DEF'), true, 'a wrong code does not arm it');
    const shot4 = await cdp('Page.captureScreenshot', { format: 'png' }, os2.sessionId);
    fs.writeFileSync(out.replace(/\.png$/, '-nuke-confirm.png'), Buffer.from(shot4.data, 'base64'));
    assert.strictEqual(await typeCode(det.toLowerCase().replace('-', ' ')), false, 'the code, typed loosely, arms it');
    await inOptions("document.getElementById('nukeGo').click()");
    let ruined = false;
    for (let i = 0; i < 40 && !ruined; i++) { await sleep(250); ruined = await inOptions("!document.getElementById('aftermath').hidden"); }
    assert.ok(ruined, 'the page is in ruins: ' + await inOptions("document.getElementById('nukeMsg').textContent"));
    const left = await inOptions(`Promise.all([chrome.storage.sync.get(null), chrome.storage.local.get(null)])
      .then(([s, l]) => Object.keys(s).concat(Object.keys(l)))`);
    assert.deepStrictEqual(left, [], 'nothing left in this browser');
    const gone = await (await fetch(`http://127.0.0.1:${CREW_PORT}/crews/${CODE}/members.json`)).json();
    assert.ok(!Object.values(gone || {}).some((m) => m.name === 'Alex'), 'Alex is out of the crew');
    const logsAfter = await (await fetch(`http://127.0.0.1:${CREW_PORT}/crews/${CODE}/logs.json`,
      { headers: { 'X-Admin-Key': ADMIN_KEY } })).json();
    assert.ok(!Object.values(logsAfter).some((l) => l.name === 'Alex'), 'and Alex\'s Live logs are gone');
    assert.ok(Object.values(logsAfter).length > 0 || Object.values(gone || {}).length > 0, 'the others are still there');
    await sleep(2600);                                              // the blast is over
    assert.match(await inOptions("document.querySelector('#aftermath h1').textContent"), /X\.x Bro, why\?/);
    const film1 = await inOptions("document.getElementById('film').textContent");
    await sleep(350);
    const film2 = await inOptions("document.getElementById('film').textContent");
    assert.strictEqual(film1.split('\n').length, 24, 'the film plays behind it');
    assert.notStrictEqual(film1, film2, 'and moves');
    const shot5 = await cdp('Page.captureScreenshot', { format: 'png' }, os2.sessionId);
    fs.writeFileSync(out.replace(/\.png$/, '-nuke.png'), Buffer.from(shot5.data, 'base64'));
    await inOptions("document.getElementById('why').value = 'Δοκιμή e2e: γιατί όχι'; document.getElementById('whySend').click()");
    let thanks = '';
    for (let i = 0; i < 20 && !/Ευχαριστούμε|err/.test(thanks); i++) {
      await sleep(250);
      thanks = await inOptions("document.getElementById('whyMsg').textContent + ' ' + document.getElementById('whyMsg').className");
    }
    assert.match(thanks, /Ευχαριστούμε/, thanks);
    await inAdmin("document.getElementById('refresh').click()");
    let fbText = '';
    for (let i = 0; i < 20 && !/Δοκιμή e2e/.test(fbText); i++) { await sleep(250); fbText = await inAdmin("document.getElementById('feedback').innerText"); }
    assert.match(fbText, /Δοκιμή e2e: γιατί όχι/, fbText);
    const peopleAfter = await inAdmin("document.getElementById('people').innerText");
    assert.doesNotMatch(peopleAfter, /Alex/, peopleAfter);
    assert.match(peopleAfter, /Dimitris/);
    console.log('ok   the nuke deletes the player from the server and the browser, and the feedback reaches the admin');
  } catch (e) {
    console.log('FAIL', e.stack);
    process.exitCode = 1;
  } finally {
    clearInterval(refresh);
    for (const p of procs) p.kill();
    await sleep(300);
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
})();
