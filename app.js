/* Murdoko, stage one: scan a grid, correct it, place letters. No libraries, nothing leaves the device.
 *
 * Puzzle record (kept simple so rule checks and a puzzle builder can be added later):
 *   { v:1, id, title, made, cols, rows,
 *     cells:   ['open'|'object'|'blocked'|'outside', ...]   row by row; 'object' = can be occupied (chair, horse...)
 *     walls:   { h:[rows+1][cols], v:[rows][cols+1] }        1 = heavy border between areas
 *     letters: ['A','B',...,'V'],  placed: { A: cellIndex },
 *     crosses: { cellIndex: 1 },   notes: { cellIndex: 'AC' },
 *     hints:   { c: { column: 'GK' }, r: { row: 'H' } }      letters that could be somewhere in that line
 *     picture: data URL of the flattened map, or '' }
 */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function copy(o) { return JSON.parse(JSON.stringify(o)); }

  // ---------- storage ----------
  var db = null, memory = {};
  function openDb() {
    return new Promise(function (ok) {
      try {
        var r = indexedDB.open('murdoko', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('puzzles', { keyPath: 'id' }); };
        r.onsuccess = function () { db = r.result; ok(); };
        r.onerror = r.onblocked = function () { ok(); };
      } catch (e) { ok(); }
    });
  }
  function store(mode, fn) {
    return new Promise(function (ok, no) {
      var t = db.transaction('puzzles', mode), q = fn(t.objectStore('puzzles'));
      t.oncomplete = function () { ok(q && q.result); };
      t.onerror = t.onabort = function () { no(t.error); };
    });
  }
  function save(p) {
    memory[p.id] = copy(p);
    if (!db) { if (!save.told) { save.told = 1; toast('This browser is not keeping puzzles after you close the page.'); } return; }
    store('readwrite', function (s) { return s.put(memory[p.id]); }).catch(function () { toast('Could not save. The device may be out of space.'); });
  }
  function all() { return db ? store('readonly', function (s) { return s.getAll(); }).catch(function () { return Object.values(memory); }) : Promise.resolve(Object.values(memory)); }
  function remove(id) { delete memory[id]; return db ? store('readwrite', function (s) { return s.delete(id); }) : Promise.resolve(); }

  // ---------- small helpers ----------
  var toastTimer;
  function toast(t) { $('toast').textContent = t; $('toast').className = 'on'; clearTimeout(toastTimer); toastTimer = setTimeout(function () { $('toast').className = ''; }, 3200); }
  function show(id) { ['home', 'scan', 'play'].forEach(function (s) { $(s).hidden = s !== id; }); window.scrollTo(0, 0); }
  var sheetDone = null;
  function ask(text, yes, withSize) {
    $('sheetText').textContent = text; $('sheetYes').textContent = yes; $('sizeRow').hidden = !withSize; $('sheet').hidden = false;
    (withSize ? $('sizeIn') : $('sheetYes')).focus();
    return new Promise(function (ok) { sheetDone = ok; });
  }
  $('sheetForm').addEventListener('submit', function (e) { e.preventDefault(); $('sheet').hidden = true; sheetDone(true); });
  $('sheetNo').addEventListener('click', function () { $('sheet').hidden = true; sheetDone(false); });

  // ---------- home ----------
  function home() {
    show('home');
    all().then(function (list) {
      list.sort(function (a, b) { return b.made - a.made; });
      $('saved').textContent = ''; $('none').hidden = list.length > 0;
      list.forEach(function (p) {
        var li = el('li'), b = el('button', 'open', p.title), d = el('button', '', 'Delete');
        var on = Object.keys(p.placed).length;
        b.type = d.type = 'button';
        b.appendChild(el('small', '', p.cols + ' × ' + p.rows + ', ' + on + ' of ' + p.letters.length + ' placed'));
        b.addEventListener('click', function () { play(p); });
        d.setAttribute('aria-label', 'Delete ' + p.title);
        d.addEventListener('click', function () { ask('Delete “' + p.title + '”? This cannot be undone.', 'Delete').then(function (y) { if (y) remove(p.id).then(home); }); });
        li.appendChild(b); li.appendChild(d); $('saved').appendChild(li);
      });
    });
  }
  $('blank').addEventListener('click', function () {
    ask('How big is the grid?', 'Create', true).then(function (y) {
      if (!y) return;
      var n = Math.max(3, Math.min(20, Math.round(+$('sizeIn').value) || 9)), cells = [];
      for (var i = 0; i < n * n; i++) cells.push('open');
      var h = [], v = [], a, b;
      for (a = 0; a <= n; a++) { h.push([]); for (b = 0; b < n; b++) h[a].push(a === 0 || a === n ? 1 : 0); }
      for (a = 0; a < n; a++) { v.push([]); for (b = 0; b <= n; b++) v[a].push(b === 0 || b === n ? 1 : 0); }
      play(newPuzzle(n, n, cells, { h: h, v: v }, ''), 'edit');
    });
  });
  function newPuzzle(cols, rows, cells, walls, picture) {
    var now = new Date(), n = Math.max(cols, rows), letters = [];
    // The books use one person per row: A, B, C... and V for the victim.
    for (var i = 0; i < n - 1; i++) letters.push(String.fromCharCode(65 + i));
    letters.push('V');
    return { v: 1, id: String(now.getTime()), title: 'Puzzle, ' + now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), made: now.getTime(), cols: cols, rows: rows,
      cells: cells, walls: walls, letters: letters, placed: {}, crosses: {}, notes: {}, hints: { c: {}, r: {} }, picture: picture };
  }

  // ---------- scanner ----------
  var worker = null, jobs = {}, jobId = 0;
  function run(msg) {
    return new Promise(function (ok, no) {
      if (worker === null) {
        try {
          worker = new Worker('scan.js');
          worker.onmessage = function (e) { var j = jobs[e.data.id]; delete jobs[e.data.id]; if (j) { if (e.data.error) j.no(new Error(e.data.error)); else j.ok(e.data.ok); } };
          worker.onerror = function (e) { if (e.preventDefault) e.preventDefault(); worker = false; var p = jobs; jobs = {}; Object.keys(p).forEach(function (k) { direct(p[k].msg, p[k].ok, p[k].no); }); };
        } catch (e) { worker = false; }
      }
      if (!worker) return direct(msg, ok, no);
      msg.id = ++jobId; jobs[msg.id] = { ok: ok, no: no, msg: msg }; worker.postMessage(msg);
    });
  }
  function direct(msg, ok, no) { setTimeout(function () { try { if (!msg.img) msg.img = scan.img; ok(window.GridScan.handle(msg)); } catch (e) { no(e); } }, 60); }

  var scan = { img: null, found: [], at: 0, grid: null, pic: null, token: 0 };
  function busy(t) { $('busy').hidden = !t; if (t) $('busyText').textContent = t; $('use').disabled = !!t || !scan.grid; $('next').disabled = !!t; }

  function load(input) {
    var f = input.files && input.files[0]; input.value = '';
    if (!f) return;
    var url = URL.createObjectURL(f), im = new Image(), token = ++scan.token;
    scan.found = []; scan.grid = null; scan.pic = null; scan.at = 0;
    im.onerror = function () { URL.revokeObjectURL(url); toast('That file could not be opened as a photo. JPEG or PNG works best.'); };
    im.onload = function () {
      var k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      var x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      scan.canvas = c; scan.img = x.getImageData(0, 0, c.width, c.height);
      show('scan'); $('found').textContent = ''; fitStage(); draw(); busy('Reading the grid');
      run({ type: 'detect', img: scan.img }).then(function (list) {
        if (token !== scan.token) return;
        scan.found = list.filter(function (g) { return g.cols >= 3 && g.rows >= 3; }); choose(0);
      }).catch(function () { if (token === scan.token) choose(0); });
    };
    im.src = url;
  }
  ['shoot', 'pick'].forEach(function (id) { $(id).addEventListener('change', function () { load(this); }); });

  function choose(i) {
    var W = scan.canvas.width, H = scan.canvas.height, g = scan.found[i]; scan.at = i;
    if (g) {
      scan.grid = g; scan.pic = null;
      if (g.kind === 'notes') scan.pic = scan.found.filter(function (o) { return o !== g && o.kind === 'picture' && o.match > 0.8 && o.cols === g.cols && o.rows === g.rows; })[0] || null;
      scan.q = g.corners.map(function (p) { return p.slice(); }); scan.cols = g.cols; scan.rows = g.rows;
    } else {
      scan.grid = null; scan.pic = null; scan.cols = scan.rows = 9;
      scan.q = [[W * 0.2, H * 0.3], [W * 0.8, H * 0.3], [W * 0.8, H * 0.7], [W * 0.2, H * 0.7]];
    }
    busy(''); report(); draw();
  }
  function report() {
    var g = scan.grid, t;
    $('nCols').textContent = scan.cols; $('nRows').textContent = scan.rows; $('next').hidden = scan.found.length < 2;
    if (!g) t = 'No grid found. Drag the corners onto the grid and set its size, or go back and take a sharper photo.';
    else {
      var n = g.cells.filter(function (c) { return c.state === 'blocked'; }).length;
      t = 'Found ' + g.cols + ' × ' + g.rows + ' with ' + n + ' blocked squares. ';
      if (g.kind === 'picture') t += 'This is the illustrated map, so blocked squares are only a guess. Check each one after you continue.';
      else if (scan.pic) t += 'It also matched the illustrated map, which will be your board.';
      if (g.cols !== g.rows) t += ' Most of these puzzles are square, so check the size.';
    }
    $('found').textContent = t;
  }
  function reread() {
    var token = ++scan.token; busy('Reading the grid');
    run({ type: 'corners', corners: scan.q, cols: scan.cols, rows: scan.rows }).then(function (g) {
      if (token !== scan.token) return;
      var same = scan.pic && scan.pic.cols === g.cols && scan.pic.rows === g.rows && g.kind === 'notes';
      if (!same) scan.pic = null;
      scan.grid = g; busy(''); report(); draw();
    }).catch(function () { if (token === scan.token) { scan.grid = null; busy(''); toast('Could not read a grid there. Try moving the corners.'); } });
  }
  document.querySelectorAll('[data-step]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!scan.canvas || !$('busy').hidden) return;
      var a = b.dataset.step.split(','); scan[a[0]] = Math.max(3, Math.min(20, scan[a[0]] + +a[1]));
      $('nCols').textContent = scan.cols; $('nRows').textContent = scan.rows; reread();
    });
  });
  $('next').addEventListener('click', function () { choose((scan.at + 1) % scan.found.length); });
  $('scanBack').addEventListener('click', function () { scan.token++; home(); });

  function fitStage() {
    var c = scan.canvas, wide = window.innerWidth >= 820, room = wide ? Math.min(1240, window.innerWidth) - 390 : window.innerWidth;
    var high = wide ? window.innerHeight - 90 : window.innerHeight * 0.62, k = Math.min(room / c.width, high / c.height);
    $('stage').style.width = Math.floor(c.width * k) + 'px'; $('stage').style.flex = 'none'; scan.k = k;
  }
  function draw() {
    var c = $('photo'), s = scan.canvas; c.width = s.width; c.height = s.height;
    var x = c.getContext('2d'); x.drawImage(s, 0, 0);
    var g = scan.grid;
    if (g) {
      var P = function (i, j) { return g.pts[j * (g.cols + 1) + i]; }, i, j;
      g.cells.forEach(function (q, k) {
        if (q.state !== 'blocked') return;
        var a = P(k % g.cols, k / g.cols | 0), b = P(k % g.cols + 1, (k / g.cols | 0) + 1);
        x.fillStyle = '#e4002b'; x.beginPath(); x.arc((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.max(4, Math.abs(b[0] - a[0]) * 0.17), 0, 7); x.fill();
      });
      x.strokeStyle = '#e4002b'; x.lineWidth = 2;
      for (j = 0; j <= g.rows; j++) { x.beginPath(); for (i = 0; i <= g.cols; i++) x.lineTo(P(i, j)[0], P(i, j)[1]); x.stroke(); }
      for (i = 0; i <= g.cols; i++) { x.beginPath(); for (j = 0; j <= g.rows; j++) x.lineTo(P(i, j)[0], P(i, j)[1]); x.stroke(); }
    }
    $('handles').textContent = '';
    if (scan.q) scan.q.forEach(function (p, n) {
      var h = el('button', 'h'); h.type = 'button'; h.setAttribute('aria-label', ['Top left', 'Top right', 'Bottom right', 'Bottom left'][n] + ' corner, arrow keys move it');
      function put() { h.style.left = p[0] / s.width * 100 + '%'; h.style.top = p[1] / s.height * 100 + '%'; }
      put(); drag(h, p, put); $('handles').appendChild(h);
    });
  }
  function drag(h, p, put) {
    var from = null, moved = false;
    function xy(e) { var t = e.touches ? e.touches[0] : e; return [t.clientX, t.clientY]; }
    function start(e) { e.preventDefault(); from = xy(e).concat(p); moved = false; }
    function move(e) {
      if (!from) return; e.preventDefault(); var q = xy(e);
      p[0] = Math.max(0, Math.min(scan.canvas.width, from[2] + (q[0] - from[0]) / scan.k)); p[1] = Math.max(0, Math.min(scan.canvas.height, from[3] + (q[1] - from[1]) / scan.k)); moved = true; put();
    }
    function end() { if (from && moved) reread(); from = null; }
    if (window.PointerEvent) {
      h.addEventListener('pointerdown', function (e) { start(e); h.setPointerCapture(e.pointerId); }); h.addEventListener('pointermove', move); h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
    } else { h.addEventListener('touchstart', start); h.addEventListener('touchmove', move); h.addEventListener('touchend', end); }
    h.addEventListener('keydown', function (e) {
      var d = { ArrowLeft: [-4, 0], ArrowRight: [4, 0], ArrowUp: [0, -4], ArrowDown: [0, 4] }[e.key]; if (!d) return;
      e.preventDefault(); p[0] += d[0]; p[1] += d[1]; put(); clearTimeout(drag.t); drag.t = setTimeout(reread, 700);
    });
  }
  $('use').addEventListener('click', function () {
    var g = scan.grid, pic = scan.pic || (g.kind === 'picture' ? g : null), token = ++scan.token;
    busy('Preparing the board');
    (pic ? run({ type: 'flatten', grid: { S: pic.S, cols: pic.cols, rows: pic.rows }, size: Math.min(96, Math.floor(1200 / Math.max(pic.cols, pic.rows))) }) : Promise.resolve(null)).then(function (f) {
      if (token !== scan.token) return;
      var url = '';
      if (f) { var c = document.createElement('canvas'); c.width = f.width; c.height = f.height; var x = c.getContext('2d'), d = x.createImageData(f.width, f.height); d.data.set(f.data); x.putImageData(d, 0, 0); url = c.toDataURL('image/jpeg', 0.86); }
      var p = newPuzzle(g.cols, g.rows, g.cells.map(function (q) { return q.state; }), { h: g.walls.h, v: g.walls.v }, url);
      unsure = {}; g.cells.forEach(function (q, k) { if (q.sure < 0.35 && q.state !== 'outside') unsure[k] = 1; });
      busy(''); play(p, g.kind === 'picture' ? 'edit' : 'place', true);
    }).catch(function () { busy(''); toast('Something went wrong preparing the board. Please try again.'); });
  });

  // ---------- board ----------
  var P = null, mode = 'place', letter = 'A', paint = 'blocked', plain = false, zoom = 1, past = [], future = [], unsure = {}, nodes = [];
  var PAINTS = [['blocked', 'Blocked'], ['open', 'Open'], ['object', 'Object you can be on'], ['outside', 'Not part of grid'], ['wall', 'Area border']];
  var HINT = {
    place: 'Pick a letter, then tap its square. Know only the column or row? Tap the slot above it or to its right.',
    note: 'Pick a letter, then tap squares, column tops or row ends where that person might be.',
    cross: 'Tap a square nobody can be in, or drag across several. Tap again to clear it.',
    edit: 'Pick what a square should be, then tap it. For a border, tap near the edge.'
  };
  function play(p, m, fresh) {
    if (!fresh) unsure = {};
    if (!p.hints) p.hints = { c: {}, r: {} }; // puzzles saved by version 1
    P = p; mode = m || 'place'; plain = false; zoom = 1; past = []; future = []; letter = p.letters.filter(function (l) { return p.placed[l] === undefined; })[0] || p.letters[0];
    $('title').value = p.title; $('picker').hidden = true; save(p); show('play'); build(); paintAll();
  }
  function state() { return JSON.stringify([P.cells, P.walls, P.placed, P.crosses, P.notes, P.letters, P.hints]); }
  function restore(s) { var a = JSON.parse(s); P.cells = a[0]; P.walls = a[1]; P.placed = a[2]; P.crosses = a[3]; P.notes = a[4]; P.letters = a[5]; P.hints = a[6]; if (P.letters.indexOf(letter) < 0) letter = P.letters[0]; }
  function change(fn) { var b = state(); fn(); if (state() === b) return; past.push(b); if (past.length > 200) past.shift(); future = []; save(P); paintAll(); }
  $('undo').addEventListener('click', function () { if (past.length) { future.push(state()); restore(past.pop()); save(P); paintAll(); } });
  $('redo').addEventListener('click', function () { if (future.length) { past.push(state()); restore(future.pop()); save(P); paintAll(); } });
  $('playBack').addEventListener('click', home);
  $('title').addEventListener('change', function () { P.title = this.value.trim() || 'Untitled puzzle'; this.value = P.title; save(P); });

  function build() {
    var B = $('board'), wide = window.innerWidth >= 820, gut = 20, slot = 34, top = gut + slot, i;
    var room = (wide ? Math.min(1240, window.innerWidth) - 400 : window.innerWidth - 10) - gut - slot, high = window.innerHeight - (wide ? 134 : 364);
    var s = Math.max(24, Math.floor(Math.min(room / P.cols, Math.max(high, 300) / P.rows, 96))); if (!wide) s = Math.max(s, Math.floor(Math.min(room / P.cols, 96)));
    s = Math.floor(s * zoom);
    B.textContent = ''; B.style.width = s * P.cols + gut + slot + 'px'; B.style.height = s * P.rows + top + 'px'; B.style.setProperty('--s', s + 'px'); nodes = [];
    function box(e, x, y, w, h) { e.style.left = x + 'px'; e.style.top = y + 'px'; e.style.width = w + 'px'; e.style.height = h + 'px'; return e; }
    for (i = 0; i < P.cols; i++) B.appendChild(box(el('span', 'num cn', i + 1), gut + i * s, 0, s, gut));
    for (i = 0; i < P.rows; i++) B.appendChild(box(el('span', 'num rn', i + 1), 0, top + i * s, gut, s));
    function addSlot(kind, n, x, y, w, h) { var b = box(el('button', 'slot'), x, y, w, h); b.type = 'button'; b.dataset.kind = kind; b.dataset.n = n; B.appendChild(b); }
    for (i = 0; i < P.cols; i++) addSlot('c', i, gut + i * s, gut, s, slot);
    for (i = 0; i < P.rows; i++) addSlot('r', i, gut + P.cols * s, top + i * s, slot, s);
    var pic = box(el('div', 'pic'), gut, top, s * P.cols, s * P.rows); if (P.picture) pic.style.backgroundImage = 'url(' + P.picture + ')'; B.appendChild(pic);
    P.cells.forEach(function (_, k) {
      var c = box(el('button', 'c'), gut + (k % P.cols) * s, top + (k / P.cols | 0) * s, s, s); c.type = 'button'; c.dataset.k = k; B.appendChild(c); nodes.push(c);
    });
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box(svg, gut, top, s * P.cols, s * P.rows); svg.setAttribute('viewBox', '0 0 ' + P.cols + ' ' + P.rows);
    var path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('id', 'walls'); path.setAttribute('fill', 'none'); path.setAttribute('stroke-linecap', 'square'); path.setAttribute('stroke-width', '.06'); svg.appendChild(path); B.appendChild(svg);
  }
  function taken(k) { // the letter already standing in this row or column
    var hit = ''; P.letters.forEach(function (l) { var q = P.placed[l]; if (q !== undefined && q !== k && (q % P.cols === k % P.cols || (q / P.cols | 0) === (k / P.cols | 0))) hit = hit || l; }); return hit;
  }
  // Squares the chosen letter could still be in, given the rows and columns it is pencilled against.
  function candidates(at) {
    var out = {}, cs = lines('c', letter), rs = lines('r', letter);
    if (mode === 'edit' || P.placed[letter] !== undefined || (!cs.length && !rs.length)) return out;
    P.cells.forEach(function (st, k) {
      if (st === 'blocked' || st === 'outside' || at[k] || P.crosses[k] || taken(k)) return;
      if ((!cs.length || cs.indexOf(k % P.cols) >= 0) && (!rs.length || rs.indexOf(k / P.cols | 0) >= 0)) out[k] = 1;
    });
    return out;
  }
  function lines(kind, l) { return Object.keys(P.hints[kind]).filter(function (n) { return P.hints[kind][n].indexOf(l) >= 0; }).map(Number); }
  function toggle(map, key, l) { var s = map[key] || ''; s = s.indexOf(l) >= 0 ? s.replace(l, '') : (s + l).split('').sort().join(''); if (s) map[key] = s; else delete map[key]; }
  function paintAll() {
    var pic = P.picture && !plain, at = {}; $('board').className = (pic ? 'withpic' : '') + (mode === 'cross' && zoom === 1 ? ' swipe' : '') + (mode === 'edit' ? ' fix' : '');
    document.querySelector('.pic').hidden = !pic;
    Object.keys(P.placed).forEach(function (l) { at[P.placed[l]] = l; });
    var rowsOn = {}, colsOn = {}, could = candidates(at);
    nodes.forEach(function (n, k) {
      var st = P.cells[k], l = at[k], who = st === 'outside' || l ? '' : taken(k), c = 'c ' + st;
      if (l) { rowsOn[k / P.cols | 0] = 1; colsOn[k % P.cols] = 1; }
      if (who && st !== 'blocked' && mode !== 'edit') c += ' off'; else if (P.crosses[k] && !l && mode !== 'edit') c += ' x';
      if (could[k]) c += ' could';
      if (mode === 'edit' && unsure[k]) c += ' unsure';
      n.className = c; n.textContent = '';
      if (l) n.appendChild(el('b', '', l)); else if (P.notes[k] && !who && mode !== 'edit') n.appendChild(el('i', '', P.notes[k]));
      n.disabled = false; n.tabIndex = st === 'outside' && mode !== 'edit' ? -1 : 0;
      n.setAttribute('aria-label', 'Row ' + ((k / P.cols | 0) + 1) + ', column ' + (k % P.cols + 1) + ': ' + (l ? l + ' is here' : st === 'blocked' ? 'blocked' : st === 'outside' ? 'not part of the grid' : who ? 'ruled out by ' + who : P.crosses[k] ? 'crossed out' : 'open') + (could[k] ? ', ' + letter + ' could be here' : '') + (P.notes[k] && !l ? ', notes ' + P.notes[k] : ''));
    });
    document.querySelectorAll('.slot').forEach(function (b) {
      var h = P.hints[b.dataset.kind][b.dataset.n] || ''; b.textContent = '';
      h.split('').forEach(function (l) { b.appendChild(el('span', (l === letter ? 'me' : '') + (P.placed[l] !== undefined ? ' done' : ''), l)); });
      b.className = 'slot' + (h ? ' has' : '') + (h.length > 2 ? ' many' : ''); b.disabled = mode === 'edit';
      b.setAttribute('aria-label', (b.dataset.kind === 'c' ? 'Column ' : 'Row ') + (+b.dataset.n + 1) + ' could hold: ' + (h.split('').join(', ') || 'nobody yet'));
    });
    document.querySelectorAll('.cn').forEach(function (e, i) { e.classList.toggle('on', !!colsOn[i]); }); document.querySelectorAll('.rn').forEach(function (e, i) { e.classList.toggle('on', !!rowsOn[i]); });
    var d = '', i, j;
    for (j = 0; j <= P.rows; j++) for (i = 0; i < P.cols; i++) if (P.walls.h[j][i]) d += 'M' + i + ' ' + j + 'h1';
    for (j = 0; j < P.rows; j++) for (i = 0; i <= P.cols; i++) if (P.walls.v[j][i]) d += 'M' + i + ' ' + j + 'v1';
    $('walls').setAttribute('d', d); $('walls').setAttribute('stroke', pic ? (mode === 'edit' ? '#e4002b' : '#1b1224') : getComputedStyle(document.documentElement).getPropertyValue('--ink'));
    // panel
    $('undo').disabled = !past.length; $('redo').disabled = !future.length;
    document.querySelectorAll('#modes button').forEach(function (b) { var on = b.dataset.mode === mode; b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', on); });
    var left = P.letters.filter(function (l) { return P.placed[l] === undefined; }).length;
    $('hint').textContent = mode === 'place' && !left ? 'Everyone is placed.' : HINT[mode] + (mode === 'edit' && Object.keys(unsure).length ? ' Orange squares are the ones the scan was least sure of.' : '');
    $('tray').hidden = mode === 'cross' || mode === 'edit'; $('paints').hidden = mode !== 'edit';
    $('tray').textContent = '';
    P.letters.forEach(function (l) {
      var b = el('button', (l === letter ? 'on' : '') + (P.placed[l] !== undefined ? ' done' : ''), l); b.type = 'button'; b.setAttribute('aria-pressed', l === letter); b.setAttribute('aria-label', l + (P.placed[l] !== undefined ? ', placed' : ''));
      b.addEventListener('click', function () { letter = l; paintAll(); }); $('tray').appendChild(b);
    });
    $('paints').textContent = '';
    PAINTS.forEach(function (q) { var b = el('button', q[0] === paint ? 'on' : '', q[1]); b.type = 'button'; b.setAttribute('aria-pressed', q[0] === paint); b.addEventListener('click', function () { paint = q[0]; paintAll(); }); $('paints').appendChild(b); });
    $('view').hidden = !P.picture; $('view').textContent = plain ? 'Picture view' : 'Plain view'; $('zoom').textContent = zoom > 1 ? 'Fit board' : 'Zoom in';
    if (!$('picker').hidden) picker();
  }
  document.querySelectorAll('#modes button').forEach(function (b) { b.addEventListener('click', function () { mode = b.dataset.mode; paintAll(); }); });

  $('board').addEventListener('click', function (e) {
    var sl = e.target.closest('.slot');
    if (sl) {
      if (mode === 'cross') return toast('To put a letter here, choose Place or Note first.');
      return change(function () { toggle(P.hints[sl.dataset.kind], sl.dataset.n, letter); });
    }
    var n = e.target.closest('.c'); if (!n || swiped) { swiped = false; return; }
    var k = +n.dataset.k, st = P.cells[k], here = P.letters.filter(function (l) { return P.placed[l] === k; })[0];
    if (mode === 'edit') return fix(n, k, e);
    if (st === 'outside') return;
    if (st === 'blocked') return toast('That square is blocked. If the scan got it wrong, use Fix grid.');
    if (mode === 'place') {
      if (here) return change(function () { delete P.placed[here]; letter = here; });
      var old = P.placed[letter]; delete P.placed[letter]; var who = taken(k); if (old !== undefined) P.placed[letter] = old;
      if (who) return toast('Ruled out by ' + who + ' in the same row or column.');
      change(function () { P.placed[letter] = k; delete P.crosses[k]; });
      var free = P.letters.filter(function (l) { return P.placed[l] === undefined; }); if (free.length) { letter = free[0]; paintAll(); }
    } else if (here || taken(k)) { toast(here ? here + ' is already here.' : 'That square is already ruled out.');
    } else if (mode === 'cross') change(function () { if (P.crosses[k]) delete P.crosses[k]; else P.crosses[k] = 1; });
    else change(function () { toggle(P.notes, k, letter); });
  });
  // Cross tool: drag over squares to cross (or clear) several in one go, undone as one step.
  var swipe = null, swiped = false;
  function crossable(k) { return (P.cells[k] === 'open' || P.cells[k] === 'object') && !taken(k) && !P.letters.some(function (l) { return P.placed[l] === k; }); }
  $('board').addEventListener('pointerdown', function (e) {
    swiped = false; swipe = null;
    var n = e.target.closest('.c'); if (mode !== 'cross' || !n || (zoom > 1 && e.pointerType !== 'mouse')) return;
    swipe = { from: +n.dataset.k, on: !P.crosses[n.dataset.k], cells: {} };
  });
  window.addEventListener('pointermove', function (e) {
    if (!swipe) return;
    var t = document.elementFromPoint(e.clientX, e.clientY), n = t && t.closest('#board .c'); if (!n) return;
    var k = +n.dataset.k; if (k === swipe.from && !swiped) return;
    [swipe.from, k].forEach(function (q) { if (crossable(q) && !swipe.cells[q]) { swipe.cells[q] = 1; nodes[q].classList.toggle('x', swipe.on); } }); swiped = true;
  });
  window.addEventListener('pointerup', function () {
    var s = swipe; swipe = null; if (!s || !swiped) return;
    change(function () { Object.keys(s.cells).forEach(function (q) { if (s.on) P.crosses[q] = 1; else delete P.crosses[q]; }); });
    setTimeout(function () { swiped = false; }, 0);
  });
  window.addEventListener('pointercancel', function () { if (swipe) { swipe = null; swiped = false; paintAll(); } });
  function fix(n, k, e) {
    var i = k % P.cols, j = k / P.cols | 0;
    if (paint === 'wall') {
      var r = n.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, m = Math.min(x, 1 - x, y, 1 - y);
      return change(function () {
        if (m === x) P.walls.v[j][i] ^= 1; else if (m === 1 - x) P.walls.v[j][i + 1] ^= 1; else if (m === y) P.walls.h[j][i] ^= 1; else P.walls.h[j + 1][i] ^= 1;
      });
    }
    delete unsure[k];
    if (P.cells[k] === paint) return paintAll();
    change(function () {
      P.cells[k] = paint;
      if (paint === 'blocked' || paint === 'outside') { P.letters.forEach(function (l) { if (P.placed[l] === k) delete P.placed[l]; }); delete P.crosses[k]; delete P.notes[k]; }
    });
  }
  $('view').addEventListener('click', function () { plain = !plain; paintAll(); });
  $('zoom').addEventListener('click', function () { zoom = zoom > 1 ? 1 : 1.8; build(); paintAll(); });
  $('clear').addEventListener('click', function () { ask('Clear all letters, notes and crosses? The grid itself stays, and Undo brings them back.', 'Clear').then(function (y) { if (y) change(function () { P.placed = {}; P.crosses = {}; P.notes = {}; P.hints = { c: {}, r: {} }; }); }); });
  $('letters').addEventListener('click', function () { $('picker').hidden = !$('picker').hidden; paintAll(); });
  function picker() {
    $('picker').textContent = '';
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(function (l) {
      var on = P.letters.indexOf(l) >= 0, b = el('button', on ? 'on' : '', l); b.type = 'button'; b.setAttribute('aria-pressed', on);
      b.addEventListener('click', function () {
        if (on && P.letters.length === 1) return;
        change(function () { if (on) { P.letters.splice(P.letters.indexOf(l), 1); delete P.placed[l]; Object.keys(P.notes).forEach(function (k) { P.notes[k] = P.notes[k].replace(l, ''); if (!P.notes[k]) delete P.notes[k]; }); ['c', 'r'].forEach(function (z) { lines(z, l).forEach(function (n) { toggle(P.hints[z], n, l); }); }); if (letter === l) letter = P.letters[0]; } else { P.letters.push(l); P.letters.sort(); } });
      });
      $('picker').appendChild(b);
    });
  }
  var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (!$('play').hidden) { build(); paintAll(); } else if (!$('scan').hidden && scan.canvas) { fitStage(); draw(); } }, 120); });

  openDb().then(home);
  if ('serviceWorker' in navigator && document.querySelector('link[rel=manifest]')) {
    var updating = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(function (r) { return r.update(); }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!updating) { updating = true; return; }
      if (!$('home').hidden) location.reload(); else toast('Murdoko has been updated. Reopen it to use the new version.');
    });
  }
})();
