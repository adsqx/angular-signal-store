// Compile-time contract: the proxy types match what the proxy returns at runtime.
// Typechecked by `npm run test:types`.
import type { Signal } from '@angular/core';
import type { StoreProxy } from '../src/public-api';

type Item = { id: number; title: string; done: boolean };
type State = { items: Item[]; tags: string[]; user: { name: string } };
declare const store: StoreProxy<State>;

// Array query methods return a signal of the result.
const done: Signal<Item[]> = store.items.filter((i) => i.done);
const doneNow: Item[] = store.items.filter((i) => i.done)();
const first: Signal<Item | undefined> = store.items.find((i) => i.id === 1);
const titles: Signal<string[]> = store.items.map((i) => i.title);
const total: Signal<number> = store.items.reduce((sum, i) => sum + i.id, 0);
const hasTag: Signal<boolean> = store.tags.includes('a');
const byValue: Signal<string[]> = store.tags.filter('a');
// @ts-expect-error — the query result is a signal, not an array
const wrong: Item[] = store.items.filter((i) => i.done);

// Reads, indexing, length and mutations keep their types.
const all: Item[] = store.items();
const title: string = store.items[0].title();
const len: number = store.items.length;
const pushed: number = store.items.push({ id: 3, title: 't', done: false });
const name: string = store.user.name();

void [done, doneNow, first, titles, total, hasTag, byValue, wrong, all, title, len, pushed, name];

// select / computedOf hand the projection the live proxy; every node has $val / $signal.
declare const api: import('../src/public-api').CreateStore<State>;
const sel = api.select((s) => s.user.name());
const cmp: Signal<number> = api.computedOf((s) => s.items().length);
const plain: string = store.user.name.$val;
const sig: Signal<string> = store.user.name.$signal;
const itemsVal: Item[] = store.items.$val;
void [sel, cmp, plain, sig, itemsVal];

// State declared as an interface (no index signature) is accepted.
interface Settings { theme: string; size: number }
declare const ss: import('../src/public-api').SignalStore;
const settings = ss.createStore<Settings>({ theme: 'dark', size: 1 }, 'settings');
const theme: string = settings.theme();
void theme;

const observable: import('rxjs').Observable<string> = api.getObservable('items[0].title');
const named: Promise<StoreProxy<State>> = ss.waitForStore<State>('named');
void [observable, named];

type Payment = {type:'card'; last4:string} | {type:'wire'; iban:string};
type Card = Extract<Payment,{type:'card'}>;
declare const ledger: StoreProxy<{items:Payment[]; slot:readonly [string,number]; profile?:{id:number}}>;
const isCard = (p:Payment):p is Card => p.type === 'card';
const cards: Signal<Card[]> = ledger.items.filter(isCard);
const maybeCard: Signal<Card|undefined> = ledger.items.find(isCard);
const fluentCards: Card[] = ledger.array('items').filter(isCard);
const slotLabel: string = ledger.slot[0]();
const slotValue: import('rxjs').Observable<number> = ledger.getObservable('slot[1]');
const possible: import('rxjs').Observable<number|undefined> = ledger.getObservable('profile.id');
// @ts-expect-error a tuple label is not a number
const badSlot: number = ledger.slot[0]();
// @ts-expect-error optional ancestors can be absent
const required: import('rxjs').Observable<number> = ledger.getObservable('profile.id');

// Both views write the same data. The reactive root can still have a field named "state".
interface App {
  readonly state: { readonly title: string };
  readonly pair: readonly [name: string, value: number];
  readonly rows: readonly { readonly count: number }[];
  optional?: { nick?: string };
  empty: null;
}
const app = ss.getStore<App>('app');
const stateTitle: string = app.proxy.state.title();
const empty: null = app.proxy.empty();
app.state.state.title = 'A';
app.state.pair[1] = 3;
app.batch(state => { state.rows[0].count++; });
const newLength: number = app.proxy.batch(state => state.rows.push({ count: 2 }));
const batchValue: boolean = app.proxy.batch(() => true);
const maybeTitle: string | undefined = app.proxy.optional?.nick?.();
const tupleValue: number | undefined = app.proxy.readStore('pair[1]');
const arrayLength: number | undefined = app.proxy.readStore('rows.length');
app.proxy.setValue('rows[0].count', 3);
app.proxy.setValue('pair.1', 42);
app.proxy.setValue('optional', undefined);
declare const runtimePath: string;
app.proxy.setValue(runtimePath, 'dynamic');
// @ts-expect-error a readonly tuple becomes writable without widening either entry
app.state.pair[1] = 'bad';
// @ts-expect-error each batch callback preserves exact field types
app.proxy.batch(state => { state.state.title = false; });
// @ts-expect-error wrong element type in the writable JSON view
app.state.rows.push({ count: 'one' });
// @ts-expect-error the signal view still requires a call
app.proxy.state.title = 'bad';
// @ts-expect-error a known path constrains its value
app.proxy.setValue('rows[0].count', 'bad');
// @ts-expect-error literal dot path preserves tuple position
app.proxy.setValueObserve('pair.0', 2);
// @ts-expect-error known array item type is checked
app.proxy.updateArrayItem('rows', 0, { count: false });
// @ts-expect-error predicate inference cannot widen writes
app.proxy.updateArrayItemByFind('rows', row => row.count === 2, { count: 'bad' });
// @ts-expect-error optional data can be missing at runtime
app.proxy.optional.nick();
const jsnqRows: Item[] = store.items.$query();
const jsnqOne: Item | null = store.items.$queryOne();
const jsnqLive: () => Item[] = store.items.$liveQuery();
const jsnqProjection: () => string | null = store.items.$liveQueryOne<string>();
