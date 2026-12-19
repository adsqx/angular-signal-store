import {expect,test} from 'bun:test';
import {SignalStore} from '../src/public-api';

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
