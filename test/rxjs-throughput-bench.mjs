// Run against APF build(s). Example: node test/rxjs-throughput-bench.mjs ../baseline .
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const dirs = process.argv.length > 2 ? process.argv.slice(2) : ['.'];
const candidates = [];
for (const dir of dirs) {
  const local = createRequire(resolve(dir, 'package.json'));
  await import(pathToFileURL(local.resolve('@angular/compiler')));
  const { createStore } = await import(pathToFileURL(local.resolve('@adsq/angular-signal-store')));
  candidates.push({ dir, createStore });
}

const iterations = 2000;
const results = [];
for (const observers of [1, 64, 512]) {
  const samples = candidates.map(() => []);
  for (let round = 0; round < 15; round++) {
    for (let i = 0; i < candidates.length; i++) {
      const index = (round + i) % candidates.length;
      const api = candidates[index].createStore({ rows: Array.from({ length: 512 }, () => ({ n: 0 })) });
      const seen = new Uint32Array(observers);
      let checksum = 0;
      const subscriptions = Array.from(seen, (_, j) =>
        api.getObservable('rows.' + j + '.n').subscribe(value => {
          seen[j]++;
          checksum += value;
        }));
      const start = performance.now();
      for (let n = 1; n <= iterations; n++) api.setValue('rows.0.n', n);
      const ns = (performance.now() - start) * 1e6 / iterations;
      assert.equal(checksum, iterations * (iterations + 1) / 2);
      assert.equal(seen[0], iterations + 1);
      assert(seen.subarray(1).every(n => n === 1));
      for (const sub of subscriptions) sub.unsubscribe();
      api.destroy();
      if (round >= 4) samples[index].push(ns);
    }
  }
  candidates.forEach(({ dir }, i) => {
    const sorted = samples[i].sort((a, b) => a - b);
    results.push({ dir, observers, iterations, medianNs: Math.round(sorted[5]), p95Ns: Math.round(sorted[10]) });
  });
}
console.table(results);
