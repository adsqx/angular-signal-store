/**
 * Runs against the BUILT package (npm run build first): the secondary entry points must share the
 * core's registry and injection token. Source-level tests cannot see this, since they load one copy
 * of every module. Run: node test/package-entrypoints.test.mjs
 */
import '@angular/compiler'; // the package is partially compiled; plain Node needs the JIT linker
import { SignalStore, SIGNAL_STORE_DEVTOOLS } from '@adsq/angular-signal-store';
import { provideSignalStoreDevtools } from '@adsq/angular-signal-store/devtools';

let failures = 0;
const ok = (cond, msg) => { if (cond) console.log(`PASS ${msg}`); else { console.error(`FAIL ${msg}`); failures++; } };
const { where, update } = await import('@adsq/jsnq');

const ss = new SignalStore(undefined);
const fields = ss.createStore({query: '', filters: {pipeline: 'local', mutate: false}}, 'fields');
ss.getStore('fields').state.query = 'ETH';
ok(fields.query() === 'ETH' && fields.filters.pipeline() === 'local' && !fields.filters.mutate(),
  'plain fields shadow bare operation aliases without loading the query engine');
const before = ss.createStore({ users: [{ id: 1, active: true, score: 0 }] }, 'pkg-before');
let message = '';
try { before.users.mutate(where('active', '===', true), update('score', 1)); } catch (e) { message = String(e); }
ok(message.includes('@adsq/angular-signal-store/jsnq'), 'without the /jsnq entry, mutate names the missing import');

await import('@adsq/angular-signal-store/jsnq');
const rows = ss.createStore({rows: [{query: 'BTC'}, [{symbol: 'ETH'}]]}, 'mixed');
ok(rows.rows[0].query() === 'BTC', 'a row can own the bare query key');
ss.getStore('mixed').state.rows.reverse();
ok(rows.rows[0].$query(where('symbol', '===', 'ETH')).length === 1 && rows.rows[1].query() === 'BTC',
  'array operations and JSON keys follow shape changes');
ss.getStore('mixed').state.rows.reverse();
ok(rows.rows[0].query() === 'BTC', 'restoring the object restores the live data path');
const s = ss.createStore({ users: [{ id: 1, active: true, score: 0 }, { id: 2, active: false, score: 0 }] }, 'pkg-after');
s.users.mutate(where('active', '===', true), update('score', 5));
ok(s.users()[0].score === 5 && s.users()[1].score === 0, 'mutate works after importing the /jsnq entry');
ok(s.users.$query(where('active', '===', false)).length === 1, '$query works after importing the /jsnq entry');
const live = s.users.$liveQuery(where('score', '>', 1));
ok(live().length === 1, '$liveQuery works after importing the /jsnq entry');
const { state } = ss.getStore('pkg-after');
ok(state === s.$draft, 'the packaged instance exposes the same writable state as the legacy proxy');
const score = s.batch(json => ++json.users[0].score);
ok(score === 6 && s.users[0].score() === 6, 'the packaged batch callback writes through the signal tree');
ok(provideSignalStoreDevtools().provide === SIGNAL_STORE_DEVTOOLS, 'the /devtools entry provides the core injection token');

if (failures) { console.error(`\n${failures} package check(s) failed`); process.exit(1); }
console.log('\nAll package entry-point checks passed.');

const { deleteElement } = await import('@adsq/jsnq');
const retained = s.users();
s.users.mutate(where('id', '===', 1), update('score', 9), deleteElement());
if (s.users().length !== 1 || s.users()[0].id !== 2 || retained[0].score !== 6) {
  throw new Error('Mixed JSNQ mutation must remove the row without editing a retained snapshot');
}

// Use actual package entry points: two DevService instances would silently
// split the event bus between injection via the token and via the class.
const { default: assert } = await import('node:assert/strict');
const { Injector } = await import('@angular/core');
const { DevService } = await import('@adsq/angular-signal-store/devtools');
const injector = Injector.create({providers: [DevService, SignalStore, provideSignalStoreDevtools()]});
const registry = injector.get(SignalStore);
const bus = injector.get(DevService);
assert.equal(registry.getDevtoolsAdapter(), bus);
const actions = [], history = [];
bus.action$.subscribe(event => { if (event) actions.push(event); });
bus.readAction$.subscribe(event => { if (event) history.push(event); });
const prices = registry.createStore({a: {v: 1}, b: 2}, 'market');
registry.emitDevReadAction('market', {type: 'DISABLED'});
registry.emitProxyMetrics();
assert.equal(history.length, 0);
registry.devActivation(true);
assert.equal(prices.a.v(), 1);
assert.equal(prices.a.v(), 1);
registry.setMetricsThrottle(60000);
registry.emitProxyMetrics();
registry.emitProxyMetrics();
await Promise.resolve();
const samples = () => actions.filter(event => event.type === 'PROXY_METRICS');
assert.equal(samples().length, 1);
assert.deepEqual(samples()[0].payload, {
  path: 'proxy-cache', hits: 2, misses: 2, hitRate: 0.5, cacheSize: 2, cacheKeys: [], cacheDump: []
});
assert.equal(history.some(event => event.type === 'PROXY_METRICS'), false);
registry.setProxyCacheLimit('market', 1);
const cached = prices.a;
assert.equal(prices.a, cached);
assert.equal(prices.b(), 2);
assert.notEqual(prices.a, cached);
registry.setProxyCacheLimit('market', 0);
assert.notEqual(prices.a, prices.a);
assert.equal(cached.v(), 1);
registry.clearProxyCacheLimit('market');
assert.equal(prices.a, prices.a);
registry.createStore({ value: 1 }, 'quiet', {metricsThrottleMs: 60000});
registry.setMetricsThrottle(0);
registry.emitProxyMetrics();
registry.emitProxyMetrics('quiet');
await Promise.resolve();
assert.equal(samples().length, 3);
assert.equal(samples()[2].payload.hitRate, 0);
registry.emitDevAction('market', {type: 'STALE'});
registry.devActivation(false);
registry.devActivation(true);
await Promise.resolve();
assert.equal(actions.some(event => event.type === 'STALE'), false);
registry.emitDevAction('market', {type: 'OLD_ADAPTER'});
const second = new DevService();
registry.attachDevtools(second);
const received = [];
second.action$.subscribe(event => { if (event) received.push(event); });
await Promise.resolve();
assert.equal(received.length, 0);
registry.getStore('market').state.b = 8;
await Promise.resolve();
assert.ok(received.some(event => event.storeName === 'market' && event.type === 'SET_VALUE_OBSERVE'));
registry.destroyStore('market');
registry.destroyStore('quiet');
registry.emitProxyMetrics();
await Promise.resolve();
assert.equal(received.some(event => event.type === 'PROXY_METRICS'), false);
injector.destroy();
console.log('PASS devtools provider identity, metrics, throttle, limits and adapter lifecycle');
