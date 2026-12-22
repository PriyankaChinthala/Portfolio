/* "Diagnose this job": show a slow job, let the visitor pick a fix, race it. */
(function () {
  const $ = (id) => document.getElementById(id);
  const { simulate } = SparkModel, { Scene, fmtMB, fmtS } = SparkScene, CASES = SparkCases;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const scenes = { before: new Scene($('canvas-before')), after: new Scene($('canvas-after')) };
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  let i = 0, results = [], runs = {}, shared, now = 0, playing = false, last = 0, frame = 0, seconds = 7, answered = false;

  const live = () => (answered ? ['before', 'after'] : ['before']);
  function setup() {
    const all = live().map((k) => runs[k]);
    shared = { total: Math.max(...all.map((r) => r.total)), maxMB: Math.max(...all.flatMap((r) => r.work.map((t) => t.mb))),
      maxDisk: Math.max(1, ...all.map((r) => r.spill / r.cfg.executors * 1.3)) };
    live().forEach((k) => { scenes[k].resize(); scenes[k].load(runs[k], CASES[i].view, shared, !answered); });
  }
  function render() {
    live().forEach((k) => {
      const r = runs[k], t = Math.min(now, r.total), over = now >= r.total;
      scenes[k].draw(t); $('clock-' + k).textContent = fmtS(t);
      $('state-' + k).textContent = over ? (r.failed ? 'Failed' : 'Finished') : 'Running';
      $('lane-' + k).classList.toggle('done', over && !r.failed); $('lane-' + k).classList.toggle('failed', over && !!r.failed);
    });
  }
  const request = () => { if (!frame) frame = requestAnimationFrame(tick); };
  function tick(ts) {
    frame = 0;
    if (playing) {
      const dt = Math.min(0.05, last ? (ts - last) / 1000 : 0); last = ts;
      now = Math.min(shared.total, now + dt * shared.total / seconds);
      if (now >= shared.total) playing = false;
    }
    render(); if (playing) request();
  }
  function play() { now = reduce ? shared.total : 0; playing = !reduce; last = 0; request(); }

  function clues(r, job) {
    const m = r.metrics;
    return [['Typical task', fmtS(m.duration[2])], ['Slowest task', fmtS(m.duration[4])], ['Shuffle partitions', String(job.partitions)],
      ['Spilled to disk', fmtMB(r.spill)], ['Small table', fmtMB(job.dimMB)], ['Executors', `${job.executors} × 4 cores, ${job.memGB} GB`]];
  }
  function dots() {
    $('progress').replaceChildren(...CASES.map((c, n) => {
      const d = el('li', results[n] == null ? String(n + 1) : results[n] ? '✓' : '✗', n === i ? 'now' : '');
      d.setAttribute('aria-label', `Case ${n + 1}${results[n] == null ? '' : results[n] ? ', correct' : ', incorrect'}`); return d;
    }));
  }
  function open(n) {
    i = n; answered = false; seconds = 7;
    const c = CASES[i]; runs = { before: simulate(c.job) };
    $('case-no').textContent = `Case ${i + 1} of ${CASES.length}`; $('case-title').textContent = c.title; $('case-brief').textContent = c.brief;
    $('clues').replaceChildren(...clues(runs.before, c.job).flatMap(([k, v]) => { const d = el('div'); d.append(el('dt', k), el('dd', v)); return [d]; }));
    $('options').replaceChildren(...c.options.map((o) => { const b = el('button', o.text, 'option'); b.type = 'button'; b.addEventListener('click', () => answer(o)); return b; }));
    $('ask').hidden = false; $('lane-after').hidden = true; $('outcome').hidden = true; $('final').hidden = true; $('case').hidden = false;
    dots(); setup(); play();
  }
  function answer(o) {
    const c = CASES[i]; answered = true; seconds = 8; results[i] = !!o.right;
    runs.after = simulate({ ...c.job, ...o.set });
    $('ask').hidden = true; $('lane-after').hidden = false; $('after-name').textContent = o.text;
    const a = runs.after, b = runs.before, right = c.options.find((x) => x.right);
    $('outcome').hidden = false; $('outcome').className = 'outcome ' + (o.right ? 'yes' : 'no');
    $('result').textContent = o.right ? `Correct. ${fmtS(b.total)} becomes ${fmtS(a.total)}.`
      : a.failed ? 'Not this one. The job crashes.'
        : a.total > b.total * 1.02 ? `Not this one. It gets slower: ${fmtS(a.total)} instead of ${fmtS(b.total)}.`
          : a.total > b.total * 0.98 ? 'Not this one. It makes almost no difference.' : `Not the best fix. It only gets down to ${fmtS(a.total)}.`;
    $('why').textContent = o.why;
    $('better').hidden = !!o.right;
    if (!o.right) $('better').textContent = `Best fix: ${right.text.charAt(0).toLowerCase() + right.text.slice(1)} (${fmtS(simulate({ ...c.job, ...right.set }).total)}). ${right.why}`;
    $('learn').href = 'spark-troubleshooting.html#' + c.link;
    $('next').textContent = i + 1 < CASES.length ? 'Next case' : 'See my score';
    dots(); setup(); play();
    $('race').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    $('result').focus({ preventScroll: true });
  }
  function finish() {
    const s = results.filter(Boolean).length, n = CASES.length;
    $('case').hidden = true; $('final').hidden = false; playing = false;
    $('score').textContent = `You diagnosed ${s} of ${n}`;
    $('score-note').textContent = s === n ? 'A clean sweep. You read task metrics the way a tuning engineer does.'
      : s >= n / 2 ? 'Solid instincts. The guide covers the ones that got away.' : 'These are tricky on purpose. The guide walks through each problem step by step.';
    $('score').focus();
  }
  $('next').addEventListener('click', () => {
    if (i + 1 >= CASES.length) { finish(); return; }
    open(i + 1); $('case').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); $('case-title').focus({ preventScroll: true });
  });
  $('replay').addEventListener('click', play);
  $('again').addEventListener('click', () => { results = []; open(0); scrollTo(0, 0); });
  $('share').addEventListener('click', async () => {
    const text = `I diagnosed ${results.filter(Boolean).length} of ${CASES.length} slow Spark jobs. Can you beat that?`, url = location.href.split('#')[0];
    try {
      if (navigator.share) await navigator.share({ text, url });
      else { await navigator.clipboard.writeText(text + ' ' + url); $('share').textContent = 'Copied'; setTimeout(() => { $('share').textContent = 'Share my score'; }, 1800); }
    } catch (e) { /* the visitor closed the share sheet */ }
  });

  const paint = () => { const t = SparkScene.theme(); Object.values(scenes).forEach((s) => s.theme(t)); };
  paint(); document.addEventListener('themechange', () => { paint(); request(); });
  Object.values(scenes).forEach((sc) => {
    let drag = null;
    sc.c.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, yaw: sc.yaw }; sc.c.setPointerCapture(e.pointerId); });
    sc.c.addEventListener('pointermove', (e) => { if (drag) { Object.values(scenes).forEach((s) => { s.yaw = drag.yaw - (e.clientX - drag.x) * 0.008; }); request(); } });
    ['pointerup', 'pointercancel'].forEach((n) => sc.c.addEventListener(n, () => { drag = null; }));
  });
  open(0);
  new ResizeObserver(() => { live().forEach((k) => scenes[k].resize()); request(); }).observe($('race'));
  if (document.fonts) document.fonts.ready.then(request);
})();
