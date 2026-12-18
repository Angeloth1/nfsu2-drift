// The nuke, at the bottom of the options page (Danger zone). The player types a detonation code; the background
// deletes everything this player has on the crew server and in this browser (background.js, nuke); the page blows
// up, and what is left of it asks "X.x Bro, why?" over an ASCII film of a car hit by a nuke (nuke-film.js). If the
// server does not answer, nothing is deleted anywhere: a dud, try again.
// Text is set as text only, never as HTML (tools/safety.py, pages).
(() => {
  const $ = (id) => document.getElementById(id);
  const Crew = globalThis.NFSU2Crew;
  const LETTERS = 'ACDEFGHJKMNPQRTUVWXY34679';     // no 0 O, 1 I L, 2 Z, 5 S, 8 B: easy to read off and to type
  const DEBRIS = ['#fff3b0', '#ffc65a', '#ff8a2a', '#ff5a1f', '#c0392b', '#5a4a42', '#2e2622'];
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let code = '', server = '', firing = false, stopFilm = null;

  function newCode() {
    const s = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => LETTERS[b % LETTERS.length]).join('');
    return `${s.slice(0, 3)}-${s.slice(3)}`;
  }
  const norm = (s) => String(s).toUpperCase().replace(/[^0-9A-Z]/g, '');
  const armed = () => !!code && norm($('nukeInput').value) === norm(code);
  function say(id, text, err) { $(id).textContent = text; $(id).className = err ? 'err' : ''; }

  $('nuke').addEventListener('click', () => {
    code = newCode();
    $('nukeCode').textContent = code;
    $('nukeInput').value = '';
    $('nukeGo').disabled = true;
    say('nukeMsg', '');
    $('nukeBox').showModal();
    $('nukeInput').focus();
  });
  $('nukeInput').addEventListener('input', () => { $('nukeGo').disabled = firing || !armed(); });
  $('nukeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && armed() && !firing) detonate(); });
  $('nukeGo').addEventListener('click', () => { if (armed() && !firing) detonate(); });
  $('nukeCancel').addEventListener('click', () => $('nukeBox').close());
  $('nukeBox').addEventListener('cancel', (e) => { if (firing) e.preventDefault(); });    // Esc, once it is lit

  async function detonate() {
    firing = true;
    for (const id of ['nukeGo', 'nukeInput', 'nukeCancel']) $(id).disabled = true;
    say('nukeMsg', '');
    // The background deletes while the count goes down; the blast waits for its answer.
    const [res] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'nfsu2-nuke' }).catch((e) => ({ ok: false, error: String(e && e.message || e) })),
      (async () => { for (const n of ['3', '2', '1']) { $('nukeCount').textContent = n; await sleep(calm() ? 150 : 650); } })(),
    ]);
    $('nukeCount').textContent = '';
    firing = false;
    if (!res || !res.ok) {
      say('nukeMsg', `Αποτυχία πυροδότησης (${(res && res.error) || 'καμία απάντηση'}). Δεν σβήστηκε τίποτα, ούτε εδώ ούτε `
        + 'στον server. Δοκίμασε ξανά σε λίγο.', true);
      $('nukeInput').disabled = $('nukeCancel').disabled = false;
      $('nukeGo').disabled = !armed();
      return;
    }
    server = res.server || '';
    const r = $('nukeGo').getBoundingClientRect();
    $('nukeBox').close();
    await blast(r.left + r.width / 2, r.top + r.height / 2);
    if (!$('why').disabled) $('why').focus();
  }

  // The explosion, on a canvas over the page: a flash, a fireball, a shock wave and debris. Under the flash the page
  // turns into its ruins: the settings it shows are gone anyway.
  function blast(x, y) {
    setTimeout(ruins, calm() ? 0 : 140);
    if (calm()) return Promise.resolve();
    const W = innerWidth, H = innerHeight, dpr = devicePixelRatio || 1;
    const cv = document.createElement('canvas');
    cv.className = 'blast';
    cv.width = W * dpr; cv.height = H * dpr;
    document.body.appendChild(cv);
    const g = cv.getContext('2d');
    g.scale(dpr, dpr);
    const far = Math.hypot(Math.max(x, W - x), Math.max(y, H - y));     // to the farthest corner
    const debris = Array.from({ length: 160 }, () => {
      const a = Math.random() * Math.PI * 2, v = 2 + Math.random() * 13;
      return { x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 4, r: 1 + Math.random() * 3.5,
               c: DEBRIS[Math.floor(Math.random() * DEBRIS.length)], life: 0.7 + Math.random() * 1.2 };
    });
    document.body.classList.add('shake');
    const t0 = performance.now();
    return new Promise((done) => {
      const end = () => { cv.remove(); document.body.classList.remove('shake'); done(); };
      const safety = setTimeout(end, 4000);          // a hidden tab draws no frames: the page goes on all the same
      function frame(now) {
        const t = (now - t0) / 1000;
        g.clearRect(0, 0, W, H);
        const fr = far * 0.6 * (1 - (1 - Math.min(1, t / 0.9)) ** 3);   // the fireball grows fast, then fades
        const fa = t < 0.9 ? 1 : Math.max(0, 1 - (t - 0.9) / 1.2);
        if (fa > 0 && fr > 1) {
          const grad = g.createRadialGradient(x, y, 0, x, y, fr);
          grad.addColorStop(0, `rgba(255, 252, 225, ${fa})`);
          grad.addColorStop(0.22, `rgba(255, 200, 95, ${fa})`);
          grad.addColorStop(0.55, `rgba(255, 95, 25, ${fa * 0.85})`);
          grad.addColorStop(1, 'rgba(60, 10, 0, 0)');
          g.fillStyle = grad;
          g.beginPath(); g.arc(x, y, fr, 0, Math.PI * 2); g.fill();
        }
        const sa = Math.max(0, 1 - t / 1.3);                            // the shock wave
        if (sa > 0) {
          g.strokeStyle = `rgba(255, 230, 185, ${sa * 0.8})`;
          g.lineWidth = 2 + 12 * sa;
          g.beginPath(); g.arc(x, y, t * far * 1.1, 0, Math.PI * 2); g.stroke();
        }
        for (const d of debris) {
          if (t > d.life) continue;
          d.x += d.vx; d.y += d.vy; d.vy += 0.28; d.vx *= 0.985;
          g.globalAlpha = 1 - t / d.life;
          g.fillStyle = d.c;
          g.fillRect(d.x, d.y, d.r * 2, d.r * 2);
        }
        g.globalAlpha = 1;
        const flash = Math.max(0, 1 - t / 0.5);
        if (flash > 0) { g.fillStyle = `rgba(255, 255, 245, ${flash})`; g.fillRect(0, 0, W, H); }
        if (t < 2.4) requestAnimationFrame(frame);
        else { clearTimeout(safety); end(); }
      }
      requestAnimationFrame(frame);
    });
  }

  function ruins() {
    document.querySelector('.page').hidden = true;
    document.body.classList.add('ruined');
    $('aftermath').hidden = false;
    if (!server) {
      $('whyForm').hidden = true;
      $('afterNext').hidden = false;
    }
    if (!stopFilm) stopFilm = globalThis.NFSU2Film.play($('film'), calm());
  }

  $('whySend').addEventListener('click', async () => {
    const text = $('why').value.trim();
    if (!text) { say('whyMsg', 'Γράψε κάτι πρώτα, ή πάτα «Όχι, ευχαριστώ».', true); return; }
    $('whySend').disabled = true;
    say('whyMsg', 'Στέλνω…');
    try {
      await Crew.feedback(fetch, server, text, chrome.runtime.getManifest().version);
      $('why').disabled = true;
      $('whySkip').hidden = true;
      $('afterNext').hidden = false;
      say('whyMsg', 'Ευχαριστούμε. Έφτασε, χωρίς όνομα.');
    } catch (e) {
      // A server older than 0.8.0 has no /feedback: 405 from the Worker, 501 from crew_server.py. Trying again is no use.
      const old = [404, 405, 501].includes(e.status);
      $('whySend').disabled = old;
      if (old) $('afterNext').hidden = false;
      say('whyMsg', old ? 'Ο server της crew δεν δέχεται ακόμα feedback: τρέχει παλιότερη έκδοση. Δεν στάλθηκε τίποτα.'
        : e.status === 429 ? 'Έστειλες ήδη αρκετά από αυτή τη σύνδεση: δοκίμασε ξανά σε μία ώρα.'
        : `Δεν στάλθηκε (${e.message}). Δοκίμασε ξανά.`, true);
    }
  });
  $('whySkip').addEventListener('click', () => {
    $('whyForm').hidden = true;
    say('whyMsg', '');
    $('afterNext').hidden = false;
  });
})();
