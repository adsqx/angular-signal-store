import type {Signal} from '@angular/core';
import type { Draft, JsonOperator } from '@adsq/jsnq/core/types';
import type {Observable,Subscribable} from 'rxjs';
import type {CreateStore} from '../core/create-store';

type Key = string | number;

type ArrayPathHead<T, C extends string> = T extends readonly (infer E)[]
  ? C extends 'length' ? number
    : C extends `${number}` ? C extends keyof T ? T[C] : E : unknown
  : C extends keyof T ? T[C] : unknown;
type Normalize<P extends string> =
  P extends `${infer A}[${infer I}]${infer Tail}` ? Normalize<`${A}.${I}${Tail}`> : P;
type LookupPath<T,P extends string> =
  T extends null | undefined ? undefined
  : P extends `${infer Head}.${infer Tail}` ? LookupPath<ArrayPathHead<T,Head>,Tail>
  : ArrayPathHead<T,P>;
export type StorePathValue<T, P extends string> = string extends P ? unknown : LookupPath<T,Normalize<P>>;
export type ArrayItem<T,P extends string> = NonNullable<StorePathValue<T,P>> extends readonly (infer U)[] ? U : unknown;
export type Predicate<T> = (item:T,index:number,array:T[])=>unknown;
type Guard<T,S extends T> = (item:T,index:number,array:T[])=>item is S;
type By<T> = Predicate<T> | T;
export interface ArrayChain<T> {
  push(value:T):ArrayChain<T>;
  unshift(value:T):ArrayChain<T>;
  pop():ArrayChain<T>;
  shift():ArrayChain<T>;
  sort(compare?:(a:T,b:T)=>number):ArrayChain<T>;
  reverse():ArrayChain<T>;
  splice(start:number,deleteCount?:number,...items:T[]):ArrayChain<T>;
  update(index:number,value:T):ArrayChain<T>;
  updateByFind(predicate:By<T>,value:T):ArrayChain<T>;
  delete(predicate:By<T>):ArrayChain<T>;
  deleteByIndex(index:number):ArrayChain<T>;
  find<S extends T>(predicate:Guard<T,S>):S|undefined;
  find(predicate:By<T>):T|undefined;
  findIndex(predicate:By<T>):number;
  filter<S extends T>(predicate:Guard<T,S>):S[];
  filter(predicate:By<T>):T[];
  map<U>(project:(item:T,index:number,array:T[])=>U):U[];
  reduce<U>(project:(acc:U,item:T,index:number,array:T[])=>U,initial:U):U;
  some(predicate:By<T>):boolean;
  every(predicate:By<T>):boolean;
  includes(value:T):boolean;
  indexOf(value:T):number;
  length():number;
}

type ArraySignal<T> = {
  /** Enabled at runtime by importing the optional /jsnq entry. */
  mutate(...ops: JsonOperator[]): T[];
  $mutate(...ops: JsonOperator[]): T[];
  $query<R = T>(...ops: JsonOperator[]): R[];
  $queryOne<R = T>(...ops: JsonOperator[]): R | null;
  $liveQuery<R = T>(...ops: JsonOperator[]): () => R[];
  $liveQueryOne<R = T>(...ops: JsonOperator[]): () => R | null;

  readonly [index:number]: ProxyCallable<T>;
  readonly length:number;
  push(...items:T[]):number;
  unshift(...items:T[]):number;
  pop():T|undefined;
  shift():T|undefined;
  splice(start:number,deleteCount?:number,...items:T[]):T[];
  sort(compare?:(a:T,b:T)=>number):T[];
  reverse():T[];
  fill(value: T, start?: number, end?: number): T[];
  copyWithin(target: number, start: number, end?: number): T[];
  find<S extends T>(predicate:Guard<T,S>):Signal<S|undefined>;
  find(predicate:Predicate<T>):Signal<T|undefined>;
  find(value:T):Signal<T|undefined>;
  findIndex(predicate:Predicate<T>):Signal<number>;
  findIndex(value:T):Signal<number>;
  filter<S extends T>(predicate:Guard<T,S>):Signal<S[]>;
  filter(predicate:Predicate<T>):Signal<T[]>;
  filter(value:T):Signal<T[]>;
  map<U>(project:(item:T,index:number,array:T[])=>U):Signal<U[]>;
  reduce<U>(project:(acc:U,item:T,index:number,array:T[])=>U,initial:U):Signal<U>;
  reduce(project:(acc:T,item:T,index:number,array:T[])=>T):Signal<T>;
  some(predicate:Predicate<T>):Signal<boolean>;
  some(value:T):Signal<boolean>;
  every(predicate:Predicate<T>):Signal<boolean>;
  every(value:T):Signal<boolean>;
  includes(value:T):Signal<boolean>;
  indexOf(value:T):Signal<number>;
};
type NodeFields<T> = [T] extends [never] ? {} : T extends readonly (infer E)[] ? ArraySignal<E> & {
    readonly [K in keyof T & `${number}`]: ProxyCallable<T[K]>
  }
  : T extends object ? { readonly [K in keyof T as K extends Key ? K : never]: ProxyCallable<T[K]> } : {};
export type ProxyCallable<T> = (()=>T) & NodeFields<NonNullable<T>> & {
  readonly $signal:Signal<T>;
  readonly $val:T;
  readonly subscribe:Subscribable<T>['subscribe'];
  readonly pipe:Observable<T>['pipe'];
};
/** Callable service operations exposed by the root proxy (not its instance data). */
const STORE_METHODS = [
  'returnStore', 'setValue', 'setValueObserve', 'setValueFast', 'deleteValue',
  'batch', 'readStore', 'getSignalValue', 'getComputed', 'addToComputeStore',
  'deleteFromComputeStore', 'getBehaviorSubject', 'getObservable', 'select', 'computedOf',
  'wakeup', 'wakeUp', 'wakeUpVersionPath', 'wakeUpMutationPath', 'wakeUpArrayMutation',
  'updateBehaviorsBySegments', 'commitMutationPrecise', 'setDependencyMode', 'setTrackReads', 'setCloneComputedOutputs',
  'setPreciseMutationWake', 'setBehaviorUpdatesEnabled', 'prefetchCursorWithNode', 'cleanupPath', 'destroy',
  'enableDevTools', 'setArrayMethod', 'setArrayMethodRef', 'queryArray', 'findInArray',
  'findIndexInArray', 'filterArray', 'mapArray', 'reduceArray', 'someArray',
  'everyArray', 'includesInArray', 'indexOfInArray', 'lengthOfArray', 'updateArrayItem',
  'updateArrayItemByFind', 'deleteFromArray', 'deleteByIndex', 'array',
] as const satisfies readonly (keyof CreateStore)[];
export const ROOT_METHODS: ReadonlySet<string> = new Set(STORE_METHODS);
export type StoreMethods<T extends object> = Pick<CreateStore<T>, typeof STORE_METHODS[number]>;

export type StoreProxy<T extends object = Record<string, unknown>> = {
  readonly [K in keyof T as K extends keyof StoreMethods<T> | '$draft' ? never : K]: ProxyCallable<T[K]>
} & StoreMethods<T> & { readonly $draft: Draft<T> };
