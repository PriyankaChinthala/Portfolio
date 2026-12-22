/* Simplified Spark cost model used by the simulator. Pure functions, no DOM.
   Sizes are MB, times are simulated seconds. Constants are illustrative. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SparkModel = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const K = {
    cores: 4,              // cores per executor
    split: 128,            // input split, MB
    scan: 150,             // MB/s per core: read + shuffle write
    reduce: 100,           // MB/s per core: fetch + sort + join
    probe: 300,            // MB/s per core: broadcast hash probe
    disk: 90,              // MB/s effective for a spill write + read-back
    taskOverhead: 0.12,    // s, start-up and result handling
    dispatch: 0.004,       // s, driver time to launch one task
    expand: 2.5,           // serialized -> in-memory growth
    advisory: 64,          // AQE advisory partition size
    skewFactor: 5,         // AQE: skewed if > factor x median ...
    skewMin: 256,          // ... and larger than this
    salt: 16,
    broadcastRate: 100     // MB/s: collect to driver, build, distribute
  };

  const noise = (i) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
  const sum = (a) => a.reduce((s, v) => s + v, 0);
  const quantile = (sorted, q) => sorted.length ? sorted[Math.round((sorted.length - 1) * q)] : 0;
  const median = (a) => quantile([...a].sort((x, y) => x - y), 0.5);

  const unifiedMemory = (memGB) => (memGB * 1024 - 300) * 0.6;

  /* Post-shuffle partitions, before and after salting / AQE */
  function partitions(c) {
    const total = c.dataGB * 1024, hotMB = total * c.hot / 100, n = c.partitions;
    const w = Array.from({ length: n }, (_, i) => 0.85 + 0.3 * noise(i));
    const k = (total - hotMB) / sum(w);
    let parts = w.map((v) => ({ mb: v * k, hot: false }));

    if (hotMB > 0) {
      const pieces = c.salt ? K.salt : 1;
      for (let s = 0; s < pieces; s++) {
        // each salted key hashes to its own place; collisions are possible when n is small
        const p = parts[Math.floor((0.37 + s / pieces) * n) % n];
        p.mb += hotMB / pieces;
        p.hot = true;
      }
    }
    if (c.aqe) {
      const limit = Math.max(K.skewMin, K.skewFactor * median(parts.map((p) => p.mb)));
      const split = [];
      parts.forEach((p) => {
        const k2 = p.mb > limit ? Math.ceil(p.mb / K.advisory) : 1;
        for (let i = 0; i < k2; i++) split.push({ mb: p.mb / k2, hot: p.hot });
      });
      parts = [];
      split.forEach((p) => {
        const last = parts[parts.length - 1];
        if (last && last.mb + p.mb <= K.advisory) { last.mb += p.mb; last.hot = last.hot || p.hot; }
        else parts.push({ ...p });
      });
    }
    return parts;
  }

  /* Greedy FIFO scheduling onto the first free core */
  function schedule(tasks, slots, start) {
    const free = new Array(slots).fill(start);
    tasks.forEach((t, i) => {
      let s = 0;
      for (let j = 1; j < slots; j++) if (free[j] < free[s]) s = j;
      t.slot = s;
      t.start = Math.max(free[s], start + i * K.dispatch);
      t.end = t.start + t.dur;
      free[s] = t.end;
    });
    return Math.max(start, ...free);
  }

  function simulate(c) {
    const slots = c.executors * K.cores;
    const total = c.dataGB * 1024;
    const perTask = unifiedMemory(c.memGB) / K.cores;
    const nMaps = Math.max(1, Math.ceil(total / K.split));
    const splitMB = total / nMaps;
    const r = { cfg: c, slots, perTask, tasks: [], work: [], failed: null, broadcastEnd: 0, mapEnd: 0 };

    if (c.broadcast) {
      r.broadcastEnd = 1 + c.dimMB / K.broadcastRate;
      if (c.dimMB * K.expand > unifiedMemory(c.memGB)) {
        r.failed = 'Out of memory: the broadcast table does not fit in an executor';
        r.total = r.mapEnd = r.broadcastEnd;
        r.moved = c.dimMB * c.executors;
        r.spill = 0;
        r.metrics = metrics([]);
        return r;
      }
      r.work = Array.from({ length: nMaps }, () => ({
        kind: 'join', mb: splitMB, hot: false, spill: 0, spillTime: 0,
        dur: K.taskOverhead + splitMB / K.scan + splitMB / K.probe
      }));
      r.mapEnd = r.broadcastEnd;
      r.tasks = r.work;
      r.total = schedule(r.work, slots, r.broadcastEnd);
      r.moved = c.dimMB * c.executors;
    } else {
      const maps = Array.from({ length: nMaps }, () => ({
        kind: 'map', mb: splitMB, hot: false, spill: 0, spillTime: 0, dur: K.taskOverhead + splitMB / K.scan
      }));
      r.mapEnd = schedule(maps, slots, 0);
      r.work = partitions(c).map((p) => {
        const spill = Math.max(0, p.mb * K.expand - perTask) / K.expand;
        const spillTime = spill / K.disk;
        return { kind: 'reduce', mb: p.mb, hot: p.hot, spill, spillTime,
          dur: K.taskOverhead + p.mb / K.reduce + spillTime };
      });
      r.total = schedule(r.work, slots, r.mapEnd);
      r.tasks = maps.concat(r.work);
      r.moved = total + c.dimMB;
    }
    r.spill = sum(r.work.map((t) => t.spill));
    r.metrics = metrics(r.work);
    return r;
  }

  function metrics(tasks) {
    const row = (f) => {
      const s = tasks.map(f).sort((a, b) => a - b);
      return [0, 0.25, 0.5, 0.75, 1].map((q) => quantile(s, q));
    };
    return { count: tasks.length, duration: row((t) => t.dur), size: row((t) => t.mb), spill: row((t) => t.spill) };
  }

  /* Runtime at a spread of partition counts, for the U-shaped curve */
  function sweep(c, lo, hi, steps) {
    return Array.from({ length: steps }, (_, i) => {
      const p = Math.round(lo * Math.pow(hi / lo, i / (steps - 1)));
      return { p, total: simulate({ ...c, partitions: p }).total };
    });
  }

  return { K, simulate, partitions, sweep, noise, unifiedMemory };
});
