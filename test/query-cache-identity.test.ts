import {expect,test} from 'bun:test';
import {SignalStore} from '../src/public-api';

test('same-source closures do not share computed results',()=>{
 const s=new SignalStore().createStore({n:[1,2,3]},'query-closures');
 const predicate=(min:number)=>(v:number)=>v>=min;
 const one=predicate(1), three=predicate(3);
 const a=s.n.filter(one), b=s.n.filter(three);
 expect(a()).toEqual([1,2,3]);expect(b()).toEqual([3]);
 expect(a).not.toBe(b);expect(s.n.filter(one)).toBe(a);
 s.$draft.n.push(4);
 expect(b()).toEqual([3,4]);
 for(let i=0;i<80;i++)s.n.filter(predicate(i))();
 s.$draft.n.push(5);
 expect(a()).toEqual([1,2,3,4,5]);expect(b()).toEqual([3,4,5]);
});
