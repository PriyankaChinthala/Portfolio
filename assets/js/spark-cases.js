/* Challenge cases. Each option is a set of changes that the cost model runs for
   real, so the result a visitor sees is simulated, not scripted. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SparkCases = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const base = { dataGB: 60, hot: 0, dimMB: 2000, executors: 4, partitions: 200, memGB: 16, salt: false, aqe: false, broadcast: false };
  return [
    { title: 'The job stuck at 199 of 200', view: 'skew', job: { ...base, hot: 35 },
      brief: 'A nightly join of events to customers. It races to 99%, then sits there for minutes.',
      options: [
        { text: 'Add two more executors', set: { executors: 6 }, why: 'The slow task runs on one core. More executors just means more idle cores.' },
        { text: 'Double executor memory', set: { memGB: 32 }, why: 'Less spill helps that one task a little, but it still has to read a third of the data alone.' },
        { text: 'Salt the join key', set: { salt: true }, right: true, why: 'One customer holds a third of the rows. Salting splits that key into 16 pieces that run in parallel.' },
        { text: 'Raise shuffle partitions to 2,000', set: { partitions: 2000 }, why: 'All rows for one key still hash to one partition, however many partitions there are.' }],
      link: 'slow-skew' },
    { title: 'Ten giant tasks', view: 'partitions', job: { ...base, partitions: 10 },
      brief: 'Someone set shuffle partitions to 10 for a small test, and the setting reached production.',
      options: [
        { text: 'Raise shuffle partitions to 400', set: { partitions: 400 }, right: true, why: 'Tasks drop from about 6 GB to about 150 MB. They fit in memory, and all 16 cores have work.' },
        { text: 'Add two more executors', set: { executors: 6 }, why: 'Ten tasks can only use ten cores. The new executors have nothing to run.' },
        { text: 'Salt the join key', set: { salt: true }, why: 'No key is hot here. Every task is equally oversized, so there is nothing to spread out.' },
        { text: 'Double executor memory', set: { memGB: 32 }, why: 'It reduces spill, but six cores still sit idle through the whole reduce stage.' }],
      link: 'slow-partitions' },
    { title: 'Two thousand tiny tasks', view: 'partitions', job: { ...base, dataGB: 10, partitions: 2000 },
      brief: 'A small 10 GB job reuses the settings from a much bigger one.',
      options: [
        { text: 'Double executor memory', set: { memGB: 32 }, why: 'Nothing is spilling. Each task handles about 5 MB, so extra memory goes unused.' },
        { text: 'Raise shuffle partitions to 4,000', set: { partitions: 4000 }, why: 'That doubles the overhead. The tasks are already too small.' },
        { text: 'Salt the join key', set: { salt: true }, why: 'There is no hot key, so salting changes nothing.' },
        { text: 'Turn on adaptive execution', set: { aqe: true }, right: true, why: 'Spark merges the tiny partitions into roughly 64 MB each, so far less time goes on starting tasks.' }],
      link: 'slow-partitions' },
    { title: 'Every task hits the disk', view: 'spill', job: { ...base, dataGB: 90, memGB: 4, dimMB: 3000 },
      brief: 'All tasks take about the same time, but the disks are busy for the whole reduce stage.',
      options: [
        { text: 'Broadcast the 2.9 GB table', set: { broadcast: true }, why: 'A 2.9 GB table grows in memory and cannot fit in a 4 GB executor, so the job crashes.' },
        { text: 'Raise executor memory to 16 GB', set: { memGB: 16 }, right: true, why: 'Each task now has room to sort its data in memory, so nothing is written to disk and read back.' },
        { text: 'Halve the shuffle partitions', set: { partitions: 100 }, why: 'Each task would get twice the data and spill even more.' },
        { text: 'Salt the join key', set: { salt: true }, why: 'The tasks are already even. Salting fixes uneven tasks, not undersized memory.' }],
      link: 'slow-spill' },
    { title: 'Moving 60 GB for a tiny lookup', view: 'joins', job: { ...base, dimMB: 100 },
      brief: 'Events are joined to a 100 MB lookup table, and the network is flooded every run.',
      options: [
        { text: 'Broadcast the lookup table', set: { broadcast: true }, right: true, why: 'Copying 100 MB to each executor means the 60 GB table never crosses the network.' },
        { text: 'Raise shuffle partitions to 800', set: { partitions: 800 }, why: 'The same 60 GB still crosses the network, just in smaller pieces.' },
        { text: 'Double executor memory', set: { memGB: 32 }, why: 'Memory is not the limit. The shuffle is.' },
        { text: 'Salt the join key', set: { salt: true }, why: 'The keys are even, and salting still shuffles both tables.' }],
      link: 'slow-join' },
    { title: 'The tempting shortcut', view: 'skew', job: { ...base, hot: 25, dimMB: 6000 },
      brief: 'One task runs far longer than the rest. A teammate says: "Just broadcast it."',
      options: [
        { text: 'Broadcast the 5.9 GB table', set: { broadcast: true }, why: 'It would avoid the skew, but the table does not fit in a 16 GB executor once it is expanded in memory.' },
        { text: 'Double executor memory', set: { memGB: 32 }, why: 'The hot task spills a little less, but it is still one task doing a quarter of the work.' },
        { text: 'Cut shuffle partitions to 50', set: { partitions: 50 }, why: 'Every partition gets bigger, and the hot one stays just as hot.' },
        { text: 'Turn on adaptive execution', set: { aqe: true }, right: true, why: 'Spark spots the oversized partition while the job runs and splits it into about 64 MB pieces.' }],
      link: 'slow-skew' }
  ];
});
