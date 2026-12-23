'use strict';
const { scoreTest, poseScore, headFeature, calibrate, Attention, Transcript, parseCaptions, LineFeed } = require('./core');
const sample = require('./sample');
const { SmartSpectraSDK, faceMetrics, ValidationCode } = require('@smartspectra/node-sdk/renderer');
const { decodeMetrics } = require('@smartspectra/node-sdk/messages');

const $ = (id) => document.getElementById(id);
const now = () => performance.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (t, bad) => { $('notice').textContent = t; $('notice').classList.toggle('bad', !!bad); };

let tr = new Transcript(), att = null, sdk = null, mode = null, feed = new LineFeed();
let queue = [], timers = [], bucket = null, lastFeature = null, featureAt = -1e9, noFaceAt = -1e9, held = false;

// ---------- drawing ----------
let drawn = -1, sig = '';
function draw() {
  const list = $('lines'), t = now(); tr.advance(t);
  if (drawn < 0) { list.replaceChildren(); drawn = 0; }
  for (; drawn < tr.lines.length; drawn++) { const p = document.createElement('p'); p.textContent = tr.lines[drawn].text; list.append(p); }
  const next = [tr.read, tr.lines.length, tr.away, tr.catchingUp].join();
  if (next === sig) return; sig = next;
  const here = Math.min(tr.read, tr.lines.length - 1);
  [...list.children].forEach((p, i) => {
    p.className = i < tr.read && i !== here ? 'done' : i === here ? 'here' : 'wait';
    p.classList.toggle('ribbon', i === here && (tr.away || tr.catchingUp));
  });
  const el = list.children[here];
  if (el) { const box = $('stage'); box.scrollTo({ top: el.offsetTop - box.clientHeight * 0.32, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
  document.body.dataset.state = tr.away ? 'away' : tr.catchingUp ? 'behind' : 'live';
  $('state').textContent = tr.away ? 'Holding your place' : tr.catchingUp ? 'Catching up' : tr.lines.length ? 'Live' : 'Waiting for captions';
  $('count').textContent = tr.unread > 1 ? `${tr.unread} lines to read` : '';
  $('here').hidden = !(tr.away && mode === 'camera');
  $('skip').hidden = !tr.catchingUp;
  $('save').disabled = !tr.lines.length;
}
let trial = null, aliveAt = 0, reviving = false, tries = 0, apiKey = '', hintCode = 0, hintSince = 0;
// The SDK rejects every frame after a pause of more than two seconds, for example
// when the computer sleeps. Nothing recovers by itself, so start a new session.
async function revive() {
  if (reviving) return; reviving = true;
  const cal = att && att.cal;
  try {
    if (++tries > 3) { await fail('The camera signal stopped and did not come back.'); return; }
    say('The camera signal stopped. Reconnecting…', true);
    if (tr.away) { tr.lookBack(now()); draw(); }
    await startCamera(apiKey);
    if (cal && sdk) att = new Attention(cal);
  } catch (e) { await fail(`The camera could not restart. ${e.message}`); } finally { reviving = false; }
}
const HINTS = { [ValidationCode.kTooDark]: 'Too dark. Turn on a light in front of you.', [ValidationCode.kTooBright]: 'Too bright. Move the light or turn away from it.', [ValidationCode.kFrameRateTooLow]: 'The camera is too slow. More light usually fixes this.', [ValidationCode.kMultipleFacesFound]: 'More than one face is in view.' };
let hinted = false;
function onCode(code) {
  const t = now(); aliveAt = t;
  if (code === ValidationCode.kNoFaceFound) noFaceAt = t;
  if (trial) trial.codes[code] = (trial.codes[code] || 0) + 1;
  if (code !== hintCode) { hintCode = code; hintSince = t; }
  if (HINTS[code] && t - hintSince > 2000 && !hinted) { hinted = true; say(HINTS[code], true); $('calBody').textContent = HINTS[code]; }
  if (code === ValidationCode.kOk && hinted) { hinted = false; say(''); }
}
function apply(r) {
  if (!r.changed) return;
  if (trial) trial.changes.push({ t: now(), state: r.state });
  if (r.state === 'away') tr.lookAway(now(), r.at); else { tr.lookBack(now()); if (r.stale) say('The camera signal stopped. Captions are running normally.', true); }
  draw();
}
setInterval(() => {
  const t = now();
  if (mode === 'camera' && sdk && !reviving && t - aliveAt > 5000) revive();
  if (mode === 'camera' && att) {
    if (t - featureAt < 400) apply(att.sample(lastFeature, t));
    else if (t - noFaceAt < 1200) apply(att.sample(null, t));
    else apply(att.tick(t));
  }
  draw();
}, 100);

// Sensing uses paid credits, so never leave the camera on when nothing is happening.
const IDLE_MS = 180000; let activeAt = 0;
const active = () => { activeAt = now(); };
for (const type of ['pointerdown', 'keydown']) addEventListener(type, active, true);
setInterval(async () => {
  if (mode !== 'camera' || !sdk || reviving || trial || now() - activeAt < IDLE_MS) return;
  await leave(); $('keyNote').textContent = 'The camera was turned off after three minutes without captions.';
}, 5000);

// ---------- caption sources ----------
function reset() { timers.forEach(clearTimeout); timers = []; feed = new LineFeed(); tr = new Transcript({ wps: +$('pace').value }); if (held || att?.state === 'away') tr.away = true; drawn = -1; sig = ''; }
function clearSource() { window.desk.unfollow(); reset(); }
function play(items) { clearSource(); for (const it of items) timers.push(setTimeout(() => { tr.add(it.text, now()); active(); draw(); }, it.ms)); draw(); }
$('sample').onclick = () => { let ms = 400; play(sample.map((text) => { const it = { ms, text }; ms += 900 + text.split(' ').length * 260; return it; })); say('Playing the sample lecture.'); };
$('file').onclick = async () => { const f = await window.desk.openCaptions(); if (!f) return; const items = parseCaptions(f.text); if (!items.length) return say(`No captions found in ${f.name}. Choose a .vtt or .srt file.`, true); play(items); say(`Playing ${f.name}.`); };
$('follow').onclick = async () => { const f = await window.desk.followFile(); if (!f) return; reset(); draw(); say(`Following new lines in ${f.name}.`); };
window.desk.onFeed((t) => { for (const l of feed.push(t)) { tr.add(l, now()); active(); } draw(); });
function readingNow() { if (mode === 'camera' && att && tr.away) apply(att.setReading(now())); }
$('here').onclick = readingNow;
addEventListener('keydown', (e) => { if (e.code === 'Space' && mode === 'camera' && tr.away && !trial) { e.preventDefault(); readingNow(); } });
$('skip').onclick = () => { tr.skipToLive(); draw(); };
$('save').onclick = async () => { if (await window.desk.save(tr.export())) say('Transcript saved.'); };
$('pace').oninput = () => { tr.wps = +$('pace').value; $('paceOut').textContent = `${Math.round(tr.wps * 60)} words a minute`; };

// ---------- practice mode ----------
function hold(on) { if (mode !== 'practice' || held === on) return; held = on; if (on) tr.lookAway(now()); else tr.lookBack(now()); $('hold').setAttribute('aria-pressed', on); draw(); }
addEventListener('keydown', (e) => { if (e.code === 'ArrowDown' && mode === 'practice' && e.target.type !== 'range') { e.preventDefault(); hold(true); } });
addEventListener('keyup', (e) => { if (e.code === 'ArrowDown') hold(false); });
addEventListener('blur', () => hold(false));
$('hold').onpointerdown = (e) => { e.target.setPointerCapture(e.pointerId); hold(true); };
$('hold').onpointerup = $('hold').onpointercancel = () => hold(false);

// ---------- camera mode (Presage SmartSpectra) ----------
function onMetrics(buf) {
  const face = decodeMetrics(buf).face; if (!face?.landmarks?.length) return;
  const f = headFeature(face.landmarks.at(-1).value); if (!f) return;
  lastFeature = f; featureAt = aliveAt = now(); tries = 0; if (trial && att) trial.trace.push([Math.round(now() - trial.t0), +poseScore(f, att.cal).toFixed(3), ...f.map((v) => +v.toFixed(3))]); if (bucket) bucket.push(f);
}
async function stopCamera() {
  const s = sdk; sdk = null; att = null; bucket = null; lastFeature = null; featureAt = noFaceAt = -1e9;
  if (s) { try { await s.stop(); } catch { /* already stopped */ } s.destroy(); }
  $('cam').srcObject = null;
}
async function record(ms) { bucket = []; await wait(ms); const b = bucket || []; bucket = null; return b; }
async function countdown(title, body) { $('calTitle').textContent = title; $('calBody').textContent = body; for (let i = 3; i > 0; i--) { $('calCount').textContent = i; await wait(1000); if (!sdk) return false; } $('calCount').textContent = 'Hold still'; return true; }
async function runCalibration() {
  att = null; $('cal').hidden = false;
  try {
    for (let i = 0; i < 200 && sdk && now() - featureAt > 500; i++) await wait(100);
    if (!sdk) return;
    if (now() - featureAt > 500) throw new Error('No face signal arrived. Check the light and the camera, then try again.');
    const r = [], w = [];
    // Two rounds, so that the poses include the way the reader really moves between them.
    for (let i = 0; i < 2; i++) {
      document.body.dataset.phase = 'reading';
      if (i === 0) { if (!await countdown('Read this sentence', 'Look at the screen the way you do when you follow captions.')) return; }
      else { $('calTitle').textContent = 'Look back and read'; $('calBody').textContent = 'Read this line the way you follow captions.'; $('calCount').textContent = 'Hold still'; tone(880); await wait(1500); }
      r.push(...await record(2000));
      document.body.dataset.phase = 'away';
      if (i === 0) { if (!await countdown('Now write a few words', 'Look down and keep writing. A high tone tells you when to look back.')) return; }
      else { $('calTitle').textContent = 'Write again'; $('calBody').textContent = 'Keep writing until this panel closes.'; tone(330); await wait(1500); }
      w.push(...await record(2200)); if (!sdk) return;
    }
    tone(880);
    const c = calibrate(r, w);
    if (!c.ok) throw new Error(c.reason === 'same' ? 'The two poses looked the same. Put your notes lower or further to the side, then calibrate again.' : 'Your face was not steady in view. Calibrate again.');
    att = new Attention(c); say('Ready. Look down whenever you need to write.');
  } catch (e) { say(e.message, true); } finally { delete document.body.dataset.phase; $('cal').hidden = true; }
}
// Keep the captions on screen if sensing fails in the middle of a session.
async function fail(message) {
  const ready = !!att;
  await stopCamera(); $('cal').hidden = true;
  if (tr.away) { tr.lookBack(now()); draw(); }
  if (ready) { mode = 'practice'; document.body.dataset.mode = 'practice'; say(`${message} You can still hold the Down arrow key.`, true); }
  else { mode = null; $('desk').hidden = true; $('welcome').hidden = false; $('keyNote').textContent = message; }
}
async function startCamera(key) {
  await stopCamera(); apiKey = key; aliveAt = now() + 15000; hintCode = 0; hinted = false;
  const s = sdk = new SmartSpectraSDK({ apiKey: key, requestedMetrics: [...faceMetrics], enableTelemetry: false });
  s.on('streamAvailable', (st) => { $('cam').srcObject = st; });
  s.on('metrics', onMetrics);
  s.on('validationStatus', (code) => { if (sdk === s) onCode(code); });
  s.on('error', (_c, m, retryable) => {
    if (sdk !== s) return;
    if (retryable && att) return say(`Camera sensing: ${m}`, true);
    fail(`Camera sensing stopped. ${m} ${/credit/i.test(m) ? 'Add credits in your Presage account, or use practice mode.' : 'Check your internet connection and API key.'}`);
  });
  await s.start();
}
// Ten rounds of look down / look back. Tones give the cue while the reader is writing.
function tone(hz) { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(); o.frequency.value = hz; g.gain.value = 0.15; o.connect(g).connect(a.destination); o.start(); o.stop(a.currentTime + 0.25); o.onended = () => a.close(); }
async function runTest() {
  if (!sdk || !att || trial) return;
  if (now() - featureAt > 1000) return say('No face signal, so the test did not start. Check the light and that your face is in view.', true);
  $('cal').hidden = false; const phases = []; let done = false;
  try {
    if (!await countdown('Test: ten rounds', 'Low tone: look down and write. High tone: look back here.')) return;
    trial = { t0: now(), changes: [], trace: [], codes: {}, initial: att.state };
    const own = sdk;
    for (let i = 0; i < 20 && sdk === own && att; i++) {
      const down = i % 2 === 0; document.body.dataset.phase = down ? 'away' : 'reading';
      $('calTitle').textContent = down ? 'Look down and write' : 'Look here and read'; $('calBody').textContent = 'Keep going until you hear the next tone.'; $('calCount').textContent = `${(i >> 1) + 1} of 10`;
      tone(down ? 330 : 880); const start = now(); await wait(3500 + Math.random() * 1500); phases.push({ want: down ? 'away' : 'reading', start, end: now() });
    }
    done = phases.length === 20 && sdk === own && trial.trace.length > 200;
    if (!done) return say('The camera signal was lost during the test, so there is no result. Please run it again.', true);
    const s = scoreTest(phases, trial.changes, trial.initial);
    await window.desk.saveTest({ when: new Date().toISOString(), ...s, calibration: att.cal, samplesPerSecond: +(trial.trace.length / ((now() - trial.t0) / 1000)).toFixed(1), codes: trial.codes, phases: phases.map((p) => [p.want, Math.round(p.start - trial.t0), Math.round(p.end - trial.t0)]), trace: trial.trace });
    say(`Look down: ${s.lookDown.correct} of 10. Look back: ${s.lookBack.correct} of 10. Saved to test-result.json.`);
  } finally { trial = null; delete document.body.dataset.phase; $('cal').hidden = true; }
}
$('test').onclick = runTest;
function enter(m) { mode = m; active(); window.desk.awake(m === 'camera'); document.body.dataset.mode = m; $('welcome').hidden = true; $('desk').hidden = false; draw(); }
$('practice').onclick = () => { enter('practice'); say('Hold the Down arrow key to act as if you are writing.'); };
$('agree').onchange = () => { $('camera').disabled = !$('agree').checked; };
$('camera').onclick = async () => {
  const key = $('key').value.trim(); if (!key) { $('keyNote').textContent = 'Enter your SmartSpectra API key first.'; $('key').focus(); return; }
  $('camera').disabled = true; $('keyNote').textContent = 'Starting the camera…';
  try { await startCamera(key); if (!sdk) return; enter('camera'); $('keyNote').textContent = ''; say('Set up your two poses.'); await runCalibration(); }
  catch (e) { await stopCamera(); $('keyNote').textContent = `The camera could not start: ${e.message}`; }
  finally { $('camera').disabled = !$('agree').checked; }
};
$('recal').onclick = () => { if (sdk) runCalibration(); };
async function leave() { tries = 0; hold(false); mode = null; clearSource(); await stopCamera(); $('cal').hidden = true; $('desk').hidden = true; $('welcome').hidden = false; delete document.body.dataset.mode; window.desk.awake(false); }
$('leave').onclick = leave;
window.desk.key().then((k) => { if (k) $('key').value = k; });
