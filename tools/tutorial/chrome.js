// Headless Chrome over --remote-debugging-pipe, for the install tutorial (capture.js, render.js).
'use strict';
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// opts.profile: a fresh profile folder; opts.lang: the browser's own language (chrome://extensions in Greek).
function start(opts = {}) {
  const args = ['--headless=new', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${opts.profile}`, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars',
    `--window-size=${opts.width || 1920},${opts.height || 1080}`, '--force-device-scale-factor=1',
    '--allow-file-access-from-files', '--disable-default-apps', '--disable-component-update', ...(opts.lang ? [`--lang=${opts.lang}`] : []), ...(opts.args || []), 'about:blank'];
  const env = { ...process.env, ...(opts.lang ? { LANGUAGE: opts.lang, LANG: `${opts.lang}_GR.UTF-8` } : {}) };
  const p = spawn('google-chrome-stable', args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env });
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
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const m = { id: ++id, method, params };
    if (sessionId) m.sessionId = sessionId;
    waiting.set(m.id, (r) => (r.error ? reject(new Error(`${method}: ${r.error.message}`)) : resolve(r.result)));
    p.stdio[3].write(JSON.stringify(m) + '\0');
  });
  // A tab at a size of our own, attached.
  cdp.open = async (url, width = 1920, height = 1080) => {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp('Page.enable', {}, sessionId);
    await cdp('Page.navigate', { url }, sessionId);
    return { targetId, sessionId };
  };
  cdp.eval = async (sessionId, expression) =>
    (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId)).result.value;
  cdp.shot = async (sessionId, file, format = 'png') => {
    const { data } = await cdp('Page.captureScreenshot', { format }, sessionId);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
  };
  cdp.close = () => { try { p.kill(); } catch (_) {} };
  return cdp;
}

// The box of an element anywhere in the page, shadow roots included: by id, or by tag name.
async function box(cdp, sessionId, match) {
  const { root } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, sessionId);
  const walk = (n) => {
    const a = n.attributes || [];
    let id = null;
    for (let i = 0; i < a.length; i += 2) if (a[i] === 'id') id = a[i + 1];
    if ((match.id && id === match.id) || (match.tag && n.nodeName === match.tag.toUpperCase())) return n;
    for (const c of [...(n.children || []), ...(n.shadowRoots || []), ...(n.contentDocument ? [n.contentDocument] : [])]) {
      const f = walk(c); if (f) return f;
    }
    return null;
  };
  const node = walk(root);
  if (!node) return null;
  let q;
  try { q = (await cdp('DOM.getBoxModel', { backendNodeId: node.backendNodeId }, sessionId)).model.border; }
  catch (_) { return null; }                                                        // hidden
  return { x: Math.round(q[0]), y: Math.round(q[1]), w: Math.round(q[2] - q[0]), h: Math.round(q[5] - q[1]) };
}

module.exports = { start, box, sleep };
