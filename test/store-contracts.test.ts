import {expect,test} from 'bun:test';
import {createStore, SignalStore} from '../src/public-api';

test('select observes writes from the initial subscriber and releases the subscription',()=>{
 const s=new SignalStore().createStore({n:1},'reentrant');
 const seen:number[]=[];
 const sub=s.select(x=>x.n()).subscribe(n=>{seen.push(n);if(n===1)s.setValue('n',2);});
 sub.unsubscribe();s.setValue('n',3);
 expect(seen).toEqual([1,2]);
});

test('failed cloning leaves the name reusable and waiters intact',async()=>{
 const api=new SignalStore();
 const wait=api.waitForStore('retry',{timeoutMs:1000});
 expect(()=>api.createStore({x:()=>1},'retry')).toThrow();
 const actual=api.createStore({x:1},'retry');
 expect(await wait).toBe(actual);
});

test('a timed-out waiter detaches its abort listener without cancelling peers',async()=>{
 const api=new SignalStore(), {signal}=new AbortController();
 const remove=signal.removeEventListener.bind(signal);
 let removed=0;
 signal.removeEventListener=(...args)=>{removed++;remove(...args);};
 const peer=api.waitForStore('late',{timeoutMs:1000});
 await expect(api.waitForStore('late',{timeoutMs:1,signal})).rejects.toThrow('timed out');
 expect(removed).toBe(1);
 const created=api.createStore({n:1},'late');
 expect(await peer).toBe(created);
});

test('array commands preserve string payloads, array results and integer indices',()=>{
 const s=new SignalStore().createStore({list:['a'],matrix:[[1,2]]},'arrays');
 s.array('list').push('pop').unshift('shift');
 expect(s.list()).toEqual(['shift','a','pop']);
 expect(s.matrix.find(()=>true)()).toEqual([1,2]);
 expect(()=>s.array('list').update(1.5,'x')).toThrow();
 s.array('list').deleteByIndex(1.5);
 expect(()=>{s.$draft.list.length=-1;}).toThrow(RangeError);
 expect(s.list()).toEqual(['shift','a','pop']);
});

test('cross-store draft transfers read the source, not a same-name path on the target',()=>{
 const api=new SignalStore();
 const a=api.createStore({row:{n:1}},'left');
 const b=api.createStore({row:{n:2},items:[{n:0}]},'right');
 b.$draft.row=a.$draft.row;
 b.$draft.items.push(a.$draft.row);
 a.$draft.row.n=5;
 expect(b.row.n()).toBe(1);
 expect(b.items[1].n()).toBe(1);
 b.$draft.items[1].n=7;
 expect(b.row.n()).toBe(1);
});

test('nested draft references do not retain the source proxy',()=>{
 const api=new SignalStore();
 const a=api.createStore({row:{n:2}},'source');
 const b=api.createStore({rows:[] as {row:{n:number}}[]},'destination');
 const input={row:a.$draft.row};
 b.$draft.rows.push(input);
 a.$draft.row.n=55;
 expect(input.row.n).toBe(55);
 expect(b.rows()[0].row.n).toBe(2);
 expect(structuredClone(b.rows())).toEqual([{row:{n:2}}]);
});

test('raw snapshots kept between writes inside one batch are not edited later', () => {
 const s = new SignalStore().createStore({ row: { n: 0 }, untouched: { v: 4 } }, 'snapshot-in-batch');
 const stable = s.untouched();
 let held: ReturnType<typeof s.row> | undefined;
 let root: unknown;
 const seen: number[] = [];
 const subscription = s.select(value => value.row.n()).subscribe(n => seen.push(n));
 s.batch(() => {
  s.$draft.row.n = 1;
  held = s.readStore('row') as ReturnType<typeof s.row>;
  root = s.readStore('untouched');
  s.$draft.row.n = 2;
 });
 expect(held?.n).toBe(1);
 expect(root).toBe(stable);
 expect(s.row.n()).toBe(2);
 expect(s.untouched()).toBe(stable);
 expect(seen).toEqual([0, 2]);
 subscription.unsubscribe();
});

test('wide splices wake only observed paths with new values, including length', () => {
 const s = new SignalStore().createStore({ rows: Array.from({ length: 10_000 }, (_, i) => ({ n: i })) }, 'sparse-array');
 const seen = [0, 0, 0];
 const first = s.computedOf(value => { seen[0]!++; return value.rows[0].n(); });
 const at = s.computedOf(value => { seen[1]!++; return value.rows[9_999].n(); });
 const size = s.computedOf(value => { seen[2]!++; return value.rows.length; });
 expect([first(), at(), size()]).toEqual([0, 9_999, 10_000]);
 s.rows.splice(10, 9890);
 expect([first(), at(), size()]).toEqual([0, undefined, 110]);
 expect(seen).toEqual([1, 2, 2]);
});

test('state, draft and batch share one view without shadowing a data key named state', () => {
  const registry = new SignalStore();
  const data = { state: { count: 1 }, rows: [{ id: 1 }] };
  const proxy = registry.createStore(data, 'views');
  const api = registry.getStore<typeof data>('views');
  const { state } = api;
  expect(state).toBe(api.draft);
  expect(state).toBe(proxy.$draft);
  expect(proxy.state.count()).toBe(1);
  const seen: number[] = [];
  const subscription = proxy.select(s => s.state.count() + s.rows.length).subscribe(v => seen.push(v));
  const result = proxy.batch(s => {
    expect(s).toBe(state);
    s.state.count++;
    api.batch(inner => inner.rows.push({ id: 2 }));
    expect(s.rows.length).toBe(2);
    return s.state.count + s.rows.length;
  });
  expect(result).toBe(4);
  expect(seen).toEqual([2, 4]);
  expect(() => proxy.batch(s => { s.state.count++; throw new Error('test'); })).toThrow('test');
  expect(seen).toEqual([2, 4, 5]);
  subscription.unsubscribe();
});

test('deleting a previously read key retires the lookup, keeps held signals alive and allocates no subject', () => {
  const registry = new SignalStore();
  const model: { user: { nick?: string } } = { user: { nick: 'Ann' } };
  const proxy = registry.createStore(model, 'deletion');
  const api = registry.getStore<typeof model>('deletion');
  const held = proxy.user.nick!;
  const read = proxy.computedOf(s => s.user.nick?.());
  expect(read()).toBe('Ann');
  delete api.state.user.nick;
  expect(proxy.user.nick).toBeUndefined();
  expect(held()).toBeUndefined();
  expect(read()).toBeUndefined();
  expect(Object.keys(api.behaviorStore)).toEqual([]);
  api.state.user.nick = 'Ada';
  expect(held()).toBe('Ada');
  expect(read()).toBe('Ada');
  api.state.user = {};
  expect(proxy.user.nick).toBeUndefined();
  expect(read()).toBeUndefined();
});

test('callable proxy lookups only expose public methods and own data keys', () => {
  const proxy = new SignalStore().createStore({ node: { n: 1 }, put: 'data', valid: 1 }, 'keys');
  expect(proxy.put()).toBe('data');
  expect(proxy.valid()).toBe(1);
  expect(Reflect.get(proxy, 'constructor')).toBeUndefined();
  expect(Reflect.get(proxy.node, 'hasOwnProperty')).toBeUndefined();
  expect(proxy.readStore('node.toString')).toBeUndefined();
  expect(proxy.batch).toBe(proxy.batch);
});

test('array dispatch follows replacement, and detached methods use current data', () => {
  const registry = new SignalStore();
  const value: { a: number[] | { push: string; length: string } } = { a: { push: 'x', length: 'y' } };
  const proxy = registry.createStore(value, 'shapes');
  const api = registry.getStore<typeof value>('shapes');
  const node = proxy.a;
  const old = Reflect.get(node, 'push');
  expect(old()).toBe('x');
  expect(Reflect.get(node, 'length')()).toBe('y');
  api.state.a = [3, 2, 1];
  expect(Reflect.get(node, 'push')(0)).toBe(4);
  expect(Reflect.get(node, 'length')).toBe(4);
  const fill = api.state.a.fill;
  api.state.a = [1, 2, 3];
  expect(fill(8, 1, 2)).toBe(api.state.a);
  expect(proxy.a()).toEqual([1, 8, 3]);
  const before = proxy.a();
  api.state.a.copyWithin(1, 2);
  expect(before).toEqual([1, 8, 3]);
  expect(proxy.a()).toEqual([1, 3, 3]);
  api.state.a = { push: 'new', length: 'updated' };
  expect(Reflect.get(node, 'push')()).toBe('new');
  expect(Reflect.get(node, 'length')()).toBe('updated');
});

test('array length observes only size and shrinking length invalidates removed elements', () => {
  const proxy = new SignalStore().createStore({ rows: [{ id: 1 }, { id: 2 }] }, 'length');
  let runs = 0;
  const size = proxy.computedOf(s => (++runs, s.rows.length));
  const tail = proxy.rows[1].id;
  expect([size(), tail()]).toEqual([2, 2]);
  proxy.batch(state => { state.rows[0].id = 3; });
  proxy.rows.reverse();
  proxy.rows.splice(0, 1, { id: 4 });
  expect([size(), runs, tail()]).toEqual([2, 1, 3]);
  proxy.setValue('rows.length', 1);
  expect([size(), runs, tail()]).toEqual([1, 2, undefined]);
  proxy.batch(state => { state.rows.length = 5; });
  expect([size(), runs]).toEqual([5, 3]);
  proxy.array('rows').splice(1);
  expect(proxy.rows()).toEqual([{ id: 4 }]);
});

test('callable writes resolve nested state views and bracket fast writes notify dot paths', () => {
  const registry = new SignalStore();
  const source = registry.createStore({ row: { n: 2 } }, 'source-view');
  const target = registry.createStore({ value: { n: 1 }, rows: [{ n: 0 }] }, 'destination-view');
  const view = source.$draft.row;
  target.rows.push(view);
  target.setValue('value', view);
  target.updateArrayItem('rows', 0, view);
  source.batch(state => { state.row.n = 9; });
  expect(structuredClone(target.returnStore())).toEqual({ value: { n: 2 }, rows: [{ n: 2 }, { n: 2 }] });
  const held = target.rows[0].n;
  expect(held()).toBe(2);
  target.setValueFast('rows[0].n', 3);
  expect(held()).toBe(3);
  expect(target.rows[1].n()).toBe(2);
  expect(target.value.n()).toBe(2);
});

test('untracked primitive navigation does not let later writes edit retained snapshots', () => {
  const proxy = new SignalStore().createStore({ list: [{ count: 0 }] }, 'snapshots');
  const held = proxy.list();
  proxy.batch(state => {
    state.list[0].count++;
    const between = proxy.readStore('list');
    state.list[0].count++;
    expect(between).toEqual([{ count: 1 }]);
  });
  expect(held).toEqual([{ count: 0 }]);
  expect(proxy.list[0].count()).toBe(2);
});

test('the state view keeps proxy strictness and never exposes a prototype as data', () => {
  const registry = new SignalStore();
  const proxy = registry.createStore({ nested: { n: 1 } }, 'strict', {
    strict: { invalidPath: true, deleteUndefined: true },
  });
  const state = proxy.$draft;
  expect(Reflect.get(state.nested, '__proto__')).toBeUndefined();
  expect(() => Reflect.set(state, '__proto__', {})).toThrow('Invalid path');
  expect(() => proxy.batch(s => Reflect.deleteProperty(s.nested, 'n'))).toThrow('strict mode');
  expect(proxy.nested.n()).toBe(1);
});

test('the common factory creates isolated reactive stores without a shared registry', () => {
  const a = createStore({user: {name: 'Ann'}});
  const b = createStore({user: {name: 'Bob'}});
  a.state.user.name = 'Ada';
  a.batch(state => { state.user.name += '!'; });
  expect(a.proxy.user.name()).toBe('Ada!');
  expect(b.proxy.user.name()).toBe('Bob');
  a.destroy();
  b.destroy();
});

test('literal keys cannot redirect state writes, deletes or nested views to another path', () => {
  const api = createStore({ a: { b: 1 }, 'a.b': 2, rows: [{ n: 3 }], 'rows[0]': { n: 4 } });
  const { state } = api;
  for (const key of ['a.b', 'rows[0]', '', 'a\\b']) {
    expect(() => Reflect.set(state, key, 9)).toThrow('Ambiguous state key');
    expect(() => Reflect.deleteProperty(state, key)).toThrow('Ambiguous state key');
  }
  expect(() => { state['rows[0]'].n = 9; }).toThrow('Ambiguous state key');
  expect(state.a.b).toBe(1);
  expect(state['a.b']).toBe(2);
  expect(state.rows[0]!.n).toBe(3);
  expect(Reflect.get(state.a, '__proto__')).toBeUndefined();
  api.destroy();
});
