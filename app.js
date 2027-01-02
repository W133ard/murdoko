/* Murdoko, stage one: scan a grid, correct it, place letters. No libraries, nothing leaves the device.
 *
 * Puzzle record (kept simple so rule checks and a puzzle builder can be added later):
 *   { v:1, id, title, made, cols, rows,
 *     cells:   ['open'|'object'|'blocked'|'outside', ...]   row by row; 'object' = can be occupied (chair, horse...)
 *     walls:   { h:[rows+1][cols], v:[rows][cols+1] }        1 = heavy border between areas
 *     rooms:   [0,0,1,...]  room number of each cell (-1 outside); walls are redrawn from this when rooms are edited
 *              a room may be in several pieces, such as sea with a boat across it: same number, not touching
 *     names:   { roomNumber: 'Dungeon' }
 *     letters: ['A','B',...,'V'],  placed: { A: cellIndex },
 *     crosses: { cellIndex: 1 },   notes: { cellIndex: 'AC' },
 *     hints:   { c: { column: 'GK' }, r: { row: 'H' } }      letters that could be somewhere in that line
 *     frame:   { cols, rows, x, y }  only once rows or columns have been taken off: the picture still covers the
 *              grid as scanned (cols by rows), and the puzzle starts at column x, row y of it
 *     maybe:   [[0,2], ...]  room numbers the scan thinks are one room in pieces, until the person answers
 *     clues:   { on: true, by: { A: { name, text } }, all: 'clue for everyone', check: ['B'] }  only once clues are turned on;
 *              the text comes from a photo or the keyboard, so it is only ever shown as plain text
 *     stone:   1 for a Stone Age puzzle, and then
 *     tasks:   { cells: { cellIndex: 'hunter' }, count: { hunter: 2 }, who: { A: 'hunter', B: 'none' } }
 *              task squares, how many people have each task, and what the person has worked out about each letter
 *     picture: data URL of the flattened map, or '',
 *     bent:    the picture as first saved, kept only after Straighten picture so it can be put back }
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
  // The last few scan photos are kept apart from the puzzles, so a scan that went wrong can be looked into.
  var KEEP = 5, photoDb = null;
  function openPhotos() {
    return new Promise(function (ok) {
      try {
        var r = indexedDB.open('murdoko-photos', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('photos', { keyPath: 'id' }); };
        r.onsuccess = function () { photoDb = r.result; ok(); }; r.onerror = r.onblocked = function () { ok(); };
      } catch (e) { ok(); }
    });
  }
  function photos(mode, fn) { // never stops the puzzle itself from working
    return new Promise(function (ok) {
      if (!photoDb) return ok();
      try { var t = photoDb.transaction('photos', mode), q = fn(t.objectStore('photos')); t.oncomplete = function () { ok(q && q.result); }; t.onerror = t.onabort = function () { ok(); }; } catch (e) { ok(); }
    });
  }
  function keepPhoto(id, canvas) {
    canvas.toBlob(function (b) {
      if (b) photos('readwrite', function (s) {
        s.put({ id: id, blob: b });
        s.getAllKeys().onsuccess = function () { this.result.sort(function (a, b) { return b - a; }).slice(KEEP).forEach(function (k) { s.delete(k); }); };
      });
    }, 'image/jpeg', 0.88);
  }
  function remove(id) { delete memory[id]; photos('readwrite', function (s) { s.delete(id); }); return db ? store('readwrite', function (s) { return s.delete(id); }) : Promise.resolve(); }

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

  // Saved puzzles are checked before use, so a damaged one cannot stop the others from opening.
  function sound(p) {
    function map(o) { return !!o && typeof o === 'object' && !Array.isArray(o); }
    function size(n) { return Number.isInteger(n) && n >= 3 && n <= 20; }
    function grid(a, rows, cols) { return Array.isArray(a) && a.length === rows && a.every(function (r) { return Array.isArray(r) && r.length === cols; }); }
    function photo(s) { return s === undefined || s === '' || (typeof s === 'string' && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(s)); }
    if (!map(p) || typeof p.id !== 'string' || typeof p.title !== 'string' || !size(p.cols) || !size(p.rows)) return false;
    var n = p.cols * p.rows, STATES = ['open', 'object', 'blocked', 'outside'];
    return Array.isArray(p.cells) && p.cells.length === n && p.cells.every(function (c) { return STATES.indexOf(c) >= 0; }) &&
      map(p.walls) && grid(p.walls.h, p.rows + 1, p.cols) && grid(p.walls.v, p.rows, p.cols + 1) &&
      (!p.rooms || (Array.isArray(p.rooms) && p.rooms.length === n && p.rooms.every(Number.isInteger) && map(p.names))) &&
      Array.isArray(p.letters) && p.letters.length > 0 && p.letters.every(function (l) { return /^[A-Z]$/.test(l); }) &&
      map(p.placed) && Object.keys(p.placed).every(function (l) { return p.letters.indexOf(l) >= 0 && Number.isInteger(p.placed[l]) && p.placed[l] >= 0 && p.placed[l] < n; }) &&
      map(p.crosses) && map(p.notes) && (!p.hints || (map(p.hints) && map(p.hints.c) && map(p.hints.r))) && photo(p.picture) && photo(p.bent) &&
      (!p.maybe || (Array.isArray(p.maybe) && p.maybe.every(Array.isArray))) && (!p.frame || (map(p.frame) && [p.frame.cols, p.frame.rows, p.frame.x, p.frame.y].every(Number.isInteger)));
  }

  // Clues are an extra, so damaged ones are tidied or dropped and never stop a puzzle from opening.
  function soundClues(c) {
    var out = { on: !!(c && c.on), by: {}, all: '', check: [] }; if (!c || typeof c !== 'object') return null;
    function text(t, n) { return typeof t === 'string' ? t.slice(0, n) : ''; }
    Object.keys(c.by && typeof c.by === 'object' ? c.by : {}).forEach(function (l) { var q = c.by[l]; if (/^[A-Z]$/.test(l) && q && typeof q === 'object') out.by[l] = { name: text(q.name, 40), text: text(q.text, 400) }; });
    out.all = text(c.all, 400); if (Array.isArray(c.check)) out.check = c.check.filter(function (l) { return /^[A-Z]$/.test(l); }); return out;
  }

  // ---------- Stone Age tasks ----------
  // Only someone with a task can stand on a matching square. None of this shows unless the puzzle is marked as a Stone Age one.
  var TASKS = [['hunter', 'Hunter'], ['fisher', 'Fisher'], ['toolmaker', 'Toolmaker'], ['gatherer', 'Gatherer'], ['wolf', 'Wolf Tamer']], TASK = {};
  TASKS.forEach(function (t) { TASK[t[0]] = t[1]; });
  var ICON = { // drawn for Murdoko
    hunter: ['M7 3C18 6 18 18 7 21M7 3V21M3 12H21M17 8.5L21 12L17 15.5', 0], fisher: ['M2 12C6 5.5 13 5.5 17 12C13 18.5 6 18.5 2 12ZM16 12L22 7V17Z', 1],
    toolmaker: ['M5 21L16 5', 0, 'M8 6C10 1 19 1 22 9L21 14C18 10 14 9 10.5 10.5Z'], gatherer: ['M3 12H21L18 21H6ZM5.5 9a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M13.5 9a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M9.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0', 1],
    wolf: ['M4 2L9.5 7H14.5L20 2V12L12 22L4 12Z', 1]
  };
  function badge(t) {
    var b = el('span', 'badge t-' + t), ns = 'http://www.w3.org/2000/svg', v = document.createElementNS(ns, 'svg'), p = document.createElementNS(ns, 'path');
    v.setAttribute('viewBox', '0 0 24 24'); v.setAttribute('aria-hidden', 'true'); p.setAttribute('d', ICON[t][0]); p.setAttribute('class', ICON[t][1] ? 'solid' : 'line'); v.appendChild(p);
    if (ICON[t][2]) { p = document.createElementNS(ns, 'path'); p.setAttribute('d', ICON[t][2]); p.setAttribute('class', 'solid'); v.appendChild(p); } b.appendChild(v); return b;
  }
  function soundTasks(t, p) { // like clues, damaged ones are tidied and never stop a puzzle from opening
    var out = { cells: {}, count: {}, who: {} }; function map(o) { return o && typeof o === 'object' ? o : {}; } t = map(t);
    Object.keys(map(t.cells)).forEach(function (k) { if (/^\d+$/.test(k) && +k < p.cells.length && TASK.hasOwnProperty(t.cells[k])) out.cells[k] = t.cells[k]; });
    Object.keys(map(t.count)).forEach(function (q) { var n = t.count[q]; if (TASK.hasOwnProperty(q) && Number.isInteger(n) && n >= 0 && n <= 26) out.count[q] = n; });
    Object.keys(map(t.who)).forEach(function (l) { if (p.letters.indexOf(l) >= 0 && (t.who[l] === 'none' || TASK.hasOwnProperty(t.who[l]))) out.who[l] = t.who[l]; });
    return out;
  }
  function taskAt(k) { return P.stone && P.tasks.cells[k] || ''; }
  function taskOf(l) { return P.stone ? P.tasks.who[l] || (P.placed[l] !== undefined ? taskAt(P.placed[l]) : '') : ''; } // standing on a task square gives it away
  function holders(t, but) { return P.letters.filter(function (l) { return l !== but && taskOf(l) === t; }); }
  function and(list) { return list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]; }
  function full(t, l) { // why l cannot be one more person with task t, or ''
    var n = P.tasks.count[t], have = holders(t, l); if (n === undefined || have.length < n) return '';
    return !n ? 'Nobody is a ' + TASK[t] + ' in this puzzle.' : n === 1 ? have[0] + ' is the only ' + TASK[t] + '.' : 'The ' + n + ' ' + TASK[t] + 's are ' + and(have) + '.';
  }
  function barred(k, l) { // why l cannot stand on the task square k, or ''
    var t = taskAt(k), w = t && P.tasks.who[l]; if (!t || w === t) return '';
    return w ? l + (w === 'none' ? ' has no task' : ' is a ' + TASK[w]) + ', so cannot be on a ' + TASK[t] + ' square.' : full(t, l);
  }
  function setStone(p, on) { if (on) { p.stone = 1; p.tasks = soundTasks(p.tasks, p); } else delete p.stone; }

  // ---------- home ----------
  function home() {
    show('home');
    all().then(function (list) {
      var bad = list.length; list = list.filter(sound); bad -= list.length;
      if (bad) toast(bad === 1 ? 'One saved puzzle is damaged and is not shown.' : bad + ' saved puzzles are damaged and are not shown.');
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
    $('blankStone').checked = false;
    ask('How big is the grid?', 'Create', true).then(function (y) {
      if (!y) return;
      function size(id) { return Math.max(3, Math.min(20, Math.round(+$(id).value) || 9)); }
      var n = size('sizeIn'), m = size('sizeDown'), cells = [];
      for (var i = 0; i < n * m; i++) cells.push('open');
      var h = [], v = [], a, b;
      for (a = 0; a <= m; a++) { h.push([]); for (b = 0; b < n; b++) h[a].push(a === 0 || a === m ? 1 : 0); }
      for (a = 0; a < m; a++) { v.push([]); for (b = 0; b <= n; b++) v[a].push(b === 0 || b === n ? 1 : 0); }
      var p = newPuzzle(n, m, cells, { h: h, v: v }, ''); if ($('blankStone').checked) { setStone(p, true); paint = 'task'; }
      play(p, 'edit');
    });
  });
  // Number the rooms by walking from square to square wherever no heavy border is in the way.
  function roomsFrom(cols, rows, cells, walls) {
    var id = cells.map(function () { return -1; }), n = 0;
    cells.forEach(function (st, s) {
      if (st === 'outside' || id[s] >= 0) return;
      var todo = [s]; id[s] = n;
      while (todo.length) {
        var k = todo.pop(), i = k % cols, j = k / cols | 0;
        [[i > 0, k - 1, walls.v[j][i]], [i < cols - 1, k + 1, walls.v[j][i + 1]], [j > 0, k - cols, walls.h[j][i]], [j < rows - 1, k + cols, walls.h[j + 1][i]]].forEach(function (q) {
          if (q[0] && !q[2] && id[q[1]] < 0 && cells[q[1]] !== 'outside') { id[q[1]] = n; todo.push(q[1]); }
        });
      }
      n++;
    });
    return id;
  }
  function wallsFrom(p) {
    function r(i, j) { var k = j * p.cols + i; return i < 0 || j < 0 || i >= p.cols || j >= p.rows || p.cells[k] === 'outside' ? -1 : p.rooms[k]; }
    var h = [], v = [], i, j;
    for (j = 0; j <= p.rows; j++) { h.push([]); for (i = 0; i < p.cols; i++) h[j].push(r(i, j) !== r(i, j - 1) ? 1 : 0); }
    for (j = 0; j < p.rows; j++) { v.push([]); for (i = 0; i <= p.cols; i++) v[j].push(r(i, j) !== r(i - 1, j) ? 1 : 0); }
    return { h: h, v: v };
  }
  function people(n) {
    var letters = [];
    // Nobody shares a row or column, so the shorter side sets how many people there are: A, B, C... and V for the victim.
    // On a 6 by 5 grid that is 5 people, and one column stays empty.
    for (var i = 0; i < n - 1; i++) letters.push(String.fromCharCode(65 + i));
    letters.push('V'); return letters;
  }
  /* Take off rows and columns at the edges that are entirely 'not part of the grid', with everything pencilled
     against them. One that is empty by design has open squares, so it always stays. Returns what went, or ''. */
  function trim(p) {
    var C = p.cols, x0 = C, x1 = -1, y0 = p.rows, y1 = -1;
    p.cells.forEach(function (st, k) { if (st !== 'outside') { var i = k % C, j = k / C | 0; x0 = Math.min(x0, i); x1 = Math.max(x1, i); y0 = Math.min(y0, j); y1 = Math.max(y1, j); } });
    var cols = x1 - x0 + 1, rows = y1 - y0 + 1, dc = C - cols, dr = p.rows - rows; if (cols < 3 || rows < 3 || !(dc || dr)) return '';
    function to(k) { var i = k % C - x0, j = (k / C | 0) - y0; return i < 0 || j < 0 || i >= cols || j >= rows ? -1 : j * cols + i; }
    function squares(a) { return a.filter(function (_, k) { return to(k) >= 0; }); }
    function keyed(o, f) { var out = {}; Object.keys(o).forEach(function (k) { var q = f(+k); if (q >= 0) out[q] = o[k]; }); return out; }
    var f = p.frame || { cols: C, rows: p.rows, x: 0, y: 0 }, was = people(Math.min(C, p.rows)), now = people(Math.min(cols, rows));
    p.frame = { cols: f.cols, rows: f.rows, x: f.x + x0, y: f.y + y0 };
    p.walls = { h: p.walls.h.slice(y0, y1 + 2).map(function (r) { return r.slice(x0, x1 + 1); }), v: p.walls.v.slice(y0, y1 + 1).map(function (r) { return r.slice(x0, x1 + 2); }) };
    p.cells = squares(p.cells); p.rooms = squares(p.rooms); p.crosses = keyed(p.crosses, to); p.notes = keyed(p.notes, to); if (p.tasks) p.tasks.cells = keyed(p.tasks.cells, to);
    Object.keys(p.placed).forEach(function (l) { var k = to(p.placed[l]); if (k < 0) delete p.placed[l]; else p.placed[l] = k; });
    p.hints = { c: keyed(p.hints.c, function (n) { return n - x0 < cols ? n - x0 : -1; }), r: keyed(p.hints.r, function (n) { return n - y0 < rows ? n - y0 : -1; }) };
    p.cols = cols; p.rows = rows;
    // Fewer rows can mean fewer people, unless the letters were chosen by hand or the spare ones are in use.
    var spare = was.filter(function (l) { return now.indexOf(l) < 0; }), used = JSON.stringify([p.placed, p.notes, p.hints, p.tasks ? Object.keys(p.tasks.who) : []]);
    if (p.letters.join('') === was.join('') && !spare.some(function (l) { return used.indexOf(l) >= 0; })) p.letters = now;
    return [dr && (dr === 1 ? 'a row' : dr + ' rows'), dc && (dc === 1 ? 'a column' : dc + ' columns')].filter(Boolean).join(' and ');
  }
  function newPuzzle(cols, rows, cells, walls, picture) {
    var now = new Date(), letters = people(Math.min(cols, rows));
    return { v: 1, id: String(now.getTime()), title: 'Puzzle, ' + now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), made: now.getTime(), cols: cols, rows: rows,
      cells: cells, walls: walls, rooms: roomsFrom(cols, rows, cells, walls), names: {}, letters: letters, placed: {}, crosses: {}, notes: {}, hints: { c: {}, r: {} }, picture: picture };
  }

  // ---------- scanner ----------
  var worker = null, jobs = {}, jobId = 0;
  function run(msg) {
    msg.stone = !!scan.stone;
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

  var scan = { img: null, found: [], at: 0, grid: null, token: 0 };
  function busy(t) { $('busy').hidden = !t; if (t) $('busyText').textContent = t; $('use').disabled = !!t || !scan.grid; $('next').disabled = !!t; $('stoneOn').disabled = !!t; }

  function load(input) {
    var f = input.files && input.files[0]; input.value = '';
    if (!f) return;
    var url = URL.createObjectURL(f), im = new Image(), token = ++scan.token;
    scan.found = []; scan.grid = null; scan.at = 0; scan.stone = scan.moved = false; $('stoneOn').checked = false;
    im.onerror = function () { URL.revokeObjectURL(url); toast('That file could not be opened as a photo. JPEG or PNG works best.'); };
    im.onload = function () {
      if (token !== scan.token) return URL.revokeObjectURL(url);
      if (!im.naturalWidth || !im.naturalHeight) return im.onerror();
      var k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
      c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      var x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
      scan.canvas = c; scan.img = x.getImageData(0, 0, c.width, c.height);
      show('scan'); $('found').textContent = ''; fitStage(); draw(); find();
    };
    im.src = url;
  }
  function find() {
    var token = ++scan.token; busy('Reading the grid');
    run({ type: 'detect', img: scan.img }).then(function (list) {
      if (token !== scan.token) return;
      scan.found = list.filter(function (g) { return g.cols >= 3 && g.rows >= 3; }); choose(0);
    }).catch(function () { if (token === scan.token) choose(0); });
  }
  $('stoneOn').addEventListener('change', function () { // start again, unless the corners or the size were set by hand
    scan.stone = this.checked; if (!scan.canvas) return; if (scan.moved) reread(); else find();
  });
  ['shoot', 'pick'].forEach(function (id) { $(id).addEventListener('change', function () { load(this); }); });

  function choose(i) {
    var W = scan.canvas.width, H = scan.canvas.height, g = scan.found[i]; scan.at = i;
    if (g) {
      scan.grid = g;
      scan.q = g.corners.map(function (p) { return p.slice(); }); scan.cols = g.cols; scan.rows = g.rows;
    } else {
      scan.grid = null; scan.cols = scan.rows = 9;
      scan.q = [[W * 0.2, H * 0.3], [W * 0.8, H * 0.3], [W * 0.8, H * 0.7], [W * 0.2, H * 0.7]];
    }
    busy(''); report(); draw();
  }
  function spare(cols, rows) { // what a grid that is not square means for the puzzle
    var d = Math.abs(cols - rows), line = cols > rows ? 'column' : 'row';
    return 'This grid is ' + cols + ' across by ' + rows + ' down, so it has ' + Math.min(cols, rows) + ' people and ' + (d === 1 ? 'one ' + line + ' stays' : d + ' ' + line + 's stay') + ' empty.';
  }
  function taskCount(g) {
    var list = TASKS.map(function (q) { var n = g.cells.filter(function (c) { return c.task === q[0]; }).length; return n ? n + ' ' + q[1] + (n === 1 ? ' square' : ' squares') : ''; }).filter(Boolean);
    return list.length ? 'Task squares found: ' + and(list) + '. Compare them with the page.' : 'No task squares found. You can add them with Fix grid after you continue.';
  }
  function report() {
    var g = scan.grid, t;
    $('nCols').textContent = scan.cols; $('nRows').textContent = scan.rows; $('next').hidden = scan.found.length < 2;
    if (!g) t = 'No grid found. Drag the corners onto the grid and set its size, or go back and take a sharper photo.';
    else {
      var n = g.cells.filter(function (c) { return c.state === 'blocked'; }).length;
      var ids = roomsFrom(g.cols, g.rows, g.cells.map(function (c) { return c.state; }), g.walls), m = Math.max.apply(null, ids) + 1;
      t = (g.kind === 'picture' ? 'Found the colour map: ' : 'Found a notes grid: ') + g.cols + ' × ' + g.rows + ', ' + m + (m === 1 ? ' room, ' : ' rooms, ') + n + (n === 1 ? ' blocked square. ' : ' blocked squares. ');
      if (g.checked) t += 'The rooms and blocked squares were checked against the notes grid on the page.';
      else if (g.kind === 'picture') t += 'There was no matching notes grid to check against, so the rooms and blocked squares are a best guess. Check them after you continue.';
      if (scan.stone) t += ' ' + taskCount(g);
      if (g.cols !== g.rows) t += ' ' + spare(g.cols, g.rows) + ' If the page is really square, change the size below.';
    }
    $('found').textContent = t;
  }
  function reread(e, resize) {
    var token = ++scan.token, old = scan.grid; scan.moved = true; busy('Reading the grid');
    run(resize && old ? { type: 'resize', grid: { S: old.S, cols: old.cols, rows: old.rows }, cols: scan.cols, rows: scan.rows } : { type: 'corners', corners: scan.q, cols: scan.cols, rows: scan.rows }).then(function (g) {
      if (token !== scan.token) return;
      scan.grid = g; if (resize) scan.q = g.corners.map(function (p) { return p.slice(); }); busy(''); report(); draw();
    }).catch(function () { if (token === scan.token) { scan.grid = null; busy(''); toast('Could not read a grid there. Try moving the corners.'); } });
  }
  document.querySelectorAll('[data-step]').forEach(function (b) {
    b.addEventListener('click', function () {
      if (!scan.canvas || !$('busy').hidden) return;
      var a = b.dataset.step.split(','); scan[a[0]] = Math.max(3, Math.min(20, scan[a[0]] + +a[1]));
      $('nCols').textContent = scan.cols; $('nRows').textContent = scan.rows; if (!scan.grid || scan.cols !== scan.grid.cols || scan.rows !== scan.grid.rows) reread(null, true);
    });
  });
  $('next').addEventListener('click', function () { scan.moved = false; choose((scan.at + 1) % scan.found.length); });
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
      if (scan.stone) g.cells.forEach(function (q, k) { // task squares
        if (!q.task) return; var i = k % g.cols, j = k / g.cols | 0, m = [0, 1].map(function (z) { return (P(i, j)[z] + P(i + 1, j)[z] + P(i + 1, j + 1)[z] + P(i, j + 1)[z]) / 4; });
        [['#1b1224', 0.15], [getComputedStyle(document.documentElement).getPropertyValue('--' + q.task), 0.09]].forEach(function (z) {
          x.strokeStyle = z[0]; x.lineWidth = Math.max(2, Math.abs(P(i + 1, j)[0] - P(i, j)[0]) * z[1]); x.beginPath();
          [P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)].forEach(function (c) { x.lineTo(m[0] + (c[0] - m[0]) * 0.72, m[1] + (c[1] - m[1]) * 0.72); }); x.closePath(); x.stroke();
        });
      });
      x.strokeStyle = '#e4002b'; x.lineWidth = 2;
      for (j = 0; j <= g.rows; j++) { x.beginPath(); for (i = 0; i <= g.cols; i++) x.lineTo(P(i, j)[0], P(i, j)[1]); x.stroke(); }
      for (i = 0; i <= g.cols; i++) { x.beginPath(); for (j = 0; j <= g.rows; j++) x.lineTo(P(i, j)[0], P(i, j)[1]); x.stroke(); }
      [['#fff', 9], ['#0a57d6', 5]].forEach(function (z) { // rooms
        x.strokeStyle = z[0]; x.lineWidth = z[1]; x.lineCap = 'round'; x.beginPath();
        function seg(a, b) { x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); }
        for (j = 0; j <= g.rows; j++) for (i = 0; i < g.cols; i++) if (g.walls.h[j][i]) seg(P(i, j), P(i + 1, j));
        for (j = 0; j < g.rows; j++) for (i = 0; i <= g.cols; i++) if (g.walls.v[j][i]) seg(P(i, j), P(i, j + 1));
        x.stroke();
      });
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
  function jpeg(f) { var c = document.createElement('canvas'); c.width = f.width; c.height = f.height; var x = c.getContext('2d'), d = x.createImageData(f.width, f.height); d.data.set(f.data); x.putImageData(d, 0, 0); return c.toDataURL('image/jpeg', 0.86); }
  $('use').addEventListener('click', function () {
    var g = scan.grid, pic = g.kind === 'picture' ? g : null, token = ++scan.token;
    busy('Preparing the board');
    (pic ? run({ type: 'flatten', grid: { S: pic.S, cols: pic.cols, rows: pic.rows }, size: Math.min(96, Math.floor(1200 / Math.max(pic.cols, pic.rows))) }) : Promise.resolve(null)).then(function (f) {
      if (token !== scan.token) return;
      var url = '';
      if (f) url = jpeg(f);
      var p = newPuzzle(g.cols, g.rows, g.cells.map(function (q) { return q.state; }), { h: g.walls.h, v: g.walls.v }, url);
      p.maybe = (g.split || []).map(function (z) { return z.map(function (k) { return p.rooms[k]; }); });
      if (scan.stone) { setStone(p, true); g.cells.forEach(function (q, k) { if (q.task) p.tasks.cells[k] = q.task; }); }
      unsure = {}; g.cells.forEach(function (q, k) { if (!g.checked && q.sure < 0.35 && q.state !== 'outside') unsure[k] = 1; });
      keepPhoto(p.id, scan.canvas);
      busy(''); play(p, g.kind === 'picture' && !g.checked ? 'edit' : 'place', true);
    }).catch(function () { busy(''); toast('Something went wrong preparing the board. Please try again.'); });
  });

  // ---------- board ----------
  var P = null, mode = 'place', letter = 'A', paint = 'blocked', taskPaint = 'hunter', plain = false, zoom = 1, past = [], future = [], unsure = {}, nodes = [], room = 0, lit = -1, joining = false;
  var PAINTS = [['blocked', 'Blocked'], ['open', 'Open'], ['object', 'Object you can be on'], ['outside', 'Not part of grid'], ['room', 'Rooms']];
  var HINT = {
    place: 'Pick a letter, then tap its square. Know only the column or row? Tap the slot above it or to its right.',
    note: 'Pick a letter, then tap squares, column tops or row ends where that person might be.',
    cross: 'Tap a square nobody can be in, or drag across several. Tap again to clear it.',
    edit: 'Pick what a square should be, then tap it or drag across several.',
    task: 'Pick a task, then tap or drag over its squares. Only someone with that task can stand there.',
    room: 'Pick a room, then tap or drag over its squares. The borders follow. A room can be in separate pieces, such as sea on both sides of a boat.'
  };
  function play(p, m, fresh) {
    if (!fresh) unsure = {};
    if (!p.hints) p.hints = { c: {}, r: {} }; // puzzles saved by version 1
    if (!p.rooms) { p.rooms = roomsFrom(p.cols, p.rows, p.cells, p.walls); p.names = {}; } // versions 1 and 2
    if (p.clues) { p.clues = soundClues(p.clues); if (!p.clues) delete p.clues; }
    if (p.stone) p.tasks = soundTasks(p.tasks, p); else if (paint === 'task') paint = 'blocked';
    room = 0; lit = -1; joining = false; clueOpen = false;
    P = p; mode = m || 'place'; plain = false; zoom = 1; past = []; future = []; edges(p); letter = p.letters.filter(function (l) { return p.placed[l] === undefined; })[0] || p.letters[0];
    $('title').value = p.title; $('picker').hidden = true; save(p); show('play'); build(); paintAll();
  }
  // The rooms to pick out on the board: the chosen one, or the pieces the scan is asking about.
  function asking() {
    var have = roomList(); // rooms may have been repainted since the scan
    while (P.maybe && P.maybe.length && !P.maybe[0].every(function (r) { return have.indexOf(r) >= 0; })) P.maybe.shift();
    return P.maybe && P.maybe.length && lit < 0 && !(mode === 'edit' && paint === 'room') ? P.maybe[0] : null;
  }
  function litRooms() { return lit >= 0 ? [lit] : asking() || []; }
  // Make several rooms one. The squares keep their places, so the pieces need not touch.
  function join(list) {
    var to = list[0], name = list.map(function (r) { return P.names[r]; }).filter(Boolean)[0];
    change(function () {
      P.rooms = P.rooms.map(function (r) { return list.indexOf(r) >= 0 ? to : r; });
      list.forEach(function (r) { delete P.names[r]; }); if (name) P.names[to] = name;
      P.walls = wallsFrom(P);
      // Other questions about these rooms now mean the joined one.
      P.maybe = (P.maybe || []).map(function (g) { return g.map(function (r) { return list.indexOf(r) >= 0 ? to : r; }).filter(function (r, i, a) { return a.indexOf(r) === i; }); }).filter(function (g) { return g.length > 1; });
    });
  }
  function joinTo(r) { // second tap of Join: r is the room to add to the chosen one
    if (r < 0) return; if (r === room) return toast('That is already part of ' + roomName(room) + '. Tap a different room.');
    var a = roomName(room), b = roomName(r); joining = false; join([room, r]); toast(b + ' is now part of ' + (a.indexOf('Room ') ? a : roomName(room)) + '. Undo puts it back.');
  }
  $('maybeYes').addEventListener('click', function () { var g = P.maybe[0]; join(g); lit = g[0]; paintAll(); toast('Joined. Undo puts them back.'); });
  $('maybeNo').addEventListener('click', function () { P.maybe.shift(); save(P); paintAll(); });
  $('join').addEventListener('click', function () { joining = !joining; paintAll(); });
  // Once for each puzzle, take off edge rows and columns with nothing printed in them. Undo puts them back.
  function edges(p) {
    if (p.tidy) return; var before = state(), gone = trim(p); p.tidy = 1; if (!gone) return;
    past.push(before); unsure = {}; toast('Took off ' + gone + ' outside the grid. Undo puts it back.');
  }
  function state() { return JSON.stringify([P.cells, P.walls, P.placed, P.crosses, P.notes, P.letters, P.hints, P.rooms, P.names, P.maybe || [], P.cols, P.rows, P.frame || null, P.stone || 0, P.tasks || null]); }
  function restore(s) { var a = JSON.parse(s); P.cells = a[0]; P.walls = a[1]; P.placed = a[2]; P.crosses = a[3]; P.notes = a[4]; P.letters = a[5]; P.hints = a[6]; P.rooms = a[7]; P.names = a[8]; P.maybe = a[9]; if (a[13]) P.stone = 1; else delete P.stone; if (a[14]) P.tasks = a[14]; else delete P.tasks; joining = false;
    if (a[10] !== P.cols || a[11] !== P.rows) { P.cols = a[10]; P.rows = a[11]; if (a[12]) P.frame = a[12]; else delete P.frame; unsure = {}; build(); } if (P.letters.indexOf(letter) < 0) letter = P.letters[0]; }
  function change(fn) { var b = state(), size = P.cols + ',' + P.rows; fn(); if (state() === b) return; if (size !== P.cols + ',' + P.rows) build(); past.push(b); if (past.length > 200) past.shift(); future = []; save(P); paintAll(); }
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
    var pic = box(el('div', 'pic'), gut, top, s * P.cols, s * P.rows); if (P.picture) pic.style.backgroundImage = 'url(' + P.picture + ')';
    if (P.frame) { pic.style.backgroundSize = s * P.frame.cols + 'px ' + s * P.frame.rows + 'px'; pic.style.backgroundPosition = -s * P.frame.x + 'px ' + -s * P.frame.y + 'px'; }
    B.appendChild(pic);
    P.cells.forEach(function (_, k) {
      var c = box(el('button', 'c'), gut + (k % P.cols) * s, top + (k / P.cols | 0) * s, s, s); c.type = 'button'; c.dataset.k = k; B.appendChild(c); nodes.push(c);
    });
    B.appendChild(box(el('div', 'bands'), gut, top, s * P.cols, s * P.rows));
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); box(svg, gut, top, s * P.cols, s * P.rows); svg.setAttribute('viewBox', '0 0 ' + P.cols + ' ' + P.rows);
    [['casing', '.16'], ['walls', '.09'], ['litcase', '.2'], ['litline', '.12']].forEach(function (q) {
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('id', q[0]); path.setAttribute('fill', 'none'); path.setAttribute('stroke-linecap', 'square'); path.setAttribute('stroke-width', Math.min(q[1], q[1] * 48 / s)); svg.appendChild(path);
    });
    B.appendChild(svg); B.appendChild(el('div', 'tags')); B.lastChild.style.cssText = 'left:' + gut + 'px;top:' + top + 'px'; B.lastChild.dataset.s = s;
  }
  function taken(k) { // the letter already standing in this row or column
    var hit = ''; P.letters.forEach(function (l) { var q = P.placed[l]; if (q !== undefined && q !== k && (q % P.cols === k % P.cols || (q / P.cols | 0) === (k / P.cols | 0))) hit = hit || l; }); return hit;
  }
  // Squares the chosen letter could still be in, given the rows and columns it is pencilled against.
  function candidates(at) {
    var out = {}, cs = lines('c', letter), rs = lines('r', letter);
    if (mode === 'edit' || P.placed[letter] !== undefined || (!cs.length && !rs.length)) return out;
    P.cells.forEach(function (st, k) {
      if (st === 'blocked' || st === 'outside' || at[k] || P.crosses[k] || taken(k) || barred(k, letter)) return;
      if ((!cs.length || cs.indexOf(k % P.cols) >= 0) && (!rs.length || rs.indexOf(k / P.cols | 0) >= 0)) out[k] = 1;
    });
    return out;
  }
  // Rows and columns with a letter pencilled against them stay marked, whichever letter is chosen, until one is placed there.
  function bands(fixed) {
    var box = document.querySelector('.bands'); box.textContent = ''; if (mode === 'edit') return;
    ['c', 'r'].forEach(function (z) {
      Object.keys(P.hints[z]).forEach(function (n) {
        if (!P.hints[z][n] || fixed[z][n]) return;
        var b = el('div', 'band-' + z + (P.hints[z][n].indexOf(letter) >= 0 && P.placed[letter] === undefined ? ' now' : '')), at = 100 * n / (z === 'c' ? P.cols : P.rows) + '%', size = 100 / (z === 'c' ? P.cols : P.rows) + '%';
        if (z === 'c') { b.style.left = at; b.style.width = size; } else { b.style.top = at; b.style.height = size; }
        box.appendChild(b);
      });
    });
  }
  function lines(kind, l) { return Object.keys(P.hints[kind]).filter(function (n) { return P.hints[kind][n].indexOf(l) >= 0; }).map(Number); }
  function toggle(map, key, l) { var s = map[key] || ''; s = s.indexOf(l) >= 0 ? s.replace(l, '') : (s + l).split('').sort().join(''); if (s) map[key] = s; else delete map[key]; }
  function paintAll() {
    var pic = P.picture && !plain, at = {}, tint = colours(), glow = litRooms(), fixed = { c: {}, r: {} }; $('board').className = (pic ? 'withpic' : '') + ((mode === 'cross' || mode === 'edit') && zoom === 1 ? ' swipe' : '') + (mode === 'edit' ? (paint === 'room' ? ' fix rooms' : ' fix') : '') + (lit >= 0 ? ' lit' : '');
    document.querySelector('.pic').hidden = !pic;
    Object.keys(P.placed).forEach(function (l) { var k = P.placed[l]; at[k] = l; fixed.c[k % P.cols] = l; fixed.r[k / P.cols | 0] = l; });
    var rowsOn = {}, colsOn = {}, could = candidates(at);
    nodes.forEach(function (n, k) {
      var st = P.cells[k], l = at[k], who = st === 'outside' || l ? '' : taken(k), c = 'c ' + st;
      if (l) { rowsOn[k / P.cols | 0] = 1; colsOn[k % P.cols] = 1; }
      if (who && st !== 'blocked' && mode !== 'edit') c += ' off'; else if (P.crosses[k] && !l && mode !== 'edit') c += ' x';
      if (could[k]) c += ' could';
      var task = taskAt(k), bar = task && !l && !who && mode !== 'edit' && mode !== 'cross' && P.placed[letter] === undefined ? barred(k, letter) : '';
      if (task) c += ' task'; if (bar) c += ' bar'; else if (task && !l && !who && !P.crosses[k] && (mode === 'place' || mode === 'note') && P.placed[letter] === undefined && P.tasks.who[letter] === task) c += ' mine';
      if (lit >= 0 && P.rooms[k] !== lit) c += ' dim';
      if (mode === 'edit' && paint === 'room' && P.rooms[k] === room) c += ' picked';
      n.style.setProperty('--room', st === 'outside' ? 'transparent' : tint[P.rooms[k]] || 'transparent');
      if (mode === 'edit' && unsure[k]) c += ' unsure';
      n.className = c; n.textContent = '';
      if (l) n.appendChild(el('b', '', l)); else if (P.notes[k] && !who && mode !== 'edit') n.appendChild(el('i', '', P.notes[k]));
      if (task) { n.appendChild(el('span', 'ring t-' + task)); n.appendChild(badge(task)); }
      n.disabled = false; n.tabIndex = st === 'outside' && mode !== 'edit' ? -1 : 0;
      n.setAttribute('aria-label', 'Row ' + ((k / P.cols | 0) + 1) + ', column ' + (k % P.cols + 1) + ': ' + (l ? l + ' is here' : st === 'blocked' ? 'blocked' : st === 'outside' ? 'not part of the grid' : who ? 'ruled out by ' + who : P.crosses[k] ? 'crossed out' : 'open') + (could[k] ? ', ' + letter + ' could be here' : '') + (P.notes[k] && !l ? ', notes ' + P.notes[k] : '') + (task ? ', ' + TASK[task] + ' square' + (bar ? ', not for ' + letter : '') : ''));
    });
    document.querySelectorAll('.slot').forEach(function (b) {
      var h = P.hints[b.dataset.kind][b.dataset.n] || '', f = fixed[b.dataset.kind][b.dataset.n]; b.textContent = '';
      if (f) { b.className = 'slot fixed'; b.appendChild(el('b', '', f)); b.disabled = mode === 'edit'; b.setAttribute('aria-label', (b.dataset.kind === 'c' ? 'Column ' : 'Row ') + (+b.dataset.n + 1) + ': ' + f + ' is placed here'); return; }
      h.split('').forEach(function (l) { b.appendChild(el('span', (l === letter ? 'me' : '') + (P.placed[l] !== undefined ? ' done' : ''), l)); });
      b.className = 'slot' + (h ? ' has' : '') + (h.length > 2 ? ' many' : ''); b.disabled = mode === 'edit';
      b.setAttribute('aria-label', (b.dataset.kind === 'c' ? 'Column ' : 'Row ') + (+b.dataset.n + 1) + ' could hold: ' + (h.split('').join(', ') || 'nobody yet'));
    });
    document.querySelectorAll('.cn').forEach(function (e, i) { e.classList.toggle('on', !!colsOn[i]); }); document.querySelectorAll('.rn').forEach(function (e, i) { e.classList.toggle('on', !!rowsOn[i]); });
    var d = '', i, j;
    for (j = 0; j <= P.rows; j++) for (i = 0; i < P.cols; i++) if (P.walls.h[j][i]) d += 'M' + i + ' ' + j + 'h1';
    for (j = 0; j < P.rows; j++) for (i = 0; i <= P.cols; i++) if (P.walls.v[j][i]) d += 'M' + i + ' ' + j + 'v1';
    $('walls').setAttribute('d', d); $('casing').setAttribute('d', d); $('casing').setAttribute('stroke', pic ? '#fff' : 'none'); $('walls').setAttribute('stroke', pic ? '#1b1224' : getComputedStyle(document.documentElement).getPropertyValue('--ink'));
    // The chosen room gets its own outline, on top of everything else.
    var o = '';
    if (glow.length) P.rooms.forEach(function (r, k) {
      if (glow.indexOf(r) < 0) return; var i = k % P.cols, j = k / P.cols | 0;
      if (!j || P.rooms[k - P.cols] !== r) o += 'M' + i + ' ' + j + 'h1'; if (j === P.rows - 1 || P.rooms[k + P.cols] !== r) o += 'M' + i + ' ' + (j + 1) + 'h1';
      if (!i || P.rooms[k - 1] !== r) o += 'M' + i + ' ' + j + 'v1'; if (i === P.cols - 1 || P.rooms[k + 1] !== r) o += 'M' + (i + 1) + ' ' + j + 'v1';
    });
    $('litcase').setAttribute('d', o); $('litline').setAttribute('d', o);
    bands(fixed); tags();
    // panel
    var q3 = asking(); $('maybe').hidden = !q3;
    if (q3) $('maybeText').textContent = 'The ' + q3.length + ' outlined areas look like one room, such as sea with a boat across it. Are they the same room?';
    $('undo').disabled = !past.length; $('redo').disabled = !future.length;
    document.querySelectorAll('#modes button').forEach(function (b) { var on = b.dataset.mode === mode; b.className = on ? 'on' : ''; b.setAttribute('aria-pressed', on); });
    var left = P.letters.filter(function (l) { return P.placed[l] === undefined; }).length;
    $('hint').textContent = joining ? 'Now tap the room to join to ' + roomName(room) + ', on the board or in the list. They do not need to touch.' : mode === 'place' && !left ? 'Everyone is placed.' + (P.cols !== P.rows ? ' ' + spare(P.cols, P.rows) : '') : HINT[mode === 'edit' && (paint === 'room' || paint === 'task') ? paint : mode] + (mode === 'edit' && paint !== 'room' && paint !== 'task' && Object.keys(unsure).length ? ' Orange squares are the ones the scan was least sure of.' : '');
    $('tray').hidden = mode === 'cross' || mode === 'edit'; $('paints').hidden = mode !== 'edit';
    $('tray').textContent = '';
    var todo = el('div', 'todo'), done = el('div', 'gone'), head = el('div', 'head');
    if (left) head.appendChild(el('h2', '', 'Still to place: ' + left)); if (P.clues && P.clues.on) head.appendChild(clueButton()); if (head.firstChild) $('tray').appendChild(head); $('tray').appendChild(todo);
    if (left < P.letters.length) { done.appendChild(el('span', '', 'Placed')); $('tray').appendChild(done); }
    P.letters.forEach(function (l) {
      var b = el('button', l === letter ? 'on' : '', l); b.type = 'button'; b.setAttribute('aria-pressed', l === letter); b.setAttribute('aria-label', l + (P.placed[l] !== undefined ? ', placed' : ''));
      var tk = taskOf(l); if (TASK[tk]) { b.appendChild(badge(tk)); b.setAttribute('aria-label', b.getAttribute('aria-label') + ', ' + TASK[tk]); }
      b.addEventListener('click', function () { letter = l; paintAll(); }); (P.placed[l] !== undefined ? done : todo).appendChild(b);
    });
    clueCard();
    $('paints').textContent = '';
    PAINTS.concat(P.stone ? [['task', 'Task squares']] : []).forEach(function (q) { var b = el('button', q[0] === paint ? 'on' : '', q[1]); b.type = 'button'; b.setAttribute('aria-pressed', q[0] === paint); b.addEventListener('click', function () { paint = q[0]; joining = false; paintAll(); }); $('paints').appendChild(b); });
    taskPanel(); roomPanel(tint);
    $('straight').hidden = !P.picture || mode !== 'edit'; $('straight').textContent = P.bent ? 'Undo straighten' : 'Straighten picture';
    $('next2').hidden = left > 0 || mode === 'edit'; $('keep').hidden = !P.picture || mode !== 'edit';
    $('view').hidden = !P.picture; $('view').textContent = plain ? 'Picture view' : 'Plain view'; $('zoom').textContent = zoom > 1 ? 'Fit board' : 'Zoom in';
    if (!$('picker').hidden) picker();
  }
  // Who has which task, and how many people have each. In Fix grid, the same place holds the kinds of task square to paint.
  function taskPanel() {
    var box = $('tasks'), T = P.tasks, edit = mode === 'edit'; box.textContent = ''; box.hidden = !P.stone || mode === 'cross' || (edit && paint !== 'task');
    $('stoneToggle').hidden = !edit; $('stoneToggle').textContent = 'Stone Age tasks: ' + (P.stone ? 'on' : 'off'); $('stoneToggle').setAttribute('aria-pressed', !!P.stone); if (box.hidden) return;
    function chip(row, t, name, on, fn) { var b = el('button', on ? 'on' : ''); b.type = 'button'; b.setAttribute('aria-pressed', on); if (TASK[t]) b.appendChild(badge(t)); b.appendChild(el('span', '', name)); b.addEventListener('click', fn); row.appendChild(b); }
    var chips = el('div', 'chips');
    if (edit) {
      TASKS.forEach(function (q) { chip(chips, q[0], q[1], taskPaint === q[0], function () { taskPaint = q[0]; paintAll(); }); });
      chip(chips, '', 'Not a task square', !taskPaint, function () { taskPaint = ''; paintAll(); }); box.appendChild(chips); return;
    }
    var used = TASKS.filter(function (q) { return T.count[q[0]] !== undefined || Object.keys(T.cells).some(function (k) { return T.cells[k] === q[0]; }); });
    if (!used.length) { box.appendChild(el('p', 'tip', 'No task squares yet. Add them with Fix grid, Task squares.')); return; }
    box.appendChild(el('h2', '', 'Task for ' + letter)); box.appendChild(chips);
    chip(chips, '', 'Not known', !taskOf(letter), function () { giveTask(''); });
    used.forEach(function (q) { chip(chips, q[0], q[1], taskOf(letter) === q[0], function () { giveTask(q[0]); }); });
    chip(chips, '', 'No task', taskOf(letter) === 'none', function () { giveTask('none'); });
    box.appendChild(el('h2', '', 'How many people have each task?'));
    used.forEach(function (q) {
      var t = q[0], n = T.count[t], have = holders(t), sq = Object.keys(T.cells).filter(function (k) { return T.cells[k] === t; }).length, row = el('div', 'count'), name = el('span', '', q[1]), step = el('div', 'step');
      name.appendChild(el('small', '', (sq === 1 ? '1 square' : sq + ' squares') + (have.length ? ', ' + and(have) : ''))); row.appendChild(badge(t)); row.appendChild(name);
      function by(d, sign, say) {
        var b = el('button', '', sign); b.type = 'button'; b.setAttribute('aria-label', say + ' ' + q[1] + 's'); b.disabled = d < 0 ? n === undefined : n >= P.letters.length;
        b.addEventListener('click', function () {
          var to = n === undefined ? 1 : n + d; if (to >= 0 && to < have.length) return toast(and(have) + (have.length === 1 ? ' is already a ' + q[1] + '.' : ' are already ' + q[1] + 's.'));
          change(function () { if (to < 0) delete T.count[t]; else T.count[t] = to; });
        }); return b;
      }
      var o = el('output', '', n === undefined ? '?' : n); if (n === undefined) o.setAttribute('aria-label', 'not set'); step.appendChild(by(-1, '\u2212', 'Fewer')); step.appendChild(o); step.appendChild(by(1, '+', 'More')); row.appendChild(step); box.appendChild(row);
    });
  }
  function giveTask(t) {
    var on = P.placed[letter] !== undefined ? taskAt(P.placed[letter]) : '';
    if (on && t !== on) return toast(letter + ' is on a ' + TASK[on] + ' square, so must be a ' + TASK[on] + '.');
    var no = TASK[t] ? full(t, letter) : ''; if (no) return toast(no);
    change(function () { if (t) P.tasks.who[letter] = t; else delete P.tasks.who[letter]; });
  }
  $('stoneToggle').addEventListener('click', function () { var on = !P.stone; change(function () { setStone(P, on); }); paint = on ? 'task' : paint === 'task' ? 'blocked' : paint; paintAll(); });
  document.querySelectorAll('#modes button').forEach(function (b) { b.addEventListener('click', function () { mode = b.dataset.mode; lit = -1; joining = false; paintAll(); }); });

  $('board').addEventListener('click', function (e) {
    var sl = e.target.closest('.slot');
    if (sl) {
      var who2 = P.letters.filter(function (l) { var q = P.placed[l]; return q !== undefined && (sl.dataset.kind === 'c' ? q % P.cols : q / P.cols | 0) === +sl.dataset.n; })[0];
      if (who2) return toast(who2 + ' is placed in this ' + (sl.dataset.kind === 'c' ? 'column.' : 'row.'));
      if (mode === 'cross') return toast('To put a letter here, choose Place or Note first.');
      return change(function () { toggle(P.hints[sl.dataset.kind], sl.dataset.n, letter); });
    }
    var n = e.target.closest('.c'); if (!n || swiped) { swiped = false; return; }
    var k = +n.dataset.k, st = P.cells[k], here = P.letters.filter(function (l) { return P.placed[l] === k; })[0];
    if (mode === 'edit') return joining ? joinTo(P.rooms[k]) : fix([k]);
    if (st === 'outside') return;
    if (st === 'blocked') return toast('That square is blocked. If the scan got it wrong, use Fix grid.');
    if (mode === 'place') {
      if (here) return change(function () { delete P.placed[here]; letter = here; });
      var old = P.placed[letter]; delete P.placed[letter]; var who = taken(k); if (old !== undefined) P.placed[letter] = old;
      if (who) return toast('Ruled out by ' + who + ' in the same row or column.');
      var no = barred(k, letter), me = letter, job = P.stone ? P.tasks.who[letter] : ''; if (no) return toast(no);
      if (TASK[job] && taskAt(k) !== job) toast(me + ' is a ' + TASK[job] + ', but this is not a ' + TASK[job] + ' square. Undo takes it back.');
      change(function () {
        P.placed[letter] = k; delete P.crosses[k];
        // The row and column are settled, so guesses pencilled there go, and so do this letter's guesses anywhere else.
        delete P.hints.c[k % P.cols]; delete P.hints.r[k / P.cols | 0];
        ['c', 'r'].forEach(function (z) { lines(z, letter).forEach(function (n) { toggle(P.hints[z], n, letter); }); });
        Object.keys(P.notes).forEach(function (n) { if (P.notes[n].indexOf(letter) >= 0) toggle(P.notes, n, letter); });
      });
      var free = P.letters.filter(function (l) { return P.placed[l] === undefined; }); if (free.length) { letter = free[0]; paintAll(); }
    } else if (here || taken(k)) { toast(here ? here + ' is already here.' : 'That square is already ruled out.');
    } else if (mode === 'cross') change(function () { if (P.crosses[k]) delete P.crosses[k]; else P.crosses[k] = 1; });
    else if ((P.notes[k] || '').indexOf(letter) < 0 && barred(k, letter)) toast(barred(k, letter));
    else change(function () { toggle(P.notes, k, letter); });
  });
  // Cross tool: drag over squares to cross (or clear) several in one go, undone as one step.
  var swipe = null, swiped = false;
  function crossable(k) { return (P.cells[k] === 'open' || P.cells[k] === 'object') && !taken(k) && !P.letters.some(function (l) { return P.placed[l] === k; }); }
  $('board').addEventListener('pointerdown', function (e) {
    swiped = false; swipe = null;
    var n = e.target.closest('.c'); if ((mode !== 'cross' && mode !== 'edit') || joining || !n || (zoom > 1 && e.pointerType !== 'mouse')) return;
    swipe = { from: +n.dataset.k, on: !P.crosses[n.dataset.k], cells: {} };
  });
  window.addEventListener('pointermove', function (e) {
    if (!swipe) return;
    var t = document.elementFromPoint(e.clientX, e.clientY), n = t && t.closest('#board .c'); if (!n) return;
    var k = +n.dataset.k; if (k === swipe.from && !swiped) return;
    [swipe.from, k].forEach(function (q) { if (mode === 'edit') { swipe.cells[q] = 1; nodes[q].classList.add('picked'); } else if (crossable(q) && !swipe.cells[q]) { swipe.cells[q] = 1; nodes[q].classList.toggle('x', swipe.on); } }); swiped = true;
  });
  window.addEventListener('pointerup', function () {
    var s = swipe; swipe = null; if (!s || !swiped) return;
    if (mode === 'edit') fix(Object.keys(s.cells).map(Number)); else change(function () { Object.keys(s.cells).forEach(function (q) { if (s.on) P.crosses[q] = 1; else delete P.crosses[q]; }); });
    setTimeout(function () { swiped = false; }, 0);
  });
  window.addEventListener('pointercancel', function () { if (swipe) { swipe = null; swiped = false; paintAll(); } });
  function fix(list) {
    list.forEach(function (k) { delete unsure[k]; });
    var before = state(), gone = '';
    change(function () {
      list.forEach(function (k) {
        if (paint === 'room') { if (P.cells[k] !== 'outside') P.rooms[k] = room; return; }
        if (paint === 'task') { if (P.cells[k] === 'outside') return; if (taskPaint) { P.tasks.cells[k] = taskPaint; if (P.cells[k] === 'blocked') P.cells[k] = 'open'; } else delete P.tasks.cells[k]; return; }
        if (P.cells[k] === 'outside' && paint !== 'outside') P.rooms[k] = near(k);
        P.cells[k] = paint; if (paint === 'outside') P.rooms[k] = -1;
        if (paint === 'blocked' || paint === 'outside') { P.letters.forEach(function (l) { if (P.placed[l] === k) delete P.placed[l]; }); delete P.crosses[k]; delete P.notes[k]; if (P.tasks) delete P.tasks.cells[k]; }
      });
      if (paint === 'room' || paint === 'outside' || state() !== before) P.walls = wallsFrom(P);
      if (paint === 'outside') gone = trim(P);
    });
    if (gone) { unsure = {}; paintAll(); toast('Took off ' + gone + '. Undo puts it back.'); }
    if (state() === before) paintAll();
  }
  function near(k) { // a square added back to the grid joins a neighbour's room
    var i = k % P.cols, r = [i > 0 ? P.rooms[k - 1] : -1, i < P.cols - 1 ? P.rooms[k + 1] : -1, P.rooms[k - P.cols], P.rooms[k + P.cols]].filter(function (x) { return x >= 0; }); return r.length ? r[0] : 0;
  }

  // ---------- rooms ----------
  var TINT = ['#f2a7a0', '#9cc9f0', '#b5dd9a', '#f5d06f', '#c9b0f0', '#8fdccb', '#f3b0d8', '#d3c0a0', '#a9b4e8', '#dfe58a'];
  function roomList() { var s = {}; P.rooms.forEach(function (r) { if (r >= 0) s[r] = 1; }); return Object.keys(s).map(Number); }
  function roomName(r) { return P.names[r] || 'Room ' + (r + 1); }
  function colours() { // neighbours never share a colour
    var out = {}, next = {}, used = {};
    P.rooms.forEach(function (a, k) {
      [k % P.cols ? k - 1 : -1, k - P.cols].forEach(function (q) { var b = q >= 0 ? P.rooms[q] : -1; if (a >= 0 && b >= 0 && a !== b) { (next[a] = next[a] || {})[b] = 1; (next[b] = next[b] || {})[a] = 1; } });
    });
    roomList().forEach(function (r) {
      var best = 0, low = 1e9;
      TINT.forEach(function (_, t) { var clash = Object.keys(next[r] || {}).some(function (n) { return out[n] === TINT[t]; }), c = (used[t] || 0) + (clash ? 1000 : 0); if (c < low) { low = c; best = t; } });
      used[best] = (used[best] || 0) + 1; out[r] = TINT[best];
    });
    return out;
  }
  function pieces(r) { // the separate parts of a room, each as { square: 1 }
    var seen = {}, out = [];
    P.rooms.forEach(function (x, s) {
      if (x !== r || seen[s]) return; var part = {}, todo = [s]; seen[s] = part[s] = 1; out.push(part);
      while (todo.length) { var k = todo.pop(), i = k % P.cols; [i ? k - 1 : -1, i < P.cols - 1 ? k + 1 : -1, k - P.cols, k + P.cols].forEach(function (q) { if (P.rooms[q] === r && !seen[q]) { seen[q] = part[q] = 1; todo.push(q); } }); }
    });
    return out;
  }
  function tags() { // names the person typed, in every mode, shown on the room's widest open stretch
    var box = document.querySelector('.tags'), s = +box.dataset.s; box.textContent = '';
    roomList().forEach(function (r) {
      if (!P.names[r] && mode !== 'edit') return;
      var busy = P.letters.map(function (l) { return P.placed[l]; });
      pieces(r).forEach(function (piece) { // a room in several pieces is named on each of them
        var best = null, i, j;
        function mine(i, j) { var k = j * P.cols + i; return i < P.cols && piece[k] && busy.indexOf(k) < 0; }
        for (j = 0; j < P.rows; j++) for (i = 0; i < P.cols; i++) {
          var n = 0; while (mine(i + n, j)) n++;
          if (n && (!best || n >= best.n)) best = { i: i, j: j, n: n }; if (n) i += n - 1;
        }
        if (!best) { var all = Object.keys(piece).map(Number), q = all[all.length - 1]; best = { i: q % P.cols, j: q / P.cols | 0, n: 1 }; } // full of letters
        var t = el('span', '', roomName(r)); t.style.maxWidth = Math.max(2, best.n) * s + 'px'; t.style.left = (best.i + best.n / 2) * s + 'px'; t.style.top = (best.j + 1) * s + 'px'; box.appendChild(t);
      });
    });
  }
  function roomPanel(tint) {
    var editing = mode === 'edit' && paint === 'room', box = $('rooms'), list = roomList();
    $('joinRow').hidden = true; box.hidden = mode === 'edit' && !editing; box.textContent = '';
    if (box.hidden) { $('nameRow').hidden = true; return; }
    if (editing && list.indexOf(room) < 0) list.push(room);
    box.appendChild(el('h2', '', editing ? 'Which room?' : 'Rooms'));
    list.forEach(function (r) {
      var free = 0, size = 0; P.cells.forEach(function (st, k) { if (P.rooms[k] === r) size++; if (P.rooms[k] === r && (st === 'open' || st === 'object') && !P.crosses[k] && !taken(k) && !P.letters.some(function (l) { return P.placed[l] === k; })) free++; });
      var here = P.letters.filter(function (l) { return P.placed[l] !== undefined && P.rooms[P.placed[l]] === r; });
      var on = editing ? r === room : r === lit, b = el('button', on ? 'on' : ''), d = el('i'); b.type = 'button'; b.setAttribute('aria-pressed', on);
      d.style.background = tint[r] || '#fff'; b.appendChild(d); b.appendChild(el('span', '', roomName(r)));
      if (!editing) b.appendChild(el('small', '', (here.length ? here.join(' ') + ', ' : '') + free + ' of ' + size + ' free'));
      b.addEventListener('click', function () { if (joining) return joinTo(r); if (editing) room = r; else lit = lit === r ? -1 : r; paintAll(); }); box.appendChild(b);
    });
    if (editing) { var add = el('button', '', '+ New room'); add.type = 'button'; add.addEventListener('click', function () { joining = false; var u = roomList(); room = 0; while (u.indexOf(room) >= 0) room++; delete P.names[room]; paintAll(); }); box.appendChild(add); }
    $('join').textContent = joining ? 'Cancel join' : 'Join another room to ' + roomName(room); $('join').className = joining ? 'on' : ''; $('joinRow').hidden = !editing || list.length < 2;
    var on2 = editing ? room : lit; $('nameRow').hidden = on2 < 0 || joining; if (on2 >= 0 && document.activeElement !== $('roomName')) { $('roomName').value = P.names[on2] || ''; $('roomName').placeholder = 'Name of room ' + (on2 + 1); $('roomName').dataset.r = on2; }
  }
  $('roomName').addEventListener('change', function () { var t = this.value.trim(), r = +this.dataset.r; this.blur(); change(function () { if (t) P.names[r] = t; else delete P.names[r]; }); });

  $('view').addEventListener('click', function () { plain = !plain; paintAll(); });
  $('straight').addEventListener('click', function () {
    var p = P, btn = this;
    function done(url, bent) { p.picture = url; if (bent) p.bent = bent; else delete p.bent; save(p); if (P === p && !$('play').hidden) { build(); paintAll(); } }
    if (p.bent) return done(p.bent);
    var im = new Image(); btn.disabled = true; toast('Straightening the picture');
    im.onload = function () {
      var c = document.createElement('canvas'), x = c.getContext('2d'); c.width = im.naturalWidth; c.height = im.naturalHeight; x.drawImage(im, 0, 0);
      run({ type: 'straighten', img: x.getImageData(0, 0, c.width, c.height), cols: (p.frame || p).cols, rows: (p.frame || p).rows, size: Math.round(c.width / (p.frame || p).cols) }).then(function (f) {
        btn.disabled = false; if (!f) return toast('The picture already sits on the grid as well as it can.');
        done(jpeg(f), p.picture); toast('Picture straightened. If it looks worse, tap Undo straighten.');
      }).catch(function () { btn.disabled = false; toast('Could not straighten this picture. Try scanning the page again.'); });
    };
    im.onerror = function () { btn.disabled = false; toast('Could not open the saved picture.'); };
    im.src = p.picture;
  });
  $('zoom').addEventListener('click', function () { zoom = zoom > 1 ? 1 : 1.8; build(); paintAll(); });
  $('clear').addEventListener('click', function () { ask('Clear all letters, notes' + (P.stone ? ', crosses and who has which task' : ' and crosses') + '? The grid itself stays, and Undo brings them back.', 'Clear').then(function (y) { if (y) change(function () { P.placed = {}; P.crosses = {}; P.notes = {}; P.hints = { c: {}, r: {} }; if (P.tasks) P.tasks.who = {}; }); }); });
  $('letters').addEventListener('click', function () { $('picker').hidden = !$('picker').hidden; paintAll(); });
  function picker() {
    $('picker').textContent = '';
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach(function (l) {
      var on = P.letters.indexOf(l) >= 0, b = el('button', on ? 'on' : '', l); b.type = 'button'; b.setAttribute('aria-pressed', on);
      b.addEventListener('click', function () {
        if (on && P.letters.length === 1) return;
        change(function () { if (on) { P.letters.splice(P.letters.indexOf(l), 1); delete P.placed[l]; if (P.tasks) delete P.tasks.who[l]; Object.keys(P.notes).forEach(function (k) { P.notes[k] = P.notes[k].replace(l, ''); if (!P.notes[k]) delete P.notes[k]; }); ['c', 'r'].forEach(function (z) { lines(z, l).forEach(function (n) { toggle(P.hints[z], n, l); }); }); if (letter === l) letter = P.letters[0]; } else { P.letters.push(l); P.letters.sort(); } });
      });
      $('picker').appendChild(b);
    });
  }
  var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(function () { if (!$('play').hidden) { build(); paintAll(); } else if (!$('scan').hidden && scan.canvas) { fitStage(); draw(); } }, 120); });

  // ---------- clues ----------
  var clueOpen = false, reader = null, readTimer;
  function clueButton() {
    var b = el('button', 'ask' + (clueOpen ? ' on' : ''), '?'); b.type = 'button'; b.id = 'ask'; b.setAttribute('aria-pressed', clueOpen); b.setAttribute('aria-label', (clueOpen ? 'Hide' : 'Show') + ' the clue for ' + letter);
    b.addEventListener('click', function () { clueOpen = !clueOpen; paintAll(); $('ask').focus(); }); return b;
  }
  function clueCard() { // takes the place of the hint, so the board never moves
    var on = clueOpen && P.clues && P.clues.on && !$('tray').hidden, c = on && P.clues.by[letter]; $('clue').hidden = !on; $('hint').hidden = !!on; if (!on) return;
    $('clueLetter').textContent = letter; $('clueName').textContent = (c && c.name) || 'Person ' + letter;
    $('clueText').textContent = (c && c.text) || 'No clue for ' + letter + ' yet. Tap Edit to add it.'; $('clueText').className = c && c.text ? '' : 'none';
    $('clueAll').textContent = P.clues.all ? 'For everyone: ' + P.clues.all : ''; $('clueAll').hidden = !P.clues.all;
  }
  function clueBusy(t, part) { $('clueBusy').hidden = !t; $('clueBusyText').textContent = t || ''; $('clueBusy').querySelector('i').style.width = Math.round((part || 0) * 100) + '%'; }
  function stopReading() { clearTimeout(readTimer); if (reader) { reader.terminate(); reader = null; } clueBusy(''); }
  function openClues() { if (!P.clues) P.clues = { on: false, by: {}, all: '', check: [] }; $('clueSaid').textContent = ''; clueSheet(); $('clueBox').hidden = false; $('clueBox').scrollTop = 0; $('clueOn').focus(); }
  function closeClues() { stopReading(); $('clueBox').hidden = true; save(P); paintAll(); }
  function clueSheet() {
    var c = P.clues, box = $('clueRows'), any = !!c.all || Object.keys(c.by).length > 0; $('clueOn').checked = c.on; $('clueBody').hidden = !c.on; $('clueWipe').hidden = !any; box.textContent = '';
    if (!$('clueSaid').textContent && !any) $('clueSaid').textContent = 'Take a photo of the page with the people and their clues, or type them in below. The photo is read on this device and not kept. The first time, the app downloads its text reader (up to 7 MB). After that it works offline.';
    P.letters.forEach(function (l) {
      var q = c.by[l] || { name: '', text: '' }, odd = c.check.indexOf(l) >= 0, row = el('div', 'person' + (odd ? ' odd' : '')), side = el('div'), n = el('input'), t = el('textarea'); row.appendChild(el('b', '', l));
      n.type = 'text'; n.maxLength = 40; n.value = q.name; n.placeholder = 'Name'; n.autocomplete = 'off'; n.setAttribute('aria-label', 'Name of ' + l);
      t.maxLength = 400; t.rows = 2; t.value = q.text; t.placeholder = 'Clue'; t.setAttribute('aria-label', 'Clue for ' + l);
      function keep() {
        var a = n.value.trim(), b = t.value.trim(); if (a || b) c.by[l] = { name: a, text: b }; else delete c.by[l];
        c.check = c.check.filter(function (x) { return x !== l; }); row.className = 'person'; if (note) { note.remove(); note = null; } $('clueWipe').hidden = false; save(P);
      }
      n.addEventListener('change', keep); t.addEventListener('change', keep); t.addEventListener('input', function () { grow(t); });
      side.appendChild(n); side.appendChild(t); var note = odd ? el('small', '', 'Hard to read. Please check it.') : null; if (note) side.appendChild(note); row.appendChild(side); box.appendChild(row); setTimeout(function () { grow(t); }, 0);
    });
    var last = el('div', 'person'), wrap = el('div'), a = el('textarea'); last.appendChild(el('b', 'every', 'All')); a.rows = 2; a.maxLength = 400; a.value = c.all; a.placeholder = 'A clue about everyone, if there is one'; a.setAttribute('aria-label', 'Clue about everyone');
    a.addEventListener('change', function () { c.all = a.value.trim(); save(P); }); a.addEventListener('input', function () { grow(a); }); wrap.appendChild(a); last.appendChild(wrap); box.appendChild(last); setTimeout(function () { grow(a); }, 0);
  }
  function grow(t) { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }
  $('clues').addEventListener('click', openClues); $('clueEdit').addEventListener('click', openClues); $('clueDone').addEventListener('click', closeClues);
  $('clueBox').addEventListener('keydown', function (e) { if (e.key === 'Escape') closeClues(); });
  $('clueOn').addEventListener('change', function () { P.clues.on = this.checked; if (this.checked) clueOpen = true; else stopReading(); clueSheet(); save(P); });
  $('clueWipe').addEventListener('click', function () { ask('Remove every clue from this puzzle?', 'Remove').then(function (y) { if (!y) return; P.clues.by = {}; P.clues.all = ''; P.clues.check = []; $('clueSaid').textContent = ''; save(P); clueSheet(); }); });
  ['clueShoot', 'cluePick'].forEach(function (id) { $(id).addEventListener('change', function () { readClues(this); }); });
  function readClues(input) {
    var f = input.files && input.files[0], p = P; input.value = ''; if (!f) return;
    stopReading(); $('clueSaid').textContent = ''; clueBusy('Opening the photo');
    function fail(t) { stopReading(); $('clueSaid').textContent = t; }
    var url = URL.createObjectURL(f), im = new Image();
    im.onerror = function () { URL.revokeObjectURL(url); fail('That file could not be opened as a photo. JPEG or PNG works best.'); };
    im.onload = function () {
      if (!im.naturalWidth || !im.naturalHeight) return im.onerror();
      var k = Math.min(2, 2800 / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'), x, img; c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
      x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url); img = x.getImageData(0, 0, c.width, c.height); c.width = c.height = 1;
      if (P !== p || $('clueBox').hidden) return clueBusy('');
      try { reader = new Worker('clues.js', { type: 'module' }); } catch (e) { return fail('This browser cannot read clues from a photo. You can still type them in below.'); }
      clueBusy('Getting the text reader ready');
      var mine = reader, late = function () { fail('Reading the page took too long. Try a closer, sharper photo, or type the clues in below.'); };
      readTimer = setTimeout(late, 180000);
      reader.onerror = function (e) { if (e.preventDefault) e.preventDefault(); if (reader === mine) fail('The text reader could not start in this browser. You can still type the clues in below.'); };
      reader.onmessage = function (e) {
        if (reader !== mine || P !== p) return; var m = e.data;
        if (m.stage) return clueBusy('Reading the clues', m.part);
        if (m.error) return fail('The text reader had a problem with this photo. Try another one, or type the clues in below.');
        stopReading(); took(p, m.done);
      };
      function get(f) { return fetch(f).then(function (r) { if (!r.ok) throw new Error(f); return r.arrayBuffer(); }); }
      function plain(b) { // the reading data travels as base64 text, as some hosts refuse file types they do not know
        var t = atob(new TextDecoder().decode(b).replace(/\s+/g, '')), out = new Uint8Array(t.length); for (var i = 0; i < t.length; i++) out[i] = t.charCodeAt(i); return out.buffer;
      }
      Promise.all([get('tesseract-core.wasm'), get('reader-english.txt').then(plain)]).then(function (b) {
        if (reader === mine) mine.postMessage({ img: { width: img.width, height: img.height, data: img.data }, letters: p.letters.slice(), wasm: b[0], model: b[1] }, [img.data.buffer, b[0], b[1]]);
      }).catch(function () { if (reader === mine) fail('The text reader could not be downloaded. Connect to the internet once and try again, or type the clues in below.'); });
    };
    im.src = url;
  }
  function took(p, r) {
    var got = Object.keys(r.clues), miss = p.letters.filter(function (l) { return !r.clues[l]; }), old = p.letters.some(function (l) { return p.clues.by[l] && r.clues[l]; });
    if (!got.length) { $('clueSaid').textContent = 'No clues found in that photo. Get the whole clue page in the frame, flat, sharp and well lit.'; return; }
    (old ? ask('Replace the clues already here with the ones just read?', 'Replace') : Promise.resolve(true)).then(function (y) {
      if (!y || P !== p) return; got.forEach(function (l) { p.clues.by[l] = r.clues[l]; }); if (r.all) p.clues.all = r.all;
      p.clues = soundClues(Object.assign({}, p.clues, { check: r.check.concat(p.clues.check.filter(function (l) { return !r.clues[l]; })) })); save(p);
      $('clueSaid').textContent = 'Read ' + got.length + ' of ' + p.letters.length + ' clues.' + (miss.length ? ' Still missing: ' + miss.join(', ') + '.' : '') + ' Check them against the page, as small slips are likely. Tap any of them to correct it.'; clueSheet();
    });
  }

  // ---------- next puzzle, and saving a scan photo ----------
  $('nextShoot').addEventListener('click', function () { $('shoot').click(); });
  $('nextPick').addEventListener('click', function () { $('pick').click(); });
  var saver = null, shown = null;
  if (window.claude && window.claude.use) window.claude.use('downloads').then(function (d) { saver = d; }).catch(function () {});
  function viewPhoto(blob, name, text) {
    if (!blob) return toast('There is no picture to show.');
    closePhoto(); shown = { blob: blob, name: name, url: URL.createObjectURL(blob) };
    $('photoImg').src = shown.url; $('photoText').textContent = text; $('photoBox').hidden = false; $('photoSave').focus();
  }
  function closePhoto() { $('photoBox').hidden = true; if (shown) { URL.revokeObjectURL(shown.url); shown = null; $('photoImg').removeAttribute('src'); } }
  $('photoClose').addEventListener('click', closePhoto);
  $('photoSave').addEventListener('click', function () {
    if (!shown) return; var file = null, hold = function () { toast('Press and hold the picture to save or share it.'); };
    function cancelled(e) { return e && (e.name === 'AbortError' || /declin|cancel|denied/i.test(e.code || e.message || '')); }
    if (saver) return void saver.save({ filename: shown.name, data: shown.blob }).catch(function (e) { if (!cancelled(e)) hold(); });
    try { file = new File([shown.blob], shown.name, { type: shown.blob.type }); } catch (e) {}
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) return void navigator.share({ files: [file] }).catch(function (e) { if (!cancelled(e)) hold(); });
    if (window.top !== window) return hold();
    var a = document.createElement('a'); a.href = shown.url; a.download = shown.name; document.body.appendChild(a); a.click(); a.remove();
  });
  var ABOUT = ' It stays on this device unless you save or share it, so check what else is in the picture first.';
  $('scanKeep').addEventListener('click', function () {
    if (scan.canvas) scan.canvas.toBlob(function (b) { viewPhoto(b, 'murdoko-photo.jpg', 'This is the photo being scanned.' + ABOUT); }, 'image/jpeg', 0.88);
  });
  $('keep').addEventListener('click', function () {
    var p = P, size = (p.frame || p).cols + 'x' + (p.frame || p).rows;
    photos('readonly', function (s) { return s.get(p.id); }).then(function (r) {
      if (r && r.blob) return viewPhoto(r.blob, 'murdoko-photo-' + size + '.jpg', 'This is the photo this puzzle was scanned from. Murdoko keeps the last ' + KEEP + '.' + ABOUT);
      var raw = atob((p.bent || p.picture).split(',')[1]), bytes = new Uint8Array(raw.length); for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      viewPhoto(new Blob([bytes], { type: 'image/jpeg' }), 'murdoko-map-' + size + '.jpg', 'The original photo was not kept for this puzzle. This is the flattened map made from it, including any rows taken off since.' + ABOUT);
    }).catch(function () { toast('Could not open the picture.'); });
  });

  Promise.all([openDb(), openPhotos()]).then(home);
  if ('serviceWorker' in navigator && document.querySelector('link[rel=manifest]')) {
    var updating = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(function (r) { return r.update(); }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!updating) { updating = true; return; }
      if (!$('home').hidden) location.reload(); else toast('Murdoko has been updated. Reopen it to use the new version.');
    });
  }
})();
