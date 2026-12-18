// The ASCII film behind the ruins of the nuke page (nuke.js): a car drives in, a nuke falls on it, the flash, the
// fireball and the debris, the mushroom cloud, the wreck smoking; then again. Each frame is drawn on a grid of
// characters and set as the text of a <pre>, 10 frames a second. With "reduce motion" on, one still frame.
(function (root) {
  const W = 80, H = 24, GROUND = 19;            // the wheels are on row GROUND, the ground line under them
  const MID = W / 2;
  const FRAMES = 64, STILL = 52;
  const CAR = ['        _______', '    ___/__|__\\ \\___', '   |  _         _   |>', "   '-(o)-------(o)--'"];
  const BOMB = [' \\|/', ' |N|', ' |_|', '  V'];
  const WRECK = ['     _..-~-.._', "  '-(x)-..__-(x)-'"];
  const FIRE = '@@%#*+=-:. ', CLOUD = '@%%#*+:. ', SMOKE = '~:.  ';
  const PARTS = ['(o)', '(o)', '[==]', '/', '\\', '_|_', '#', '*', '%', '=', 'o', '~'];

  // The same "random" numbers for the same frame, so every loop looks the same.
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const grid = () => Array.from({ length: H }, () => Array(W).fill(' '));
  // Writes s at (x, y); spaces are see-through unless solid.
  function put(g, x, y, s, solid) {
    const row = Math.round(y), col = Math.round(x);
    if (row < 0 || row >= H) return;
    for (let i = 0; i < s.length; i++) {
      if ((s[i] !== ' ' || solid) && col + i >= 0 && col + i < W) g[row][col + i] = s[i];
    }
  }
  const sprite = (g, x, y, rows) => rows.forEach((r, i) => put(g, x, y + i, r));
  // An ellipse of characters, from the first of chars in the middle to the last at the edge; smoke: the share of
  // its characters that are already smoke.
  function blob(g, cx, cy, rx, ry, chars, rnd, smoke = 0) {
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(GROUND, Math.ceil(cy + ry)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(W - 1, Math.ceil(cx + rx)); x++) {
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        if (d > 1) continue;
        let c = chars[Math.min(chars.length - 1, Math.floor((d * 0.72 + rnd() * 0.3) * chars.length))];
        if (smoke && rnd() < smoke) c = SMOKE[Math.floor(rnd() * SMOKE.length)];
        if (c !== ' ') g[y][x] = c;
      }
    }
  }
  function ground(g, crater) {
    put(g, 0, GROUND + 1, '='.repeat(W));
    put(g, 0, GROUND + 2, '-   '.repeat(W / 4));
    if (crater) put(g, MID - 8, GROUND + 1, '=\\_____________/=');
  }
  // The mushroom: the cap at row capY, its stem down to the ground, and the cloud along the ground.
  function mushroom(g, j, rnd, smoke) {
    const capY = GROUND - 4 - Math.min(j, 15) * 0.75 - Math.max(0, j - 15) * 0.08;
    const rx = 9 + Math.min(j, 15) * 0.8 + Math.max(0, j - 15) * 0.15, ry = 3 + Math.min(j, 15) * 0.12;
    blob(g, MID, GROUND, 14 + Math.min(j, 15) * 1.3, 2.4, CLOUD, rnd, smoke);
    for (let y = Math.ceil(capY + ry - 1); y <= GROUND; y++) {
      const half = 2 + Math.max(0, y - (GROUND - 3)) * 1.4;
      for (let x = Math.round(MID - half); x <= Math.round(MID + half); x++) {
        let c = '|#%*'[Math.floor(rnd() * 4)];
        if (smoke && rnd() < smoke) c = SMOKE[Math.floor(rnd() * SMOKE.length)];
        put(g, x, y, c);
      }
    }
    blob(g, MID, capY, rx, ry, CLOUD, rnd, smoke);
    put(g, MID - rx * 0.7, capY + ry * 0.7, '(' + '_'.repeat(Math.round(rx * 1.4) - 1) + ')');   // the cap's rim
  }
  function debris(g, t) {
    const rnd = rng(42);
    for (const p of PARTS) {
      const vx = (rnd() - 0.5) * 8, vy = -1.5 - rnd() * 3;
      const x = MID + vx * t, y = Math.min(GROUND, GROUND - 2 + vy * t + 0.45 * t * t);
      put(g, x, y, p);
    }
  }

  function frame(f) {
    const g = grid(), rnd = rng(f * 7919 + 1);
    if (f <= 17) {                                         // the car drives in, the nuke falls
      const x = -20 + f * (50 / 17);
      ground(g, false);
      sprite(g, x, GROUND - 3, CAR);
      if (f % 2) put(g, x + 1, GROUND - 1, '~');
      if (f >= 6) {
        const p = (f - 6) / 11, by = -4 + p * (GROUND - 3 - 4 + 4);
        for (let y = 0; y < by; y += 2) put(g, MID, y, ':');
        sprite(g, MID - 2, by, BOMB);
        if (p > 0.25) put(g, MID + 4, by + 1, 'fiu' + 'u'.repeat(Math.floor(p * 7)));
      }
    } else if (f <= 19) {                                  // the flash
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (rnd() < (f === 18 ? 0.92 : 0.35)) g[y][x] = (f === 18 ? '#@%*' : '.:*+')[Math.floor(rnd() * 4)];
      }
      if (f === 18) put(g, MID - 8, 10, '   K A B O O M   ', true);
    } else if (f <= 27) {                                  // the fireball, the debris
      const i = f - 19;
      ground(g, true);
      blob(g, MID, GROUND - 1, 5 + i * 3.6, (5 + i * 3.6) * 0.42, FIRE, rnd);
      debris(g, i);
    } else if (f <= 59) {                                  // the mushroom, then smoke over the wreck
      const j = f - 28, smoke = f < 44 ? 0 : Math.min(0.85, (f - 44) / 16);
      ground(g, true);
      mushroom(g, j, rnd, smoke);
      debris(g, 9 + j);
      if (f >= 44) {
        sprite(g, MID - 9, GROUND - 1, WRECK);
        for (let k = 0; k < 6; k++) put(g, MID - 4 + rnd() * 8, GROUND - 2 - rnd() * 5, '()~'[Math.floor(rnd() * 3)]);
      }
    } else {                                               // fades out, and again
      const fade = (63 - f) / 4;
      ground(g, true);
      sprite(g, MID - 9, GROUND - 1, WRECK);
      for (let y = 0; y < GROUND; y++) for (let x = 0; x < W; x++) if (rnd() < 0.05 * fade) g[y][x] = SMOKE[Math.floor(rnd() * 3)];
    }
    return g.map((r) => r.join('')).join('\n');
  }

  // Plays the film in pre; returns a function that stops it.
  function play(pre, calm) {
    if (calm) { pre.textContent = frame(STILL); return () => {}; }
    let f = 0;
    const tick = () => { pre.textContent = frame(f); f = (f + 1) % FRAMES; };
    tick();
    const timer = setInterval(tick, 100);
    return () => clearInterval(timer);
  }

  const api = { W, H, FRAMES, STILL, frame, play };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NFSU2Film = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
