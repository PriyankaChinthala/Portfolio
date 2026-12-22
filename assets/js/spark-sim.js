/* Page controller: tabs, controls, playback, results. */
(function () {
  const $ = (id) => document.getElementById(id);
  const { simulate, sweep, K } = SparkModel, { Scene, fmtMB, fmtS } = SparkScene;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const PLAY_SECONDS = 14, P_MIN = 8, P_MAX = 2000;

  const COMMON = { dataGB: 60, hot: 0, dimMB: 2000, executors: 4, basePartitions: 200, partitions: 200, baseMemGB: 16, memGB: 16, salt: false, aqe: false, broadcast: false };
  const TABS = {
    skew: { set: { hot: 30, salt: true }, show: ['dataGB', 'hot', 'executors'],
      story: 'One customer has far more events than the rest, and Spark sends every row for a key to the same task. One core grinds through that key while the others sit idle.' },
    partitions: { set: { dataGB: 40, basePartitions: 12, partitions: 320 }, show: ['dataGB', 'basePartitions', 'partitions'],
      story: 'Too few partitions means huge tasks that overflow memory. Too many means thousands of tiny tasks, each with its own start-up cost. The best setting is in between.' },
    spill: { set: { dataGB: 80, baseMemGB: 4 }, show: ['dataGB', 'baseMemGB', 'memGB'],
      story: 'Each running task gets a share of executor memory. When its data does not fit, Spark writes the overflow to disk and reads it back later, which slows the task down.' },
    joins: { set: { hot: 10, dimMB: 300, broadcast: true }, show: ['dataGB', 'dimMB', 'executors'],
      story: 'A shuffle join sends both tables across the network. If one table is small, Spark can copy it to every executor instead, and the large table never moves.' }
  };
  const RANGES = ['dataGB', 'hot', 'dimMB', 'executors', 'basePartitions', 'partitions', 'baseMemGB', 'memGB'];
  const FIXES = ['salt', 'aqe', 'broadcast'];

  // log-scaled sliders: 0..100 <-> value
  const LOG = { basePartitions: [P_MIN, P_MAX], partitions: [P_MIN, P_MAX], dimMB: [20, 8000] };
  const round2 = (v) => { const m = Math.pow(10, Math.max(0, Math.floor(Math.log10(v)) - 1)); return Math.round(v / m) * m; };
  const toVal = (id, x) => LOG[id] ? round2(LOG[id][0] * Math.pow(LOG[id][1] / LOG[id][0], x / 100)) : +x;
  const toPos = (id, v) => LOG[id] ? Math.log(v / LOG[id][0]) / Math.log(LOG[id][1] / LOG[id][0]) * 100 : v;
  const show = { dataGB: (v) => v + ' GB', hot: (v) => v + '%', dimMB: fmtMB, baseMemGB: (v) => v + ' GB', memGB: (v) => v + ' GB' };

  let tab, state, runs, shared, now = 0, playing = false, speed = 1, last = 0, frame = 0, visible = true;
  const scenes = { before: new Scene($('canvas-before')), after: new Scene($('canvas-after')) };
  const each = (f) => ['before', 'after'].forEach((s) => f(scenes[s], s));

  function readTheme() {
    const c = getComputedStyle(document.documentElement), v = (n) => c.getPropertyValue(n).trim();
    const light = document.documentElement.dataset.theme === 'light';
    const t = { data: v('--v-data'), hot: v('--v-hot'), spill: v('--v-spill'), map: v('--v-map'), server: v('--v-server'), floor: v('--v-floor'), glow: v('--v-glow') === '1',
      text: v('--text'), muted: v('--text-muted'), heading: light ? '#2C3E50' : '#FFFFFF', panel: light ? '#FFFFFF' : '#1B2733' };
    each((s) => s.theme(t));
  }

  function compute() {
    const s = state, work = { dataGB: s.dataGB, hot: s.hot, dimMB: s.dimMB, executors: s.executors };
    runs = {
      before: simulate({ ...work, partitions: s.basePartitions, memGB: s.baseMemGB, salt: false, aqe: false, broadcast: false }),
      after: simulate({ ...work, partitions: s.partitions, memGB: s.memGB, salt: s.salt, aqe: s.aqe, broadcast: s.broadcast })
    };
    const all = [runs.before, runs.after];
    shared = {
      total: Math.max(...all.map((r) => r.total)),
      maxMB: Math.max(...all.flatMap((r) => r.work.map((t) => t.mb))),
      maxDisk: Math.max(1, ...all.map((r) => r.spill / r.cfg.executors * 1.3))
    };
    each((sc, k) => sc.load(runs[k], tab, shared));
    results();
  }

  /* ---- results ---- */
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };

  function verdict() {
    const { before: b, after: a } = runs;
    if (a.failed) return `The tuned job crashes. Broadcasting ${fmtMB(state.dimMB)} needs more memory than an executor has.`;
    const ratio = b.total / a.total;
    if (ratio < 0.97) return `These settings make the job slower: ${fmtS(a.total)} instead of ${fmtS(b.total)}.`;
    if (ratio < 1.05) return `No real difference. ${state.salt && !state.hot ? 'Salting only helps when there is a hot key.' : 'These settings do not address what is slowing this job.'}`;
    return `The tuned job finishes ${ratio.toFixed(1)}× faster: ${fmtS(a.total)} instead of ${fmtS(b.total)}.`;
  }

  function results() {
    const { before: b, after: a } = runs;
    $('verdict').textContent = verdict();
    const max = (r) => r.failed ? 'none' : fmtS(r.metrics.duration[4]);
    $('tiles').replaceChildren(...[
      ['Total runtime', fmtS(b.total), a.failed ? 'Failed' : fmtS(a.total)],
      ['Slowest task', max(b), max(a)],
      ['Spilled to disk', fmtMB(b.spill), fmtMB(a.spill)],
      ['Sent over network', fmtMB(b.moved), fmtMB(a.moved)]
    ].map(([name, x, y]) => { const t = el('div', null, 'tile'); t.append(el('span', name), el('strong', y), el('span', 'Untuned: ' + x)); return t; }));

    const table = el('table'), hr = el('tr');
    ['Metric', 'Job', 'Min', '25th', 'Median', '75th', 'Max'].forEach((h) => { const th = el('th', h); th.scope = 'col'; hr.append(th); });
    const thead = el('thead'); thead.append(hr);
    const tbody = el('tbody');
    [['Duration', 'duration', fmtS], ['Input or shuffle read', 'size', fmtMB], ['Spill (disk)', 'spill', fmtMB]].forEach(([name, key, f]) =>
      [['Untuned', b], ['Tuned', a]].forEach(([job, r]) => {
        const tr = el('tr'), th = el('th', name); th.scope = 'row';
        tr.append(th, el('td', job), ...r.metrics[key].map((v) => el('td', r.failed ? '–' : f(v)))); tbody.append(tr);
      }));
    table.append(thead, tbody); $('metrics').replaceChildren(table);
    $('code').textContent = code();
    $('curve-wrap').hidden = tab !== 'partitions' || state.broadcast;
    if (!$('curve-wrap').hidden) curve();
    legend();
  }

  function legend() {
    const all = [...runs.before.work, ...runs.after.work], items = [];
    items.push(['--v-map', 'Map task'], ['--v-data', 'Reduce or join work']);
    if (all.some((t) => t.hot)) items.push(['--v-hot', 'Contains the hot key']);
    if (all.some((t) => t.spill)) items.push(['--v-spill', 'Spilling to disk']);
    $('legend').replaceChildren(...items.map(([c, t]) => { const li = el('li'), i = el('i'); i.style.background = `var(${c})`; li.append(i, t); return li; }));
    if (tab === 'skew' || tab === 'partitions') $('legend').append(el('li', 'Tower height = partition size (square-root scale)'));
  }

  function curve() {
    const W = Math.max(320, $('curve-wrap').clientWidth - 34), H = 230, L = 60, R = 16, T = 34, B = 40;
    const a = runs.after, pts = sweep(a.cfg, P_MIN, P_MAX, 40), b = runs.before;
    const top = Math.max(...pts.map((p) => p.total), b.total) * 1.05;
    const x = (p) => L + Math.log(p / P_MIN) / Math.log(P_MAX / P_MIN) * (W - L - R), y = (s) => T + (1 - s / top) * (H - T - B);
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Runtime by partition count. Tuned: ${state.partitions} partitions, ${fmtS(a.total)}. Untuned: ${state.basePartitions} partitions, ${fmtS(b.total)}.`);
    const add = (n, at, text) => { const e = document.createElementNS(NS, n); for (const k in at) e.setAttribute(k, at[k]); if (text) e.textContent = text; svg.append(e); return e; };
    [0, 0.5, 1].forEach((f) => { const v = top / 1.05 * f; add('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--border)' }); add('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, f ? fmtS(Math.round(v)) : '0'); });
    [8, 32, 128, 500, 2000].forEach((p) => add('text', { x: x(p), y: H - 20, 'text-anchor': p === 2000 ? 'end' : 'middle' }, p));
    add('text', { x: (L + W - R) / 2, y: H - 3, 'text-anchor': 'middle' }, 'Shuffle partitions (log scale)');
    add('path', { d: pts.map((p, i) => (i ? 'L' : 'M') + x(p.p).toFixed(1) + ' ' + y(p.total).toFixed(1)).join(''), fill: 'none', stroke: 'var(--v-data)', 'stroke-width': 2, 'stroke-linejoin': 'round' });
    const mark = (p, s, name, fill, up) => {
      add('circle', { cx: x(p), cy: y(s), r: 6, fill, stroke: 'var(--surface-solid)', 'stroke-width': 2 });
      const px = x(p), end = px > W - 130; add('text', { class: 'strong', x: up ? px + (end ? -10 : 10) : px, y: y(s) + (up ? -10 : 22), 'text-anchor': end ? 'end' : up || px < 110 ? 'start' : 'middle' }, `${name}: ${fmtS(s)}`);
    };
    mark(state.basePartitions, b.total, 'Untuned', 'var(--v-map)', true);
    mark(state.partitions, a.total, 'Tuned', 'var(--v-data)', false);
    const hair = add('line', { y1: T, y2: H - B, stroke: 'var(--text-muted)', visibility: 'hidden' });
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect(), px = (e.clientX - r.left) * W / r.width;
      const p = pts.reduce((m, q) => (Math.abs(x(q.p) - px) < Math.abs(x(m.p) - px) ? q : m));
      hair.setAttribute('x1', x(p.p)); hair.setAttribute('x2', x(p.p)); hair.setAttribute('visibility', 'visible');
      tip(e, { title: fmtS(p.total), text: p.p + ' partitions' });
    });
    svg.addEventListener('pointerleave', () => { hair.setAttribute('visibility', 'hidden'); tip(); });
    $('curve').replaceChildren(svg);
  }

  function code() {
    const s = state, salt = s.salt && !s.broadcast, out = ['from pyspark.sql import SparkSession, functions as F', ''];
    out.push('spark = (', '    SparkSession.builder.appName("events_join")',
      `    .config("spark.executor.instances", "${s.executors}")`, `    .config("spark.executor.cores", "${K.cores}")`,
      `    .config("spark.executor.memory", "${s.memGB}g")`, `    .config("spark.sql.shuffle.partitions", "${s.partitions}")`,
      `    .config("spark.sql.adaptive.enabled", "${s.aqe}")`);
    if (s.aqe) out.push('    .config("spark.sql.adaptive.skewJoin.enabled", "true")', '    .config("spark.sql.adaptive.advisoryPartitionSizeInBytes", "64MB")',
      '    # respect the 64 MB target when merging small partitions', '    .config("spark.sql.adaptive.coalescePartitions.parallelismFirst", "false")');
    out.push('    .getOrCreate()', ')', '', `events = spark.read.parquet("events/")        # ${s.dataGB} GB`, `customers = spark.read.parquet("customers/")  # ${fmtMB(s.dimMB)}`, '');
    if (s.broadcast) out.push('# Copy the small table to every executor: no shuffle', 'result = events.join(F.broadcast(customers), "customer_id")');
    else if (salt) out.push(`SALT = ${K.salt}`, 'HOT_KEY = "C-1001"  # find it with groupBy("customer_id").count()', 'is_hot = F.col("customer_id") == HOT_KEY', '',
      '# Spread the hot key over 16 salts; every other row gets salt 0',
      'events = events.withColumn(', '    "salt",', '    F.when(is_hot, F.expr(f"pmod(xxhash64(event_id), {SALT})").cast("int")).otherwise(0),', ')',
      '# Repeat the matching customer row once per salt',
      'customers = customers.withColumn(', '    "salt",', '    F.explode(', '        F.when(is_hot, F.sequence(F.lit(0), F.lit(SALT - 1))).otherwise(F.array(F.lit(0)))', '    ),', ')', '',
      'result = events.join(customers, ["customer_id", "salt"]).drop("salt")');
    else out.push('result = events.join(customers, "customer_id")');
    out.push('', 'result.write.mode("overwrite").parquet("events_enriched/")');
    return out.join('\n');
  }

  /* ---- playback ---- */
  function render() {
    each((sc, k) => {
      const r = runs[k], t = Math.min(now, r.total), over = now >= r.total;
      sc.draw(t);
      $('clock-' + k).textContent = fmtS(t);
      $('lane-' + k).classList.toggle('done', over && !r.failed);
      $('lane-' + k).classList.toggle('failed', over && !!r.failed);
      const hotLeft = r.work.length && r.tasks.filter((x) => x.end > t).length;
      const st = over ? (r.failed ? 'Failed' : 'Finished') : now <= 0 ? 'Ready' : t < r.mapEnd ? (r.cfg.broadcast ? 'Broadcasting' : 'Shuffling') : hotLeft === 1 ? 'Waiting on 1 task' : `${hotLeft} tasks left`;
      if ($('state-' + k).textContent !== st) $('state-' + k).textContent = st;
    });
    $('scrub').value = Math.round(now / shared.total * 1000);
    $('scrub').setAttribute('aria-valuetext', fmtS(now));
    const label = playing ? 'Pause' : now >= shared.total ? 'Replay' : 'Play';
    if ($('play').textContent !== label) $('play').textContent = label;
  }
  // idle pages draw nothing: a frame is requested only while playing or after a change
  function request() { if (!frame) frame = requestAnimationFrame(tick); }
  function tick(ts) {
    frame = 0;
    if (playing) {
      const dt = Math.min(0.05, last ? (ts - last) / 1000 : 0); last = ts;
      now = Math.min(shared.total, now + dt * speed * shared.total / PLAY_SECONDS);
      if (!dragging) each((s) => { s.yaw += dt * 0.022; });
      if (now >= shared.total) playing = false;
    }
    render();
    if (playing && visible) request();
  }
  function play() { if (now >= shared.total) now = 0; playing = true; last = 0; request(); }
  function restart() { now = reduce ? shared.total : 0; if (reduce) request(); else { playing = false; play(); } }

  /* ---- controls ---- */
  function sync() {
    RANGES.forEach((id) => { $(id).value = toPos(id, state[id]); label(id); });
    FIXES.forEach((id) => { $(id).checked = state[id]; });
  }
  function label(id) { const t = (show[id] || String)(state[id]); $(id + '-out').textContent = t; $(id).setAttribute('aria-valuetext', t); }

  function select(name, autoplay = true) {
    tab = name; state = { ...COMMON, ...TABS[name].set };
    document.querySelectorAll('.sim-tabs button').forEach((b) => { const on = b.dataset.tab === name; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
    $('sim-panel').setAttribute('aria-labelledby', 'tab-' + name);
    $('story').textContent = TABS[name].story;
    RANGES.forEach((id) => $(TABS[name].show.includes(id) ? 'primary' : 'secondary').append($(id).closest('.ctl')));
    each((s) => { s.yaw = SparkScene.YAW - (name === 'spill' ? 0.3 : 0.12); });
    sync(); compute();
    if (autoplay) restart(); else { now = 0; playing = false; request(); }
  }

  const tabs = [...document.querySelectorAll('.sim-tabs button')];
  tabs.forEach((b, i) => {
    b.addEventListener('click', () => { history.replaceState(null, '', '#' + b.dataset.tab); select(b.dataset.tab); });
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return;
      e.preventDefault(); const n = tabs[(i + d + tabs.length) % tabs.length]; n.focus(); n.click();
    });
  });
  RANGES.forEach((id) => {
    // while dragging, preview the finished result; replay on release
    $(id).addEventListener('input', () => { state[id] = toVal(id, $(id).value); label(id); compute(); playing = false; now = shared.total; request(); });
    $(id).addEventListener('change', restart);
  });
  FIXES.forEach((id) => $(id).addEventListener('change', () => { state[id] = $(id).checked; compute(); restart(); }));
  $('play').addEventListener('click', () => { if (playing) { playing = false; request(); } else play(); });
  $('scrub').addEventListener('input', () => { playing = false; now = $('scrub').value / 1000 * shared.total; request(); });
  document.querySelectorAll('[data-speed]').forEach((b) => b.addEventListener('click', () => {
    speed = +b.dataset.speed; document.querySelectorAll('[data-speed]').forEach((x) => x.setAttribute('aria-pressed', x === b));
  }));
  $('copy').addEventListener('click', async () => {
    let ok = true; try { await navigator.clipboard.writeText($('code').textContent); } catch (e) { ok = false; }
    $('copy').textContent = ok ? 'Copied' : 'Select the code to copy'; setTimeout(() => { $('copy').textContent = 'Copy code'; }, 1800);
  });

  /* ---- pointer: rotate and inspect ---- */
  let dragging = null;
  function tip(e, info) {
    const t = $('tip'); if (!info) { t.hidden = true; return; }
    t.replaceChildren(el('b', info.title), info.text); t.hidden = false;
    t.style.left = Math.max(8, Math.min(innerWidth - t.offsetWidth - 8, e.clientX + 14)) + 'px';
    t.style.top = Math.max(8, e.clientY - t.offsetHeight - 12) + 'px';
  }
  each((sc) => {
    const c = sc.c, inspect = (e) => { const r = c.getBoundingClientRect(); tip(e, sc.hit(e.clientX - r.left, e.clientY - r.top)); };
    c.addEventListener('pointerdown', (e) => { dragging = { x: e.clientX, yaw: sc.yaw }; c.setPointerCapture(e.pointerId); inspect(e); });
    c.addEventListener('pointermove', (e) => {
      if (!dragging) { inspect(e); return; }
      if (Math.abs(e.clientX - dragging.x) < 4) return;
      tip(); const yaw = dragging.yaw - (e.clientX - dragging.x) * 0.008;
      each((s) => { s.yaw = yaw; }); request(); // both scenes turn together so they stay comparable
    });
    ['pointerup', 'pointercancel'].forEach((n) => c.addEventListener(n, () => { dragging = null; }));
    c.addEventListener('pointerleave', () => { if (!dragging) tip(); });
  });
  addEventListener('scroll', () => tip(), { passive: true });

  /* ---- start ---- */
  readTheme();
  const wanted = () => TABS[location.hash.slice(1)] ? location.hash.slice(1) : 'skew';
  each((s) => s.resize());
  select(wanted(), false);
  addEventListener('hashchange', () => select(wanted()));
  document.addEventListener('themechange', () => { readTheme(); request(); });
  new ResizeObserver(() => { each((s) => s.resize()); if (tab === 'partitions' && !$('curve-wrap').hidden) curve(); request(); }).observe(document.querySelector('.race'));
  if (document.fonts) document.fonts.ready.then(request);
  let first = true;
  new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (e.intersectionRatio >= 0.4 && first) { first = false; if (now === 0) restart(); } // auto-play once, when first seen
    else if (visible && playing) { last = 0; request(); }
  }, { threshold: [0, 0.4] }).observe(document.querySelector('.race'));
})();
