import '@angular/compiler';
import assert from 'node:assert/strict';
import { SignalStore } from '@adsq/angular-signal-store';
import { DevService } from '@adsq/angular-signal-store/devtools';

const count = Number(process.env.READS ?? 100000);
if (!Number.isSafeInteger(count) || count < 1) throw Error('READS must be a positive integer');
const results = [];
for (const active of [false, true]) {
  const events = new DevService(), registry = new SignalStore(events);
  const prices = registry.createStore({ market: { price: 37 } }, 'quotes');
  let sample;
  events.action$.subscribe(event => { if (event?.type === 'PROXY_METRICS') sample = event.payload; });
  registry.devActivation(active);
  const times = [];
  for (let block = -2; block < 9; block++) {
    let sum = 0;
    const start = performance.now();
    for (let i = 0; i < count; i++) sum += prices.market.price();
    const duration = performance.now() - start;
    assert.equal(sum, 37 * count);
    if (block >= 0) times.push(duration);
  }
  registry.emitProxyMetrics('quotes');
  await Promise.resolve();
  if (active) {
    assert.equal(sample.cacheSize, 2);
    assert.equal(sample.hits + sample.misses, count * 2 * 11);
    assert.equal(sample.misses, 2);
  } else assert.equal(sample, undefined);
  results.push({active, reads:count, medianMs:+times.sort((a,b) => a-b)[4].toFixed(3),
    cacheSize: sample?.cacheSize, hits: sample?.hits, misses: sample?.misses});
  registry.destroyStore('quotes');
}
console.table(results);
