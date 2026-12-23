# @adsq/angular-signal-store

[![npm](https://img.shields.io/npm/v/@adsq/angular-signal-store)](https://www.npmjs.com/package/@adsq/angular-signal-store)
[![license: MIT](https://img.shields.io/npm/l/@adsq/angular-signal-store)](./LICENSE)

Signal-based state for Angular, exposed as a **callable nested proxy**. Reading a path is a
call, writing it is an assignment, and each path is its own Angular signal:

<!-- check: prelude=store run=false -->
```ts
store.user.name();              // read: in a template or computed(), this subscribes to user.name only
store.batch(state => { state.user.name = 'Ada'; });
```

There are no actions, reducers, selectors, `async` pipes or manual subscriptions. Templates
read the store directly, event handlers assign to it, and Angular's signal graph does the rest.

- **Fine-grained by construction.** A path gets a signal the first time something reads it;
  writes bump that path and its ancestors, not its siblings.
- **Arrays that behave.** `push`, `splice`, `sort` and friends go through the proxy, and
  `store.items.length` is reactive without materialising the array.
- **Optional query engine.** Bulk `mutate` / `$query` / `$liveQuery` over arrays come from
  [`@adsq/jsnq`](https://github.com/adsqx/jsnq) through a separate `/jsnq` entry point that
  applications which do not query never load.
- **Small surface, peers only.** Angular, RxJS and `@adsq/jsnq` are peer dependencies, so
  the package never ships a second framework runtime.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Core concepts](#core-concepts)
- [In templates](#in-templates)
- [Arrays](#arrays)
- [Batching and wake modes](#batching-and-wake-modes)
- [Queries and bulk mutation with JSNQ](#queries-and-bulk-mutation-with-jsnq)
- [Named stores and async creation](#named-stores-and-async-creation)
- [RxJS and signal interop](#rxjs-and-signal-interop)
- [Devtools](#devtools)
- [TypeScript notes](#typescript-notes)
- [Performance](#performance)
- [API reference](#api-reference)
- [FAQ and troubleshooting](#faq-and-troubleshooting)
- [Compatibility](#compatibility)
- [Examples](#examples)
- [Use with AI coding agents](#use-with-ai-coding-agents)
- [Contributing and verification](#contributing-and-verification)
- [License](#license)

## Shared JSON write API

The source version exports the same `createStore` factory in Angular, React and Solid.
Each call creates an independent instance. Read `api.proxy.user.name()` in a template or computed signal. Use the injected `SignalStore` service for shared names and devtools.

```ts
import { createStore } from '@adsq/angular-signal-store';

const api = createStore({ user: { name: 'Ann', tags: [] as string[] } });
api.state.user.name = 'Ada';
api.batch(state => {
  state.user.tags.push('admin');
  state.user.name = 'Ada Lovelace';
});
```

Use the live, untracked `state` view for writes. Reads that drive rendering use the framework's
reactive API. The write syntax is shared. React rolls back failed batches, while Angular and Solid
flush edits already made in a batch.

Use nonempty identifier keys for portable writes. Angular and Solid use dot paths internally.
A state write, delete or nested view with a literal dot, opening bracket or backslash in a
key throws instead of changing a different branch. For example, use `state.a.b` for a nested
property. React also supports literal keys such as `state['a.b']`.

## Install

The registry command below installs the published release. The common factory and `state`
view require this source revision. For source development, run `npm ci` in the checkout.
The lockfile pins the tested JSNQ source while 0.2.1 is unpublished. To consume both Git
repositories in an application with the framework installed, enable lifecycle scripts and run

```sh
npm install 'git+https://github.com/adsqx/jsnq.git#304ed864b2b745facb0048cce5aa944b21adeeea' 'git+https://github.com/adsqx/angular-signal-store.git#main'
```

For the published release use

```sh
npm install @adsq/angular-signal-store
# or
bun add @adsq/angular-signal-store
```

| Peer dependency | Range | Notes |
| --- | --- | --- |
| `@angular/core` | `>=20.0.0 <23.0.0` | Angular 20, 21 and 22. |
| `rxjs` | `^6.5.3 \|\| ^7.4.0` | Used for `getObservable` and `select`. |
| `@adsq/jsnq` | `^0.2.1` | The core uses its small path engine, so it is always required at runtime. Its query pipeline is only loaded through the optional `/jsnq` entry. |

npm and bun install peers automatically. Under strict installers (pnpm, Yarn PnP) declare
`@adsq/jsnq` in your own `package.json` too, especially if you import JSNQ operators
directly.

## Quick start

Create the store once, in a root service, and expose it as a field:

```ts
import { Component, Injectable, inject } from '@angular/core';
import { SignalStore } from '@adsq/angular-signal-store';

type AppState = {
  user: { name: string; tags: string[]; preferences?: Record<string, unknown> };
  dashboard: { tiles: number };
  services: { name: string; rps: number }[];
  history: number[];
};

@Injectable({ providedIn: 'root' })
export class AppStore {
  private readonly registry = inject(SignalStore);
  readonly store = this.registry.createStore<AppState>({
    user: { name: 'Ann', tags: ['admin'] },
    dashboard: { tiles: 12 },
    services: [{ name: 'api', rps: 120 }],
    history: [],
  }, 'app');

  /** The same paths as writable JSON, with untracked reads. */
  readonly state = this.registry.getStore<AppState>('app').state;
}
```

Then read it straight from a standalone component template and assign from a handler:

<!-- check: prelude=none -->
```ts
import { Component, inject } from '@angular/core';
import { AppStore } from './app.store';

@Component({
  selector: 'app-dashboard',
  template: `
    <h1>{{ store.user.name() }}</h1>
    <p>{{ store.dashboard.tiles() }} tiles</p>
    <button (click)="addTile()">Add tile</button>
  `,
})
export class DashboardComponent {
  private readonly app = inject(AppStore);
  protected readonly store = this.app.store;

  addTile(): void {
    this.app.state.dashboard.tiles = this.store.dashboard.tiles() + 1;
  }
}
```

Clicking the button re-renders the `{{ store.dashboard.tiles() }}` binding. The
`{{ store.user.name() }}` binding is not touched.

Use `store` for reactive reads. Use `state` for ordinary JSON assignments.
If you only have the proxy, `store.batch(state => { state.dashboard.tiles++; })` gives
you the same typed write view. A field named `state` remains available as `store.state()`.

## Core concepts

A store is a named tree of plain data. `createStore(initial, name, options?)` clones the
initial value with `structuredClone` (unless `cloneInitialValue: 'none'`), registers the store
under `name`, and returns the root proxy. Every property you navigate to is another proxy that
is also callable.

| You write | What happens |
| --- | --- |
| `store.user.name()` | Returns the value. Inside `computed()`, `effect()` or a template it subscribes to the path `user.name`. |
| `store.user()` | Returns the whole branch. Treat it as a read-only snapshot. |
| `state.user.name = 'Ada'` | Writes the value and wakes consumers of `user.name` and of its ancestors (`user`). |
| `state.user.preferences = {}` | Creates or replaces a branch. Its descendants are woken too. |
| `state.user.tags.push('x')` | Array mutation through the proxy. Wakes tag consumers, `length` and shifted indices. |
| `store.user.tags.length` | Reactive length, no call. |
| `delete state.user.preferences` | Removes the key. Assigning `undefined` removes it as well. |

The store creates Angular signals lazily along observed paths. A write refreshes those
signals and the relevant ancestors and descendants. Unchanged references skip notification.
Reading a container protects that snapshot from later writes, including inside the same batch.
Merely navigating `state.user` hands out a path proxy, so repeated JSON writes can reuse
a private copy until a snapshot escapes.

Facts worth knowing early:

- **Missing paths read as `undefined`, not as a callable.** `store.user.preferences.theme()`
  throws a `TypeError` while `preferences` does not exist. Create parents first or guard with
  `store.user.preferences?.theme?.()`.
  A previously acquired array slot is a path handle. After a splice its call may yield
  `undefined` even when the handle is still cached. Guard indices that may disappear.
- **Writes keep the reference you pass.** After `state.user = obj`, mutate through the proxy,
  not through `obj`; mutating `obj` directly bypasses the wake.
- **Keys are paths.** A key containing `.` is interpreted as a nested path, and unsafe names
  such as `__proto__` are rejected.
- **Whole-store reads.** The root proxy is not callable. `store.returnStore()` returns the
  live root object (mutating it directly does not wake anything; see `wakeUp`).

### Lazy creation

The initial data is cloned when `createStore` runs. Everything reactive around it is
demand-driven:

- nested proxies are created on first navigation;
- a path gets a readonly Angular signal on first use, while its ancestors can remain
  structural nodes until read directly;
- RxJS `BehaviorSubject`s, array query memos and computed selections exist only once you use
  the API that needs them;
- each node caches up to 200 child proxies and 16 argument identities per array query method;
- the query engine and devtools are separate entry points and are never loaded implicitly;
- named-store waiters exist only while code awaits a store.

## In templates

Expose the proxy as a component field and read it directly. No `async` pipe, no `signal()`
wrapper, no subscription.

<!-- check: prelude=none -->
```ts
import { Component, inject } from '@angular/core';
import { AppStore } from './app.store';

@Component({
  selector: 'app-overview',
  template: `
    <h1>{{ store.user.name() }}</h1>
    <p>{{ store.dashboard.tiles() }} tiles, {{ store.history.length }} samples</p>

    @for (tag of store.user.tags(); track tag) {
      <span class="tag">{{ tag }}</span>
    }

    @for (service of store.services(); track service.name) {
      <div class="row">
        <strong>{{ service.name }}</strong>
        <span>{{ service.rps }}</span>
      </div>
    }
  `,
})
export class OverviewComponent {
  protected readonly store = inject(AppStore).store;
}
```

Three rules cover every template:

1. **A leaf is called**: `{{ store.user.name() }}`. The call is the reactive read.
2. **An array is called to iterate it, and each item is a plain value**:
   `@for (service of store.services(); ...)` then `{{ service.name }}`, with no parentheses on
   the item. Items are snapshots, not nested accessors.
3. **`length` is reactive without a call**: `{{ store.history.length }}` tracks pushes and pops
   without materialising the array.

Give `@for` a stable `track` expression (an id, not `$index`, for data that is reordered).
Writes stay ordinary assignments, so an event handler is a one-liner.

## Arrays

<!-- check: prelude=store -->
```ts
// push returns the new length, like Array#push
state.services.push({ name: 'db', rps: 40 });     // => 2
state.services.unshift({ name: 'edge', rps: 5 }); // => 3
state.services.sort((a, b) => b.rps - a.rps);     // api 120, db 40, edge 5
state.services.pop();                             // removes 'edge'
state.services.splice(1, 1);                      // removes 'db'

store.services.length;                            // => 1
store.services()[0].name;                         // => 'api'
store.services[0].rps();                          // => 120
state.services[0].rps = 6;                        // write one item's leaf
store.services[0].rps();                          // => 6
```

- Mutators (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`) return what the
  native method returns. A size change wakes `length`. Reordering wakes consumers of changed indices
  (for example `rows[1].id()` after `rows.splice(0, 1)`).
- Iterate with `store.services()`. `for (const s of store.services)` on the proxy itself is
  not supported.
- Element paths work in strings too, with dot or bracket syntax:

<!-- check: prelude=store -->
```ts
store.setValue('services.0.rps', 7);
store.setValue('services[0].rps', 8);
store.services[0].rps();                        // => 8
```

### Derived array data

Derive from `store.services()` inside a plain Angular `computed()`. It is typed, and the
computed re-runs when any element changes:

<!-- check: prelude=store -->
```ts
const busy = computed(() => store.services().filter((s) => s.rps > 50));
const total = computed(() => store.services().reduce((sum, s) => sum + s.rps, 0));
```

`find`, `findIndex`, `filter`, `map`, `some`, `every`, `includes`, `indexOf` and `reduce`
on a callable array return typed, memoised Angular signals. For example,
`store.services.filter(s => s.rps > 50)()` reads a filtered array.
The corresponding operations on `state.services` are ordinary untracked array reads.

### Typed array helpers

For imperative, non-reactive work the store exposes path-based helpers. They read the current
value once and do not subscribe:

<!-- check: prelude=store -->
```ts
store.findInArray('services', (s) => s.name === 'api');       // => { name: 'api', rps: 120 }
store.updateArrayItemByFind('services', (s) => s.name === 'api', { name: 'api', rps: 130 });
store.updateArrayItem('services', 0, { name: 'api', rps: 131 });
store.lengthOfArray('services');                              // => 1
store.deleteFromArray('services', (s) => s.rps === 0);
store.deleteByIndex('services', 0);
store.lengthOfArray('services');                              // => 0
```

The fluent array chain is available on both the proxy and the store instance.

<!-- check: prelude=store -->
```ts
const instance = signalStore.getStore<AppState>('app');
instance.array('services').push({ name: 'cache', rps: 9 }).sort((a, b) => a.rps - b.rps);
store.services.length;                                        // => 2
```

## Batching and wake modes

Each write notifies its consumers immediately. Wrap related writes in `batch()` when they must
be observed as one coherent update:

<!-- check: prelude=store -->
```ts
store.batch(state => {
  state.user.name = 'Ada';
  state.dashboard.tiles = 16;
});
store.user.name();                                // => 'Ada'
```

Data writes inside `batch()` are synchronous: `store.readStore(path)` and `returnStore()` see
them at once. Signal notifications are queued and flushed once after the outermost batch ends,
including when the callback throws, so a callable read (`store.x()`) of a path that is already
being consumed returns its previous value until then. Batches nest, and `batch()` returns the
callback's result. A single write needs no batch.

`batch()` lives on the root proxy and on the instance returned by `signalStore.getStore(name)`.

### Manual wake

After editing data outside the proxy, call `store.wakeUp('user.name')` to refresh
the affected signals. The lowercase alias `wakeup` also works. Object and array wakes
use a shallow copy. An unchanged primitive skips notification. Legacy mode arguments,
`dependencyMode` and `versionBump` are accepted for compatibility and ignored.

## Queries and bulk mutation with JSNQ

JSNQ is a **separate entry point**. Import it once during application bootstrap to enable
`mutate`, `$query`, `$queryOne`, `$liveQuery` and `$liveQueryOne`:

```ts
import '@adsq/angular-signal-store/jsnq';
```

Registration is synchronous: there is no dynamic `import()` and nothing to await, so a mutation
issued immediately after bootstrap works. Calling a JSNQ method without the import throws an
error that names the missing entry point. Applications that only read and write paths never
load the query engine (see [Performance](#performance) for the measured size).

```ts
import '@adsq/angular-signal-store/jsnq';
import { SignalStore } from '@adsq/angular-signal-store';
import where from '@adsq/jsnq/operators/where';
import update from '@adsq/jsnq/operators/update';

type User = { id: number; name: string; active: boolean; score: number };

const signalStore = new SignalStore(null);
const store = signalStore.createStore<{ users: User[] }>({
  users: [
    { id: 1, name: 'Ann', active: true, score: 1 },
    { id: 2, name: 'Bob', active: false, score: 2 },
  ],
}, 'users');
const users = store.users;

users.mutate(where('active', '===', true), update('score', (score: number) => score + 1));

const active = users.$query(where('active', '===', true));   // => [{ id: 1, name: 'Ann', active: true, score: 2 }]
const bob = users.$queryOne(where('id', '===', 2));          // => { id: 2, name: 'Bob', active: false, score: 2 }
const liveActive = users.$liveQuery(where('active', '===', true));
liveActive().length;                                         // => 1
```

- `mutate(...operators)` applies mutating operators (`update`, `insert`, `deleteElement`, ...)
  copy-on-write, commits the result to the store, and returns the updated branch.
- `$query` / `$queryOne` read a one-shot snapshot. Mutating operators inside them run on an
  isolated copy and never touch the store.
- `$liveQuery` / `$liveQueryOne` return callable accessors that re-run when the queried
  branch changes. Read them inside `computed()`, `effect()` or a template.
- `query(...operators)` and `pipeline(...operators)` return a builder with `.all()`,
  `.first()` and `.count()` that yields signals of raw result nodes (`{ data, path, depth }`).
  Prefer the `$` methods, which return plain matched values.
- The JSNQ methods work on any array path, including nested ones (`store.a.b.$query(...)`).

Operators are individual imports from `@adsq/jsnq` (`@adsq/jsnq/operators/<name>` or the
package root). JSNQ is versioned separately; see its documentation for the operator reference.

## Named stores and async creation

`createStore` registers the store under its name, and the registry lives on the `SignalStore`
service:

<!-- check: prelude=store -->
```ts
signalStore.useStore('app');     // synchronous; throws when the store does not exist
signalStore.getStore('app');     // the store instance (batch, wakeUp, array chain), or undefined
signalStore.destroyStore('app'); // release resources and remove the name
```

Creating a store under a name that already exists throws (`Store 'app' already exists. Use
useStore('app') instead ...`), so create it once, in a root service.

When a service owns `this.store`, use that reference directly. Use `waitForStore` only across an
asynchronous ownership boundary, where a consumer may run before the code that creates the
store:

<!-- check: prelude=none -->
```ts
import { SignalStore } from '@adsq/angular-signal-store';

const signalStore = new SignalStore(null);
type Dashboard = { tiles: number };

const abort = new AbortController();
const pending = signalStore.waitForStore<Dashboard>('dashboard', {
  timeoutMs: 5_000,
  signal: abort.signal,
});

queueMicrotask(() => signalStore.createStore<Dashboard>({ tiles: 12 }, 'dashboard'));

const dashboard = await pending;
dashboard.tiles();   // => 12
```

`waitForStore` resolves immediately when the store already exists, is event-driven (no
polling), rejects with an `Error` on timeout and with an `AbortError` on abort, and removes
its timer and listener on every completion path.

## RxJS and signal interop

Every path is already an Angular signal, so `computed`, `effect` and `toObservable` work with
it. Beyond that, the store offers RxJS entry points:

<!-- check: prelude=store -->
```ts
const seen: string[] = [];
const subscription = store.getObservable('user.name').subscribe((name) => seen.push(name)); // emits the current value first
const tiles = store.getComputed('dashboard.tiles')!;                                          // Signal<number>
const label$ = store.select(() => `${store.user.name()} (${store.dashboard.tiles()})`);      // Observable<string>

state.user.name = 'Ada';
seen;                                                                                        // => ['Ann', 'Ada']
tiles();                                                                                     // => 12
subscription.unsubscribe();
```

<!-- check: prelude=store run=false -->
```ts
import { toSignal } from '@angular/core/rxjs-interop';

const label = toSignal(store.select(() => store.user.name()), { requireSync: true });
```

- `getObservable(path)` is backed by a `BehaviorSubject` created on first use.
- `getComputed(path)` returns the path's stable readonly `Signal`. Consumers track the source
  directly, without an extra `computed` between the path and its readers.
- `select(project)` returns an `Observable` that emits the projection's current value on
  subscribe and again whenever a path read inside `project` changes (compared with
  `Object.is`). The watcher exists only while there are subscribers. Read through the store
  variable inside `project`, as above.
- `computedOf(project)` is the same projection as an Angular `Signal`; a plain
  `computed(() => ...)` is equivalent and preferred.
- At runtime nested proxies also expose `subscribe(...)` and `pipe(...)`
  (`store.user.name.pipe(map(...))`) with RxJS types.

Known limitation in this release: `select()` subscribers do not re-emit for writes made inside
`batch()`. Signals and `getObservable` are unaffected.

JSON fields named `query`, `pipeline` or `mutate` take precedence over their bare
operation aliases on objects. For example, `store.query()` reads a search string.
Use `$query`, `$liveQuery` and `$mutate` for operations on arrays.

## Devtools

The devtools adapter is a separate entry point. The main entry holds only the injection token
and the adapter types, so applications that never import `/devtools` never load it.

```ts
import { ApplicationConfig, inject, isDevMode, provideAppInitializer } from '@angular/core';
import { SignalStore } from '@adsq/angular-signal-store';
import { provideSignalStoreDevtools } from '@adsq/angular-signal-store/devtools';

export const appConfig: ApplicationConfig = {
  providers: [
    ...(isDevMode()
      ? [
          provideSignalStoreDevtools(),
          provideAppInitializer(() => inject(SignalStore).devActivation(true)),
        ]
      : []),
  ],
};
```

`provideSignalStoreDevtools()` binds the `SIGNAL_STORE_DEVTOOLS` token to `DevService`, an
event bus. **Events flow only while devtools are active**: call `devActivation(true)` (or
`bindDevActivation(active$)`). Consume the events from `DevService`:

<!-- check: prelude=none -->
```ts
import { SignalStore } from '@adsq/angular-signal-store';
import { DevService } from '@adsq/angular-signal-store/devtools';

const devtools = new DevService();
const signalStore = new SignalStore(devtools);
signalStore.devActivation(true);

devtools.action$.subscribe((event) => {
  if (event) console.log(event.type, event.storeName, event.payload);
});
```

- `action$` is the live stream; `readAction$` is the history stream. Both are
  `BehaviorSubject`-backed, so they emit `null` first. Proxy-cache metrics (`PROXY_METRICS`)
  go only to `action$`.
- Event types: `SET_VALUE`, `SET_VALUE_OBSERVE`, `ARRAY_OPERATION`, `COMPUTED_STORE_UPDATE`,
  `BEHAVIOR_STORE_UPDATE`, `VERSION_STORE_UPDATE`, `PROXY_METRICS`, `UNSUBSCRIBE`, `CLEANUP`.
- This package ships the event bus, not a panel. A UI is up to you; `enableDevTools(name)`
  only appends an `<app-dev-tools>` element to the document (browser only); the component that
  renders it is not part of this package.
- Call `registry.emitProxyMetrics()` for all stores or pass a store name for one.
  There is no polling. A snapshot walks the cached proxies currently reachable from that root.
  Hits are fast child lookups and misses are resolved child lookups including revalidations.
  Methods, missing fields and draft writes are excluded. The hit rate ranges from zero to one.
- `registry.setMetricsThrottle(ms)` limits explicit samples independently per store.
  The default is zero. A store's `metricsThrottleMs` option takes precedence.
  Switching adapters or toggling diagnostics resets counters and drops queued deliveries.
- `setProxyCacheLimit(name, n)` bounds the child cache **per parent** in the named store.
  The default is 200. At capacity the next insertion resets that parent’s cache.
  Changing the bound clears existing caches, and zero disables child caching.
  Data and existing path accessors remain valid. No application values appear in metrics.

Run `npm run build && npm run bench:devtools` to compare repeated tracked reads with
diagnostics off and on. Set `READS` to choose operations per batch. The output shows
the median of nine batches after two warm-ups. Counter totals include warm-ups,
and the explicit metrics request runs outside the timed loop.

## TypeScript notes

The state can be a `type` or an `interface`. A callable leaf and a JSON value have different
TypeScript types. Keep `store.user.name()` for reactive reads and assign through `state`.
The state view strips `readonly` recursively, preserving tuple positions and optional keys.

```ts
const api = signalStore.getStore<AppState>('app');
const { state } = api;
state.user.name = 'Ada';
state.user.tags.push('maintainer');
state.services.find(s => s.name === 'api')!.rps = 90;

const count = store.batch(state => {
  state.dashboard.tiles++;
  return state.dashboard.tiles;
});
```

`api.state`, `api.draft`, `store.$draft` and the batch argument share one write view.
A zero-argument batch callback still works. JSON reads see pending edits without subscribing.
A retained JSON proxy follows its path after a parent replacement or array reorder.
Use `store.user()` to retain the snapshot at the time of the read.

- `setValue` and `setValueObserve` check the value for known literal paths, including
  `services[0].rps` and `services.0.rps`. Dynamic strings and unknown paths are still
  accepted for compatibility. Use `state` when you need key completion and typo detection.
- `readStore('user.name')` gives `string | undefined`. An absent path also makes
  `getComputed` return `undefined`. Guard optional paths with `?.`.
- `useStore<AppState>`, `getStore<AppState>` and `waitForStore<AppState>` accept the state
  type explicitly. Look up an instance only after its owner creates it.
- Array JSNQ methods are typed. Their query result defaults to the element type.
  Supply the matched type explicitly for a nested search, e.g. `users.$query<Tag>(...)`.

## Performance

### Path propagation in Chromium

Each column shows a separate comparison against baseline `4f65128`. The first run tests
direct signal tracking and indexed RxJS delivery at `a52de83`. The second repeats the test
after the cleanup ordering fix at `a5e30f4`. Both use built packages with Angular 20.3.26
and JSNQ `304ed864` in Chromium 158.0.8127.0 at normal CPU speed.

Values are **baseline → candidate** in ns per operation, using the median of round means.
Each run rotated the two builds, discarded six warmups and measured 15 rounds of 3,000
operations. Each round started with a fresh store.

| Stage | Operation | Run 1 (`a52de83`) | Run 2 (`a5e30f4`) |
| --- | --- | ---: | ---: |
| `read` | Navigate four levels and call the leaf | 348 → 415 | 227 → 285 |
| `write` | Set a deep scalar by path | 1,478 → 745 | 1,092 → 470 |
| `array-write` | Set a field in one row by path | 898 → 500 | 1,043 → 528 |
| `state` | Assign from the root of the writable view | 2,955 → 1,263 | 2,780 → 1,188 |
| `state-cached` | Assign through a retained parent | 1,427 → 415 | 1,277 → 382 |
| `notify` | Update one row and read 64 projections | 10,158 → 6,400 | 8,398 → 5,533 |
| `batch-sparse` | Increment eight evenly spaced rows and read 64 projections | 18,012 → 14,118 | 18,122 → 13,993 |
| `batch-repeat` | Increment the first row eight times and read 64 projections | 14,545 → 9,763 | 20,623 → 13,795 |

The last three stages watch the first 64 of 512 rows. In each stage only row zero among those
watched changed. Both builds evaluated its projection 3,000 times per round and the other 63
projections zero times after setup. These measurements exclude component rendering.

Reads slowed down in the short run. A separate read-only run with eight warmups and 17 rounds
of 60,000 operations measured **271 → 279 ns** (+3%) in run 1 and **299 → 342 ns** (+14%)
in run 2. Absolute timings varied with the shared host. The minified core including the JSNQ
path engine grew from 9,783 to 10,257 bytes gzip, then to 10,261 bytes after the cleanup
ordering fix at `a5e30f4`. Angular and RxJS were external in this size check.

RxJS uses the same path tree to find affected subjects once two or more paths are registered.
With 512 subscribed row fields, writing only the first field took **70,633 → 881 ns** per
`setValue` in run 1 and **107,474 → 1,366 ns** in run 2. Both used Node 24.24.0 with RxJS 7.8.2,
four warmups and 11 measured rounds of 2,000 writes.
The benchmark checks every emission count and the sum of delivered values. This workload
measures sparse updates to one hot path. Replacing the whole array can still visit every row.

To reproduce from the store checkout, follow [Stage benchmarks](#stage-benchmarks) to install
the current build and the sibling runner. Set `CHROMIUM_PATH` to a local Chromium executable.

```sh
git worktree add --detach ../angular-before 4f65128
npm ci --prefix ../angular-before
set -- --require-jsnq=declared angular:base=../angular-before angular:next=.
node ../jsnq/bench/browser.mjs "$@" --warmup=6 --rounds=15 --iterations=3000 \
  --rows=512 --observers=64 --writes=8 --depth=4 \
  --stage=read --stage=write --stage=array-write --stage=state --stage=state-cached \
  --stage=notify --stage=batch-sparse --stage=batch-repeat
node ../jsnq/bench/browser.mjs "$@" --stage=read --warmup=8 --rounds=17 --iterations=60000
node ../jsnq/bench/sizes.mjs "$@"
npm run --silent bench:rxjs -- ../angular-before .
```

### Historical proxy and bundle measurements

The repository ships a micro-benchmark, `test/store-throughput-bench.ts`. It measures the raw
proxy layer with behavior updates disabled and no reactive consumers,
so it shows how much the proxy costs per operation, not end-to-end render time.

Historical baseline before the state-view refactor, on a shared 4 vCPU Intel Xeon @ 2.80 GHz VM (Linux 6.18),
running `bun 1.3.11`. The script itself reports the median of 5 rounds; the figures below are
the **median of 11 separate runs** of the script (host load average 2.3 to 4.1 while running,
so absolute numbers are conservative). A second set of 9 runs earlier the same day agreed with
these medians within 3%.

| Case (one operation = one proxy call) | Median ops/s | Median ns/op | Min to max ops/s |
| --- | ---: | ---: | ---: |
| Deep read, full navigation: `store.user.profile.name()` | 2.51 M | 398 | 2.20 M to 2.69 M |
| Deep write, full navigation: `store.user.profile.name = v` | 960 k | 1,041 | 804 k to 1,120 k |
| Deep write, cached parent proxy: `profile.name = v` | 1.12 M | 895 | 981 k to 1.25 M |
| `push` + `pop` on a 100-element array, full navigation | 428 k | 2,334 | 378 k to 475 k |
| `push` + `pop`, cached array proxy | 490 k | 2,041 | 371 k to 537 k |
| Three writes inside one `batch()` (per write) | 494 k | 2,025 | 414 k to 585 k |

Holding on to a sub-proxy (`const profile = store.user.profile`) skips repeated navigation: in
this benchmark the cached-parent write and the cached-array `push`/`pop` were about 13 to 14%
faster than their full-navigation counterparts. These numbers say nothing about Angular
change-detection cost, which depends on your templates.

Reproduce:

```sh
bun test/store-throughput-bench.ts   # or: npm run bench:store
```

Historical bundle-size baseline from ng-packagr output with esbuild
(`--bundle --minify`, `@angular/*` and `rxjs` external):

| Entry | Minified | Gzip | Brotli |
| --- | ---: | ---: | ---: |
| Core (`@adsq/angular-signal-store`, `@adsq/jsnq` external) | 57.6 kB | 17.4 kB | 15.8 kB |
| Core including the `@adsq/jsnq` path engine it uses | 63.4 kB | 19.5 kB | 17.6 kB |
| Adding the `/jsnq` entry (query pipeline engine) | +47.6 kB | +15.5 kB | +13.7 kB |
| Adding the `/devtools` entry | +3.8 kB | +0.8 kB | +0.7 kB |

Applications that do not import `/jsnq` or `/devtools` do not pay for them. From RxJS the core uses
only `BehaviorSubject`, `Observable` and `Subscription`, which `@angular/core` already loads.

## API reference

Everything below is exported from the entry points listed, or reachable from the objects
they return. "Root proxy" means the value returned by `createStore` / `useStore`.

### Entry points

| Entry | Exports |
| --- | --- |
| `@adsq/angular-signal-store` | `SignalStore` (also the default export), `CreateStore`, `SIGNAL_STORE_DEVTOOLS`, types `StoreProxy`, `ProxyCallable`, `StorePathValue`, `Draft`, `WaitForStoreOptions`, `AngularStoreDevtools`, `DevToolsEvent`, and the `Signal` type re-exported from Angular. |
| `@adsq/angular-signal-store/jsnq` | Side effect: registers the query engine. |
| `@adsq/angular-signal-store/devtools` | `provideSignalStoreDevtools()`, `DevService`, types `AngularStoreDevtools`, `DevToolsEvent`. |

### `SignalStore` (root service)

Injectable, `providedIn: 'root'`. The constructor takes an optional `AngularStoreDevtools`
(injected from `SIGNAL_STORE_DEVTOOLS`); `new SignalStore(null)` works without Angular DI.

| Group | Member | Description |
| --- | --- | --- |
| Create | `createStore<T>(initial, name, options?)` | Creates and registers a store; returns `StoreProxy<T>`. Throws on an empty or duplicate name. |
| Lookup | `useStore(name)` | The proxy. Throws when the store does not exist. |
| | `waitForStore<T>(name, { timeoutMs?, signal? })` | `Promise<StoreProxy<T>>`; resolves when the store is created. |
| | `getStore<T>(name)` | The `CreateStore<T>` instance, or `undefined`. |
| Lifecycle | `destroyStore(name)` / `removeStore(name)` | Clears caches, timers and the registry entry. |
| One-shot reads | `read(name, path)`, `readStore(name, path)`, `getSignalValue(name, path)` | Non-reactive read of a raw path value. |
| | `select(name, selector)` | Non-reactive typed read: `selector(rootValue)`. Not the same as `store.select`. |
| Legacy write | `setValue(name, path, value)` | Writes a path and wakes it. Prefer the proxy. |
| Devtools | `devActive`, `devActivation(active)`, `bindDevActivation(active$)` | Toggle event emission (`bindDevActivation` returns a `Subscription`). |
| | `attachDevtools(adapter \| null)`, `getDevtoolsAdapter()` | Replace or read the adapter. |
| | `devAction$`, `devReadAction$` | The adapter's streams, or `EMPTY` without one. |
| | `emitDevAction`, `emitDevReadAction`, `emitProxyMetrics`, `setMetricsThrottle(ms)` | Emission helpers used by the library. |
| Proxy cache | `setProxyCacheLimit(name, n)`, `getProxyCacheLimit(name)`, `clearProxyCacheLimit(name)` | Per-parent child capacity configured by store name. |
| Advanced | `registerStoreInstance(name, instance)`, `createCallableProxy(path, instance, value)` | Used when constructing a `CreateStore` directly. |

### `createStore` options

| Option | Default | Effect |
| --- | --- | --- |
| `cloneInitialValue` | clone | Any value except `'none'` `structuredClone`s the initial data. `'none'` uses the object you pass. |
| `strict.invalidPath` | off | Throw (instead of warning) when a proxy write or delete targets an invalid path. |
| `strict.deleteUndefined` | off | Throw when a write assigns `undefined` or a key is deleted. |

### Root proxy and `CreateStore` methods

The callable proxy exposes store methods. The instance also exposes the writable `state` view.

| Group | Method | Description |
| --- | --- | --- |
| Read | `readStore(path)`, `getSignalValue(path)` | Non-reactive read by path. |
| | `returnStore()` | The live root data object. Do not mutate it without `wakeUp`. |
| Reactive | `getComputed(path)` | `Signal` for the path. |
| | `getObservable(path)`, `getBehaviorSubject(path)` | RxJS view of the path. |
| | `select(project)`, `computedOf(project)` | Observable / Signal projection with dependency tracking. |
| Write | `instance.state`, `instance.draft` | Untracked, writable JSON. Also available as `store.$draft`. |
| | `setValue(path, value)`, `setValueObserve(path, value)` | Write a path. Throws on an invalid path. |
| | `deleteValue(path)` | Remove a key. |
| | `batch(fn)` | Calls `fn(state)` and returns its result after grouping writes. |
| | `wakeUp(path, mode?)`, `wakeup` | Manual invalidation. The legacy mode is ignored. |
| Array (path-based) | `setArrayMethod(path, value, method, ...args)` | Run a mutator by name (`push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin`). |
| | `queryArray(path, value, method, ...args)` | Run a query by name; also `'length'`. |
| | `findInArray`, `findIndexInArray`, `filterArray`, `mapArray`, `reduceArray`, `someArray`, `everyArray`, `includesInArray`, `indexOfInArray`, `lengthOfArray` | Typed non-reactive queries. |
| | `updateArrayItem(path, index, value)`, `updateArrayItemByFind(path, predicate, value)` | Replace an element. |
| | `deleteFromArray(path, predicate)`, `deleteByIndex(path, index)` | Remove elements. |
| Housekeeping | `cleanupPath(path)` | Drop derived resources under a path. |
| | `enableDevTools(name, showVisualizer?)` | Devtools hook; see [Devtools](#devtools). |
| Fluent | `array(path)` | Fluent chain: `push`, `unshift`, `pop`, `shift`, `sort`, `splice`, `update`, `updateByFind`, `delete`, `deleteByIndex`, `find`, `findIndex`, `filter`, `map`, `reduce`, `some`, `every`, `includes`, `indexOf`, `length`. |
| | `destroy()` | Prefer `signalStore.destroyStore(name)`. |

Also declared, but internal plumbing rather than day-to-day API: `addToComputeStore`,
`deleteFromComputeStore`, `updateBehaviorsBySegments`, `behaviorStore`, `computedStore`,
`devService`, `prefetchCursorWithNode`, `setValueFast`, `setArrayMethodRef`.

### Proxy node surface

Available on every nested proxy (`store.a.b`):

| Member | Behavior |
| --- | --- |
| `node()` | Reactive read of the value. |
| `node = value` / `delete node` | Write / remove. `undefined` removes. |
| `node.length` | Reactive length of an array. |
| `push`, `pop`, `shift`, `unshift`, `splice`, `sort`, `reverse`, `fill`, `copyWithin` | Array mutators. |
| `find`, `findIndex`, `filter`, `map`, `some`, `every`, `includes`, `indexOf`, `reduce` | Array queries; return memoised signals. |
| `node[0]`, `node.child` | Child proxy (or `undefined` if the path does not exist). |
| `$val`, `$signal` | Current value (untracked) / path signal, on every node. |
| `store.$draft` | The whole store as plain, typed JSON (`Draft<T>`): typed writes through the store, untracked reads. |
| `mutate`, `$mutate` | JSNQ mutation (needs `/jsnq`). |
| `$query`, `$queryOne`, `$liveQuery`, `$liveQueryOne` | JSNQ reads (need `/jsnq`). |
| `query`, `pipeline` | JSNQ builders returning signals of result nodes (need `/jsnq`). |
| `pipe`, `subscribe` | Typed RxJS view of the node. |

Proxy members such as `batch` shadow same-named data. Use the plain state view to write
those fields and `getComputed(path)` to observe them, or choose another name.

#JSON fields named `query`, `pipeline` or `mutate` take precedence over their bare
operation aliases on objects. For example, `store.query()` reads a search string.
Use `$query`, `$liveQuery` and `$mutate` for operations on arrays.

## Devtools contract

`AngularStoreDevtools`: `action$`, `readAction$` (`Observable<DevToolsEvent | null>`),
`emitAction(event)`, `emitRead(event)`, `getBehaviorKeys(store)`, `getComputedKeys(store)`.
`DevToolsEvent` is a devtools action plus an optional `storeName`. `DevService` implements the
contract as a `BehaviorSubject` bus with additional typed emit helpers.

## FAQ and troubleshooting

**`TypeError: ... is not a function` or `Cannot read properties of undefined` on a read.**
The path does not exist. Missing paths are `undefined`, not callables. Create the parent
first (`state.user.preferences = {}`), initialise the field, or guard with `?.`.

**`service.name is not a function` (or a compile error) inside `@for`.** Items of
`store.services()` are plain values. Write `service.name`, not `service.name()`.

**`store.services.filter(...)` gives me a function.** Array query methods on the proxy return
memoised signals. Call the result, or use `computed(() => store.services().filter(...))`.

**`for (const s of store.services)` throws "not iterable".** Iterate the value:
`for (const s of store.services())`.

**TypeScript rejects a direct assignment to a callable leaf.** Leaves are typed as
callables. Assign through a write view or use `setValue`; see [TypeScript notes](#typescript-notes).

**`mutate() needs the JSNQ integration. Import '@adsq/angular-signal-store/jsnq' ...`.**
Add `import '@adsq/angular-signal-store/jsnq';` once at bootstrap.

**`Store 'app' already exists`.** `createStore` was called twice with one name (often a
component or test re-creating it). Create the store in a root service, call `useStore(name)`
elsewhere, and `destroyStore(name)` between tests.

**My state key does nothing / returns a function.** It collides with a proxy member or a root
method (`select`, `batch`, `mutate`, `query`, `pipeline`, `length` on arrays, ...). Rename it.
Keys containing `.` are read as nested paths.

**I mutated an object and nothing re-rendered.** The store only wakes writes that go through
the proxy. After `state.user = obj`, changing `obj` (or an object returned by `store.user()`)
bypasses it. Mutate through the proxy, or call `wakeUp(path)` after an out-of-band change.

**Assigning `undefined` removed the key.** That is by design: `undefined` deletes. Use `null`
for "no value", or set `strict: { deleteUndefined: true }` to make it throw.

**`store.x()` returned the old value inside `batch()`.** Callable reads refresh when the
outermost batch ends. Read `store.readStore('x')` when you need the fresh value mid-batch.

**Devtools show nothing.** Providing `provideSignalStoreDevtools()` is not enough; call
`signalStore.devActivation(true)`. The package ships the event bus, not a panel.

**`select()` inside `batch()`.** A selector whose inputs change inside `batch()` emits once,
synchronously, when the outermost batch ends, with the final value.

## Compatibility

- **Angular** `>=20.0.0 <23.0.0`. This repository builds and runs its checks against Angular
  20.3, the lowest supported line; 21 and 22 are covered by the peer range.
- **Package format.** Angular Package Format with **partial compilation**
  (`compilationMode: partial`), compiled against the lowest supported Angular. Your
  application's Angular linker finishes compilation with your own Angular version, which keeps a
  single framework runtime and forward-linker compatibility.
- **Reactivity.** Path reads use readonly Angular signals and the package has no
  `zone.js` dependency.
- **RxJS** `^6.5.3 || ^7.4.0`, **TypeScript** declarations built with 5.8.
- **Module format.** ESM only (`"type": "module"`, exports map with `.`, `./jsnq`,
  `./devtools`). `sideEffects` marks only the `/jsnq` entry, so bundlers keep its registration
  import.

## Examples

`examples/` contains short, runnable, headless TypeScript examples (basic store, arrays,
JSNQ queries, named stores with `waitForStore`, and devtools). They run under `bun` with no
browser:

```sh
npm run examples
```

See [`examples/README.md`](./examples/README.md).

## Use with AI coding agents

The package ships a `SKILL.md` written in the [Agent Skills](https://agentskills.io) format,
covering the architecture rule, the template rules, batching, wake modes and JSNQ. Install it
so an agent applies the store correctly instead of guessing at the proxy API:

```sh
# this project only
mkdir -p .claude/skills/angular-signal-store
cp node_modules/@adsq/angular-signal-store/SKILL.md .claude/skills/angular-signal-store/

# or for every project
mkdir -p ~/.claude/skills/angular-signal-store
cp node_modules/@adsq/angular-signal-store/SKILL.md ~/.claude/skills/angular-signal-store/
```

Claude Code picks the skill up without a restart and loads it when the task involves this
store. Agents that do not read `.claude/skills/` can be pointed at
`node_modules/@adsq/angular-signal-store/SKILL.md` directly. Contributors: see
[`AGENTS.md`](./AGENTS.md).

## Contributing and verification

```sh
npm run typecheck          # tsc --noEmit
npm run test:smoke         # headless smoke (bun)
npm run test:jsnq-optional # the /jsnq entry is genuinely optional
npm run examples           # all runnable examples
npm run typecheck:examples # tsc over examples/
npm run build              # ng-packagr
npm pack --dry-run         # inspect the tarball
```

## License

MIT


### Snapshot and array update details

Reads that expose JSON branches keep those branches stable across subsequent store writes, even
when a raw read occurs between two writes in the same batch. Untouched branches are shared.
A splice refreshes only observed rows in its changed range; a same-length replacement does not
recompute following rows. The core ownership rules are shared with the Solid adapter's opt-in
copy-on-write mode, while Angular retains its own signal tree and observable notifications.

## Stage benchmarks

The three stores use one [JSNQ benchmark runner](https://github.com/adsqx/jsnq/tree/main/bench).
Check out the current JSNQ `main` at `../jsnq` next to this repository.
Tests and benchmarks use the full Git SHA in `devDependencies` and the lockfiles.
Use `npm ci` with lifecycle scripts enabled so the Git dependency builds from source.
The two benchmark commands check the Git declaration against both the npm lock and
the installation record in `node_modules` before measuring. From the store checkout run

```sh
npm ci
npm run --silent bench:pipeline -- --quick --stage=state --stage=state-cached
npm run --silent bench:pipeline -- --quick --stage=batch-sparse --stage=batch-repeat --rows=512 --writes=8 --observers=64
npm run --silent bench:pipeline -- --stage=notify --rows=512 --observers=64 --profile --jsonl
npm ci --prefix ../jsnq/bench
npm run --silent bench:pipeline -- --quick --compare
npm run --silent bench:size
```

The store-only measurements require only the checkout and the built store. The last two use
the separate comparison dependencies. The JSON report includes round medians, p95, projection counts for notifications, and optional V8 self-time samples.
These are store operations. To measure a component, profile its rendering separately.
