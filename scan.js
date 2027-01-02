/* Grid scanner. Pure JavaScript, no libraries, no network: everything runs on the device.
 *
 * Pipeline
 *   1. Find dark lines, take the enclosed patches between them as candidate cells.
 *   2. Join cells of similar size into a lattice (row/column numbers for each patch).
 *   3. Fit a smooth curved surface through the lattice, so bowed pages are handled.
 *   4. Snap that surface to the printed lines, then work out the outer edge.
 *      A small mesh on top of it follows bends too sharp for one surface, such as a page near the spine.
 *   5. Read each cell (blocked / open / outside) and each heavy border.
 *   For Stone Age puzzles only, when the person says it is one, also look for task squares: a thick coloured band just inside the square, with an icon over its top left corner.
 */
(function (root) {
  'use strict';

  function grayOf(img) {
    var n = img.width * img.height, d = img.data, g = new Uint8Array(n);
    for (var i = 0, j = 0; i < n; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return g;
  }

  // Sliding-window max or min, one axis at a time.
  function slide(src, w, h, r, horizontal, wantMax) {
    var out = new Uint8Array(src.length), len = horizontal ? w : h, lines = horizontal ? h : w;
    var step = horizontal ? 1 : w, q = new Int32Array(len + 1);
    for (var l = 0; l < lines; l++) {
      var base = horizontal ? l * w : l, head = 0, tail = 0;
      for (var i = 0; i < len + r; i++) {
        if (i < len) {
          var v = src[base + i * step];
          while (tail > head) {
            var b = src[base + q[tail - 1] * step];
            if (wantMax ? b <= v : b >= v) tail--; else break;
          }
          q[tail++] = i;
        }
        var c = i - r;
        if (c >= 0) {
          while (q[head] < c - r) head++;
          out[base + c * step] = src[base + q[head] * step];
        }
      }
    }
    return out;
  }

  function soften(g, w, h) { // 3x3 average, tames grain in dim photos
    var o = new Uint8Array(g);
    for (var y = 1; y < h - 1; y++) for (var x = 1, p = y * w + 1; x < w - 1; x++, p++) {
      o[p] = (g[p - w - 1] + g[p - w] + g[p - w + 1] + g[p - 1] + g[p] + g[p + 1] + g[p + w - 1] + g[p + w] + g[p + w + 1]) / 9;
    }
    return o;
  }
  // Closing minus image: bright where there is a thin dark line.
  function lineMask(g, w, h, r, rel) {
    var c = slide(slide(g, w, h, r, true, true), w, h, r, false, true);
    c = slide(slide(c, w, h, r, true, false), w, h, r, false, false);
    var m = new Uint8Array(g.length);
    for (var i = 0; i < g.length; i++) m[i] = (c[i] - g[i]) > Math.max(5, c[i] * rel) ? 1 : 0;
    return m;
  }

  function patches(mask, w, h, minS, maxS) {
    var seen = new Uint8Array(mask), stack = new Int32Array(w * h), out = [];
    for (var s = 0; s < seen.length; s++) {
      if (seen[s]) continue;
      var sp = 0, n = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0;
      stack[sp++] = s; seen[s] = 1;
      while (sp) {
        var p = stack[--sp], x = p % w, y = (p / w) | 0;
        n++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x > 0 && !seen[p - 1]) { seen[p - 1] = 1; stack[sp++] = p - 1; }
        if (x < w - 1 && !seen[p + 1]) { seen[p + 1] = 1; stack[sp++] = p + 1; }
        if (y > 0 && !seen[p - w]) { seen[p - w] = 1; stack[sp++] = p - w; }
        if (y < h - 1 && !seen[p + w]) { seen[p + w] = 1; stack[sp++] = p + w; }
      }
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < minS || bh < minS || bw > maxS || bh > maxS) continue;
      if (bw / bh > 1.7 || bh / bw > 1.7 || n / (bw * bh) < 0.6) continue;
      out.push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, w: bw, h: bh, used: false });
    }
    return out;
  }

  function growLattice(seed, cells, cellIndex) {
    var pad = 3, map = {}, list = [], queue = [];
    var first = { i: 0, j: 0, c: seed, ex: [seed.w + pad, 0], ey: [0, seed.h + pad] };
    map['0,0'] = first; list.push(first); queue.push(first);
    var taken = new Set([seed]);
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
    while (queue.length) {
      var a = queue.shift();
      for (var d = 0; d < dirs.length; d++) {
        var di = dirs[d][0], dj = dirs[d][1], key = (a.i + di) + ',' + (a.j + dj);
        if (map[key]) continue;
        var px = a.c.x + a.ex[0] * di + a.ey[0] * dj, py = a.c.y + a.ex[1] * di + a.ey[1] * dj;
        var pw = Math.hypot(a.ex[0], a.ex[1]), ph = Math.hypot(a.ey[0], a.ey[1]);
        var far = Math.abs(di) + Math.abs(dj) > 1;
        var best = null, bd = (far ? 0.2 : 0.24) * Math.min(pw, ph);
        var near = cellIndex(px, py, bd);
        for (var k = 0; k < near.length; k++) {
          var c = near[k];
          if (taken.has(c) || c.used) continue;
          if (c.w < pw * 0.6 || c.w > pw * 1.25 || c.h < ph * 0.6 || c.h > ph * 1.25) continue;
          var q = Math.hypot(c.x - px, c.y - py);
          if (q < bd) { bd = q; best = c; }
        }
        if (!best) continue;
        var ex = a.ex.slice(), ey = a.ey.slice(), s = di || dj, vx = (best.x - a.c.x) / s, vy = (best.y - a.c.y) / s, m = 0.35;
        if (di) { ex = [ex[0] * (1 - m) + vx * m, ex[1] * (1 - m) + vy * m]; }
        else { ey = [ey[0] * (1 - m) + vx * m, ey[1] * (1 - m) + vy * m]; }
        var node = { i: a.i + di, j: a.j + dj, c: best, ex: ex, ey: ey };
        map[key] = node; taken.add(best); list.push(node); queue.push(node);
      }
    }
    return list;
  }

  // ---- smooth surface: grid position (u,v) -> photo position (x,y) ----
  function terms(u, v, deg) {
    var t = [1, u, v, u * v];
    if (deg >= 2) t.push(u * u, v * v);
    if (deg >= 3) t.push(u * u * v, u * v * v, u * u * u, v * v * v);
    return t;
  }
  function solve(A, b) {
    var n = b.length, i, j, k;
    for (i = 0; i < n; i++) {
      var p = i;
      for (j = i + 1; j < n; j++) if (Math.abs(A[j][i]) > Math.abs(A[p][i])) p = j;
      var t = A[i]; A[i] = A[p]; A[p] = t; t = b[i]; b[i] = b[p]; b[p] = t;
      var d = A[i][i] || 1e-12;
      for (j = i + 1; j < n; j++) {
        var f = A[j][i] / d;
        if (!f) continue;
        for (k = i; k < n; k++) A[j][k] -= f * A[i][k];
        b[j] -= f * b[i];
      }
    }
    var x = new Array(n);
    for (i = n - 1; i >= 0; i--) {
      var s = b[i];
      for (k = i + 1; k < n; k++) s -= A[i][k] * x[k];
      x[i] = s / (A[i][i] || 1e-12);
    }
    return x;
  }
  // Each observation constrains the point along direction (nx,ny) only, or both axes when nx is undefined.
  function fitSurface(obs, frame, deg, scale) {
    var m = terms(0, 0, deg).length, size = 2 * m, coef = null;
    for (var round = 0; round < 5; round++) {
      var A = [], b = new Array(size).fill(0), i, j;
      for (i = 0; i < size; i++) A.push(new Array(size).fill(0));
      for (var o = 0; o < obs.length; o++) {
        var ob = obs[o], t = terms((ob.u - frame.cu) / frame.s, (ob.v - frame.cv) / frame.s, deg);
        var dirs = ob.nx === undefined ? [[1, 0], [0, 1]] : [[ob.nx, ob.ny]];
        for (var d = 0; d < dirs.length; d++) {
          var row = new Array(size), y = dirs[d][0] * ob.x + dirs[d][1] * ob.y, w = ob.w || 1;
          for (i = 0; i < m; i++) { row[i] = dirs[d][0] * t[i]; row[i + m] = dirs[d][1] * t[i]; }
          if (coef) {
            var r = -y;
            for (i = 0; i < size; i++) r += row[i] * coef[i];
            r /= scale; w *= 1 / (1 + r * r * r * r);
          }
          for (i = 0; i < size; i++) {
            if (!row[i]) continue;
            b[i] += w * row[i] * y;
            for (j = 0; j < size; j++) A[i][j] += w * row[i] * row[j];
          }
        }
      }
      for (i = 0; i < size; i++) A[i][i] += 1e-6 * obs.length;
      
      coef = solve(A, b);
    }
    return { coef: coef, deg: deg, frame: frame };
  }
  function at(S, u, v) { // same terms as above, written out because this runs millions of times
    var a = (u - S.frame.cu) / S.frame.s, b = (v - S.frame.cv) / S.frame.s, c = S.coef, m = S.deg >= 3 ? 10 : S.deg >= 2 ? 6 : 4, ab = a * b;
    var x = c[0] + c[1] * a + c[2] * b + c[3] * ab, y = c[m] + c[m + 1] * a + c[m + 2] * b + c[m + 3] * ab;
    if (m > 4) { var aa = a * a, bb = b * b; x += c[4] * aa + c[5] * bb; y += c[m + 4] * aa + c[m + 5] * bb; }
    if (m > 6) { x += c[6] * aa * b + c[7] * a * bb + c[8] * aa * a + c[9] * bb * b; y += c[m + 6] * aa * b + c[m + 7] * a * bb + c[m + 8] * aa * a + c[m + 9] * bb * b; }
    if (S.mesh) { var z = bend(S.mesh, u, v); x += z[0]; y += z[1]; }
    return [x, y];
  }
  function cubic(t) { var t2 = t * t, t3 = t2 * t; return [(-t3 + 2 * t2 - t) / 2, (3 * t3 - 5 * t2 + 2) / 2, (-3 * t3 + 4 * t2 + t) / 2, (t3 - t2) / 2]; }
  // Offset of the mesh at (u,v): a smooth curve through the offsets held at the grid's crossings.
  function bend(M, u, v) {
    u = Math.max(0, Math.min(M.cols, u)); v = Math.max(0, Math.min(M.rows, v));
    var i = Math.min(M.cols - 1, u | 0), j = Math.min(M.rows - 1, v | 0), a = cubic(u - i), b = cubic(v - j), x = 0, y = 0, n = M.cols + 1;
    for (var q = 0; q < 4; q++) for (var p = 0; p < 4; p++) {
      var ii = i + p - 1, jj = j + q - 1, w = a[p] * b[q]; if (!w) continue;
      // Past the rim, carry on in a straight line.
      x += w * node(M.dx, ii, jj, M.cols, M.rows, n); y += w * node(M.dy, ii, jj, M.cols, M.rows, n);
    }
    return [x, y];
  }
  function node(d, i, j, C, R, n) {
    if (i < 0) return 2 * node(d, 0, j, C, R, n) - node(d, 1, j, C, R, n);
    if (i > C) return 2 * node(d, C, j, C, R, n) - node(d, C - 1, j, C, R, n);
    if (j < 0) return 2 * d[i] - d[n + i];
    if (j > R) return 2 * d[R * n + i] - d[(R - 1) * n + i];
    return d[j * n + i];
  }
  function frameFor(u0, v0, u1, v1) {
    return { cu: (u0 + u1) / 2, cv: (v0 + v1) / 2, s: Math.max(u1 - u0, v1 - v0) / 2 || 1 };
  }

  function sampler(g, w, h) {
    return function (x, y) {
      if (x < 0) x = 0; if (y < 0) y = 0; if (x > w - 1.01) x = w - 1.01; if (y > h - 1.01) y = h - 1.01;
      var ix = x | 0, iy = y | 0, fx = x - ix, fy = y - iy, p = iy * w + ix;
      return (g[p] * (1 - fx) + g[p + 1] * fx) * (1 - fy) + (g[p + w] * (1 - fx) + g[p + w + 1] * fx) * fy;
    };
  }

  /* Look across one cell edge. Returns where the line sits, how dark it is relative to its
     surroundings, how wide it is, and what share of the edge actually has a line. */
  var stone = false; // a Stone Age puzzle, which has task squares; nothing about them is looked for otherwise
  var quick = false; // coarser sampling while trying out grid sizes
  function probeEdge(px, S, u0, v0, u1, v1, reach) {
    var a = at(S, u0, v0), b = at(S, u1, v1), dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    var nx = -dy / L, ny = dx / L, K = quick ? 7 : 13, R = Math.max(3, reach * L), n = quick ? Math.ceil(R) * 2 + 1 : Math.ceil(R * 2) * 2 + 1;
    var hits = [], hit = 0, dark = [], avg = [], up = 0, down = 0;
    for (var k = 0; k < K; k++) {
      var f = 0.14 + 0.72 * k / (K - 1), c = at(S, u0 + (u1 - u0) * f, v0 + (v1 - v0) * f);
      var prof = new Float32Array(n), i;
      for (i = 0; i < n; i++) { var o = -R + 2 * R * i / (n - 1); prof[i] = px(c[0] + nx * o, c[1] + ny * o); }
      var z = Math.max(1, n >> 2), l = 0, r = 0;
      for (i = 0; i < z; i++) { l += prof[i]; r += prof[n - 1 - i]; }
      if ((l - r) / Math.max(l, r, 1) > 0.06) up++; else if ((r - l) / Math.max(l, r, 1) > 0.06) down++;
      var pre = new Float32Array(n), suf = new Float32Array(n);
      pre[0] = prof[0]; suf[n - 1] = prof[n - 1];
      for (i = 1; i < n; i++) pre[i] = Math.max(pre[i - 1], prof[i]);
      for (i = n - 2; i >= 0; i--) suf[i] = Math.max(suf[i + 1], prof[i]);
      var best = 0, bi = -1;
      for (i = 0; i < n; i++) {
        var ref = Math.min(pre[i], suf[i]), dep = (ref - prof[i]) / Math.max(30, ref);
        var o2 = Math.abs(-1 + 2 * i / (n - 1)), sc = dep * (1 - 0.35 * o2);
        if (sc > best) { best = sc; bi = i; }
      }
      if (bi < 0 || best < 0.035) { dark.push(0); continue; }
      var ref2 = Math.min(pre[bi], suf[bi]), depth = ref2 - prof[bi], lo = bi, hi = bi;
      while (lo > 0 && ref2 - prof[lo - 1] > depth * 0.5) lo--;
      while (hi < n - 1 && ref2 - prof[hi + 1] > depth * 0.5) hi++;
      hit++;
      var mean = (pre[bi] + suf[bi]) / 2, sm = 0; for (i = lo; i <= hi; i++) sm += (mean - prof[i]) / mean;
      avg.push(sm * (2 * R / (n - 1)) / L);
      var off = -R + 2 * R * ((lo + hi) / 2) / (n - 1);
      hits.push({ f: f, off: off, x: c[0] + nx * off, y: c[1] + ny * off });
      dark.push(depth / ref2);
    }
    dark.sort(num);
    return { hits: hits, share: hit / K, step: Math.max(up, down) / K, weight: median(avg), dark: dark[K >> 1], nx: nx, ny: ny };
  }
  function num(a, b) { return a - b; }
  function median(a) { if (!a.length) return 0; var s = a.slice().sort(num); return s[s.length >> 1]; }

  function snap(px, S, cols, rows, passes, rim) { // rim: how far to trust the outer lines (default 1)
    for (var p = 0; p < passes.length; p++) {
      var reach = passes[p].reach, obs = [], i, j;
      var pitch = Math.hypot(at(S, cols / 2 + 0.5, rows / 2)[0] - at(S, cols / 2 - 0.5, rows / 2)[0],
        at(S, cols / 2 + 0.5, rows / 2)[1] - at(S, cols / 2 - 0.5, rows / 2)[1]);
      for (j = 0; j <= rows; j++) for (i = 0; i < cols; i++) take(i, j, i + 1, j);
      for (i = 0; i <= cols; i++) for (j = 0; j < rows; j++) take(i, j, i, j + 1);
      if (obs.length < 12) return S;
      // A light pull towards the present shape keeps corners without lines sensible.
      for (j = 0; j <= rows; j++) for (i = 0; i <= cols; i++) { var q = at(S, i, j); obs.push({ u: i, v: j, x: q[0], y: q[1], w: 0.05 }); }
      var small = Math.max(cols, rows) <= 3;
      S = fitSurface(obs, frameFor(0, 0, cols, rows), small ? 2 : passes[p].deg, Math.max(1.2, pitch * reach * 0.35));
    }
    function take(u0, v0, u1, v1) {
      var e = probeEdge(px, S, u0, v0, u1, v1, reach);
      if (e.share < 0.6 || !e.hits.length) return;
      var m = median(e.hits.map(function (h) { return h.off; })), used = 0;
      e.hits.forEach(function (h) { if (Math.abs(h.off - m) < 0.05 * pitch + 1) used++; });
      if (used < e.hits.length * 0.55) return;
      e.hits.forEach(function (h, k) {
        if (!quick && k % 2) return;
        if (Math.abs(h.off - m) >= 0.05 * pitch + 1) return;
        obs.push({ u: u0 + (u1 - u0) * h.f, v: v0 + (v1 - v0) * h.f, x: h.x, y: h.y, nx: e.nx, ny: e.ny, w: 0.3 * ((u0 === u1 ? u0 % cols : v0 % rows) === 0 ? rim || 1 : 1) });
      });
    }
    return S;
  }

  /* Follow one whole grid line across the page. At each step along it, look for a thin dark line up to
     `range` squares either side, and take the smoothest path that stays on one. A complete line outweighs
     the short edges of furniture. `prior` is the path of the line next to it, which bends in much the same way. */
  function trace(px, S, across, at0, len, range, prior) {
    var per = 8, n = len * per, half = Math.round(range / 0.02), K = 2 * half + 1, cost = new Float64Array(K), back = [], resp = [], i, k, z;
    for (i = 0; i < n; i++) {
      var f = (i + 0.5) / per, row = new Float32Array(K), v = new Float32Array(K + 12), from = new Int8Array(K), next = new Float64Array(K);
      for (k = 0; k < K + 12; k++) { var o = (k - 6 - half) * 0.02, p = across ? at(S, f, at0 + o) : at(S, at0 + o, f); v[k] = px(p[0], p[1]); }
      for (k = 0; k < K; k++) {
        var c = k + 6, a = Math.min(v[c - 3], v[c + 3]), b = Math.min(v[c - 5], v[c + 5]), m = (v[c - 1] + 2 * v[c] + v[c + 1]) / 4;
        row[k] = Math.max(0, Math.min(0.2, (Math.max(a, b) - m) / Math.max(40, a, b)));
      }
      for (k = 0; k < K; k++) {
        var best = 1e9, bi = 0, off = (k - half) * 0.02, q = prior ? off - prior[i] : off;
        for (z = Math.max(0, k - 2); z <= Math.min(K - 1, k + 2); z++) { var t = (i ? cost[z] : 0) + 0.02 * (z - k) * (z - k); if (t < best) { best = t; bi = z - k; } }
        next[k] = best - row[k] + (prior ? 0.35 : 0.06) * q * q; from[k] = bi;
      }
      cost = next; back.push(from); resp.push(row);
    }
    var end = 0, path = new Array(n), sum = 0; for (k = 1; k < K; k++) if (cost[k] < cost[end]) end = k;
    var hit = new Array(n);
    for (i = n - 1; i >= 0; i--) { path[i] = (end - half) * 0.02; hit[i] = resp[i][end]; sum += hit[i]; end += back[i][end]; }
    return { path: path, hit: hit, score: sum / n, per: per };
  }
  function traceAll(px, S, across, cols, rows, range) { // from the clearest line outwards, each guided by the last
    var lines = across ? rows : cols, len = across ? cols : rows, out = [], j, first = 1;
    for (j = 0; j <= lines; j++) out.push(trace(px, S, across, j, len, range));
    function clear(j) { return out[j].score - 0.15 * Math.sqrt(out[j].path.reduce(function (s, x) { return s + x * x; }, 0) / out[j].path.length); }
    for (j = 1; j < lines; j++) if (clear(j) > clear(first)) first = j;
    for (j = first + 1; j <= lines; j++) out[j] = trace(px, S, across, j, len, range, out[j - 1].path);
    for (j = first - 1; j >= 0; j--) out[j] = trace(px, S, across, j, len, range, out[j + 1].path);
    return out;
  }
  /* Follow local bends: trace every line, then settle each crossing between the lines that meet there.
     Crossings with nothing printed nearby carry on the trend of their neighbours. */
  function follow(px, S, cols, rows) {
    if (Math.min(cols, rows) < 4) return S;
    var a = at(S, cols / 2 - 0.5, rows / 2), b = at(S, cols / 2 + 0.5, rows / 2), pitch = Math.hypot(b[0] - a[0], b[1] - a[1]);
    var n = cols + 1, N = n * (rows + 1), best = S, score = settled(px, S, cols, rows), cur = S;
    [[0.44, 0.5, 1], [0.2, 0.3, 1], [0.16, 0.2], [0.13, 0.12], [0.12, 0.1]].forEach(function (pass) {
      var obs = [], i, j, k;
      function take(u0, v0, u1, v1) {
        var e = probeEdge(px, cur, u0, v0, u1, v1, pass[0]), h = e.hits; if (e.share < 0.6) return;
        // The line may slope across the edge: use the slope most pairs of hits agree on.
        var sl = [], x, y; for (x = 0; x < h.length; x++) for (y = x + 3; y < h.length; y++) sl.push((h[y].off - h[x].off) / (h[y].f - h[x].f));
        var m = median(sl), c = median(h.map(function (q) { return q.off - m * q.f; })), ok = h.filter(function (q) { return Math.abs(q.off - m * q.f - c) < 0.03 * pitch + 0.7; });
        if (Math.abs(m) > 0.3 * pitch || ok.length < 7 || ok.length < h.length * 0.65) return;
        var edge = (u0 === u1 ? u0 % cols : v0 % rows) === 0, A = v0 * n + u0, B = v1 * n + u1;
        [0.15, 0.5, 0.85].forEach(function (f) { obs.push({ A: A, B: B, f: f, nx: e.nx, ny: e.ny, off: c + m * f, w: (edge ? 0.3 : 1) * ok.length / 13 }); });
      }
      if (pass[2]) [true, false].forEach(function (across) {
        traceAll(px, cur, across, cols, rows, pass[0]).forEach(function (L, line) {
          L.path.forEach(function (o, s) {
            if (L.hit[s] < 0.03) return;
            var f = (s + 0.5) / L.per, e = f | 0, A = across ? line * n + e : e * n + line, B = across ? A + 1 : A + n;
            var p = across ? at(cur, f, line - 0.5) : at(cur, line - 0.5, f), q = across ? at(cur, f, line + 0.5) : at(cur, line + 0.5, f), l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
            obs.push({ A: A, B: B, f: f - e, nx: (q[0] - p[0]) / l, ny: (q[1] - p[1]) / l, off: o * l, w: 0.3 * Math.min(1, L.hit[s] / 0.1) * (line % (across ? rows : cols) ? 1 : 0.3) });
          });
        });
      });
      else {
        for (j = 0; j <= rows; j++) for (i = 0; i < cols; i++) take(i, j, i + 1, j);
        for (i = 0; i <= cols; i++) for (j = 0; j < rows; j++) take(i, j, i, j + 1);
      }
      if (obs.length < 36) return;
      var old = cur.mesh || { dx: new Array(N).fill(0), dy: new Array(N).fill(0) }, sol = null;
      for (var round = 0; round < 4; round++) {
        var M = [], r = new Array(2 * N).fill(0);
        for (k = 0; k < 2 * N; k++) { M.push(new Array(2 * N).fill(0)); M[k][k] = 1e-4; }
        obs.forEach(function (o) {
          var id = [o.A, o.B, o.A + N, o.B + N], g = [o.nx * (1 - o.f), o.nx * o.f, o.ny * (1 - o.f), o.ny * o.f];
          var y = o.off + g[0] * old.dx[o.A] + g[1] * old.dx[o.B] + g[2] * old.dy[o.A] + g[3] * old.dy[o.B], w = o.w;
          if (sol) { var d = (g[0] * sol[id[0]] + g[1] * sol[id[1]] + g[2] * sol[id[2]] + g[3] * sol[id[3]] - y) / ((pass[2] ? 0.08 : 0.05) * pitch); w /= Math.pow(1 + d * d, 2); }
          for (var p = 0; p < 4; p++) { r[id[p]] += w * g[p] * y; for (var q = 0; q < 4; q++) M[id[p]][id[q]] += w * g[p] * g[q]; }
        });
        var smooth = function (ids, c, w) { for (var z = 0; z < 2; z++) for (var p = 0; p < ids.length; p++) for (var q = 0; q < ids.length; q++) M[ids[p] + z * N][ids[q] + z * N] += w * c[p] * c[q]; };
        for (j = 0; j <= rows; j++) for (i = 0; i <= cols; i++) {
          k = j * n + i;
          if (i > 0 && i < cols) smooth([k - 1, k, k + 1], [1, -2, 1], pass[1]);
          if (j > 0 && j < rows) smooth([k - n, k, k + n], [1, -2, 1], pass[1]);
          if (i < cols && j < rows) smooth([k, k + 1, k + n, k + n + 1], [1, -1, -1, 1], pass[1] * 0.5);
          // A faint pull to stay level, so blank stretches do not run away with the trend.
          if (i < cols) smooth([k, k + 1], [1, -1], 0.03);
          if (j < rows) smooth([k, k + n], [1, -1], 0.03);
        }
        sol = solve(M, r);
      }
      cur = { coef: S.coef, deg: S.deg, frame: S.frame, mesh: { cols: cols, rows: rows, dx: sol.slice(0, N), dy: sol.slice(N) } };
      if (!sane(cur, cols, rows)) { cur = best; return; }
      var now = settled(px, cur, cols, rows); if (now > score) { score = now; best = cur; }
    });
    return best;
  }
  // Share of edges whose printed line runs right along the grid, not merely near it.
  function settled(px, S, cols, rows) {
    var hit = 0, tot = 0, i, j;
    function one(u0, v0, u1, v1) {
      tot++; var e = probeEdge(px, S, u0, v0, u1, v1, 0.12), p = at(S, u0, v0), q = at(S, u1, v1), L = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (e.share < 0.6) return;
      var off = median(e.hits.map(function (h) { return Math.abs(h.off); })) / L; hit += Math.max(0, 1 - off / 0.08);
    }
    for (j = 1; j < rows; j++) for (i = 0; i < cols; i++) one(i, j, i + 1, j);
    for (j = 0; j < rows; j++) for (i = 1; i < cols; i++) one(i, j, i, j + 1);
    return hit / tot;
  }
  function sane(S, cols, rows) { // no square may fold over or shrink to a sliver
    var A = [], mid;
    for (var j = 0; j < rows; j++) for (var i = 0; i < cols; i++) { var a = at(S, i, j), b = at(S, i + 1, j), c = at(S, i + 1, j + 1), d = at(S, i, j + 1); A.push(((c[0] - a[0]) * (d[1] - b[1]) - (c[1] - a[1]) * (d[0] - b[0])) / 2); }
    mid = median(A); return A.every(function (x) { return x > mid * 0.3 && x < mid * 2.5; });
  }

  function shift(S, du, dv, cols, rows) { // re-origin the surface
    var obs = [];
    for (var j = 0; j <= rows; j++) for (var i = 0; i <= cols; i++) { var p = at(S, i + du, j + dv); obs.push({ u: i, v: j, x: p[0], y: p[1] }); }
    return fitSurface(obs, frameFor(0, 0, cols, rows), Math.min(S.deg, Math.min(cols, rows) >= 3 ? 3 : 2), 1e6);
  }

  // How much printed line supports an extra row/column outside `side` (0 left, 1 right, 2 top, 3 bottom).
  function growthSupport(px, S, cols, rows, side) {
    var n = side < 2 ? rows : cols, outer = 0, edge = 0, sep = 0, k;
    var a0 = side % 2 ? (side < 2 ? cols : rows) : 0, a1 = side % 2 ? a0 + 1 : -1;
    function seg(p, q, r, s2) { return isLine(probeEdge(px, S, p, q, r, s2, 0.2), S) ? 1 : 0; }
    function rim(p, q, r, s2) { var e = probeEdge(px, S, p, q, r, s2, 0.2), l = isLine(e, S); if (l) outer++; if (l || e.step > 0.85) edge++; }
    for (k = 0; k < n; k++) { if (side < 2) rim(a1, k, a1, k + 1); else rim(k, a1, k + 1, a1); }
    for (k = 0; k <= n; k++) sep += side < 2 ? seg(Math.min(a0, a1), k, Math.max(a0, a1), k) : seg(k, Math.min(a0, a1), k, Math.max(a0, a1));
    outer /= n; edge /= n; sep /= n + 1;
    return (outer >= 0.35 && (outer + sep) / 2 >= 0.45) || (edge >= 0.6 && sep >= 0.6);
  }
  function isLine(e, S) {
    if (e.share < 0.8) return false;
    var m = median(e.hits.map(function (h) { return h.off; })), p = at(S, 1, 1), q = at(S, 0, 1), pitch = Math.hypot(p[0] - q[0], p[1] - q[1]);
    return median(e.hits.map(function (h) { return Math.abs(h.off - m); })) < 0.025 * pitch + 0.6;
  }

  // ---- reading the cells ----
  function readGrid(img, g, S, cols, rows) {
    var w = img.width, h = img.height, px = sampler(g, w, h), d = img.data, i, j, k;
    var cells = [], hE = [], vE = [];
    for (j = 0; j <= rows; j++) { hE.push([]); for (i = 0; i < cols; i++) hE[j].push(probeEdge(px, S, i, j, i + 1, j, 0.13)); }
    for (j = 0; j < rows; j++) { vE.push([]); for (i = 0; i <= cols; i++) vE[j].push(probeEdge(px, S, i, j, i, j + 1, 0.13)); }

    for (j = 0; j < rows; j++) for (i = 0; i < cols; i++) {
      var lum = [], sat = [], N = 13;
      for (var a = 0; a < N; a++) for (var b = 0; b < N; b++) {
        var p = at(S, i + 0.26 + 0.48 * a / (N - 1), j + 0.26 + 0.48 * b / (N - 1));
        var x = Math.min(w - 1, Math.max(0, Math.round(p[0]))), y = Math.min(h - 1, Math.max(0, Math.round(p[1]))), q = (y * w + x) * 4;
        lum.push(px(p[0], p[1]));
        var mx = Math.max(d[q], d[q + 1], d[q + 2]), mn = Math.min(d[q], d[q + 1], d[q + 2]);
        sat.push(mx ? (mx - mn) / mx : 0);
      }
      lum.sort(num); sat.sort(num);
      var M = lum.length;
      cells.push({ i: i, j: j, lum: lum[Math.floor(M * 0.7)], p90: lum[Math.floor(M * 0.9)], rough: (lum[Math.floor(M * 0.9)] - lum[Math.floor(M * 0.1)]) / Math.max(20, lum[M >> 1]), sat: sat[M >> 1], ring: ring(i, j) });
    }

    // Outer shape: start at the rim and walk inwards wherever no line stops us.
    var out = new Uint8Array(cols * rows), queue = [];
    function has(e) { return e.share >= 0.6 && e.dark > 0.04; }
    for (j = 0; j < rows; j++) for (i = 0; i < cols; i++) {
      if ((i === 0 && !has(vE[j][0])) || (i === cols - 1 && !has(vE[j][cols])) || (j === 0 && !has(hE[0][i])) || (j === rows - 1 && !has(hE[rows][i]))) {
        if (!out[j * cols + i]) { out[j * cols + i] = 1; queue.push([i, j]); }
      }
    }
    while (queue.length) {
      var c = queue.pop(); i = c[0]; j = c[1];
      [[i + 1, j, vE[j][i + 1]], [i - 1, j, vE[j][i]], [i, j + 1, hE[j + 1] && hE[j + 1][i]], [i, j - 1, hE[j][i]]].forEach(function (z) {
        if (z[0] < 0 || z[1] < 0 || z[0] >= cols || z[1] >= rows || out[z[1] * cols + z[0]] || has(z[2])) return;
        out[z[1] * cols + z[0]] = 1; queue.push([z[0], z[1]]);
      });
    }
    var nOut = 0; for (k = 0; k < out.length; k++) nOut += out[k];
    if (nOut > cols * rows * 0.35) out.fill(0); // implausible, leave it to the person

    var inside = cells.filter(function (c, k) { return !out[k]; });
    var rough = median(inside.map(function (c) { return c.rough; }));
    var plain = inside.filter(function (c) { return c.rough < 0.1; }).length / inside.length;
    var kind = plain > 0.7 ? 'notes' : 'picture';

    var bright = median(inside.map(function (c) { return c.p90; }));
    if (kind === 'picture') inside.forEach(function (c) {
      var n = 0, N = 26;
      for (var a = 0; a < N; a++) for (var b = 0; b < N; b++) {
        var p = at(S, c.i + 0.12 + 0.76 * a / (N - 1), c.j + 0.12 + 0.76 * b / (N - 1));
        if (px(p[0], p[1]) < bright * 0.5) n++;
      }
      c.darkness = n / N / N;
    });
    // A task square is one somebody can stand on. Its band and icon would otherwise pass for a dark object and for borders.
    var tasks = stone && kind === 'picture' ? taskSquares(img, S, cols, rows, out, hE, vE, bright) : {};
    Object.keys(tasks).forEach(function (k) {
      // Measure its borders again close in, short of the band, and on the top and left only past the icon.
      k = +k; cells[k].darkness = 0; var i = k % cols, j = k / cols | 0;
      [[vE[j], i, i, j + 0.5, i, j + 1, 2], [vE[j], i + 1, i + 1, j, i + 1, j + 1, 1], [hE[j], i, i + 0.5, j, i + 1, j, 2], [hE[j + 1], i, i, j + 1, i + 1, j + 1, 1]].forEach(function (q) {
        var near = probeEdge(px, S, q[2], q[3], q[4], q[5], 0.08 * q[6]); near.weight /= q[6]; q[0][q[1]] = near;
      });
    });

    // Lighting falls off across the page, so compare each cell with a fitted 'plain paper' level.
    var paper = paperLevel(inside, cols, rows);
    cells.forEach(function (c) { c.ratio = c.lum / paper(c.i, c.j); });
    var split = paper.split;
    cells.forEach(function (c, k) {
      if (out[k]) { c.state = 'outside'; c.sure = 1; return; }
      if (kind === 'notes') {
        c.state = c.ratio < split ? 'blocked' : c.ring ? 'object' : 'open';
        c.sure = Math.min(1, Math.abs(c.ratio - split) / (0.6 * (1 - split)));
      } else {
        // Illustrated map: solid objects are mostly drawn dark. This is only a first guess.
        c.state = c.darkness > 0.16 ? 'blocked' : 'open';
        c.sure = tasks[k] ? 1 : Math.min(1, Math.abs(c.darkness - 0.16) / 0.08);
      }
    });
    /* On the colour map a border may be drawn well inside the line, as round a boat, or be hidden by artwork. So also look
       further to each side of the line, and count a change of floor colour as a sign of a border. Dark objects hide the
       floor, so next to those the colour says little either way. */
    var tone = kind === 'picture' ? floors(img, S, cols, rows, tasks) : null;
    var walls = heavy(hE, vE, out, cols, rows, tone && function (a, b, e, cut) {
      var i = b % cols, j = b / cols | 0, wide = tasks[a] || tasks[b] ? e : a === b - 1 ? probeEdge(px, S, i, j, i, j + 1, 0.24) : probeEdge(px, S, i, j, i + 1, j, 0.24);
      var hidden = cells[a].darkness > 0.16 || cells[b].darkness > 0.16, change = hidden ? 0.03 : Math.min(0.1, Math.hypot(tone[a][0] - tone[b][0], tone[a][1] - tone[b][1]));
      return (e.weight + wide.weight) / 2 / (cut || 1) / 1.25 + 4 * change;
    }, tone && function (list) { // floor colour of a whole area, once it is big enough to tell
      var clear = list.filter(function (k) { return cells[k].darkness <= 0.16; }); if (list.length < 6 || clear.length < 3) return null;
      return [0, 1].map(function (z) { return median(clear.map(function (k) { return tone[k][z]; })); });
    });
    return { cells: cells, split: split, kind: kind, rough: rough, plain: plain, walls: walls, tasks: tasks };

    function ring(ci, cj) { // rounded outline a little inside the cell: something you may stand on
      var sides = 0;
      [[0.13, 0], [0.87, 0], [0.13, 1], [0.87, 1]].forEach(function (s) {
        var ok = 0;
        for (var t = 0; t < 9; t++) {
          var f = 0.34 + 0.32 * t / 8, lo = 255, l = 0, r = 0;
          for (var o = -3; o <= 3; o++) {
            var z = s[0] + o * 0.018, pt = s[1] ? at(S, ci + f, cj + z) : at(S, ci + z, cj + f); lo = Math.min(lo, px(pt[0], pt[1]));
          }
          var inn = s[0] < 0.5 ? 0.24 : 0.76, p1 = s[1] ? at(S, ci + f, cj + inn) : at(S, ci + inn, cj + f);
          r = px(p1[0], p1[1]);
          if ((r - lo) / Math.max(30, r) > 0.05) ok++;
        }
        if (ok >= 6) sides++;
      });
      return sides >= 3;
    }
  }

  /* Splits cells into plain and shaded while modelling the light across the page.
     brightness = smooth light level x (1 if plain, `tone` if shaded). Returns each cell's level. */
  function paperLevel(cells, cols, rows) {
    var T = cells.length >= 40 ? 10 : cells.length >= 20 ? 6 : 3, best = null;
    function row(c) {
      var u = 2 * (c.i + 0.5) / cols - 1, v = 2 * (c.j + 0.5) / rows - 1;
      return [1, u, v, u * v, u * u, v * v, u * u * v, u * v * v, u * u * u, v * v * v].slice(0, T);
    }
    var R = cells.map(row), L = cells.map(function (c) { return Math.log(Math.max(5, c.lum)); });
    var near = cells.map(function (c) {
      var m = -9;
      cells.forEach(function (o, k) { if (Math.abs(o.i - c.i) <= 1 && Math.abs(o.j - c.j) <= 1 && L[k] > m) m = L[k]; });
      return m;
    });
    [0.8, 0.86, 0.91].forEach(function (start) {
      var tone = Math.log(start), lab = L.map(function (l, k) { return l - near[k] < tone * 0.6 ? 1 : 0; }), f, res;
      for (var it = 0; it < 12; it++) {
        var A = [], b = new Array(T).fill(0), i, j;
        for (i = 0; i < T; i++) { A.push(new Array(T).fill(0)); A[i][i] = i ? 0.003 * cells.length : 0; }
        R.forEach(function (r, k) {
          var w = res ? 1 / (1 + Math.pow(res[k] / 0.03, 2)) : 1;
          for (i = 0; i < T; i++) { b[i] += w * r[i] * (L[k] - lab[k] * tone); for (j = 0; j < T; j++) A[i][j] += w * r[i] * r[j]; }
        });
        f = solve(A, b);
        var d = L.map(function (l, k) { var s = 0; for (i = 0; i < T; i++) s += f[i] * R[k][i]; return l - s; });
        lab = d.map(function (x) { return x < tone / 2 ? 1 : 0; });
        var dark = d.filter(function (x, k) { return lab[k]; });
        if (dark.length) tone = Math.max(Math.log(0.65), Math.min(Math.log(0.94), median(dark)));
        res = d.map(function (x, k) { return Math.abs(x - lab[k] * tone); });
      }
      var cost = res.reduce(function (s, x) { return s + Math.min(x, 0.06); }, 0) / res.length / -tone;
      if (!best || cost < best.cost) best = { f: f, tone: tone, cost: cost };
    });
    var level = function (i, j) { var r = row({ i: i, j: j }), s = 0; for (var k = 0; k < T; k++) s += best.f[k] * r[k]; return Math.max(5, Math.exp(s)); };
    level.split = Math.exp(best.tone / 2); level.cost = best.cost;
    return level;
  }

  // Heavy lines between areas. Splits line weights into two groups.
  function heavy(hE, vE, out, cols, rows, sign, floor) { // sign: strength of a border between squares a and b (a comes first), 1 or more being heavy
    var H = [], V = [], all = [], i, j;
    function o(i, j) { return i < 0 || j < 0 || i >= cols || j >= rows || out[j * cols + i]; }
    for (j = 1; j < rows; j++) for (i = 0; i < cols; i++) if (!o(i, j) && !o(i, j - 1)) all.push(hE[j][i].weight);
    for (j = 0; j < rows; j++) for (i = 1; i < cols; i++) if (!o(i, j) && !o(i - 1, j)) all.push(vE[j][i].weight);
    // The rim is always heavy, so it sets the scale; then take the widest gap in a sensible range.
    var rim = [];
    for (i = 0; i < cols; i++) { rim.push(hE[0][i].weight, hE[rows][i].weight); }
    for (j = 0; j < rows; j++) { rim.push(vE[j][0].weight, vE[j][cols].weight); }
    rim = median(rim.filter(function (x) { return x > 0; }));
    var s = all.sort(num), best = 0.12, cut = rim * 0.6; // smaller gaps are only noise
    for (var k = 1; k < s.length; k++) {
      var mid = (s[k] + s[k - 1]) / 2; if (stone && sign && s[k - 1] < rim * 0.5 && s[k] > rim * 0.75) mid = Math.min(mid, rim * 0.74); // a gap this clear counts, even if its middle is a little high
      if (mid > rim * 0.22 && mid < rim * 0.75 && (s[k] - s[k - 1]) / mid > best) { best = (s[k] - s[k - 1]) / mid; cut = mid; }
    }
    /* Rooms: begin with every cell on its own and keep joining the two neighbours with the weakest
       border between them, on average along its length. This bridges small gaps where furniture or
       name plates hide a border, and ignores stray lines that enclose nothing. */
    var id = [], links = {}, n = cols * rows, k2;
    var area = [], paint = [];
    for (k2 = 0; k2 < n; k2++) { id.push(k2); area.push([k2]); paint.push(null); }
    // Two sizeable areas with different floors are different rooms, however faint the line between them.
    function unlike(a, b) { return paint[a] && paint[b] && Math.hypot(paint[a][0] - paint[b][0], paint[a][1] - paint[b][1]) > 0.07; }
    function link(b, a, e) { var q = a + ',' + b, l = links[q] || (links[q] = { a: Math.min(a, b), b: Math.max(a, b), sum: 0, n: 0 }); l.sum += Math.min(1.6, sign ? sign(a, b, e, cut) : e.weight / (cut || 1)); l.n++; }
    for (j = 1; j < rows; j++) for (i = 0; i < cols; i++) if (!o(i, j) && !o(i, j - 1)) link(j * cols + i, (j - 1) * cols + i, hE[j][i]);
    for (j = 0; j < rows; j++) for (i = 1; i < cols; i++) if (!o(i, j) && !o(i - 1, j)) link(j * cols + i, j * cols + i - 1, vE[j][i]);
    for (;;) {
      var weak = null, q2;
      for (q2 in links) { var L = links[q2]; if (L.sum / L.n < 1 && (!weak || L.sum / L.n < weak.sum / weak.n) && !unlike(L.a, L.b)) weak = L; }
      if (!weak) break;
      var from = weak.b, to = weak.a, old = links; links = {};
      for (k2 = 0; k2 < n; k2++) if (id[k2] === from) id[k2] = to;
      area[to] = area[to].concat(area[from]); if (floor) paint[to] = floor(area[to]);
      for (q2 in old) {
        var M = old[q2], x = M.a === from ? to : M.a, y = M.b === from ? to : M.b; if (x === y) continue;
        var key = Math.min(x, y) + ',' + Math.max(x, y), t = links[key] || (links[key] = { a: Math.min(x, y), b: Math.max(x, y), sum: 0, n: 0 });
        t.sum += M.sum; t.n += M.n;
      }
    }
    function apart(a, b) { return id[a] !== id[b] ? 1 : 0; }
    for (j = 0; j <= rows; j++) { H.push([]); for (i = 0; i < cols; i++) { var A = o(i, j), B = o(i, j - 1); H[j].push(A && B ? 0 : A !== B ? 1 : apart(j * cols + i, (j - 1) * cols + i)); } }
    for (j = 0; j < rows; j++) { V.push([]); for (i = 0; i <= cols; i++) { var C = o(i, j), D = o(i - 1, j); V[j].push(C && D ? 0 : C !== D ? 1 : apart(j * cols + i, j * cols + i - 1)); } }
    return { h: H, v: V, clarity: best };
  }

  // ---- finding illustrated maps ----
  /* The printed lines of a map all join up, so together they form one large connected shape.
     Take each such shape, fit a straight side to its top, bottom, left and right (ignoring notches,
     trees poking over the edge and name plates), then try grid sizes until the lines agree. */
  function frames(g, w, h, r, rel) {
    var mask = lineMask(g, w, h, r, rel), seen = new Uint8Array(w * h), stack = new Int32Array(w * h), out = [], big = Math.max(w, h) * 0.1;
    for (var s = 0; s < mask.length; s++) {
      if (!mask[s] || seen[s]) continue;
      var sp = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, pts = [];
      stack[sp++] = s; seen[s] = 1;
      while (sp) {
        var p = stack[--sp], x = p % w, y = (p / w) | 0; pts.push(p);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) {
          var a = x + dx, b = y + dy, q = b * w + a;
          if (a >= 0 && b >= 0 && a < w && b < h && mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
      var bw = x1 - x0 + 1, bh = y1 - y0 + 1;
      if (bw < big || bh < big || bw / bh > 2.2 || bh / bw > 2.2) continue;
      var top = new Array(bw).fill(-1), bot = new Array(bw).fill(-1), lef = new Array(bh).fill(-1), rig = new Array(bh).fill(-1);
      pts.forEach(function (p) {
        var x = p % w - x0, y = (p / w | 0) - y0;
        if (top[x] < 0 || y < top[x]) top[x] = y; if (y > bot[x]) bot[x] = y;
        if (lef[y] < 0 || x < lef[y]) lef[y] = x; if (x > rig[y]) rig[y] = x;
      });
      var tol = Math.max(bw, bh) * 0.014, T = side(top, tol), B = side(bot, tol), L = side(lef, tol), R = side(rig, tol);
      if (!T || !B || !L || !R) continue;
      var meet = function (H, V) { var y = (H[0] * V[1] + H[1]) / (1 - H[0] * V[0]); return [V[0] * y + V[1] + x0, y + y0]; };
      out.push({ q: [meet(T, L), meet(T, R), meet(B, R), meet(B, L)], size: bw * bh });
    }
    return out;
  }
  function side(v, tol) { // the straight line most of a profile agrees with: v = m*k + c
    var pts = [], best = null, k, n = v.length;
    for (k = 0; k < n; k += Math.max(1, n >> 7)) if (v[k] >= 0) pts.push([k, v[k]]);
    if (pts.length < 20) return null;
    for (var a = 0; a < pts.length; a += 2) for (var b = a + (pts.length >> 2); b < pts.length; b += 3) {
      var m = (pts[b][1] - pts[a][1]) / (pts[b][0] - pts[a][0]), c = pts[a][1] - m * pts[a][0], hit = 0;
      if (Math.abs(m) > 0.35) continue;
      for (k = 0; k < pts.length; k++) if (Math.abs(pts[k][1] - m * pts[k][0] - c) < tol) hit++;
      if (!best || hit > best.hit) best = { hit: hit, m: m, c: c };
    }
    return best && best.hit > pts.length * 0.4 ? [best.m, best.c] : null;
  }
  // Share of cell edges with a printed line on them. Mid-lines should have none.
  function agreement(px, S, cols, rows) {
    var hit = 0, tot = 0, i, j;
    for (j = 1; j < rows; j++) for (i = 0; i < cols; i++) { tot++; if (isLine(probeEdge(px, S, i, j, i + 1, j, 0.12), S)) hit++; }
    for (j = 0; j < rows; j++) for (i = 1; i < cols; i++) { tot++; if (isLine(probeEdge(px, S, i, j, i, j + 1, 0.12), S)) hit++; }
    return hit / tot;
  }
  function sizeUp(px, q) {
    var all = [], len = function (a, b) { return Math.hypot(q[a][0] - q[b][0], q[a][1] - q[b][1]); }; quick = true;
    // Most maps are square, but some have a row or column to spare. Squares stay square, so the outline says which to try.
    var shape = (len(0, 1) + len(3, 2)) / (len(0, 3) + len(1, 2)), odd = Math.abs(Math.log(shape));
    function attempt(n, m) {
      var few = Math.min(n, m), S = snap(px, quadSurface(q, n, m), n, m, [{ reach: 0.3, deg: 2 }, { reach: 0.18, deg: few >= 5 ? 3 : 2 }, { reach: 0.12, deg: few >= 5 ? 3 : 2 }]);
      return { S: S, cols: n, rows: m, fit: agreement(px, S, n, m) };
    }
    for (var n = 3; n <= 16; n++) {
      if (len(0, 1) / n < 16) break;
      for (var m = Math.max(3, n - 4); m <= Math.min(16, n + 4); m++) {
        if (m !== n && (odd < 0.06 || Math.abs(Math.log(shape * m / n)) > Math.min(0.16, odd))) continue;
        all.push(attempt(n, m));
      }
    }
    // A handful of lines is easily matched by chance, so tiny grids count for less when setting the bar.
    var top = Math.max.apply(null, all.map(function (a) { return a.fit - (Math.min(a.cols, a.rows) < 5 ? 0.15 : 0); }));
    quick = false;
    all = all.filter(function (a) { return a.fit >= Math.max(0.5, top * 0.85); });
    all.sort(function (a, b) { return a.cols * a.rows - b.cols * b.rows || a.fit - b.fit; });
    var pick = all[all.length - 1]; if (!pick) return null;
    // One row or column too many (or too few) can still sit on most of the lines, so see whether a close neighbour fits better.
    quick = true;
    for (var moved = true, seen = {}; moved;) {
      moved = false; seen[[pick.cols, pick.rows]] = 1;
      [[1, 0], [-1, 0], [0, 1], [0, -1]].map(function (d) { return [pick.cols + d[0], pick.rows + d[1]]; }).forEach(function (d) {
        if (seen[d] || Math.min(d[0], d[1]) < 3 || Math.max(d[0], d[1]) > 16) return;
        seen[d] = 1;
        // Nearly square maps do not gain or lose a line in one direction only, unless the squares stay close to square.
        if (stone && Math.abs(Math.log(shape * d[1] / d[0])) > Math.max(0.2, Math.abs(Math.log(shape * pick.rows / pick.cols)))) return;
        var a = attempt(d[0], d[1]); if (a.fit > pick.fit + 0.01) { pick = a; moved = true; }
      });
    }
    quick = false;
    pick.fit = agreement(px, pick.S, pick.cols, pick.rows); if (pick.fit < 0.5) return null;
    // Outer lines are very thick, so settle the shape mostly on the inner ones and keep the best try.
    if (pick.cols >= 5) [0.32, 0.26, 0.2].forEach(function (reach) {
      var S = snap(px, pick.S, pick.cols, pick.rows, [{ reach: reach, deg: 3 }, { reach: reach * 0.7, deg: 3 }, { reach: 0.12, deg: 3 }, { reach: 0.1, deg: 3 }], 0.05), fit = agreement(px, S, pick.cols, pick.rows);
      if (fit > pick.fit) { pick.S = S; pick.fit = fit; }
    });
    pick.S = follow(px, pick.S, pick.cols, pick.rows); pick.fit = agreement(px, pick.S, pick.cols, pick.rows);
    return pick;
  }

  // ---- public ----
  /* The colour map comes first. A notes grid of the same size on the same page, if there is one,
     is used as a cross-check: its grey squares and heavy lines are easier to read exactly. */
  function detect(img) {
    var w = img.width, h = img.height, g = grayOf(img), px = sampler(g, w, h), long = Math.max(w, h), quads = [], list = [];
    quick = false;
    [[0.0035, 0.12], [0.007, 0.15], [0.0035, 0.045]].forEach(function (c, k) {
      if (k === 2 && list.some(function (G) { return G.kind === 'picture'; })) return;
      frames(g, w, h, Math.max(2, Math.round(long * c[0])), c[1]).forEach(function (f) {
        if (f.size < w * h * 0.022 || f.q.some(function (p) { return p[0] < -w * 0.03 || p[1] < -h * 0.03 || p[0] > w * 1.03 || p[1] > h * 1.03; })) return;
        if (quads.some(function (q) { return q.every(function (p, n) { return Math.hypot(p[0] - f.q[n][0], p[1] - f.q[n][1]) < long * 0.004; }); })) return;
        quads.push(f.q);
        var G = sizeUp(px, f.q); if (!G || G.fit < 0.72) return;
        G.read = readGrid(img, g, G.S, G.cols, G.rows); G.kind = G.read.kind; G.area = f.size; list.push(G);
      });
    });
    if (!list.some(function (G) { return G.kind === 'notes' && G.fit > 0.9; })) {
      lattices(img).forEach(function (G) {
        G.S = follow(px, G.S, G.cols, G.rows);
        G.fit = agreement(px, G.S, G.cols, G.rows); G.read = readGrid(img, g, G.S, G.cols, G.rows); G.kind = G.read.kind;
        var b = box(G); G.area = (b[2] - b[0]) * (b[3] - b[1]); if (G.fit > (G.kind === 'notes' ? 0.4 : 0.6)) list.push(G);
      });
    }
    // Cloth and other busy textures can pass for a grid. They read as almost nothing but tiny blocked rooms, so they go if anything better was found.
    if (list.some(function (G) { return !muddle(G); })) list = list.filter(function (G) { return !muddle(G); });
    list.sort(function (a, b) { return worth(b) - worth(a); });
    var keep = [];
    list.forEach(function (G) { if (!keep.some(function (k) { return overlap(k, G) > 0.3; })) keep.push(G); });
    var maps = keep.filter(function (G) { return G.kind === 'picture'; }), notes = keep.filter(function (G) { return G.kind === 'notes'; });
    var map = maps[0], note = notes[0]; knownNotes = note || null;
    if (map && note && note.cols >= 4) {
      if (map.cols !== note.cols || map.rows !== note.rows) { // the notes grid counts squares more reliably
        var again = resize(img, map, note.cols, note.rows), fit = agreement(px, again.S, again.cols, again.rows);
        if (fit > 0.8) { map.S = again.S; map.cols = again.cols; map.rows = again.rows; map.fit = fit; map.read = readGrid(img, g, map.S, map.cols, map.rows); }
      }
      if (map.cols === note.cols && map.rows === note.rows && alike(map.read.cells, note.read.cells) > 0.75) {
        checkAgainst(map, note);
      }
    }
    var least = Math.max.apply(null, keep.map(function (G) { return G.area; }).concat(0)) * 0.12;
    // A stray little frame must not push aside a proper notes grid.
    if (map && note && !map.checked && (worth(map) < worth(note) * 0.5 || note.cols * note.rows > map.cols * map.rows * 1.5)) maps = [], notes = notes.concat(map);
    return maps.concat(notes).filter(function (G) { return G.area > least; }).slice(0, 6);
  }
  function checkAgainst(map, note) { map.checked = true; map.read.cells = note.read.cells; map.read.walls = note.read.walls; }
  function muddle(G) {
    var n = G.cols * G.rows, id = [], rooms = 0, k, C = G.cols, R = G.read; for (k = 0; k < n; k++) id.push(-1);
    for (k = 0; k < n; k++) if (id[k] < 0) { rooms++; var todo = [k]; id[k] = k; while (todo.length) { var c = todo.pop(), i = c % C, j = c / C | 0;
      [[i > 0, c - 1, R.walls.v[j][i]], [i < C - 1, c + 1, R.walls.v[j][i + 1]], [j > 0, c - C, R.walls.h[j][i]], [j < G.rows - 1, c + C, R.walls.h[j + 1][i]]].forEach(function (q) { if (q[0] && !q[2] && id[q[1]] < 0) { id[q[1]] = k; todo.push(q[1]); } }); } }
    return G.kind === 'picture' && n >= 25 && rooms > n * 0.5;
  }
  function worth(G) { return Math.pow(G.fit, G.kind === 'notes' ? 3 : 6) * Math.sqrt(G.area) * G.cols * G.rows; }
  function alike(a, b) { var n = 0; a.forEach(function (c, k) { if ((c.state === 'blocked') === (b[k].state === 'blocked')) n++; }); return n / a.length; }

  function lattices(img) {
    var w = img.width, h = img.height, g = grayOf(img), px = sampler(g, w, h), found = [];
    var long = Math.max(w, h);
    [[0.0035, 0.028, 1], [0.0035, 0.045], [0.0035, 0.07], [0.007, 0.07]].forEach(function (cfg) {
      var r = Math.max(2, Math.round(long * cfg[0])), cs = patches(lineMask(cfg[2] ? soften(g, w, h) : g, w, h, r, cfg[1]), w, h, long * 0.012, long * 0.2);
      var bin = long * 0.02, bins = {};
      cs.forEach(function (c) { var key = ((c.x / bin) | 0) + ',' + ((c.y / bin) | 0); (bins[key] = bins[key] || []).push(c); });
      function index(x, y, rad) {
        var res = [];
        for (var a = Math.floor((x - rad) / bin); a <= (x + rad) / bin; a++) for (var b = Math.floor((y - rad) / bin); b <= (y + rad) / bin; b++) {
          var z = bins[a + ',' + b]; if (z) res.push.apply(res, z);
        }
        return res;
      }
      for (var round = 0; round < 6; round++) {
        var best = null, free = cs.filter(function (c) { return !c.used; }), step = Math.max(1, Math.floor(free.length / 250));
        for (var s = 0; s < free.length; s += step) { var L = growLattice(free[s], cs, index); if (!best || L.length > best.length) best = L; }
        if (!best || best.length < 6) break;
        best.forEach(function (n) { n.c.used = true; });
        var G = finish(best); if (G) found.push(G);
      }
    });
    found.sort(function (a, b) { return b.score - a.score; });
    var keep = [];
    found.forEach(function (f) { if (!keep.some(function (k) { return overlap(k, f) > 0.3; })) keep.push(f); });
    keep = keep.slice(0, 6);
    return keep;

    function finish(list) {
      var i0 = 1e9, i1 = -1e9, j0 = 1e9, j1 = -1e9;
      list.forEach(function (n) { i0 = Math.min(i0, n.i); i1 = Math.max(i1, n.i); j0 = Math.min(j0, n.j); j1 = Math.max(j1, n.j); });
      var cols = i1 - i0 + 1, rows = j1 - j0 + 1;
      if (cols < 2 || rows < 2 || cols > 20 || rows > 20) return null;
      var obs = list.map(function (n) { return { u: n.i - i0 + 0.5, v: n.j - j0 + 0.5, x: n.c.x, y: n.c.y }; });
      var pitch = median(list.map(function (n) { return Math.hypot(n.ex[0], n.ex[1]); }));
      var deg = Math.min(cols, rows) >= 5 && list.length >= 25 ? 3 : Math.min(cols, rows) >= 3 && list.length >= 8 ? 2 : 1;
      var S = fitSurface(obs, frameFor(0, 0, cols, rows), deg, pitch * 0.15);
      S = snap(px, S, cols, rows, [{ reach: 0.2, deg: Math.max(2, deg) }, { reach: 0.12, deg: deg < 3 ? 2 : 3 }]);
      // Rows or columns the patches missed (dark objects, labels) still have printed lines.
      for (var tries = 0; tries < 12; tries++) {
        var grew = false;
        for (var side = 0; side < 4; side++) {
          if (cols >= 20 || rows >= 20) break;
          if (growthSupport(px, S, cols, rows, side)) {
            if (side < 2) cols++; else rows++;
            S = shift(S, side === 0 ? -1 : 0, side === 2 ? -1 : 0, cols, rows);
            S = snap(px, S, cols, rows, [{ reach: 0.2, deg: S.deg }, { reach: 0.12, deg: S.deg }]);
            grew = true;
          }
        }
        if (!grew) break;
      }
      return { S: S, cols: cols, rows: rows, score: list.length * Math.sqrt(pitch), cells: list.length };
    }
  }
  function box(G) {
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(function (c) { var p = at(G.S, c[0] * G.cols, c[1] * G.rows); x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); });
    return [x0, y0, x1, y1];
  }
  function overlap(a, b) {
    var A = box(a), B = box(b), w = Math.min(A[2], B[2]) - Math.max(A[0], B[0]), h = Math.min(A[3], B[3]) - Math.max(A[1], B[1]);
    if (w <= 0 || h <= 0) return 0;
    return w * h / Math.min((A[2] - A[0]) * (A[3] - A[1]), (B[2] - B[0]) * (B[3] - B[1]));
  }

  // The person placed the four corners (TL,TR,BR,BL) and gave the size.
  function quadSurface(q, cols, rows) {
    var A = [], b = [], src = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (var k = 0; k < 4; k++) {
      var u = src[k][0], v = src[k][1], x = q[k][0], y = q[k][1];
      A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x); A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
    }
    var H = solve(A, b), obs = [];
    for (var j = 0; j <= rows; j++) for (var i = 0; i <= cols; i++) {
      var a = i / cols, c = j / rows, d = H[6] * a + H[7] * c + 1;
      obs.push({ u: i, v: j, x: (H[0] * a + H[1] * c + H[2]) / d, y: (H[3] * a + H[4] * c + H[5]) / d });
    }
    return fitSurface(obs, frameFor(0, 0, cols, rows), Math.min(cols, rows) >= 4 ? 3 : 2, 1e6);
  }
  function fromCorners(img, q, cols, rows, useSnap) {
    var deg = Math.min(cols, rows) >= 4 ? 3 : 2, S = quadSurface(q, cols, rows);
    if (useSnap !== false) {
      var px = sampler(grayOf(img), img.width, img.height);
      S = follow(px, snap(px, S, cols, rows, [{ reach: 0.35, deg: 2 }, { reach: 0.22, deg: deg }, { reach: 0.13, deg: deg }]), cols, rows);
    }
    return { S: S, cols: cols, rows: rows };
  }
  /* One more or one fewer column or row. The scan may have missed (or invented) one at either edge, or have
     miscounted inside the same outline, so try all three and keep the one that best fits the printed lines. */
  function resize(img, G, cols, rows) {
    var px = sampler(grayOf(img), img.width, img.height), dc = cols - G.cols, dr = rows - G.rows, tries = [fromCorners(img, corners(G), cols, rows)], best = null;
    [0, 1].forEach(function (before) {
      var S = shift(G.S, before ? -dc : 0, before ? -dr : 0, cols, rows), deg = Math.min(cols, rows) >= 4 ? 3 : 2;
      tries.push({ S: follow(px, snap(px, S, cols, rows, [{ reach: 0.2, deg: deg }, { reach: 0.12, deg: deg }]), cols, rows), cols: cols, rows: rows });
    });
    tries.forEach(function (T) {
      var out = corners(T).some(function (p) { return p[0] < -4 || p[1] < -4 || p[0] > img.width + 4 || p[1] > img.height + 4; });
      T.fit = out || !sane(T.S, cols, rows) ? -1 : agreement(px, T.S, cols, rows) + 0.3 * outline(px, T.S, cols, rows); if (!best || T.fit > best.fit + 0.01) best = T;
    });
    return best;
  }
  function outline(px, S, cols, rows) { // share of the outer edge that has a printed line
    var hit = 0, k;
    function one(a, b, c, d) { if (isLine(probeEdge(px, S, a, b, c, d, 0.12), S)) hit++; }
    for (k = 0; k < cols; k++) { one(k, 0, k + 1, 0); one(k, rows, k + 1, rows); }
    for (k = 0; k < rows; k++) { one(0, k, 0, k + 1); one(cols, k, cols, k + 1); }
    return hit / (2 * (cols + rows));
  }
  function corners(G) { return [at(G.S, 0, 0), at(G.S, G.cols, 0), at(G.S, G.cols, G.rows), at(G.S, 0, G.rows)]; }
  function read(img, G) { return readGrid(img, grayOf(img), G.S, G.cols, G.rows); }

  // Runs in a worker so the screen stays responsive.
  var photo = null, knownNotes = null;
  function handle(m) {
    if (m.img) photo = m.img;
    stone = !!m.stone;
    if (m.type === 'detect') return detect(photo).map(function (G) { return pack(G, G.read); });
    if (m.type === 'straighten') return straighten(photo, m.cols, m.rows, m.size);
    if (m.type === 'flatten') return flatten(photo, m.grid, m.size);
    var G = m.type === 'resize' ? resize(photo, m.grid, m.cols, m.rows) : fromCorners(photo, m.corners, m.cols, m.rows, m.snap);
    G.read = read(photo, G);
    var N = knownNotes; // still use the notes grid when the person adjusts the map by hand
    if (N && G.read.kind === 'picture' && N.cols === G.cols && N.rows === G.rows && alike(G.read.cells, N.read.cells) > 0.75) checkAgainst(G, N);
    return pack(G, G.read);
  }
  // Straighten the flat picture of a saved puzzle, whose photo is no longer to hand.
  function straighten(img, cols, rows, size) {
    var px = sampler(grayOf(img), img.width, img.height), W = img.width, H = img.height, S = quadSurface([[0, 0], [W, 0], [W, H], [0, H]], cols, rows);
    var T = follow(px, S, cols, rows); if (T === S) return null;
    return flatten(img, { S: T, cols: cols, rows: rows }, size);
  }
  // Redraw a (possibly bowed) grid as a flat picture with square cells of `size` pixels.
  function flatten(img, G, size) {
    var W = G.cols * size, H = G.rows * size, out = new Uint8ClampedArray(W * H * 4), d = img.data, w = img.width, h = img.height;
    // Brighten dim photos so the lightest parts of the map look like lit paper.
    var tally = new Uint32Array(256), n = 0, top = 255, sum = 0, i, j;
    for (j = 0.05; j < G.rows; j += 0.1) for (i = 0.05; i < G.cols; i += 0.1) {
      var s = at(G.S, i, j), z = (Math.max(0, Math.min(h - 1, s[1] | 0)) * w + Math.max(0, Math.min(w - 1, s[0] | 0))) * 4;
      tally[Math.max(d[z], d[z + 1], d[z + 2])]++; n++;
    }
    while (top > 60 && (sum += tally[top]) < n * 0.03) top--;
    var gain = Math.max(1, Math.min(2.4, 238 / top));
    for (var y = 0, o = 0; y < H; y++) for (var x = 0; x < W; x++, o += 4) {
      var p = at(G.S, (x + 0.5) / size, (y + 0.5) / size);
      var sx = Math.max(0, Math.min(w - 1.01, p[0])), sy = Math.max(0, Math.min(h - 1.01, p[1])), ix = sx | 0, iy = sy | 0, fx = sx - ix, fy = sy - iy, q = (iy * w + ix) * 4;
      for (var c = 0; c < 3; c++) out[o + c] = gain * ((d[q + c] * (1 - fx) + d[q + 4 + c] * fx) * (1 - fy) + (d[q + w * 4 + c] * (1 - fx) + d[q + w * 4 + 4 + c] * fx) * fy);
      out[o + 3] = 255;
    }
    return { width: W, height: H, data: out };
  }
  /* Task squares. The band runs about 4 to 15 hundredths of a square in from the edge. It has to be one even colour on at
     least three sides, unlike the floor inside it, close to one of the five printed colours, and have an icon at the top left.
     A rug or chair with floor showing all round it fails, because there the band matches the floor next door. */
  var TASKS = { // log(red / green), log(blue / green), log(brightness against the lightest parts of the map)
    hunter: [0.39, -0.23, -0.1], fisher: [-0.03, 0.17, 0], toolmaker: [0.09, -0.31, 0.2], gatherer: [0.52, 0.31, -0.52], wolf: [0.06, 0, 0.27]
  };
  function taskSquares(img, S, cols, rows, out, hE, vE, bright) {
    var w = img.width, h = img.height, d = img.data, found = {}, k, rim = [], i, j;
    for (i = 0; i < cols; i++) rim.push(hE[0][i].weight, hE[rows][i].weight); for (j = 0; j < rows; j++) rim.push(vE[j][0].weight, vE[j][cols].weight);
    rim = median(rim);
    function colour(u, v) {
      var p = at(S, u, v), o = (Math.max(0, Math.min(h - 1, Math.round(p[1]))) * w + Math.max(0, Math.min(w - 1, Math.round(p[0])))) * 4, r = d[o] + 4, g = d[o + 1] + 4, b = d[o + 2] + 4;
      return [Math.log(r / g), Math.log(b / g), Math.log((r * 77 + g * 150 + b * 29) / 256 / bright)];
    }
    function mid(a) { return [0, 1, 2].map(function (z) { return median(a.map(function (c) { return c[z]; })); }); }
    function gap(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], 0.5 * (a[2] - b[2])); }
    function strip(i, j, side, d0, d1) { // the top and left sides start half way along, clear of the icon
      var a = [], n, t, q; for (n = 0; n < 4; n++) for (t = 0; t < 16; t++) {
        q = d0 + (d1 - d0) * n / 3; var f = side % 2 ? 0.2 + 0.64 * t / 15 : 0.52 + 0.32 * t / 15;
        a.push(side === 0 ? colour(i + f, j + q) : side === 1 ? colour(i + 1 - q, j + f) : side === 3 ? colour(i + f, j + 1 - q) : colour(i + q, j + f));
      } return a;
    }
    function inner(i, j) { var a = []; for (var s = 0; s < 4; s++) a = a.concat(strip(i, j, s, 0.22, 0.3)); return mid(a); }
    // The palest parts of a map are its name plates, so their colour says how warm or cool the light is. Small differences are left alone.
    var pale = [], warm = [0, 0], a0, b0; for (b0 = 0.05; b0 < rows; b0 += 0.06) for (a0 = 0.05; a0 < cols; a0 += 0.06) if (!out[(b0 | 0) * cols + (a0 | 0)]) pale.push(colour(a0, b0));
    pale.sort(function (x, y) { return y[2] - x[2]; }); pale = mid(pale.slice(0, Math.max(1, pale.length * 0.025 | 0)));
    var tintX = pale[0] - 0.04, tintY = pale[1] + 0.08, size = Math.hypot(tintX, tintY), part = size > 0.05 ? Math.min(0.3, size - 0.05) / size : 0; warm = [tintX * part, tintY * part];
    var inside = [], cand = {}; for (k = 0; k < cols * rows; k++) inside.push(inner(k % cols, k / cols | 0));
    for (k = 0; k < cols * rows; k++) {
      if (out[k]) continue; i = k % cols; j = k / cols | 0;
      // The grid may sit a little off the print, so try each side at three depths.
      var bands = [0, 1, 2, 3].map(function (s) { return [0, -0.03, 0.03].map(function (o) { var a = strip(i, j, s, 0.07 + o, 0.12 + o); return { a: a, m: mid(a) }; }); }), best = null;
      bands.forEach(function (from) {
        var on = [];
        bands.forEach(function (side, s) {
          var b = side.slice().sort(function (x, y) { return gap(x.m, from[0].m) - gap(y.m, from[0].m); })[0]; if (gap(b.m, from[0].m) > 0.17) return;
          // An icon can lie over a good part of the top and left sides.
          if (b.a.filter(function (c) { return gap(c, b.m) < 0.17; }).length >= b.a.length * (s === 0 || s === 2 ? 0.35 : 0.55)) on.push({ s: s, a: b.a });
        });
        if (!best || on.length > best.length) best = on;
      });
      if (best.length < 3) continue;
      var band = mid([].concat.apply([], best.map(function (q) { return q.a; })));
      var all4 = [].concat.apply([], best.map(function (q) { return q.a; })), flat = all4.filter(function (c) { return gap(c, band) < 0.08; }).length / all4.length;
      // Flat printed colour may be closer to the floor it surrounds than anything with a texture to it.
      if (best.filter(function (q) { return gap(mid(strip(i, j, q.s, 0.22, 0.3)), band) > (flat > 0.75 ? 0.1 : 0.14); }).length < 3) continue;
      var icon = 0, N = 14; for (var a = 0; a < N; a++) for (var b = 0; b < N; b++) { var c = colour(i + 0.03 + 0.37 * a / (N - 1), j + 0.03 + 0.37 * b / (N - 1)); if (gap(c, band) > 0.17 && gap(c, inside[k]) > 0.17) icon++; }
      if (icon < N * N * 0.2) continue;
      var name = '', low = 0.17; Object.keys(TASKS).forEach(function (t) { var q = TASKS[t], g = gap(band, [q[0] + warm[0], q[1] + warm[1], q[2]]); if (g < low) { low = g; name = t; } });
      if (name) cand[k] = { name: name, band: band };
    }
    // Where the same colour carries on into the square next door, across a thin line, it is the floor and not a band.
    for (var again = true; again;) {
      again = false;
      Object.keys(cand).forEach(function (k) {
        k = +k; var q = cand[k], i = k % cols, j = k / cols | 0;
        if ([[i > 0, k - 1, vE[j][i], 1], [i < cols - 1, k + 1, vE[j][i + 1], 2], [j > 0, k - cols, hE[j][i], 3], [j < rows - 1, k + cols, hE[j + 1][i], 0]].some(function (z) {
          if (!z[0] || out[z[1]] || z[2].weight > rim * 0.5 || (cand[z[1]] && cand[z[1]].name === q.name)) return false;
          return gap(inside[z[1]], q.band) < 0.09 || gap(mid(strip(z[1] % cols, z[1] / cols | 0, z[3], 0.07, 0.12)), q.band) < 0.09;
        })) { delete cand[k]; again = true; }
      });
    }
    Object.keys(cand).forEach(function (k) { found[k] = cand[k].name; });
    return found;
  }
  function floors(img, S, cols, rows, tasks) { // floor colour of each square, leaving out its dark outlines
    var w = img.width, h = img.height, d = img.data, tone = [], k, a, b;
    for (k = 0; k < cols * rows; k++) {
      var pts = [], s = [0, 0, 0], N = 12, from = tasks && tasks[k] ? 0.24 : 0.16, span = 1 - 2 * from; // inside a task square's band
      for (a = 0; a < N; a++) for (b = 0; b < N; b++) {
        var p = at(S, k % cols + from + span * a / (N - 1), (k / cols | 0) + from + span * b / (N - 1));
        var o = (Math.max(0, Math.min(h - 1, Math.round(p[1]))) * w + Math.max(0, Math.min(w - 1, Math.round(p[0])))) * 4; pts.push([d[o] + 1, d[o + 1] + 1, d[o + 2] + 1]);
      }
      pts.sort(function (x, y) { return x[0] + x[1] + x[2] - y[0] - y[1] - y[2]; });
      pts.slice(N * N * 0.4 | 0, N * N * 0.9 | 0).forEach(function (q) { s[0] += q[0]; s[1] += q[1]; s[2] += q[2]; });
      tone.push([Math.log(s[0] / s[1]), Math.log(s[2] / s[1]), Math.log(s[1] / (N * N / 2))]);
    }
    return tone;
  }
  /* A boat can cut the sea into pieces that no longer touch. Find pieces that look like one area: the same
     colour, with another room touching both. It is only a hint, because two different rooms can
     share a floor, so the person is asked. Returns groups of squares, one square for each piece. */
  function splitAreas(img, G, R) {
    var cols = G.cols, rows = G.rows, n = cols * rows, id = new Array(n).fill(-1), sets = [], tone, k, a, b;
    if ((G.kind || R.kind) !== 'picture') return [];
    for (k = 0; k < n; k++) {
      if (R.cells[k].state === 'outside' || id[k] >= 0) continue;
      var todo = [k], set = []; id[k] = sets.length;
      while (todo.length) {
        var c = todo.pop(), i = c % cols, j = c / cols | 0; set.push(c);
        [[i > 0, c - 1, R.walls.v[j][i]], [i < cols - 1, c + 1, R.walls.v[j][i + 1]], [j > 0, c - cols, R.walls.h[j][i]], [j < rows - 1, c + cols, R.walls.h[j + 1][i]]].forEach(function (q) {
          if (q[0] && !q[2] && id[q[1]] < 0 && R.cells[q[1]].state !== 'outside') { id[q[1]] = id[c]; todo.push(q[1]); }
        });
      }
      sets.push(set);
    }
    if (sets.length < 3 || sets.length > n / 3) return []; // too many to be a proper reading
    tone = floors(img, G.S, cols, rows, R.tasks);
    var light = function (k) { return tone[k][2]; }, cool = function (k) { return tone[k][1] - tone[k][0]; };
    var lum = median(tone.map(function (t) { return t[2]; })), next = sets.map(function () { return {}; });
    for (k = 0; k < n; k++) [k % cols ? k - 1 : -1, k - cols].forEach(function (q) { if (q >= 0 && id[q] >= 0 && id[k] >= 0 && id[q] !== id[k]) next[id[k]][id[q]] = next[id[q]][id[k]] = 1; });
    function differ(A, B) { // compare the closest squares, because the light changes across the page
      var pairs = [];
      A.forEach(function (x) { B.forEach(function (y) { pairs.push([Math.hypot(x % cols - y % cols, (x / cols | 0) - (y / cols | 0)) + (R.cells[x].state === 'blocked' ? 2 : 0) + (R.cells[y].state === 'blocked' ? 2 : 0), x, y]); }); });
      pairs.sort(function (x, y) { return x[0] - y[0]; }); pairs = pairs.slice(0, 5);
      return median(pairs.map(function (q) { var x = tone[q[1]], y = tone[q[2]]; return Math.hypot(x[0] - y[0], x[1] - y[1]) + 0.25 * Math.abs(x[2] - y[2]); }));
    }
    // Notes grids tint the sea, so where there is one, both pieces must be tinted compared with the squares beside them.
    var tint = G.checked && knownNotes ? floors(img, knownNotes.S, cols, rows) : null;
    // Strong light bleaches the pale tint away. Then only the map's own colours can tell.
    if (tint && median(tint.map(function (t) { return t[2] + Math.max(0, t[0], t[1]); })) > Math.log(248)) tint = null;
    // How much bluer a piece is than the squares beside it. Comparing side by side allows for shadows and coloured light.
    function bluer(g, from) {
      var by = [];
      sets[g].forEach(function (c) {
        [c % cols ? c - 1 : -1, c % cols < cols - 1 ? c + 1 : -1, c - cols, c + cols].forEach(function (q) {
          if (q >= 0 && q < n && id[q] >= 0 && id[q] !== g && R.cells[c].state !== 'blocked' && R.cells[q].state !== 'blocked') by.push(from[c][1] - from[c][0] - from[q][1] + from[q][0]);
        });
      });
      return by.length ? median(by) : 0;
    }
    // How different the colours of two pieces may be. Shadows and the light can change one piece a good deal, so allow more
    // when the notes grid shows that both are sea, and a little more when they are the closest match for each other.
    function limit(a, b) {
      if (!tint) return 0.09;
      var x = bluer(a, tint), y = bluer(b, tint), low = Math.min(x, y); return low > 0.018 ? 0.2 : low > 0.009 && x + y > 0.036 ? 0.1 : 0;
    }
    // Without a notes grid, the sea is the bluest floor there is. That rules out two patches of grey shore, for example.
    var bluest = Math.max.apply(null, sets.filter(function (s) { return s.length > 2; }).map(function (s) { return median(s.map(cool)); }));
    function alone(a, b, df) { // no other room comes close to matching a as well as b does
      return sets.every(function (s, c) { return c === a || c === b || s.length < 2 || differ(sets[a], s) > df * 1.4; });
    }
    var join = sets.map(function (_, k) { return k; });
    for (a = 0; a < sets.length; a++) for (b = a + 1; b < sets.length; b++) {
      var most = limit(a, b); if (!most || (!tint && Math.max(median(sets[a].map(cool)), median(sets[b].map(cool))) < bluest - 0.04)) continue;
      if (next[a][b] || !Object.keys(next[a]).some(function (z) { return next[b][z]; })) continue;
      if (!tint && Math.min(bluer(a, tone), bluer(b, tone)) < 0.01) continue; // sand, wood and grass are not sea
      if (Math.min(median(sets[a].map(light)), median(sets[b].map(light))) < lum - 0.8) continue; // nearly black: off the page
      var df = differ(sets[a], sets[b]);
      if (!tint && df >= most && df < 0.11 && alone(a, b, df) && alone(b, a, df)) most = 0.11;
      if (df < most) { var was = join[b], now = join[a]; join = join.map(function (x) { return x === was ? now : x; }); }
    }
    // Bluest first, as that is most likely to be the sea.
    return sets.map(function (s, g) { return g; }).sort(function (a, b) { return median(sets[b].map(cool)) - median(sets[a].map(cool)); }).map(function (g) { return sets.filter(function (_, k) { return join[k] === g; }).map(function (s) { return s[0]; }); }).filter(function (g) { return g.length > 1 && g.length < 5; }).slice(0, tint ? 6 : 1);
  }
  function pack(G, R) {
    var pts = [], i, j;
    for (j = 0; j <= G.rows; j++) for (i = 0; i <= G.cols; i++) pts.push(at(G.S, i, j));
    return { cols: G.cols, rows: G.rows, S: G.S, pts: pts, kind: G.kind || R.kind, corners: corners(G), walls: R.walls, checked: !!G.checked, fit: G.fit || 0, split: splitAreas(photo, G, R),
      cells: R.cells.map(function (c, k) { var t = (R.tasks || {})[k] || ''; return { state: t && c.state !== 'object' ? 'open' : c.state, sure: t ? 1 : c.sure, task: t }; }) };
  }
  if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
    self.onmessage = function (e) {
      try { self.postMessage({ id: e.data.id, ok: handle(e.data) }); } catch (err) { self.postMessage({ id: e.data.id, error: String(err && err.message || err) }); }
    };
  }

  root.GridScan = { handle: handle, detect: detect, fromCorners: fromCorners, corners: corners, read: read, at: at, flatten: flatten };
})(typeof module !== 'undefined' && module.exports ? module.exports : (typeof self !== 'undefined' ? self : this));
