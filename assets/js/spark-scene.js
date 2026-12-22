/* Draws one job as a rotatable 3D scene plus an executor timeline.
   Plain canvas 2D with an orthographic projection: no WebGL, no library.
   Every frame is a pure function of simulated time, so scrubbing is free. */
(function () {
  const PITCH = 0.56, SP = Math.sin(PITCH), CP = Math.cos(PITCH), YAW = Math.PI / 4;
  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const noise = SparkModel.noise;
  const parse = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const shades = {};
  // k > 0 lightens, k < 0 darkens
  function shade(hex, k) {
    const id = hex + k;
    if (!shades[id]) shades[id] = 'rgb(' + parse(hex).map((v) => Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k))) + ')';
    return shades[id];
  }
  const fmtMB = (m) => m >= 1024 ? (m / 1024).toFixed(m >= 10240 ? 0 : 1) + ' GB' : Math.round(m) + ' MB';
  const fmtS = (s) => s >= 60 ? Math.floor(s / 60) + 'm ' + String(Math.floor(s % 60)).padStart(2, '0') + 's' : s < 10 ? s.toFixed(1) + 's' : Math.floor(s) + 's';

  class Scene {
    constructor(canvas) {
      this.c = canvas; this.g = canvas.getContext('2d'); this.yaw = YAW; this.sprites = {};
    }
    resize() {
      const r = this.c.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1);
      this.w = r.width; this.h = r.height; this.small = r.width < 460;
      this.c.width = Math.round(r.width * d); this.c.height = Math.round(r.height * d);
      this.g.setTransform(d, 0, 0, d, 0, 0);
    }
    theme(t) { this.t = t; this.sprites = {}; }

    /* shared = values both scenes must agree on: time axis and tower scale */
    load(run, view, shared, blind = false) {
      this.blind = blind;
      this.run = run; this.view = view; this.shared = shared;
      const lanes = Array.from({ length: run.slots }, () => []);
      run.tasks.forEach((t) => lanes[t.slot].push(t));
      this.lanes = lanes;
      this.towers = this.buildTowers();
      let acc = 0;
      const all = run.work.reduce((s, t) => s + t.mb, 0) || 1;
      this.weights = this.towers.map((b) => (acc += b.total / all));
    }
    buildTowers() {
      const work = this.run.work, cap = this.view === 'partitions' ? 400 : 100;
      const per = Math.ceil(work.length / cap) || 1, out = [];
      for (let i = 0; i < work.length; i += per) {
        const tasks = work.slice(i, i + per);
        const top = tasks.reduce((a, b) => (b.mb > a.mb ? b : a));
        out.push({ tasks, top, mb: top.mb, hot: tasks.some((t) => t.hot), total: tasks.reduce((s, t) => s + t.mb, 0) });
      }
      const n = Math.ceil(Math.sqrt(out.length)) || 1, cell = 10 / n, rows = Math.ceil(out.length / n);
      out.forEach((b, i) => {
        b.x = (i % n + 0.5) * cell - 5; b.y = (Math.floor(i / n) + 0.5) * cell - rows * cell / 2; b.s = cell * 0.72;
      });
      this.per = per;
      return out;
    }

    /* ---- projection and solids ---- */
    /* R = radius that must stay visible at any rotation, cy = scene centre */
    fit(R, H, x, y, w, h, cy = 0) {
      this.k = Math.min(w / (2 * R), h / (2 * R * SP + H * CP));
      this.ox = x + w / 2; this.oy = y + (h + H * CP * this.k) / 2;
      this.ca = Math.cos(this.yaw); this.sa = Math.sin(this.yaw);
      this.ox += cy * this.sa * this.k; this.oy -= cy * this.ca * SP * this.k;
    }
    depth(x, y) { return x * this.sa + y * this.ca; }
    p(x, y, z) {
      return [this.ox + (x * this.ca - y * this.sa) * this.k, this.oy + (this.depth(x, y) * SP - z * CP) * this.k];
    }
    poly(pts, fill) {
      const g = this.g; g.beginPath(); pts.forEach((q, i) => i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]));
      g.closePath(); g.fillStyle = fill; g.fill();
    }
    box(x, y, z, sx, sy, h, col, alpha = 1) {
      const g = this.g, a = sx / 2, b = sy / 2, P = (i, j, k) => this.p(x + i * a, y + j * b, z + k);
      g.globalAlpha = alpha;
      // only the two side faces that point at the viewer
      const fx = this.sa >= 0 ? 1 : -1, fy = this.ca >= 0 ? 1 : -1;
      this.poly([P(fx, -1, 0), P(fx, 1, 0), P(fx, 1, h), P(fx, -1, h)], shade(col, -0.36));
      this.poly([P(-1, fy, 0), P(1, fy, 0), P(1, fy, h), P(-1, fy, h)], shade(col, -0.16));
      this.poly([P(-1, -1, h), P(1, -1, h), P(1, 1, h), P(-1, 1, h)], shade(col, 0.2));
      g.globalAlpha = 1;
    }
    edges(x, y, z, sx, sy, h, alpha) {
      const g = this.g, a = sx / 2, b = sy / 2, c = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      g.strokeStyle = this.t.text; g.globalAlpha = alpha; g.lineWidth = 1; g.beginPath();
      [0, h].forEach((k) => { c.forEach((q, i) => { const s = this.p(x + q[0] * a, y + q[1] * b, z + k); i ? g.lineTo(...s) : g.moveTo(...s); }); g.closePath(); });
      c.forEach((q) => { g.moveTo(...this.p(x + q[0] * a, y + q[1] * b, z)); g.lineTo(...this.p(x + q[0] * a, y + q[1] * b, z + h)); });
      g.stroke(); g.globalAlpha = 1;
    }
    floor(r, y0 = -r, y1 = r) { this.poly([[-r, y0], [r, y0], [r, y1], [-r, y1]].map((q) => this.p(q[0], q[1], 0)), this.t.floor); }
    label(text, x, y, strong) {
      const g = this.g; g.font = (strong ? '600 ' : '500 ') + (this.small ? 11 : 12.5) + 'px Inter, sans-serif';
      const w = g.measureText(text).width, px = clamp(x, w / 2 + 8, this.w - w / 2 - 8);
      y = Math.max(y, 14);
      g.fillStyle = this.t.panel; g.globalAlpha = 0.88; g.beginPath();
      g.roundRect(px - w / 2 - 6, y - 11, w + 12, 20, 6); g.fill(); g.globalAlpha = 1;
      g.fillStyle = this.t.heading; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, px, y);
    }
    dot(q, col, r, alpha) {
      let s = this.sprites[col];
      if (!s) { // glow is drawn once, then stamped
        s = this.sprites[col] = document.createElement('canvas'); s.width = s.height = 48;
        const c = s.getContext('2d'), [a, b, d] = parse(col), gr = c.createRadialGradient(24, 24, 0, 24, 24, 24);
        gr.addColorStop(0, shade(col, this.t.glow ? 0.65 : 0)); gr.addColorStop(0.28, col);
        gr.addColorStop(0.36, `rgba(${a},${b},${d},${this.t.glow ? 0.4 : 0.15})`); gr.addColorStop(1, `rgba(${a},${b},${d},0)`);
        c.fillStyle = gr; c.fillRect(0, 0, 48, 48);
      }
      this.g.globalAlpha = alpha; this.g.drawImage(s, q[0] - r, q[1] - r, r * 2, r * 2); this.g.globalAlpha = 1;
    }
    /* A dot with a trail on an arc from a to b, u in 0..1 */
    comet(a, b, u, lift, col, size) {
      for (let j = 5; j >= 0; j--) {
        const v = u - j * 0.022; if (v < 0) continue;
        const q = this.p(a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v, a[2] + (b[2] - a[2]) * v + Math.sin(v * Math.PI) * lift);
        this.dot(q, col, size * (1 - j * 0.12), j ? 0.32 - j * 0.045 : 1);
      }
    }
    progress(t, now) { return clamp((now - t.start) / (t.end - t.start)); }

    /* ---- frame ---- */
    draw(now) {
      if (!this.w || !this.run) return;
      this.now = now;
      this.g.clearRect(0, 0, this.w, this.h);
      const top = this.h * (this.small ? 0.66 : 0.7);
      ({ skew: () => this.city(top, true), partitions: () => this.city(top, false), spill: () => this.tanks(top), joins: () => this.ring(top) })[this.view]();
      this.timeline(top + 8, this.h - top - 8);
    }

    server(x, y, i, size = 1.5) {
      const busy = this.lanes.slice(i * 4, i * 4 + 4).map((l) => l.some((t) => t.start <= this.now && t.end > this.now));
      this.box(x, y, 0, size, size, size * 1.15, this.t.server);
      for (let j = 0; j < 4; j++) { // one light per core
        const u = (j - 1.5) * size * 0.2;
        this.dot(this.p(x + u, y, size * 1.15), busy[j] ? this.t.data : this.t.map, this.small ? 4 : 6, busy[j] ? 1 : 0.6);
      }
    }

    city(top, withServers) {
      const run = this.run, t = this.t, n = run.cfg.executors, now = this.now;
      this.fit(withServers ? 8.7 : 7.9, 4.8, 0, 4, this.w, top - 12, withServers ? -1.1 : 0);
      withServers ? this.floor(5.6, -7.7, 5.6) : this.floor(5.6);
      const src = [];
      if (withServers) {
        for (let i = 0; i < n; i++) src.push([(i - (n - 1) / 2) * (12 / n), -6.6]);
      }
      const fill = run.cfg.broadcast ? 1 : clamp(now / run.mapEnd);
      const H = (mb) => 0.12 + 5.6 * Math.sqrt(mb / this.shared.maxMB);
      const items = this.towers.map((b) => ({ d: this.depth(b.x, b.y), b }));
      src.forEach((s, i) => items.push({ d: this.depth(s[0], s[1]), i, s }));
      items.sort((a, b) => a.d - b.d);
      items.forEach((it) => {
        if (it.s) { this.server(it.s[0], it.s[1], it.i, 1.35); return; }
        const b = it.b, h = H(b.mb) * fill, col = b.hot && !this.blind ? t.hot : t.data;
        if (h < 0.02) return;
        const done = b.tasks.reduce((s, k) => s + this.progress(k, now) * k.mb, 0) / b.total;
        // waiting data is translucent; processed data fills it with solid colour
        if (done < 1) this.box(b.x, b.y, h * done, b.s, b.s, h * (1 - done), col, 0.32);
        if (done > 0) this.box(b.x, b.y, 0, b.s, b.s, h * done, col);
      });

      if (withServers && now < run.mapEnd + 0.01 && now > 0) {
        const N = this.small ? 60 : 130, cycles = 3.2;
        for (let i = 0; i < N; i++) {
          const s = src[i % n];
          if (run.cfg.broadcast) {
            this.comet([0, 0, 6], [s[0], s[1], 1.5], (now / run.mapEnd * cycles + noise(i)) % 1, 0.6, t.data, 5);
            continue;
          }
          const pos = now / run.mapEnd * cycles + noise(i) - 1;
          if (pos < 0 || pos > cycles - 1) continue;
          const pick = noise(i * 7 + Math.floor(pos) * 131), bi = this.weights.findIndex((w) => w >= pick);
          const b = this.towers[bi < 0 ? 0 : bi];
          this.comet([s[0], s[1], 1.6], [b.x, b.y, H(b.mb) * fill], pos % 1, 2.6, b.hot && !this.blind ? t.hot : t.data, this.small ? 5 : 7);
        }
      }
      if (run.failed) { if (now >= run.total) this.label('Out of memory', this.w / 2, top * 0.45, true); return; }
      const big = this.towers.reduce((a, b) => (b.mb > a.mb ? b : a));
      if (fill > 0.35) {
        const q = this.p(big.x, big.y, H(big.mb) * fill);
        this.label((big.hot && !this.blind ? 'Hot key: ' : 'Largest: ') + fmtMB(big.mb), q[0], q[1] - 16, true);
      }
      const what = run.cfg.broadcast ? ' file splits' : ' partitions';
      this.label(run.work.length + what + (this.per > 1 ? ` (${this.per} per tower)` : ''), this.w / 2, top - 8);
    }

    tanks(top) {
      const run = this.run, t = this.t, n = run.cfg.executors, now = this.now;
      const cols = n > 3 ? Math.ceil(n / 2) : n, rows = Math.ceil(n / cols);
      this.fit(7.4, 4.2, 0, 6, this.w, top - 14);
      this.floor(5.2);
      const order = [];
      for (let i = 0; i < n; i++) order.push({ i, x: (i % cols - (cols - 1) / 2) * 4.4, y: (Math.floor(i / cols) - (rows - 1) / 2) * 5.2 });
      order.sort((a, b) => this.depth(a.x, a.y) - this.depth(b.x, b.y));
      let spilled = 0;
      order.forEach(({ i, x, y }) => {
        let used = 0, disk = 0, active = false, mapping = false;
        for (let s = i * 4; s < i * 4 + 4; s++) this.lanes[s].forEach((k) => {
          if (k.start > now) return;
          const u = this.progress(k, now), need = k.mb * SparkModel.K.expand;
          if (u < 1) { used += Math.min(run.perTask, need * Math.min(1, u * 2.2)); mapping = mapping || k.kind === 'map'; active = active || (k.spill > 0 && u > 0.2); }
          disk += k.spill * clamp((u - 0.2) / 0.8);
        });
        spilled += disk;
        const level = clamp(used / (run.perTask * 4)), S = 2.2, TH = 4;
        const dx = x, dy = y + 1.9, dh = 0.25 + 1.9 * Math.sqrt(disk / this.shared.maxDisk);
        const tank = () => {
          this.edges(x, y, 0, S, S, TH, 0.28);
          if (level > 0.01) this.box(x, y, 0.05, S * 0.94, S * 0.94, (TH - 0.1) * level, active ? t.spill : mapping ? t.map : t.data, 0.88);
          this.edges(x, y, 0, S, S, TH, 0.5);
        };
        const drive = () => {
          this.box(dx, dy, 0, 1.9, 1.2, 0.25, t.server);
          if (disk > 0) this.box(dx, dy, 0.25, 1.7, 1, dh - 0.25, t.spill);
          if (active) for (let j = 0; j < 9; j++) {
            const u = (now / this.shared.total * 30 + j / 9) % 1;
            this.comet([x + (noise(j) - 0.5) * 1.4, y + 1.1, TH], [dx + (noise(j) - 0.5) * 1.2, dy, dh], u, 0.5, t.spill, this.small ? 5 : 7);
          }
        };
        if (this.depth(0, 1) > 0) { tank(); drive(); } else { drive(); tank(); }
      });
      if (run.failed && now >= run.total) this.label('Out of memory', this.w / 2, top * 0.45, true);
      else this.label(spilled > 0 ? fmtMB(spilled) + ' spilled to disk' : 'Nothing spilled', this.w / 2, top - 8, true);
    }

    ring(top) {
      const run = this.run, t = this.t, n = run.cfg.executors, now = this.now, g = this.g, bc = run.cfg.broadcast;
      this.fit(8, 2.6, 0, 4, this.w, top - 12);
      this.floor(5.7);
      const at = Array.from({ length: n }, (_, i) => { const a = i / n * Math.PI * 2 + 0.4; return [Math.cos(a) * 4.7, Math.sin(a) * 4.7]; });
      const links = [];
      if (bc) at.forEach((b) => links.push([[0, 0], b]));
      else at.forEach((a, i) => at.forEach((b, j) => i !== j && links.push([a, b])));
      const live = now > 0 && now < run.mapEnd, lift = bc ? 1.2 : 2.2;
      g.lineWidth = bc ? 2 : 1.2;
      links.forEach(([a, b]) => {
        g.beginPath();
        for (let s = 0; s <= 14; s++) {
          const u = s / 14, q = this.p(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, 1.4 + Math.sin(u * Math.PI) * lift);
          s ? g.lineTo(...q) : g.moveTo(...q);
        }
        g.strokeStyle = t.data; g.globalAlpha = live ? 0.5 : 0.22; g.stroke(); g.globalAlpha = 1;
      });
      const items = at.map((a, i) => ({ d: this.depth(...a), f: () => this.server(a[0], a[1], i, 1.8) }));
      if (bc) items.push({ d: 0, f: () => this.box(0, 0, 0, 1.3, 1.3, 1.3, run.failed && now >= run.total ? t.hot : t.data) });
      items.sort((a, b) => a.d - b.d).forEach((i) => i.f());
      if (live) links.forEach(([a, b], li) => {
        const N = bc ? 5 : (this.small ? 3 : 5);
        for (let j = 0; j < N; j++)
          this.comet([a[0], a[1], 1.4], [b[0], b[1], 1.4], (now / run.mapEnd * (bc ? 2 : 4) + j / N + noise(li)) % 1, lift,
            !bc && noise(li * 9 + j) < run.cfg.hot / 100 ? t.hot : t.data, this.small ? 6 : 8);
      });
      if (bc) { const q = this.p(0, 0, 1.3); this.label('Small table', q[0], q[1] - 16); }
      this.label(run.failed && now >= run.total ? 'Out of memory' : fmtMB(run.moved * clamp(now / run.mapEnd)) + ' sent over the network', this.w / 2, top - 8, true);
    }

    timeline(y0, h) {
      const g = this.g, t = this.t, run = this.run, left = this.small ? 34 : 52, right = 12, axis = 18;
      const w = this.w - left - right, X = (s) => left + s / this.shared.total * w;
      const gap = 4, n = run.cfg.executors, lh = (h - axis - gap * n) / run.slots;
      this.tl = { y0, left, w, gap, lh, h: h - axis };
      g.font = '500 11px Inter, sans-serif'; g.textBaseline = 'middle';
      this.lanes.forEach((lane, s) => {
        const y = y0 + s * lh + Math.floor(s / 4) * gap, bh = Math.max(1, lh - 1);
        if (s % 4 === 0) { g.fillStyle = t.muted; g.textAlign = 'left'; g.fillText((this.small ? 'E' : 'Exec ') + (s / 4 + 1), 8, y + lh * 2); }
        g.fillStyle = t.floor; g.fillRect(left, y, w, bh);
        lane.forEach((k) => {
          if (k.start >= this.now) return;
          const a = X(k.start), e = X(Math.min(k.end, this.now)), split = X(k.end - k.spillTime);
          const wide = X(k.end) - a > 4 ? 1 : 0;
          g.fillStyle = k.kind === 'map' ? t.map : k.hot && !this.blind ? t.hot : t.data;
          g.fillRect(a, y, Math.max(0.5, Math.min(e, split) - a - (k.spill ? 0 : wide)), bh);
          if (k.spill && e > split) { g.fillStyle = t.spill; g.fillRect(split, y, Math.max(0.5, e - split - wide), bh); }
        });
      });
      g.fillStyle = t.muted; g.textAlign = 'center';
      const raw = this.shared.total / (this.small ? 3 : 5), step = [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 300, 600, 900, 1800, 3600].find((s) => s >= raw) || 7200;
      for (let s = 0; X(s) < this.w - 24; s += step) g.fillText(s ? (s % 60 ? (s > 60 ? fmtS(s) : s + 's') : s / 60 + 'm') : '0', X(s), y0 + h - 7);
      g.fillStyle = t.heading; g.globalAlpha = 0.8; g.fillRect(X(this.now), y0 - 2, 1.5, h - axis); g.globalAlpha = 1;
    }

    /* What is under the pointer? */
    hit(x, y) {
      const L = this.tl; if (!L || !this.run) return null;
      if (y >= L.y0 && y < L.y0 + L.h && x >= L.left) {
        const e = Math.floor((y - L.y0) / (L.lh * 4 + L.gap)), s = e * 4 + Math.floor((y - L.y0 - e * (L.lh * 4 + L.gap)) / L.lh);
        const at = (x - L.left) / L.w * this.shared.total;
        const k = (this.lanes[clamp(s, 0, this.lanes.length - 1)] || []).find((q) => q.start <= at && q.end > at && q.start < this.now);
        return k ? { title: fmtS(k.dur), text: `${{ map: 'Map task', reduce: 'Reduce task', join: 'Scan and join task' }[k.kind]}${k.hot && !this.blind ? ', hot key' : ''}\nRead ${fmtMB(k.mb)}${k.spill ? '\nSpilled ' + fmtMB(k.spill) : ''}` } : null;
      }
      if (this.view !== 'skew' && this.view !== 'partitions') return null;
      const H = (mb) => 0.12 + 5.6 * Math.sqrt(mb / this.shared.maxMB);
      const inside = this.towers.filter((b) => {
        const lo = this.p(b.x, b.y, 0), hi = this.p(b.x, b.y, H(b.mb)), r = Math.max(6, b.s * this.k * 0.6);
        return Math.abs(x - lo[0]) < r && y < lo[1] + r * SP && y > hi[1] - r * SP;
      }).sort((a, b) => this.depth(b.x, b.y) - this.depth(a.x, a.y))[0];
      return inside ? { title: fmtMB(inside.mb), text: (inside.tasks.length > 1 ? `Largest of ${inside.tasks.length} partitions` : 'One partition') + (inside.hot && !this.blind ? ', holds the hot key' : '') + `\nTakes ${fmtS(inside.top.dur)}` } : null;
    }
  }
  /* Canvas colours for the current light or dark theme */
  function theme() {
    const c = getComputedStyle(document.documentElement), v = (n) => c.getPropertyValue(n).trim();
    const light = document.documentElement.dataset.theme === 'light';
    return { data: v('--v-data'), hot: v('--v-hot'), spill: v('--v-spill'), map: v('--v-map'), server: v('--v-server'), floor: v('--v-floor'), glow: v('--v-glow') === '1',
      text: v('--text'), muted: v('--text-muted'), heading: light ? '#2C3E50' : '#FFFFFF', panel: light ? '#FFFFFF' : '#1B2733' };
  }
  window.SparkScene = { Scene, fmtMB, fmtS, YAW, theme };
})();
