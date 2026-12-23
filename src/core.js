'use strict';
// Pure logic: no DOM, no camera. Everything here is covered by test/core.test.js.

// ---------- 1. Where is the reader looking? ----------
// Indices follow the 468-point face mesh used by the SDK landmarks.
const IDX = { nose: 1, chin: 152, eyeA: 33, eyeB: 263 };

function headFeature(points) {
  if (!points || points.length <= IDX.eyeB) return null;
  const n = points[IDX.nose], c = points[IDX.chin], a = points[IDX.eyeA], b = points[IDX.eyeB];
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const eye = Math.hypot(b.x - a.x, b.y - a.y);
  if (!(eye > 0)) return null;
  // Rotate into the face frame so a tilted head does not look like a nod.
  const ux = (b.x - a.x) / eye, uy = (b.y - a.y) / eye;
  let vx = -uy, vy = ux;
  if ((c.x - mx) * vx + (c.y - my) * vy < 0) { vx = -vx; vy = -vy; }
  const down = (p) => ((p.x - mx) * vx + (p.y - my) * vy) / eye;
  const side = (p) => ((p.x - mx) * ux + (p.y - my) * uy) / eye;
  const f = [down(n), down(c), side(n)];
  return f.every(Number.isFinite) ? f : null;
}

const median = (xs) => { const s = [...xs].sort((p, q) => p - q); return s[s.length >> 1]; };
const dist = (p, q) => Math.hypot(...p.map((v, i) => v - q[i]));

// A few still seconds make every measurement look steadier than it is over an hour, so none is trusted beyond this.
const NOISE = 0.03;
// How far the nose may move to the side, in eye widths, beyond the two calibrated poses.
const TURN = 0.15;

// Two poses are recorded for each person, twice each: reading the screen, and writing notes.
function calibrate(reading, writing) {
  if (reading.length < 10) return { ok: false, reason: 'reading' };
  const centre = (set) => set[0].map((_, i) => median(set.map((f) => f[i])));
  const r = centre(reading);
  // If the face disappears when the person writes, losing the face is the signal.
  if (writing.length < 10) return { ok: true, r, w: null };
  const w = centre(writing);
  // Trust the measurements that stay steady within a pose more than the ones that wander.
  const spread = (set, c, i) => median(set.map((f) => Math.abs(f[i] - c[i])));
  const k = r.map((_, i) => 1 / Math.max(NOISE, spread(reading, r, i) + spread(writing, w, i)) ** 2);
  const gap = Math.sqrt(r.reduce((t, _, i) => t + k[i] * (w[i] - r[i]) ** 2, 0));
  if (dist(r, w) < 0.06 || gap < 1.5) return { ok: false, reason: 'same' };
  return { ok: true, r, w, k };
}

// Position on the line between the two poses: 0 = reading, 1 = writing.
function poseScore(f, cal) {
  if (!cal.w) return 0;
  let dot = 0, len = 0;
  for (let i = 0; i < f.length; i++) { const d = cal.w[i] - cal.r[i], k = cal.k ? cal.k[i] : 1; dot += k * (f[i] - cal.r[i]) * d; len += k * d * d; }
  return dot / len;
}

// Turned to a neighbour or a door: neither of the two poses, so it must not move their levels.
function turnedAside(f, cal) {
  const a = cal.r[2], b = cal.w ? cal.w[2] : a;
  return f[2] < Math.min(a, b) - TURN || f[2] > Math.max(a, b) + TURN;
}

// People shift in their chair, so neither pose stays where calibration left it.
// Both levels follow the reader slowly, and a clear drop counts as looking back
// even if the head does not return to exactly the calibrated pose.
class Attention {
  constructor(cal, opt = {}) {
    this.cal = cal; this.state = 'reading'; this.pending = null; this.since = 0; this.last = null;
    this.awayMs = opt.awayMs ?? 350; this.backMs = opt.backMs ?? 250; this.staleMs = opt.staleMs ?? 2000; this.tau = opt.tau ?? 4000;
    this.lo = 0; this.hi = 1; this.score = 0; this.seen = false; this.gone = false;
  }
  // feature = null means the SDK reported that no face is visible.
  sample(feature, now) {
    if (!feature || turnedAside(feature, this.cal)) {
      this.last = now; const r = this._settle('away', now);
      if (r.changed) this.gone = true;
      return r;
    }
    return this.sampleScore(poseScore(feature, this.cal), now);
  }
  sampleScore(s, now) {
    const dt = this.last === null ? 0 : Math.min(200, now - this.last);
    // Move quickly toward a more extreme pose and slowly back.
    const follow = (level, outward) => level + (1 - Math.exp(-dt / (outward ? this.tau / 5 : this.tau))) * (s - level);
    this.last = now; this.score = s;
    if (!this.cal.w) return this._settle('reading', now);
    const gap = Math.max(0.3, this.hi - this.lo), mid = this.hi - gap / 2;
    // Until the reader has looked back once, the reading level is only a guess, so a smaller drop is enough.
    let want;
    // Coming back from a turned or hidden face: compare with the reading level kept from before.
    if (this.gone) want = s > this.lo + Math.min(gap, 1) * 0.6 ? 'away' : 'reading';
    else if (this.state === 'away') want = s < mid - gap * 0.1 || s < this.hi - (this.seen ? Math.max(0.45, gap * 0.5) : 0.45) ? 'reading' : 'away';
    else want = s > this.lo + Math.min(gap, 1) * 0.6 ? 'away' : 'reading';
    if (want === this.state) { if (want === 'away') this.hi = follow(this.hi, s > this.hi); else this.lo = follow(this.lo, s < this.lo); }
    const r = this._settle(want, now);
    if (r.changed) { this._anchor(s); this.gone = false; }
    else if (this.gone && want === 'away') { if (this.facing === undefined) this.facing = now; if (now - this.facing >= this.awayMs) { this.gone = false; this._anchor(s); } }
    if (!this.gone || want === 'reading') this.facing = undefined;
    return r;
  }
  _anchor(s) {
    if (this.state === 'away') this.hi = Math.max(s, this.lo + 0.3);
    else { this.lo = s; this.seen = true; this.hi = Math.max(this.hi, s + 0.3); }
  }
  // The reader says "I am reading now". Take the current pose as the reading pose.
  setReading(now) {
    const changed = this.state === 'away'; this.gone = false; this.facing = undefined; this.facing = undefined;
    this.state = 'reading'; this.pending = null; this.lo = this.score; this.hi = Math.max(this.hi, this.lo + 0.4);
    return { changed, state: 'reading', at: now };
  }
  // No data is not the same as looking away. Fall back to normal captions.
  tick(now) {
    if (this.last !== null && now - this.last > this.staleMs && this.state === 'away') {
      this.state = 'reading'; this.pending = null; this.gone = false; return { changed: true, state: 'reading', at: now, stale: true };
    }
    return { changed: false, state: this.state };
  }
  _settle(want, now) {
    if (want === this.state) { this.pending = null; return { changed: false, state: this.state }; }
    if (this.pending !== want) { this.pending = want; this.since = now; }
    if (now - this.since < (want === 'away' ? this.awayMs : this.backMs)) return { changed: false, state: this.state };
    this.state = want; this.pending = null;
    return { changed: true, state: want, at: this.since };
  }
}

// ---------- 2. Keeping the reader's place ----------
const words = (t) => t.trim().split(/\s+/).filter(Boolean).length;

class Transcript {
  constructor(opt = {}) {
    this.lines = []; this.read = 0; this.away = false; this.credit = 0; this.clock = null;
    this.wps = opt.wps ?? 4; this.marks = [];
  }
  add(text, now) { this.lines.push({ text, at: now, n: Math.max(1, words(text)) }); }
  get unread() { return this.lines.length - this.read; }
  get catchingUp() { return !this.away && this.unread > 1; }
  // Reading time only accumulates while the reader is looking at the screen.
  advance(now) {
    const from = this.clock ?? now; this.clock = now;
    if (this.away || !this.unread) { if (!this.unread) this.credit = 0; return; }
    let t = from;
    while (this.read < this.lines.length) {
      const l = this.lines[this.read];
      if (l.at > t) { t = l.at; this.credit = 0; }
      if (t >= now) break;
      const need = (l.n / this.wps) * 1000 - this.credit;
      if (now - t >= need) { t += need; this.credit = 0; this.read++; } else { this.credit += now - t; break; }
    }
  }
  // `at` is when the head started to move, before the debounce confirmed it.
  lookAway(now, at = now) {
    if (this.away) return;
    this.advance(Math.max(this.clock ?? at, at)); this.clock = now; this.credit = 0; this.away = true;
    const i = Math.min(this.read, Math.max(0, this.lines.length - 1));
    if (this.lines.length && this.marks.at(-1) !== i) this.marks.push(i);
  }
  lookBack(now) { if (!this.away) return 0; this.away = false; this.clock = now; this.credit = 0; return this.unread; }
  skipToLive() { this.read = this.lines.length; this.credit = 0; }
  export() {
    return this.lines.map((l, i) => (this.marks.includes(i) ? '[looked down here] ' : '') + l.text).join('\n') + '\n';
  }
}

// ---------- 3. Caption files ----------
function parseCaptions(src) {
  const out = [];
  const time = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})\s+-->/;
  const blocks = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (const b of blocks) {
    const rows = b.split('\n'), k = rows.findIndex((r) => time.test(r));
    if (k < 0) continue;
    const m = rows[k].match(time);
    const text = rows.slice(k + 1).join(' ').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ').trim();
    if (text) out.push({ ms: ((+(m[1] || 0) * 60 + +m[2]) * 60 + +m[3]) * 1000 + +m[4], text });
  }
  return out.sort((a, b) => a.ms - b.ms);
}

// Turns a growing text file into complete lines, keeping any partial last line.
class LineFeed {
  constructor() { this.rest = ''; }
  push(chunk) {
    const parts = (this.rest + chunk).replace(/\r\n?/g, '\n').split('\n');
    this.rest = parts.pop();
    return parts.map((s) => s.trim()).filter(Boolean);
  }
}

// ---------- 4. Scoring the accuracy test ----------
// phases: [{want, start, end}], changes: [{t, state}] in time order.
function scoreTest(phases, changes, initial = 'reading') {
  let state = initial, k = 0;
  const rows = phases.map((p) => {
    while (k < changes.length && changes[k].t < p.start) state = changes[k++].state;
    let reached = state === p.want ? 0 : null, flips = 0;
    while (k < changes.length && changes[k].t < p.end) {
      const c = changes[k++]; state = c.state;
      if (c.state === p.want && reached === null) reached = c.t - p.start; else flips++;
    }
    return { want: p.want, ok: state === p.want && reached !== null && flips === 0, delayMs: reached === null ? null : Math.round(reached), flips };
  });
  const part = (w) => { const s = rows.filter((x) => x.want === w), d = s.filter((x) => x.delayMs !== null).map((x) => x.delayMs); return { correct: s.filter((x) => x.ok).length, total: s.length, medianDelayMs: d.length ? median(d) : null }; };
  return { lookDown: part('away'), lookBack: part('reading'), rows };
}

module.exports = { scoreTest, IDX, headFeature, calibrate, poseScore, Attention, Transcript, parseCaptions, LineFeed, words };
