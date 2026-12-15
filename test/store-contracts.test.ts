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
