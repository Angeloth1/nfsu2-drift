const { DEFAULTS, CREW_SERVER } = globalThis.NFSU2Config;
const Crew = globalThis.NFSU2Crew;
const $ = (id) => document.getElementById(id);
// Whether another player of the crew already has this name (one name per crew, first come first served).
async function nameHolder(server, code, name, login) {
  try {
    const mine = await chrome.runtime.sendMessage({ type: 'nfsu2-identity', name });
    const ids = ((mine && mine.ids) || []).concat(login ? [login.id] : []);
    return Crew.nameHolder(await Crew.pull(fetch, server, code), name, ids);
  } catch (_) {
    return null;      // the server does not answer now: the Live log will say so
  }
}
function say(t, err) { $('msg').textContent = t; $('msg').className = err ? 'err' : ''; }

// A server of the player's own, not the one this version has in it, is shown, so it is not kept by mistake.
function showServer() {
  const typed = $('crewServer').value.trim();
  const own = !!typed && !!CREW_SERVER && !Crew.sameServer(typed, CREW_SERVER);
  $('serverNote').hidden = !own;
  $('serverNote').textContent = own
    ? `Δικός σου server. Αυτή η έκδοση έχει μέσα της τον ${CREW_SERVER}: σβήσε το πεδίο για να πας σε αυτόν.` : '';
  return own;
}
$('crewServer').addEventListener('input', showServer);

chrome.storage.sync.get(DEFAULTS).then((cfg) => {
  if (!cfg.crewServer || Crew.sameServer(cfg.crewServer, CREW_SERVER)) cfg.crewServer = CREW_SERVER;
  for (const [k, v] of Object.entries(cfg)) {
    const el = $(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v;
  }
  $('welcome').hidden = !!cfg.name;
  $('serverBox').open = showServer() || !cfg.crewServer;
  showLogin(cfg.name);
});

// Whether this name has a login (a password) on this computer.
async function showLogin(name) {
  const { crewLogin } = await chrome.storage.sync.get('crewLogin');
  const on = !!(name && crewLogin && crewLogin.key === Crew.nameKey(name));
  $('loginState').textContent = on
    ? `✓ Το «${name}» είναι κατοχυρωμένο με κωδικό σε αυτόν τον υπολογιστή. Γράψε νέο κωδικό μόνο για να τον αλλάξεις.`
    : 'Χωρίς κωδικό: αν αφαιρέσεις την επέκταση, το όνομα μένει πιασμένο από την παλιά εγκατάσταση.';
  $('loginState').className = on ? 'ok' : '';
}
$('name').addEventListener('input', () => showLogin($('name').value.trim()));

function read() {
  const cfg = {};
  for (const k of Object.keys(DEFAULTS)) {
    const el = $(k);
    if (!el) continue;
    cfg[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Math.max(0, Number(el.value) || 0) : el.value.trim();
  }
  return cfg;
}

$('newCrew').addEventListener('click', () => {
  if ($('crewCode').value && !confirm('Να φτιαχτεί νέα crew; Ο παλιός κωδικός φεύγει από τις ρυθμίσεις.')) return;
  const a = new Uint32Array(8);
  crypto.getRandomValues(a);
  let i = 0;
  $('crewCode').value = Crew.newCode(() => a[i++] / 2 ** 32);
  say('Νέος κωδικός. Πάτα Αποθήκευση και δώσ\' τον στην crew.');
});

$('copyCrew').addEventListener('click', async () => {
  const code = Crew.normCode($('crewCode').value);
  if (!code) { say('Δεν υπάρχει κωδικός.', true); return; }
  await navigator.clipboard.writeText(code);
  say(`Αντιγράφηκε: ${code}`);
});

$('save').addEventListener('click', async () => {
  const cfg = read();
  if (!cfg.name) { say('Γράψε το όνομά σου στο παιχνίδι.', true); return; }
  if (cfg.crewCode) {
    const code = Crew.normCode(cfg.crewCode);
    if (!code) { say('Ο κωδικός crew είναι 8 γράμματα ή αριθμοί, π.χ. 7K2Q-M9XD.', true); return; }
    cfg.crewCode = code;
    $('crewCode').value = code;
  }
  if (cfg.crewCode && !cfg.crewServer && !CREW_SERVER) {
    $('serverBox').open = true;
    $('crewServer').focus();
    say('Λείπει ο server της crew: γράψε τη διεύθυνσή του στο «Server της crew».', true);
    return;
  }
  if (cfg.crewServer) {
    let origin;
    try { origin = new URL(cfg.crewServer).origin; } catch (_) { say('Η διεύθυνση του server δεν είναι σωστή.', true); return; }
    if (!Crew.serverOk(cfg.crewServer)) {
      say('Ο server πρέπει να ξεκινά με https:// (http μόνο για δοκιμή στον ίδιο υπολογιστή, 127.0.0.1).', true);
      return;
    }
    // Host access for the crew server is asked for here, on the click, only for that address.
    const ok = await chrome.permissions.request({ origins: [origin + '/*'] });
    if (!ok) { say('Χωρίς την άδεια ο browser δεν αφήνει την επέκταση να μιλήσει με τον server της crew.', true); return; }
  }
  const password = $('crewPassword').value;
  let login = null;
  if (password) {
    if (password.length < Crew.LOGIN_MIN) { say(`Ο κωδικός θέλει τουλάχιστον ${Crew.LOGIN_MIN} χαρακτήρες.`, true); return; }
    say('Ετοιμάζω τον κωδικό…');
    login = await Crew.deriveLogin(cfg.name, password);
  }
  if (cfg.crewCode && (cfg.crewServer || CREW_SERVER)) {
    say('Ελέγχω το όνομα στην crew…');
    const holder = await nameHolder(cfg.crewServer || CREW_SERVER, cfg.crewCode, cfg.name, login);
    if (holder) {
      say(`Το όνομα «${cfg.name}» το έχει ήδη ο «${holder.name}» στην crew ${cfg.crewCode}: κάθε όνομα μία φορά. `
        + (password ? 'Ο κωδικός δεν ταιριάζει με αυτή την εγγραφή. Αν είναι δική σου χωρίς κωδικό, ζήτα από τον admin να την ελευθερώσει.'
          : 'Αν το έχεις κατοχυρώσει με κωδικό, γράψε τον κωδικό σου για login.'), true);
      return;
    }
  }
  if (Crew.sameServer(cfg.crewServer, CREW_SERVER)) cfg.crewServer = '';
  else cfg.crewServer = (cfg.crewServer || '').trim().replace(/\/+$/, '');
  if (cfg.webhook && !/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+/.test(cfg.webhook)) {
    say('Το webhook δεν μοιάζει με webhook του Discord.', true);
    return;
  }
  if (cfg.userId && !/^\d{15,22}$/.test(cfg.userId)) { say('Το Discord ID είναι μόνο ψηφία.', true); return; }
  cfg.crewScale = Math.min(200, Math.max(50, cfg.crewScale || 100));
  await chrome.storage.sync.set(login ? { ...cfg, crewLogin: login } : cfg);
  $('crewPassword').value = '';
  showLogin(cfg.name);
  await chrome.runtime.sendMessage({ type: 'nfsu2-saved' }).catch(() => {});
  $('welcome').hidden = true;
  say(cfg.crewCode && (cfg.crewServer || CREW_SERVER)
    ? `Αποθηκεύτηκε. Μπήκες στην crew ${cfg.crewCode}. Ξαναφόρτωσε τη σελίδα του παιχνιδιού αν ήταν ανοιχτή.`
    : 'Αποθηκεύτηκε. Ξαναφόρτωσε τη σελίδα του παιχνιδιού αν ήταν ανοιχτή.');
});

$('test').addEventListener('click', async () => {
  await chrome.storage.sync.set(read());
  say('Στέλνω…');
  const r = await chrome.runtime.sendMessage({ type: 'nfsu2-test' });
  say(r && r.ok ? 'Στάλθηκε, κοίτα το κανάλι.' : `Δεν στάλθηκε (${(r && (r.error || r.status)) || 'σφάλμα'}).`, !(r && r.ok));
});

// Download my data: what the crew server and this browser keep (background.js, exportData), as a JSON file.
$('exportData').addEventListener('click', async () => {
  const show = (t, err) => { $('exportMsg').textContent = t; $('exportMsg').className = err ? 'err' : ''; };
  $('exportData').disabled = true;
  show('Μαζεύω…');
  try {
    const data = await chrome.runtime.sendMessage({ type: 'nfsu2-export' });
    if (!data || data.error) throw new Error((data && data.error) || 'καμία απάντηση');
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `nfsu2-drift-data-${data.made.slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    const failed = data.crewServers.filter((s) => s.error).length, found = data.crewServers.length - failed;
    show((found ? `Κατέβηκε: ${found === 1 ? 'η εγγραφή σου' : `${found} εγγραφές σου`} από τον server της crew`
      : 'Κατέβηκε. Ο server της crew δεν έχει τίποτα για σένα') + ', και όσα κρατάει αυτός ο browser.'
      + (failed ? ` Από ${failed === 1 ? 'έναν server' : `${failed} servers`} δεν ήρθαν: δες το «error» στο αρχείο.` : ''), failed > 0);
  } catch (e) {
    show(`Δεν έγινε (${e.message}).`, true);
  } finally {
    $('exportData').disabled = false;
  }
});
