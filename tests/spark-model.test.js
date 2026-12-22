// Run with: node --test tests/spark-model.test.js
const test = require('node:test');
const assert = require('node:assert');
const { simulate, partitions, sweep } = require('../assets/js/spark-model.js');

const base = { dataGB: 60, hot: 30, dimMB: 2000, executors: 4, memGB: 16, partitions: 200, salt: false, aqe: false, broadcast: false };
const mb = (c) => partitions(c).reduce((s, p) => s + p.mb, 0);

test('salting and AQE never lose data', () => {
  for (const fix of [{}, { salt: true }, { aqe: true }, { salt: true, aqe: true }, { partitions: 8, salt: true }])
    assert.ok(Math.abs(mb({ ...base, ...fix }) - 60 * 1024) < 1);
});
test('salting and AQE both beat an untreated hot key', () => {
  const t = simulate(base).total;
  assert.ok(simulate({ ...base, salt: true }).total < t);
  assert.ok(simulate({ ...base, aqe: true }).total < t);
});
test('no core runs two tasks at once', () => {
  const r = simulate(base), last = {};
  [...r.tasks].sort((a, b) => a.start - b.start).forEach((t) => {
    assert.ok(t.start >= (last[t.slot] || 0) - 1e-9);
    last[t.slot] = t.end;
  });
});
test('more executor memory removes spill', () => {
  const c = { ...base, hot: 0, dataGB: 80 };
  assert.ok(simulate({ ...c, memGB: 4 }).spill > 0);
  assert.equal(simulate({ ...c, memGB: 16 }).spill, 0);
});
test('too few and too many partitions are both slower than the middle', () => {
  const s = sweep({ ...base, hot: 0, dataGB: 40 }, 8, 2000, 20).map((x) => x.total);
  const best = Math.min(...s);
  assert.ok(s[0] > best * 1.2 && s[s.length - 1] > best * 1.1);
});
test('broadcast avoids the shuffle, and fails when the table is too big', () => {
  const ok = simulate({ ...base, dimMB: 300, broadcast: true });
  assert.ok(!ok.failed && ok.moved < simulate(base).moved && ok.total < simulate(base).total);
  assert.ok(simulate({ ...base, dimMB: 8000, broadcast: true }).failed);
});
