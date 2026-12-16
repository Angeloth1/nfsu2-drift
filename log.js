// The Live log page: the status the background writes every 3 s, the log, and the feed recording.
const $ = (id) => document.getElementById(id);
const time = (ms) => new Date(ms).toLocaleTimeString('el-GR', { hour12: false });
const ago = (ms) => (ms < 0 ? 'ποτέ' : ms < 1500 ? 'τώρα' : `πριν ${Math.round(ms / 1000)} s`);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function what(now) {
  if (!now || now.mode === 'idle') return 'μενού / τίποτα';
  if (now.mode === 'roam') return `free roam${now.district ? ' · ' + now.district : ''}`;
  return `${now.kind} «${now.name}» γύρος ${now.lap}/${now.laps}, ${Math.round(now.score || 0).toLocaleString('en-US')} πόντοι`
    + `${now.finished ? ', τερμάτισε' : ''}${now.network ? ', online' : ''}`;
}

function renderStatus(s) {
  const box = $('status');
  box.replaceChildren();
  const row = (k, v, cls) => { box.append(el('div', '', k), el('div', cls || '', v)); };
  if (!s || Date.now() - s.t > 10000) {
    row('Παιχνίδι', 'η επέκταση δεν παίρνει τίποτα από το παιχνίδι', 'bad');
    row('Τι κάνεις', 'άνοιξε ή ξαναφόρτωσε (F5) τη σελίδα του nfsu2.xyz: μια σελίδα που άνοιξε πριν φορτωθεί ή '
        + 'ξαναφορτωθεί η επέκταση δεν τη βλέπει. Και κράτα την ορατή: σε άλλη καρτέλα του ίδιου παραθύρου ο Chrome '
        + 'την παγώνει.');
    return;
  }
  const f = s.feed || {};
  row('Feed', f.ready ? `συνδεδεμένο, ${f.hz} μηνύματα/s, τελευταίο ${ago(f.age)}` : 'το παιχνίδι δεν απάντησε ακόμα',
      f.ready && f.age >= 0 && f.age < 3000 ? 'ok' : f.ready ? 'warn' : 'bad');
  row('Πίνακας στη σελίδα', f.overlay ? 'μέσα στο #ext-overlay' : 'όχι ακόμα', f.overlay ? 'ok' : 'warn');
  row('Τώρα', what(s.now));
  row('Όνομα · crew', `${s.name || '—'} · ${s.code || '—'}`);
  row('Server', s.server || '—');
  row('Crew', s.crew === 'ok' ? `ok, τελευταία αποστολή ${s.lastPush ? time(s.lastPush) : '—'}` : s.crew,
      s.crew === 'ok' ? 'ok' : 'bad');
  row('Online στην crew', s.online || 'κανείς');
  row('Καταγραφή', f.recording ? 'γράφει' : 'όχι', f.recording ? 'warn' : '');
}

function renderLog(list) {
  const box = $('log');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
  box.replaceChildren();
  for (const e of list || []) {
    const cls = /ΧΑΘΗΚΕ/.test(e.text) ? 'lost' : /^Αγώνας τέλος/.test(e.text) ? 'end' : /ΣΦΑΛΜΑ/.test(e.text) ? 'err' : '';
    const line = el('div', cls);
    line.append(el('span', 't', time(e.t) + '  '), document.createTextNode(e.text));
    box.append(line);
  }
  if (atBottom) box.scrollTop = box.scrollHeight;
}

async function recKeys() {
  const all = await chrome.storage.local.get(null);
  return Object.keys(all).filter((k) => k.startsWith('rec:')).sort().map((k) => [k, all[k]]);
}

// The recordings kept: rec:<start>:<minute> keys grouped by start, oldest first.
async function recordings() {
  const groups = new Map();
  for (const [k, v] of await recKeys()) {
    const start = k.split(':')[1];
    if (!groups.has(start)) groups.set(start, { start: Number(start), keys: [], frames: [] });
    const g = groups.get(start);
    g.keys.push(k); g.frames.push(...v);
  }
  return [...groups.values()];
}

async function renderRec() {
  const { recOn } = await chrome.storage.local.get('recOn');
  $('recBtn').textContent = recOn ? 'Σταμάτα καταγραφή' : 'Ξεκίνα καταγραφή';
  const recs = await recordings();
  const frames = recs.reduce((n, r) => n + r.frames.length, 0);
  const parts = recs.map((r) => `${time(r.start).slice(0, 5)} (${r.frames.length.toLocaleString('en-US')} frames)`);
  $('recInfo').textContent = (recOn ? 'γράφει · ' : '')
    + (recs.length ? `${recs.length === 1 ? 'καταγραφή' : 'καταγραφές'}: ${parts.join(', ')}` : recOn ? 'περιμένει το παιχνίδι…' : '')
    + (!recOn && frames ? ' · σταματημένη (ως 15 λεπτά η καθεμία)' : '');
}

function download(name, text, type) {
  const a = el('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');

const KEEP_BYTES = 6 * 1024 * 1024;   // chrome.storage.local holds 10 MB: older recordings go past this

$('recBtn').addEventListener('click', async () => {
  const { recOn } = await chrome.storage.local.get('recOn');
  if (!recOn) {
    // A new recording keeps the old ones; only when space runs short do the oldest go.
    const recs = await recordings();
    while (recs.length && await chrome.storage.local.getBytesInUse(null) > KEEP_BYTES) {
      await chrome.storage.local.remove(recs.shift().keys);
    }
  }
  await chrome.storage.local.set({ recOn: !recOn });
  renderRec();
});

$('recSave').addEventListener('click', async () => {
  const recs = await recordings();
  if (!recs.length) return;
  const lines = [];
  for (const r of recs) {
    lines.push(JSON.stringify({ nfsu2Recording: 1, extension: chrome.runtime.getManifest().version,
                                start: new Date(r.start).toISOString(), frames: r.frames.length }));
    for (const f of r.frames) lines.push(JSON.stringify(f));
  }
  download(`nfsu2-feed-${stamp()}.jsonl`, lines.join('\n') + '\n', 'application/x-ndjson');
});

$('recClear').addEventListener('click', async () => {
  if (!confirm('Να σβηστούν όλες οι καταγραφές;')) return;
  await chrome.storage.local.remove((await recKeys()).map(([k]) => k));
  renderRec();
});

$('logSave').addEventListener('click', async () => {
  const { log = [], history = [] } = await chrome.storage.local.get(['log', 'history']);
  const { status = null } = await chrome.storage.session.get('status');
  const out = { extension: chrome.runtime.getManifest().version, saved: new Date().toISOString(), status, log,
                races: history.slice(-20) };
  download(`nfsu2-log-${stamp()}.json`, JSON.stringify(out, null, 1), 'application/json');
});

$('logClear').addEventListener('click', () => chrome.storage.local.set({ log: [] }));

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'session' && ch.status) renderStatus(ch.status.newValue);
  if (area === 'local' && ch.log) renderLog(ch.log.newValue);
  if (area === 'local' && (ch.recOn || Object.keys(ch).some((k) => k.startsWith('rec:')))) renderRec();
});
chrome.storage.session.get('status').then((o) => renderStatus(o.status));
chrome.storage.local.get('log').then((o) => renderLog(o.log));
renderRec();
setInterval(() => chrome.storage.session.get('status').then((o) => renderStatus(o.status)), 3000);
