// The crew server's admin page: the crews, their members and the Live logs the extensions send. The admin key is
// made here from the admin name and password (as tools/crew_admin.py set-password makes it) and kept in this page
// only. Everything from the server is set as text: names and log lines come from other people.
const { DEFAULTS, CREW_SERVER } = globalThis.NFSU2Config;
const Crew = globalThis.NFSU2Crew;
const $ = (id) => document.getElementById(id);
let key = '', server = '', code = '', person = '', timer = 0, people = {};

function say(text, err) { $('msg').textContent = text; $('msg').className = err ? 'err' : ''; }
function h(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = String(text);
  if (cls) el.className = cls;
  return el;
}
function ago(ms) {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s < 90) return `πριν ${s} s`;
  if (s < 5400) return `πριν ${Math.round(s / 60)} λεπτά`;
  if (s < 86400 * 2) return `πριν ${Math.round(s / 3600)} ώρες`;
  return `πριν ${Math.round(s / 86400)} μέρες`;
}
const clock = (ms) => new Date(Date.now() - ms).toLocaleTimeString('el-GR', { hour12: false });
const day = (ms) => new Date(Date.now() - ms).toLocaleDateString('el-GR');

class Refused extends Error {}
async function api(path, method = 'GET') {
  const res = await fetch(server + path, { method, credentials: 'omit', cache: 'no-store',
                                           headers: key ? { 'X-Admin-Key': key } : {} });
  if (res.status === 403) throw new Refused('Λάθος όνομα ή κωδικός admin (ή ο server δεν έχει admin).');
  if (res.status === 429) throw new Refused('Πολλές λάθος προσπάθειες από αυτή τη διεύθυνση: δοκίμασε ξανά σε μία ώρα.');
  if (!res.ok) throw new Error(`ο server απάντησε ${res.status}`);
  return res.json();
}

chrome.storage.sync.get(DEFAULTS).then((cfg) => { $('server').value = cfg.crewServer || CREW_SERVER || ''; });

$('login').addEventListener('submit', async (e) => {
  e.preventDefault();
  server = $('server').value.trim().replace(/\/+$/, '');
  if (!Crew.serverOk(server)) { say('Ο server πρέπει να είναι https:// (http μόνο για 127.0.0.1).', true); return; }
  say('Σύνδεση…');
  try {
    key = (await Crew.deriveLogin($('adminName').value.trim(), $('adminPassword').value)).secret;
    await showCrews();
    await showFeedback();
    $('adminPassword').value = '';
    $('login').hidden = true;
    $('main').hidden = false;
    say('');
    timer = setInterval(() => { if ($('auto').checked && !document.hidden) refresh(); }, 30000);
  } catch (err) {
    key = '';
    say(err instanceof Refused ? err.message : `Δεν απαντάει ο server (${err.message}).`, true);
  }
});

$('logout').addEventListener('click', () => {
  key = ''; code = ''; person = '';
  clearInterval(timer);
  $('main').hidden = true;
  $('crewBox').hidden = true;
  $('login').hidden = false;
  say('Αποσυνδέθηκες.');
});
$('refresh').addEventListener('click', () => refresh());

async function refresh() {
  try {
    await showCrews();
    if (code) await showCrew(code);
    await showFeedback();
    say('');
  } catch (err) {
    say(err instanceof Refused ? err.message : `Δεν απαντάει ο server (${err.message}).`, true);
  }
}

async function showCrews() {
  const crews = await api('/admin/crews.json');
  const body = $('crews').tBodies[0];
  body.replaceChildren();
  const list = Object.entries(crews || {}).sort((a, b) => a[1].age - b[1].age);
  if (!list.length) {
    const tr = h('tr');
    const td = h('td', 'Καμία crew ακόμα.', 'muted');
    td.colSpan = 4;
    tr.appendChild(td);
    body.appendChild(tr);
  }
  for (const [c, s] of list) {
    const tr = h('tr', null, 'pick' + (c === code ? ' on' : ''));
    tr.append(h('td', c), h('td', s.members), h('td', s.logs), h('td', ago(s.age), 'muted'));
    tr.addEventListener('click', () => { person = ''; showCrew(c).catch((err) => say(err.message, true)); });
    body.appendChild(tr);
  }
}

async function showCrew(c) {
  const [members, logs] = await Promise.all([api(`/crews/${c}/members.json`), api(`/crews/${c}/logs.json`)]);
  code = c;
  for (const tr of $('crews').tBodies[0].rows) tr.classList.toggle('on', tr.cells[0].textContent === c);
  people = {};
  for (const [id, m] of Object.entries(members || {})) people[id] = { name: m.name, age: m.age, member: true, claimed: m.claimed, lines: [] };
  for (const [id, l] of Object.entries(logs || {})) {
    people[id] = { ...(people[id] || { name: l.name, age: l.age, member: false, claimed: false }), lines: l.lines || [] };
  }
  $('crewBox').hidden = false;
  $('crewTitle').textContent = `Crew ${c}`;
  const body = $('people').tBodies[0];
  body.replaceChildren();
  const list = Object.entries(people).sort((a, b) => a[1].age - b[1].age);
  if (!list.length) {
    const tr = h('tr');
    const td = h('td', 'Άδεια.', 'muted');
    td.colSpan = 6;
    tr.appendChild(td);
    body.appendChild(tr);
  }
  for (const [id, p] of list) {
    const tr = h('tr', null, 'pick' + (id === person ? ' on' : ''));
    const idCell = h('td');
    idCell.appendChild(h('code', id));
    tr.append(h('td', p.name + (p.member ? '' : ' (εκτός crew)')), idCell, h('td', ago(p.age), 'muted'),
              h('td', p.member ? (p.claimed ? 'ναι' : 'όχι πια') : '—', 'muted'), h('td', `${p.lines.length} γραμμές`));
    const act = h('td');
    if (p.member) {
      const rm = h('button', 'Αφαίρεση', 'danger');
      rm.addEventListener('click', (e) => { e.stopPropagation(); remove(id, p.name); });
      act.appendChild(rm);
    }
    tr.appendChild(act);
    tr.addEventListener('click', () => {
      person = id;
      for (const row of body.rows) row.classList.toggle('on', row === tr);
      showLines();
    });
    body.appendChild(tr);
  }
  showLines();
}

// Why players pressed the nuke, newest first. A server older than 0.8 has none to show.
async function showFeedback() {
  let list = null;
  try {
    list = await api('/admin/feedback.json');
  } catch (err) {
    if (err instanceof Refused) throw err;
  }
  const box = $('feedback');
  box.replaceChildren();
  if (!Array.isArray(list)) { box.appendChild(h('div', 'Αυτός ο server δεν κρατάει feedback (παλιότερη έκδοση).', 'muted')); return; }
  if (!list.length) { box.appendChild(h('div', 'Κανένα ακόμα.', 'muted')); return; }
  for (const f of list) {
    const item = h('div', null, 'fb');
    item.append(h('div', `${ago(f.age)} · ${day(f.age)}${f.v ? ' · έκδοση ' + f.v : ''}`, 'muted'), h('div', f.text, 'text'));
    box.appendChild(item);
  }
}

function showLines() {
  const p = people[person];
  $('linesTitle').hidden = $('lines').hidden = !p;
  if (!p) return;
  $('linesTitle').textContent = `Live log: ${p.name}`;
  const box = $('lines');
  const atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 4;
  box.replaceChildren();
  if (!p.lines.length) box.appendChild(h('div', 'Δεν έχει στείλει log (ή το έχει κλείσει στις ρυθμίσεις).', 't'));
  let lastDay = '';
  for (const [msAgo, text] of p.lines) {
    if (day(msAgo) !== lastDay) { lastDay = day(msAgo); box.appendChild(h('div', `— ${lastDay} —`, 't')); }
    const line = h('div', null, /ΣΦΑΛΜΑ|ΧΑΘΗΚΕ/.test(text) ? 'err' : '');
    line.append(h('span', clock(msAgo) + '  ', 't'), String(text));
    box.appendChild(line);
  }
  if (atEnd) box.scrollTop = box.scrollHeight;
}

async function remove(id, name) {
  if (!confirm(`Να βγει ο «${name}» από την crew ${code}; Το όνομά του ελευθερώνεται.`)) return;
  try {
    await api(`/crews/${code}/members/${encodeURIComponent(id)}.json`, 'DELETE');
    say(`Ο «${name}» βγήκε από την crew ${code}.`);
    await refresh();
  } catch (err) {
    say(err instanceof Refused ? err.message : `Δεν έγινε (${err.message}).`, true);
  }
}
