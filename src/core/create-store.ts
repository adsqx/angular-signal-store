/** v2 `CreateStore`: the same public members as the current store, over the immutable core. */
import { computed, untracked, type Signal } from '@angular/core';
import { Observable, type BehaviorSubject } from 'rxjs';
import { isValidDotPath, normalizeDotPath } from '@adsq/jsnq/data-engine';
import { StoreCore } from './store-core';
import { type Data, isObj, segmentsOf } from '../internal/path';
import { arrayChain } from '../array/array-chain';
import { arrayOp, asPredicate, nativeArgs, runQuery } from '../array/array-ops';
import { createRoot, type ProxyHost } from '../proxy/proxy-handler';
import { draftView, unwrap } from '../proxy/draft';
import { jsnqApi, requireJsnq } from './jsnq-contract';
import type { SignalStore } from './signal-store';
import type { Draft } from '@adsq/jsnq/core/types';
import type { ArrayChain, ArrayItem, Predicate, StorePathValue, StoreProxy } from '../proxy/types';

const shallow = (v: unknown): unknown => (Array.isArray(v) ? v.slice() : isObj(v) ? { ...v } : v);

export class CreateStore<T extends object = Data> {
  readonly core = new StoreCore({});
  preciseMutationWake = false;
  private proxyRef?: unknown;
  private stateRef?: Draft<T>;
  private readonly drafts = new Map<string, object>();
  private readonly computeds = new Map<string, Signal<unknown>>();
  /** The proxy tree's view of this store (kept off the instance so its names never shadow data keys). */
  readonly host: ProxyHost & { strictInvalidPath: boolean; strictDeleteUndefined: boolean };

  constructor(readonly signalStore: SignalStore, readonly storeName: string, _proxyFactory?: unknown, _devService?: unknown) {
    if (!storeName || typeof storeName !== 'string') throw new Error(`Invalid store name: ${String(storeName)}`);
    const self = this;
    this.host = {
      core: this.core,
      strictInvalidPath: false,
      strictDeleteUndefined: false,
      set(path, value) {
        if (!isValidDotPath(path)) return self.invalidPath('setValueFast', path);
        const data = unwrap(value);
        if (data === undefined) return this.remove(path);
        self.setValueFast(path, data);
      },
      remove(path) {
        if (this.strictDeleteUndefined) throw new Error(`Delete operation is not allowed in strict mode for path: ${path}`);
        if (!isValidDotPath(path)) return self.invalidPath('deleteValue', path);
        // Existing subjects follow the commit. A plain delete must not allocate a new one.
        self.put(normalizeDotPath(path), undefined, 'delete');
      },
      arrayMutation: (path, method, args) => this.arrayMutation(path, method, args),
      draft: () => this.draft,
      member: (key) => {
        const m = (this as unknown as Record<string, unknown>)[key];
        return typeof m === 'function' ? m.bind(this) : undefined;
      },
      signalOf: (normalized) => this.register(normalized),
      apiMethod: (key, path) => {
        const api = jsnqApi();
        return api ? api(key, this, path) : () => requireJsnq(key);
      },
    };
    signalStore.registerStoreInstance(storeName, this as unknown as CreateStore);
  }

  get store(): T { return this.core.data as T; }
  returnStore(): T { return this.store; }
  /** The callable store proxy (also what `select` / `computedOf` projections receive). */
  get proxy(): StoreProxy<T> { return (this.proxyRef ??= createRoot(this.host)) as StoreProxy<T>; }
  /** Untracked JSON view. Every write takes the same path as an assignment on the proxy. */
  get state(): Draft<T> { return this.stateRef ??= draftView(this.host, '', this.drafts) as Draft<T>; }
  get draft(): Draft<T> { return this.state; }
  get createServiceGetter(): undefined { return undefined; }
  get getCreateService(): undefined { return undefined; }
  get computedStore(): Record<string, Signal<unknown>> { return Object.fromEntries(this.computeds); }
  get behaviorStore(): Record<string, BehaviorSubject<unknown>> { return this.core.subjectsObject(); }

  private invalidPath(op: string, path: string): void {
    const message = `Invalid path for ${op}: ${path}`;
    if (this.host.strictInvalidPath) throw new Error(message);
    console.warn(message);
  }

  private valid(path: string, context: string): string {
    if (!isValidDotPath(path)) throw new Error(`Invalid path format for ${context}: ${String(path)}`);
    return normalizeDotPath(path);
  }

  private dev(type: string, payload: Data): void {
    if (!this.signalStore.devActive) return;
    this.core.seal(); // the event holds references: the next write must not edit them in place
    this.signalStore.emitDevAction(this.storeName, { type, payload } as never);
  }

  // Writes
  private put(normalized: string, value: unknown, mode: 'write' | 'observe' | 'delete'): void {
    const remove = mode !== 'write' && value === undefined;
    const segs = segmentsOf(normalized);
    const previous = remove ? this.core.remove(segs) : this.core.write(segs, value, normalized);
    if (mode === 'observe') this.core.subject(normalized);
    if (this.signalStore.devActive) this.dev('SET_VALUE_OBSERVE', { path: normalized, value, oldValue: previous });
  }

  setValue<P extends string>(path: P, value: NoInfer<StorePathValue<T, P>> | undefined): void;
  setValue(path: string, value: unknown): void { this.put(this.valid(path, 'setValue'), unwrap(value), 'observe'); }
  setValueObserve<P extends string>(path: P, value: NoInfer<StorePathValue<T, P>> | undefined): void;
  setValueObserve(path: string, value: unknown): void { this.put(this.valid(path, 'observe operation'), unwrap(value), 'observe'); }
  setValueFast(path: string, value: unknown): void { this.put(normalizeDotPath(path), value, 'write'); }
  deleteValue(path: string): void { this.put(this.valid(path, 'delete operation'), undefined, 'observe'); }
  batch<R>(fn: (state: Draft<T>) => R): R {
    return this.core.batch(() => fn(this.state));
  }

  // Reads and reactive accessors
  readStore<P extends string>(path: P): StorePathValue<T, P> | undefined;
  readStore(path: string): unknown { return path && typeof path === 'string' ? this.core.read(path) : undefined; }
  getSignalValue<P extends string>(path: P): StorePathValue<T, P> | undefined;
  getSignalValue(path: string): unknown { return isValidDotPath(path) ? this.core.read(path) : undefined; }

  getComputed<P extends string>(path: P): Signal<StorePathValue<T,P>> | undefined;
  getComputed(path: string): Signal<unknown> | undefined {
    const normalized = this.valid(path, 'computed signal');
    if (this.core.peek(normalized) === undefined) return undefined;
    return this.register(normalized);
  }

  private register(normalized: string): Signal<unknown> {
    const node = this.core.node(normalized);
    if (!this.computeds.has(normalized)) {
      this.computeds.set(normalized, node);
      if (this.signalStore.devActive) this.dev('COMPUTED_STORE_UPDATE', { action: 'add', path: normalized, keys: [...this.computeds.keys()] });
    }
    return node;
  }

  addToComputeStore(path: string): void { this.getComputed(path); }
  deleteFromComputeStore(path: string): void {
    for (const key of [...this.computeds.keys()]) if (key === path || key.startsWith(`${path}.`)) this.computeds.delete(key);
  }
  getBehaviorSubject(path: string): BehaviorSubject<unknown> { return this.core.subject(this.valid(path, 'BehaviorSubject')); }
  getObservable<P extends string>(path: P): Observable<StorePathValue<T,P>>;
  getObservable(path: string): Observable<unknown> { return this.core.subject(this.valid(path, 'Observable')); }

  select<TOut>(project: (s: StoreProxy<T>) => TOut): Observable<TOut> {
    return new Observable<TOut>((subscriber) => {
      const projected = computed(() => project(this.proxy));
      let has = false;
      let last!: TOut;
      const emit = () => {
        let value: TOut;
        try {
          value = untracked(projected);
        } catch (error) {
          subscriber.error(error);
          return;
        }
        if (!has || !Object.is(value, last)) {
          has = true;
          last = value;
          subscriber.next(value);
        }
      };
      // A subscriber may synchronously write or unsubscribe on the first value.
      subscriber.add(this.core.onCommit(emit));
      emit();
    });
  }

  computedOf<TOut>(project: (s: StoreProxy<T>) => TOut): Signal<TOut> { return computed(() => project(this.proxy)); }

  // Wake: consumers depend on references, so a forced wake replaces the value with a shallow copy.
  wakeup(path: string, _mode?: string): void { this.core.update(segmentsOf(this.valid(path, 'wakeup')), shallow); }
  wakeUp(path: string, mode?: string): void { this.wakeup(path, mode); }
  wakeUpVersionPath(path: string): void { this.core.update(segmentsOf(path), shallow); }
  wakeUpMutationPath(path: string): boolean { this.wakeUpVersionPath(path); return this.core.behaviorUpdates; }
  wakeUpArrayMutation(path: string): void { this.wakeUpVersionPath(path); }
  updateBehaviorsBySegments(): void { /* subjects follow every commit */ }
  commitMutationPrecise(branch: string, value: unknown): void { this.setValueFast(normalizeDotPath(branch), value); }

  // Configuration and lifecycle (the immutable core has no wake modes, read tracking or output cloning to configure)
  setDependencyMode(): void {}
  setTrackReads(): void {}
  setCloneComputedOutputs(): void {}
  setPreciseMutationWake(enabled: boolean): void { this.preciseMutationWake = enabled; }
  setBehaviorUpdatesEnabled(enabled: boolean): void { this.core.behaviorUpdates = !!enabled; }
  prefetchCursorWithNode(): void {}
  cleanupPath(path: string): void { this.core.cleanup(normalizeDotPath(path)); }
  destroy(): void { this.core.destroy(); this.computeds.clear(); this.drafts.clear(); }
  enableDevTools(_storeName: string, showVisualizer = true): void {
    if (showVisualizer && typeof document !== 'undefined' && !document.querySelector('app-dev-tools')) {
      document.body.appendChild(document.createElement('app-dev-tools'));
    }
  }

  // Arrays
  private arrayMutation(path: string, method: string, args: unknown[]): unknown {
    // Only inserted values can be views. Leave comparators and splice coercion alone.
    if (method === 'push' || method === 'unshift' || method === 'splice' || method === 'fill') {
      for (let i = method === 'splice' ? 2 : 0; i < args.length; i++) args[i] = unwrap(args[i]);
    }
    const result = arrayOp(this.core, path, method, args);
    if (this.signalStore.devActive) this.dev('ARRAY_OPERATION', { path, method, args, newValue: this.core.read(path) });
    return result;
  }

  private arrayAt(path: string): unknown[] {
    const array = this.core.read(this.valid(path, 'array operation'));
    if (!Array.isArray(array)) throw new Error(`Path ${String(path)} does not point to an array`);
    return array;
  }

  setArrayMethod(path: string, a: unknown, method?: string, ...args: unknown[]): unknown {
    const name = method ?? (a === 'pop' || a === 'shift' ? a : undefined);
    if (!name) throw new Error('Missing array mutation method');
    this.arrayAt(path);
    return this.arrayMutation(normalizeDotPath(path), name, nativeArgs(name, a, args));
  }

  setArrayMethodRef(path: string, _arrayRef: unknown[], val: unknown, method: string, ...args: unknown[]): unknown {
    return this.setArrayMethod(path, val, method, ...args);
  }

  queryArray(path: string, val: unknown, method: string, ...extra: unknown[]): unknown {
    return runQuery(this.core.read(this.valid(path, 'array operation')), method, val, extra);
  }

  findInArray<P extends string>(path: P, p: Predicate<ArrayItem<T,P>> | ArrayItem<T,P>): ArrayItem<T,P> | undefined;
  findInArray(path: string, p: unknown) { return this.queryArray(path, p, 'find'); }
  findIndexInArray(path: string, p: unknown) { return this.queryArray(path, p, 'findIndex'); }
  filterArray(path: string, p: unknown) { return this.queryArray(path, p, 'filter'); }
  mapArray(path: string, f: unknown) { return this.queryArray(path, f, 'map'); }
  reduceArray(path: string, f: unknown, initial: unknown) { return this.queryArray(path, f, 'reduce', initial); }
  someArray(path: string, p: unknown) { return this.queryArray(path, p, 'some'); }
  everyArray(path: string, p: unknown) { return this.queryArray(path, p, 'every'); }
  includesInArray(path: string, v: unknown) { return this.queryArray(path, v, 'includes'); }
  indexOfInArray(path: string, v: unknown) { return this.queryArray(path, v, 'indexOf'); }
  lengthOfArray(path: string) { return this.queryArray(path, undefined, 'length'); }

  updateArrayItem<P extends string>(path: P, index: number, newValue: NoInfer<ArrayItem<T, P>>): void;
  updateArrayItem(path: string, index: number, newValue: unknown): void {
    const array = this.arrayAt(path);
    if (!Number.isInteger(index) || index < 0 || index >= array.length) throw new Error(`Index ${index} out of bounds for array at ${path}`);
    this.core.write([...segmentsOf(normalizeDotPath(path)), String(index)], unwrap(newValue));
  }

  updateArrayItemByFind<P extends string>(path: P, predicate: Predicate<ArrayItem<T,P>> | ArrayItem<T,P>, newValue: NoInfer<ArrayItem<T, P>>): void;
  updateArrayItemByFind(path: string, predicate: unknown, newValue: unknown): void {
    const index = this.arrayAt(path).findIndex(asPredicate(predicate));
    if (index !== -1) this.updateArrayItem(path, index, newValue);
  }

  deleteFromArray<P extends string>(path: P, predicate: Predicate<ArrayItem<T,P>> | ArrayItem<T,P>): unknown;
  deleteFromArray(path: string, predicate: unknown) {
    const oldValue = this.arrayAt(path);
    const test = asPredicate(predicate);
    const indexes: number[] = [];
    const removed: unknown[] = [];
    const kept = oldValue.filter((item, i, arr) => (test(item, i, arr) ? (indexes.push(i), removed.push(item), false) : true));
    if (indexes.length) this.core.write(segmentsOf(normalizeDotPath(path)), kept);
    return { method: 'filter', path, args: [predicate], oldValue, newValue: this.core.read(path), removedElements: removed, indexes, item: removed };
  }

  deleteByIndex(path: string, index: number) {
    const oldValue = this.arrayAt(path);
    const inRange = Number.isInteger(index) && index >= 0 && index < oldValue.length;
    const removed = inRange ? oldValue[index] : undefined;
    if (inRange) this.arrayMutation(normalizeDotPath(path), 'splice', [index, 1]);
    const items = inRange && removed !== undefined ? [removed] : [];
    return {
      method: 'splice', path, args: [{ start: index, deleteCount: inRange ? 1 : 0, items: [] }], oldValue,
      newValue: this.core.read(path), removedElements: items, indexes: items.length ? [index] : [], item: removed,
    };
  }

  /** Fluent, chainable array API for one path. */
  array<P extends string>(path: P): ArrayChain<ArrayItem<T,P>>;
  array(path: string): unknown {
    return arrayChain(this, path);
  }
}
