import { createOCREngine } from './tesseract-lib.js';

/* Murdoko clue reader. Runs as a module worker, and only starts when somebody adds a clue page.
 * The photo is handled here on the device: nothing is sent anywhere.
 *
 * 1. findBlocks: picks out printed text by its thin dark strokes, joins the letters into lines and the lines into cards.
 * 2. Each line is redrawn clean, level and at one size, without the artwork round it, then read by Tesseract.
 * 3. sortCards: splits each card into a name and a clue, and works out which letter it belongs to.
 *
 * Tesseract is in tesseract-lib.js and tesseract-core.wasm, and its English data in reader-english.txt. See LICENCES.txt.
 */

// Largest (or smallest) value within r pixels, along rows then columns.
function spread(src, W, H, r, most) {
  const pick = most ? (a, b) => (a > b ? a : b) : (a, b) => (a < b ? a : b);
  function line(from, to, start, step, n) {
    const size = 2 * r + 1, a = new Uint8Array(n + 2 * r), f = new Uint8Array(n + 2 * r), b = new Uint8Array(n + 2 * r), edge = most ? 0 : 255;
    a.fill(edge); for (let i = 0; i < n; i++) a[i + r] = from[start + i * step];
    for (let i = 0; i < a.length; i++) f[i] = i % size ? pick(f[i - 1], a[i]) : a[i];
    for (let i = a.length - 1; i >= 0; i--) b[i] = (i + 1) % size && i + 1 < a.length ? pick(b[i + 1], a[i]) : a[i];
    for (let i = 0; i < n; i++) to[start + i * step] = pick(b[i], f[i + 2 * r]);
  }
  const mid = new Uint8Array(W * H), out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) line(src, mid, y * W, 1, W);
  for (let x = 0; x < W; x++) line(mid, out, x, W, H);
  return out;
}

function smooth(a, W, H) {
  const out = new Uint8Array(a);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const k = y * W + x; out[k] = (a[k - W - 1] + a[k - W + 1] + a[k + W - 1] + a[k + W + 1] + 2 * (a[k - W] + a[k + W] + a[k - 1] + a[k + 1]) + 4 * a[k] + 8) >> 4; }
  return out;
}

const middle = a => a.slice().sort((x, y) => x - y)[a.length >> 1];

export function findBlocks(img) {
  const W = img.width, H = img.height, d = img.data, long = Math.max(W, H), grey = new Uint8Array(W * H);
  for (let i = 0; i < grey.length; i++) grey[i] = (d[4 * i] * 77 + d[4 * i + 1] * 150 + d[4 * i + 2] * 29) >> 8;
  const soft = smooth(smooth(grey, W, H), W, H); // evens out camera grain and the dots colour printing is made of
  // The paper behind the text: thin strokes vanish, large dark areas such as hair and coats stay dark.
  const r = Math.max(3, Math.round(long * 0.0032));
  const paper = spread(spread(soft, W, H, r, true), W, H, r, false);
  const ink = new Uint8Array(W * H);
  for (let i = 0; i < ink.length; i++) ink[i] = paper[i] > 45 && soft[i] < paper[i] * 0.8 ? 1 : 0;

  // Joined-up patches of ink.
  const label = new Int32Array(W * H), parts = [null], stack = new Int32Array(W * H);
  for (let s = 0; s < ink.length; s++) {
    if (!ink[s] || label[s]) continue;
    const id = parts.length, p = { id, dark: 1, x0: W, x1: 0, y0: H, y1: 0, n: 0 }; let top = 0; stack[top++] = s; label[s] = id;
    while (top) {
      const k = stack[--top], x = k % W, y = (k / W) | 0; p.n++; p.dark = Math.min(p.dark, soft[k] / paper[k]);
      if (x < p.x0) p.x0 = x; if (x > p.x1) p.x1 = x; if (y < p.y0) p.y0 = y; if (y > p.y1) p.y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, q = Y * W + X;
        if (X >= 0 && Y >= 0 && X < W && Y < H && ink[q] && !label[q]) { label[q] = id; stack[top++] = q; }
      }
    }
    p.w = p.x1 - p.x0 + 1; p.h = p.y1 - p.y0 + 1; parts.push(p);
  }
  const letters = parts.filter(p => p && p.h >= long * 0.0055 && p.h <= long * 0.036 && p.w <= long * 0.075 && p.w <= p.h * 7 && p.n >= p.w * p.h * 0.12 && p.n > 12).sort((a, b) => a.x0 - b.x0);

  // Letters into lines: each takes the nearest one to its right at about the same height on the page.
  const next = new Map(), before = new Set();
  letters.forEach((a, i) => {
    let best = null, low = 1e9;
    for (let j = i + 1; j < letters.length; j++) {
      const b = letters[j], tall = Math.max(a.h, b.h), gap = b.x0 - a.x1; if (gap > tall * 1.1) { if (b.x0 - a.x1 > long * 0.04) break; continue; }
      const over = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (gap < -a.w * 0.6 || over < Math.min(a.h, b.h) * 0.55 || tall > Math.min(a.h, b.h) * 2.6 || before.has(b)) continue;
      const cost = Math.max(0, gap) + Math.abs(a.y1 - b.y1) * 0.7; if (cost < low) { low = cost; best = b; }
    }
    if (best) { next.set(a, best); before.add(best); }
  });
  let lines = [];
  letters.forEach(a => { if (before.has(a)) return; const l = []; for (let p = a; p; p = next.get(p)) l.push(p); if (l.length >= 2) lines.push(l); });
  function boxed(l) { return { parts: l, x0: Math.min(...l.map(p => p.x0)), x1: Math.max(...l.map(p => p.x1)), y0: Math.min(...l.map(p => p.y0)), y1: Math.max(...l.map(p => p.y1)), h: middle(l.map(p => p.h)) }; }
  lines = lines.map(boxed);
  // Mend lines that broke in two, such as either side of a thin letter.
  for (let again = true; again;) {
    again = false;
    outer: for (const a of lines) for (const b of lines) {
      if (a === b || b.x0 < a.x0) continue;
      const end = a.parts[a.parts.length - 1], start = b.parts[0], tall = Math.max(a.h, b.h), gap = b.x0 - a.x1;
      if (gap < tall * 1.5 && gap > -tall && Math.abs(end.y1 - start.y1) < tall * 0.6 && Math.max(a.h, b.h) < Math.min(a.h, b.h) * 1.7) {
        lines = lines.filter(l => l !== a && l !== b); lines.push(boxed(a.parts.concat(b.parts).sort((p, q) => p.x0 - q.x0))); again = true; break outer;
      }
    }
  }
  // Letters left out of the chain, dots, commas and full stops: anything of a likely size that sits in the line's own band.
  const spareParts = parts.filter(p => p && p.n >= 4 && p.h <= long * 0.036 && p.w <= long * 0.075), used = new Set(lines.flatMap(l => l.parts));
  lines.sort((a, b) => b.parts.length - a.parts.length);
  lines = lines.filter(l => {
    if (l.gone) return false; let grew = true; l.tilt = slope(l);
    while (grew) {
      grew = false; const cx = (l.x0 + l.x1) / 2, mid = l.parts.map(p => [(p.y0 + p.y1) / 2 - l.tilt * ((p.x0 + p.x1) / 2 - cx), p.y0 - l.tilt * ((p.x0 + p.x1) / 2 - cx), p.y1 - l.tilt * ((p.x0 + p.x1) / 2 - cx)]);
      const top = middle(mid.map(m => m[1])), foot = middle(mid.map(m => m[2])), tall = Math.max(l.h, foot - top);
      for (const p of spareParts) {
        if (used.has(p) || p.x1 < l.x0 - tall * 0.8 || p.x0 > l.x1 + tall * 0.8) continue;
        const lift = l.tilt * ((p.x0 + p.x1) / 2 - cx), c = (p.y0 + p.y1) / 2 - lift; if (c < top - tall * 0.5 || c > foot + tall * 0.25 || p.h > tall * 2.4) continue;
        const speck = p.h < tall * 0.5; if (speck && (p.x0 > l.x1 + tall * 0.45 || p.x1 < l.x0)) continue; // marks past the end are usually artwork
        used.add(p); l.parts.push(p); if (!speck) { l.x0 = Math.min(l.x0, p.x0); l.x1 = Math.max(l.x1, p.x1); grew = true; }
      }
      if (grew) lines.forEach(o => { // a shorter piece of the same line
        if (o === l || o.gone) return; const lift = l.tilt * ((o.x0 + o.x1) / 2 - cx), c = middle(o.parts.map(p => p.y1)) - lift;
        if (Math.abs(c - foot) < tall * 0.4 && o.x0 < l.x1 + tall && o.x1 > l.x0 - tall && o.h < l.h * 1.7) { o.gone = true; l.parts.push(...o.parts); }
      });
    }
    trimEnds(l); if (l.parts.length < 2) return false;
    Object.assign(l, boxed(l.parts)); l.h = middle(l.parts.filter(p => p.h > (l.y1 - l.y0) * 0.35).map(p => p.h).concat(l.parts.length ? [] : [0])); return true;
  }).filter(l => l.parts.length >= 3 && l.x1 - l.x0 > l.h * 1.8);

  // Lines into cards: one directly under another.
  lines.sort((a, b) => a.y0 - b.y0);
  const blocks = [];
  lines.forEach(l => {
    let best = null, low = 1e9;
    blocks.forEach(b => {
      const last = b[b.length - 1], gap = l.y0 - last.y1, over = Math.min(l.x1, last.x1) - Math.max(l.x0, last.x0), tall = Math.max(l.h, last.h);
      const off = Math.abs((l.x0 + l.x1) / 2 - (last.x0 + last.x1) / 2);
      if (gap < tall * 1.9 && gap > -tall * 0.9 && over > Math.min(l.x1 - l.x0, last.x1 - last.x0) * 0.6 && off < long * 0.03 && off + Math.abs(gap) < low) { low = off + Math.abs(gap); best = b; }
    });
    if (best) best.push(l); else blocks.push([l]);
  });
  return { W, H, long, grey, paper, label, blocks };
}

// The frame round a name can look like letters: fainter than the print, or a tall thin bar standing off to one side.
function trimEnds(l) {
  const big = l.parts.filter(p => p.h > l.h * 0.5), dark = middle(big.map(p => p.dark));
  l.parts = l.parts.filter(p => p.dark < dark + 0.22).sort((a, b) => a.x0 - b.x0);
  for (const side of [0, 1]) for (;;) {
    const p = l.parts.filter(q => q.h > l.h * 0.5); if (p.length < 3) return;
    const end = side ? p[p.length - 1] : p[0], rest = p.filter(q => q !== end), gap = side ? end.x0 - Math.max(...rest.map(q => q.x1)) : Math.min(...rest.map(q => q.x0)) - end.x1;
    if (!(gap > l.h * 0.3 && end.w < end.h * 0.42)) break;
    l.parts = l.parts.filter(q => side ? q.x0 < end.x0 : q.x0 > end.x1);
  }
}

function slope(l) { // how far the feet of the letters rise or fall along the line
  const p = l.parts, tilts = [];
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) { const dx = p[j].x0 - p[i].x0; if (dx > l.h * 2) tilts.push((p[j].y1 - p[i].y1) / dx); }
  return tilts.length ? Math.max(-0.2, Math.min(0.2, middle(tilts))) : 0;
}

/* One line on clean white, level, with capitals about 40 pixels high.
   how: 'letters' keeps only the patches found to be this line's letters, 'bold' does too but drops faint edges,
   'strip' keeps everything in the line's band, for letters that touch a frame or were missed, and 'cut' does that without faint marks. */
export function redraw(page, l, how) {
  const { W, H, grey, paper, label } = page, mine = new Set(l.parts.map(p => p.id)), band = how === 'strip' || how === 'cut', k = (how === 'bold' ? 46 : 38) / l.tall, pad = 24, more = how === 'strip' ? l.tall * 0.9 : 0;
  // Faint print is darkened to match the rest.
  const black = l.parts.length ? Math.max(0.25, Math.min(0.62, middle(l.parts.map(p => p.dark)))) : 0.35, white = how === 'bold' || how === 'cut' ? black + (1 - black) * 0.5 : 0.95;
  const x0 = l.x0 - more, y0 = l.y0 - 2, wide = l.x1 - l.x0 + 2 * more + 2, high = l.y1 - y0 + 3;
  const w = Math.ceil(wide * k) + 2 * pad, h = Math.ceil(high * k) + 2 * pad, out = new Uint8ClampedArray(w * h * 4).fill(255), cx = (l.x0 + l.x1) / 2, seen = new Map();
  function near(x, y) { for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const X = x + a, Y = y + b; if (X >= 0 && Y >= 0 && X < W && Y < H && mine.has(label[Y * W + X])) return true; } return false; }
  function tone(x, y) { // 255 on the paper, or outside the line
    if (x < 0 || y < 0 || x >= W || y >= H) return 255; const q = y * W + x; let v = seen.get(q);
    if (v === undefined) { v = band || near(x, y) ? Math.max(0, Math.min(255, (grey[q] / Math.max(1, paper[q]) - black) * 255 / (white - black))) : 255; seen.set(q, v); } return v;
  }
  const last = band ? high : 1e9;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = (x - pad) / k + x0, up = (y - pad) / k, Y = up + y0 + l.tilt * (X - cx), i = Math.floor(X), j = Math.floor(Y), a = X - i, b = Y - j; if (band && (up < 0 || up > last || X < x0 || X > x0 + wide)) continue;
    const v = (tone(i, j) * (1 - a) + tone(i + 1, j) * a) * (1 - b) + (tone(i, j + 1) * (1 - a) + tone(i + 1, j + 1) * a) * b, q = 4 * (y * w + x);
    out[q] = out[q + 1] = out[q + 2] = v;
  }
  return { width: w, height: h, data: out };
}

// Printed text only: plain letters, figures and everyday punctuation.
export function clean(t, max) {
  return String(t).replace(/[\u2018\u2019`]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^A-Za-z0-9\u00c0-\u017f .,;:!?'"()&\/-]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}
function titled(t) { return t.toLowerCase().replace(/(^|[ '-])([a-z\u00e0-\u017f])/g, (_, a, b) => a + b.toUpperCase()).replace(/'S\b/g, "'s"); }

// Slips the reader makes with this kind of print: a lost space before or after "a", and a comma for a full stop.
function mend(t) {
  return t.replace(/\ba(?=(barrel|crate|chair|table|tree|shrub|shelf|bed|carpet|rug|horse|boar|pig|statue|ship|boat|man|woman|mud|boulder|corner)\b)/gi, 'a ').replace(/\b(in|on|of|was|with|beside|at|by)a\b/gi, '$1 a').replace(/\s+([.,!?])/g, '$1').replace(/,(?= (He|She|They|There|Everyone|Nobody|No one)\b)/g, '.').replace(/[,;:]$/, '.').replace(/\bwa[bcepz]\b/g, 'was').replace(/\bmurdere[tnf]\b/g, 'murderer').replace(/(^|[.!?] )(?:I le|Iie|Ie|te|Ile|le|de|fle|hc|lle)(?= was\b)/gi, '$1He').replace(/([.!?]) [a-z]{1,2}$/, '$1');
}
const small = t => /(^|\s)[a-z]{2,}[.,]?(\s|$)/.test(t) && t.length > 5;
const opens = t => /^(the victim|(s?he|they|there) (was|were))\b/i.test(t);
const says = t => /\b(he|she|they|him|her|his|was|were|victim|murderer|row|column|area|beside|alone)\b/i.test(t);
function nameFrom(t) {
  let w = clean(t, 80).replace(/[^A-Za-z\u00c0-\u017f '-]/g, ' ').split(' ').map(x => x.replace(/^['-]+|['-]+$/g, '')).filter(Boolean);
  if (w.some(x => x.length > 2)) w = w.filter(x => x.length > 2); // one or two letters on their own are bits of the frame
  return titled(w.join(' ')).slice(0, 40);
}

/* cards: [{ x, y, names: [{ name, sure }], text, sure }] in any order, letters: the people in this puzzle.
   Returns { clues: { A: { name, text } }, all: 'clue for everyone', check: ['B'] } */
export function sortCards(cards, letters, long) {
  const told = cards.filter(c => says(c.text) && !/^\W*the murderer (is|was)\W*$/i.test(c.text)), named = told.filter(c => c.names.length), low = Math.max(...named.map(c => c.y), 0);
  const loose = c => !c.names.length && !opens(c.text.replace(/^there.*/i, '')) && c.y > low + long * 0.03;
  const all = told.filter(loose).map(c => c.text).join(' ').slice(0, 400), list = told.filter(c => !loose(c) && /\b(he|she|they|him|her|his|their|victim)\b/i.test(c.text)); if (list.length < 2) return { clues: {}, all: '', check: [] };

  // Reading order: the cards stand in uneven rows.
  list.sort((a, b) => a.y - b.y); let row = 0; list.forEach((p, i) => { if (i && p.y - list[i - 1].y > long * 0.045) row++; p.row = row; });
  list.sort((a, b) => a.row - b.row || a.x - b.x);

  const out = { clues: {}, all, check: [] };
  const starts = (c, l) => c.names.some(n => n.name[0] === l);
  function give(l, c) {
    // Sure readings win, and so do whole ones and ones that came out the same more than once.
    const worth = n => n.sure + 0.05 * Math.min(n.name.length, 8) + 0.1 * c.names.filter(q => q.name === n.name).length, order = c.names.filter(n => n.sure > 0.2).sort((a, b) => worth(b) - worth(a));
    const fit = order.find(n => n.name[0] === l), any = order[0] && (order.find(n => n.name.endsWith(' ' + order[0].name)) || order[0]); // the whole of a two-line name
    out.clues[l] = { name: fit ? fit.name : any ? l + any.name.slice(1) : '', text: c.text.slice(0, 400) };
    if (!fit || fit.sure < 0.65 || c.sure < 0.75) out.check.push(l);
  }
  const dead = letters.indexOf('V') >= 0 && list.filter(c => /\bvictim\b/i.test(c.text))[0]; if (dead) { give('V', dead); list.splice(list.indexOf(dead), 1); }
  // Names run A, B, C... down the page. Lining the two lists up means a misread first letter, or a missed card, does not shift the rest.
  const L = letters.filter(l => !(dead && l === 'V')), N = list.length, M = L.length, S = [], from = [];
  for (let i = 0; i <= N; i++) { S.push([]); from.push([]); for (let j = 0; j <= M; j++) {
    if (!i && !j) { S[0].push(0); from[0].push(''); continue; }
    const o = []; if (i && j) o.push([S[i - 1][j - 1] + (starts(list[i - 1], L[j - 1]) ? 3 : 0.5), 'both']); if (i) o.push([S[i - 1][j] - 1, 'card']); if (j) o.push([S[i][j - 1] - 1, 'letter']);
    o.sort((a, b) => b[0] - a[0]); S[i].push(o[0][0]); from[i].push(o[0][1]);
  } }
  for (let i = N, j = M; i || j;) { const f = from[i][j]; if (f === 'both') { give(L[j - 1], list[i - 1]); i--; j--; } else if (f === 'card') i--; else j--; }
  out.check.sort(); return out;
}

export function readPage(engine, img, letters, tell) {
  const page = findBlocks(img), cards = []; let done = 0;
  function read(l, how) {
    engine.loadImage(redraw(page, l, how)); const got = engine.getTextBoxes('line').filter(t => /[A-Za-z0-9]/.test(t.text) && t.confidence > 0.2);
    return { text: clean(got.map(t => t.text).join(' '), 200), sure: got.length ? Math.min(...got.map(t => t.confidence)) : 0 };
  }
  function best(a, b) { // of two readings of one line
    const size = t => t.text.replace(/[^A-Za-z]/g, '').length; if (Math.min(a.sure, b.sure) > 0.8) return size(b) > size(a) ? b : a; return b.sure > a.sure ? b : a;
  }
  page.blocks.forEach(b => {
    b.forEach(l => { const t = l.parts.map(p => p.h).sort((x, y) => x - y); l.tall = Math.max(6, t[Math.floor(t.length * 0.85)]); l.got = read(l, 'letters'); if (l.got.sure < 0.75) { const again = best(l.got, read(l, 'strip')); if (small(again.text) || opens(again.text)) l.got = again; } });
    if (tell) tell(++done / page.blocks.length);
    const at = b.findIndex((l, i) => l.got.sure > 0.6 && (opens(l.got.text) || (says(l.got.text) && small(l.got.text)) || (small(l.got.text) && (i === b.length - 1 || l.tall < 1.25 * middle(b.slice(i + 1).map(q => q.tall)))))); if (at < 0) return;
    const body = b.slice(at), size = middle(body.map(l => l.tall)), names = [], above = b.slice(0, at).reverse();
    if (above.some(l => /^\W*\d{1,3}[^a-z]{0,3} [A-Z][A-Za-z ]{3}/.test(l.got.text))) return; // the puzzle's own heading
    body.forEach(l => { l.got = best(l.got, read(l, 'strip')); });
    // A clue that starts mid-sentence has lost its first line.
    if (/^[a-z]/.test(body[0].got.text)) {
      const f = body[0], up = size * 1.55, over = Object.assign({}, f, { parts: [], x0: f.x0 - size, x1: f.x1 + size, y0: f.y1 - up - size * 1.2, y1: f.y1 - up + size * 0.35 }), t = read(over, 'strip');
      if (t.sure > 0.55 && /^[A-Z][a-z]* [a-z]/.test(t.text)) body.unshift(Object.assign(over, { got: t }));
    }
    // A last line whose letters ran together is still there under the others.
    const end = body[body.length - 1], step = body.length > 1 ? (end.y1 - body[0].y1) / (body.length - 1) : size * 1.35, under = Object.assign({}, end, { y0: end.y0 + step, y1: end.y1 + step });
    if (!/[.!?]$/.test(end.got.text)) { const t = read(under, 'strip'); t.text = t.text.replace(/([.!?])[^A-Za-z]*$/, '$1'); if (t.sure > 0.55 && /^[A-Za-z][a-z]{2,}/.test(t.text)) body.push(Object.assign(under, { got: t })); }
    if (above.length) {
      const n = above[0], two = above[1] && above[1].got.sure > 0.4 && n.y0 - above[1].y1 < n.tall * 0.5 && !/[a-z]{2}/.test(n.got.text) && above[1].got.text.replace(/[^A-Za-z]/g, '').length > 3 ? above[1] : null;
      n.tilt = body[0].tilt; if (two) two.tilt = n.tilt;
      ['letters', 'bold', 'strip', 'cut'].forEach(how => {
        const t = read(n, how), u = two && read(two, how), name = nameFrom((u ? u.text + ' ' : '') + t.text);
        if (name.length > 1) names.push({ name, sure: Math.min(t.sure, u ? u.sure : 1) });
      });
    }
    if (!names.some(n => n.sure > 0.6) && !/^(there|nobody|no|everyone|every|each|exactly|only)\b/i.test(body[0].got.text)) [3, 4.8].forEach(up => { // the name was tangled in its frame: read whatever is printed just above the clue
      const top = body[0], mid = (Math.min(...body.map(l => l.x0)) + Math.max(...body.map(l => l.x1))) / 2, half = Math.max(size * 3.4, (Math.max(...body.map(l => l.x1)) - Math.min(...body.map(l => l.x0))) / 2);
      const t = read({ parts: [], tilt: top.tilt, tall: size * 1.15, x0: mid - half, x1: mid + half, y0: top.y0 - up * size, y1: top.y0 - 0.55 * size }, 'cut'), name = nameFrom(t.text); if (name.length > 2 && t.sure > 0.3) names.push({ name, sure: t.sure });
    });
    const good = body.filter(l => l.got.sure > 0.45), sure = good.length < body.length - (body[body.length - 1].got.text ? 0 : 1) ? 0 : Math.min(...good.map(l => l.got.sure)); if (!good.length) return;
    cards.push({ big: above.length ? above[0].tall : 0, x: (body[0].x0 + body[0].x1) / 2, y: body[0].y0, names, text: mend(good.map(l => l.got.text).join(' ')), sure });
  });
  const usual = middle(cards.map(c => c.big).filter(Boolean).concat(1e9)), people = cards.filter(c => c.big < usual * 1.5); // the heading is printed much larger than the names
  return Object.assign(sortCards(people, letters, page.long), { cards: people });
}

if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) {
  self.onmessage = async e => {
    try {
      self.postMessage({ stage: 'read', part: 0 });
      const engine = await createOCREngine({ wasmBinary: e.data.wasm }); engine.loadModel(e.data.model);
      const got = readPage(engine, e.data.img, e.data.letters, part => self.postMessage({ stage: 'read', part }));
      self.postMessage({ done: { clues: got.clues, all: got.all, check: got.check } });
    } catch (err) { self.postMessage({ error: String(err && err.message || err) }); }
  };
}
