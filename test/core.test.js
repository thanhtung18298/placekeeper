'use strict';
const { test } = require('node:test'); const a = require('node:assert/strict');
const { scoreTest, IDX, headFeature, calibrate, Attention, Transcript, parseCaptions, LineFeed } = require('../src/core');
// Simple 3D head projected to 2D. pitch > 0 looks down.
function face(pitch, { roll = 0, scale = 100, x = 300, y = 200, noise = 0 } = {}) {
  const P = []; const put = (i, p) => { const c = Math.cos(pitch), s = Math.sin(pitch);
    const yy = p[1] * c + p[2] * s, xx = p[0], r = Math.cos(roll), q = Math.sin(roll), j = () => (Math.random() - .5) * noise;
    P[i] = { x: x + scale * (xx * r - yy * q) + j(), y: y + scale * (xx * q + yy * r) + j() }; };
  for (let i = 0; i < 468; i++) P[i] = { x: 0, y: 0 };
  put(IDX.eyeA, [-.5, 0, 0]); put(IDX.eyeB, [.5, 0, 0]); put(IDX.nose, [0, .45, .55]); put(IDX.chin, [0, 1.25, .1]); return P;
}
const many = (p, o) => Array.from({ length: 40 }, () => headFeature(face(p, { noise: 2, ...o })));
const cal = () => calibrate(many(0), many(.6));

test('feature ignores position, size and head roll', () => {
  const f = headFeature(face(.2)), g = headFeature(face(.2, { roll: .3, scale: 63, x: 80, y: 500 }));
  f.forEach((v, i) => a.ok(Math.abs(v - g[i]) < 1e-9));
});
test('bad landmarks give no feature', () => { a.equal(headFeature([]), null); a.equal(headFeature(Array(468).fill({ x: 0, y: 0 })), null); });
test('calibration rejects two identical poses and accepts a vanished face', () => {
  a.equal(calibrate(many(0), many(0)).ok, false); a.equal(calibrate([], many(1)).ok, false); a.equal(calibrate(many(0), []).w, null);
});
test('looks away and back, with a debounce', () => {
  const t = new Attention(cal()); const d = headFeature(face(.6)), u = headFeature(face(0));
  a.equal(t.sample(u, 0).state, 'reading'); a.equal(t.sample(d, 100).changed, false); a.equal(t.sample(u, 200).state, 'reading');
  t.sample(d, 300); const r = t.sample(d, 700); a.deepEqual([r.changed, r.state, r.at], [true, 'away', 300]);
  t.sample(u, 800); a.equal(t.sample(u, 1100).state, 'reading');
});
test('lost face counts as away, but lost data does not', () => {
  const t = new Attention(cal()); t.sample(null, 0); a.equal(t.sample(null, 400).state, 'away');
  a.equal(t.tick(1000).state, 'away'); const r = t.tick(2500); a.deepEqual([r.state, r.stale], ['reading', true]);
});
test('no line is skipped after looking down', () => {
  const s = new Transcript({ wps: 4 }); s.add('one two three four', 0); s.advance(0); s.advance(1000); a.equal(s.read, 1);
  s.add('five six seven eight', 1000); s.lookAway(1500, 1200); a.equal(s.read, 1);
  s.add('nine ten', 2000); s.add('eleven twelve', 3000); s.advance(9000); a.equal(s.read, 1);
  a.equal(s.lookBack(10000), 3); a.equal(s.catchingUp, true); s.advance(11000); a.equal(s.read, 2); s.advance(12000); a.equal(s.unread, 0);
  a.match(s.export(), /^one two three four\n\[looked down here\] five/);
});
test('the ribbon never moves backwards over read lines', () => {
  const s = new Transcript(); s.add('a b c d', 0); s.advance(0); s.advance(5000); s.lookAway(6000); a.equal(s.read, 1); a.deepEqual(s.marks, [0]);
});
test('reads VTT and SRT', () => {
  a.deepEqual(parseCaptions('WEBVTT\n\n00:01.500 --> 00:02.000\n<v Ann>Hi &amp; bye\n\n2\r\n01:00:00,000 --> 01:00:01,000\r\nTwo\r\nrows'), [{ ms: 1500, text: 'Hi & bye' }, { ms: 3600000, text: 'Two rows' }]);
});
test('a growing file yields only whole lines', () => { const f = new LineFeed(); a.deepEqual(f.push('hel'), []); a.deepEqual(f.push('lo\nwor'), ['hello']); a.deepEqual(f.push('ld\r\n'), ['world']); });
test('accuracy test counts misses, flips and delays', () => {
  const P = [['away', 0, 10], ['reading', 10, 20], ['away', 20, 30], ['reading', 30, 40]].map(([want, start, end]) => ({ want, start, end }));
  const s = scoreTest(P, [{ t: 2, state: 'away' }, { t: 13, state: 'reading' }, { t: 32, state: 'away' }, { t: 34, state: 'reading' }]);
  a.deepEqual([s.lookDown.correct, s.lookBack.correct], [1, 1]); a.equal(s.rows[0].delayMs, 2); a.equal(s.rows[2].delayMs, null); a.equal(s.rows[3].flips, 2);
});
test('works when both poses drift away from calibration', () => {
  for (const [lo, hi] of [[0, 1], [0.75, 1.35], [0.3, 1.3], [-0.3, 0.5]]) {
    const t = new Attention(cal()), P = [], C = []; let now = 0;
    for (let i = 0; i < 12; i++) { const down = i % 2 === 0, start = now; for (let k = 0; k < 100; k++, now += 40) { const r = t.sampleScore((down ? hi : lo) + Math.sin(k) * 0.03, now); if (r.changed) C.push({ t: now, state: r.state }); } P.push({ want: down ? 'away' : 'reading', start, end: now }); }
    const s = scoreTest(P.slice(2), C); a.deepEqual([lo, s.lookDown.correct, s.lookBack.correct], [lo, 5, 5]);
  }
});
test('the reader can correct a stuck hold', () => {
  const t = new Attention(cal()); for (let n = 0; n < 1000; n += 40) t.sampleScore(0.8, n); a.equal(t.state, 'away');
  a.equal(t.setReading(1000).changed, true); for (let n = 1040; n < 9000; n += 40) t.sampleScore(0.8, n); a.equal(t.state, 'reading');
});
test('a state that never changes is not scored as success', () => {
  const s = scoreTest([{ want: 'away', start: 0, end: 5 }, { want: 'reading', start: 5, end: 9 }], [], 'away'); a.deepEqual([s.lookDown.correct, s.lookBack.correct], [1, 0]);
});
test('turning to the side holds the place and does not spoil the reading level', () => {
  const read = [.57, 1.27, -.02], write = [.63, 1.02, -.02], aside = [.56, 1.47, .34];
  const jitter = (f) => f.map((v, i) => v + ((n = (n * 7 + 3) % 11) - 5) * .001 * (i + 1)); let n = 1;
  const c = calibrate(Array.from({ length: 40 }, () => jitter(read)), Array.from({ length: 40 }, () => jitter(write)));
  for (const side of [1, -1]) {
    const t = new Attention(c); let ms = 0;
    const hold = (f, sec) => { for (let i = 0; i < sec * 20; i++) t.sample(f && jitter(f), ms += 50); return t.state; };
    const turned = [aside[0], aside[1], aside[2] * side];
    a.equal(hold(read, 3), 'reading'); a.equal(hold(turned, 5), 'away'); a.equal(hold(read, 5), 'reading');
    a.equal(hold(write, 5), 'away'); a.equal(hold(turned, 2), 'away'); a.equal(hold(write, 5), 'away'); a.equal(hold(read, 3), 'reading');
    a.equal(hold(null, 3), 'away'); a.equal(hold(read, 3), 'reading');
  }
});
