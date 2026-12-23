/** v2 `SignalStore`: the registry of named stores, with the current service's public members. */
import { Inject, Injectable, InjectionToken, Optional } from '@angular/core';
import { Observable, type Subscription } from 'rxjs';
import { normalizeDotPath } from '@adsq/jsnq/data-engine';
import { CreateStore } from './create-store';
import { createNode, inspectCache } from '../proxy/proxy-handler';
import { segmentsOf } from '../internal/path';
import type { StoreProxy } from '../proxy/types';

export interface DevToolsEvent { type: string; payload?: Record<string, unknown>; storeName?: string }
export interface AngularStoreDevtools {
  readonly action$: Observable<DevToolsEvent | null>;
  readonly readAction$: Observable<DevToolsEvent | null>;
  emitAction(event: DevToolsEvent): void;
  emitRead(event: DevToolsEvent): void;
  getBehaviorKeys(store: Record<string, unknown>): string[];
  getComputedKeys(store: Record<string, unknown>): string[];
}
export const SIGNAL_STORE_DEVTOOLS = new InjectionToken<AngularStoreDevtools>('SIGNAL_STORE_DEVTOOLS');

export interface CreateStoreOptions {
  metricsThrottleMs?: number;
  cloneInitialValue?: 'none' | 'structured';
  strict?: { invalidPath?: boolean; rootRxjs?: boolean; deleteUndefined?: boolean };
  [option: string]: unknown;
}
export interface WaitForStoreOptions { timeoutMs?: number; signal?: AbortSignal }

const EMPTY = new Observable<never>((s) => s.complete());

@Injectable({ providedIn: 'root' })
export class SignalStore {
  private active = false;
  private generation = 0;
  private throttleMs = 0;
  private intervals: Record<string, number> = Object.create(null);
  get devActive(): boolean { return this.active; }
  set devActive(active: boolean) { this.devActivation(active); }
  private instances: Record<string, CreateStore> = Object.create(null);
  private proxies: Record<string, unknown> = Object.create(null);
  private limits: Record<string, number> = Object.create(null);
  private waiters = new Map<string, Array<(proxy: unknown) => void>>();

  constructor(@Optional() @Inject(SIGNAL_STORE_DEVTOOLS) private devService: AngularStoreDevtools | null = null) {}

  get devAction$() { return this.devService?.action$ ?? EMPTY; }
  get devReadAction$() { return this.devService?.readAction$ ?? EMPTY; }
  attachDevtools(devtools: AngularStoreDevtools | null): void {
    if (devtools === this.devService) return;
    this.devService = devtools;
    this.resetTracking();
  }
  getDevtoolsAdapter(): AngularStoreDevtools | undefined { return this.devService ?? undefined; }
  devActivation(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    this.resetTracking();
  }
  private resetTracking(): void {
    this.generation++;
    for (const instance of Object.values(this.instances)) this.track(instance);
  }
  private track(instance: CreateStore): void {
    instance.host.metrics = this.active && this.devService
      ? { hits: 0, misses: 0, lastSample: -Infinity } : undefined;
  }
  bindDevActivation(active$: Observable<boolean>): Subscription { return active$.subscribe((a) => this.devActivation(!!a)); }
  setMetricsThrottle(ms: number): void {
    this.throttleMs = Number.isFinite(ms) ? Math.max(ms, 0) : 0;
  }

  /** On-demand snapshots. No timer, polling, key enumeration or clock read on the get trap. */
  emitProxyMetrics(storeName?: string): void {
    if (!this.active || !this.devService) return;
    const now = performance.now();
    for (const name of storeName === undefined ? Object.keys(this.instances) : [storeName]) {
      const metrics = this.instances[name]?.host.metrics;
      if (!metrics || now - metrics.lastSample < (this.intervals[name] ?? this.throttleMs)) continue;
      metrics.lastSample = now;
      const { hits, misses } = metrics;
      this.emitDevAction(name, { type: 'PROXY_METRICS', payload: {
        path: 'proxy-cache', hits, misses, hitRate: hits / (hits + misses || 1),
        cacheSize: inspectCache(this.instances[name].proxy), cacheKeys: [], cacheDump: [],
      } });
    }
  }

  emitDevAction(storeName: string, action: DevToolsEvent): void {
    const adapter = this.devService;
    if (!this.active || !adapter) return;
    const event = { ...action, storeName }, generation = this.generation;
    queueMicrotask(() => {
      if (generation === this.generation) adapter.emitAction(event);
    });
    if (action.type !== 'PROXY_METRICS') adapter.emitRead(event);
  }

  emitDevReadAction(storeName: string, data: DevToolsEvent): void {
    if (this.active && data.type !== 'PROXY_METRICS') this.devService?.emitRead({ ...data, storeName });
  }

  createStore<T extends object>(val: T, name: string, options?: CreateStoreOptions): StoreProxy<T> {
    if (!name || typeof name !== 'string') throw new Error(`Store name must be a non-empty string. Received: ${String(name)}`);
    if (this.instances[name] || this.proxies[name]) {
      throw new Error(`Store '${name}' already exists. Use useStore('${name}') instead of creating it again.`);
    }
    // CreateStore registers itself. Never reserve a name if cloning failed.
    const initial = options?.cloneInitialValue === 'none' ? val : structuredClone(val);
    const instance = new CreateStore<T>(this, name);
    instance.core.root.set(initial as Record<string, unknown>);
    instance.host.strictInvalidPath = !!options?.strict?.invalidPath;
    instance.host.strictDeleteUndefined = !!options?.strict?.deleteUndefined;
    if (options?.metricsThrottleMs !== undefined && Number.isFinite(options.metricsThrottleMs)) {
      this.intervals[name] = Math.max(0, options.metricsThrottleMs);
    }
    const proxy = instance.proxy;
    this.instances[name] = instance as unknown as CreateStore;
    this.proxies[name] = proxy;
    for (const resolve of this.waiters.get(name) ?? []) resolve(proxy);
    this.waiters.delete(name);
    return proxy;
  }

  waitForStore<T extends object = Record<string, unknown>>(name: string, options: WaitForStoreOptions = {}): Promise<StoreProxy<T>> {
    if (this.proxies[name]) return Promise.resolve(this.proxies[name] as StoreProxy<T>);
    const aborted = () => Object.assign(new Error(`waitForStore('${name}') aborted.`), { name: 'AbortError' });
    if (options.signal?.aborted) return Promise.reject(aborted());
    return new Promise((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const list = this.waiters.get(name) ?? [];
      const cleanup = () => {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
      };
      const settle = (proxy: unknown) => { cleanup(); resolve(proxy as StoreProxy<T>); };
      const fail = (error: Error) => {
        const rest = (this.waiters.get(name) ?? []).filter((w) => w !== settle);
        if (rest.length) this.waiters.set(name, rest); else this.waiters.delete(name);
        cleanup();
        reject(error);
      };
      const onAbort = () => fail(aborted());
      list.push(settle);
      this.waiters.set(name, list);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.timeoutMs !== undefined) {
        const ms = Math.max(0, options.timeoutMs);
        timer = setTimeout(() => fail(new Error(`waitForStore('${name}') timed out after ${ms}ms.`)), ms);
      }
    });
  }

  getStore<T extends object = Record<string, unknown>>(name: string): CreateStore<T> {
    return this.instances[name] as unknown as CreateStore<T>;
  }
  registerStoreInstance(name: string, instance: CreateStore): void {
    if (!name || this.instances[name]) return;
    this.instances[name] = instance;
    instance.host.cacheLimit = this.limits[name];
    this.track(instance);
  }

  destroyStore(name: string): void {
    const instance = this.instances[name];
    if (!instance && !this.proxies[name]) return;
    if (instance) instance.host.metrics = undefined;
    delete this.intervals[name];
    try { instance?.destroy(); } catch (e) { console.warn('SignalStore storeInstance destroy error:', e); }
    delete this.instances[name];
    delete this.proxies[name];
    delete this.limits[name];
  }

  removeStore(name: string): void { this.destroyStore(name); }

  useStore<T extends object = Record<string, unknown>>(name: string): StoreProxy<T> {
    const proxy = this.proxies[name];
    if (!proxy) throw new Error(`Store '${name}' not found. Make sure to create it first with createStore().`);
    return proxy as StoreProxy<T>;
  }

  createCallableProxy(nestedPath: string, storeInstance: unknown): unknown {
    return createNode((storeInstance as CreateStore).host, nestedPath);
  }

  /** Legacy write: no undefined-key removal. */
  setValue(storeName: string, path: string, val: object): void {
    const store = this.getStore(storeName);
    store.core.write(segmentsOf(path), val);
  }

  read(storeName: string, path: string): unknown { return this.getStore(storeName).core.read(normalizeDotPath(path)); }
  readStore(storeName: string, path: string): unknown { return this.read(storeName, path); }
  getSignalValue(storeName: string, path: string): unknown { return this.read(storeName, path); }
  setProxyCacheLimit(storeName: string, limit: number): void {
    if (!storeName || !Number.isFinite(limit)) return;
    const cap = Math.max(0, Math.floor(limit));
    this.limits[storeName] = cap;
    const instance = this.instances[storeName];
    if (instance && instance.host.cacheLimit !== cap) {
      instance.host.cacheLimit = cap;
      inspectCache(instance.proxy, true);
    }
  }
  getProxyCacheLimit(storeName: string): number | undefined { return this.limits[storeName]; }
  clearProxyCacheLimit(storeName: string): void {
    delete this.limits[storeName];
    const instance = this.instances[storeName];
    if (instance) instance.host.cacheLimit = undefined;
  }
  select<R>(storeName: string, selector: (state: any) => R): R { return selector(this.getStore(storeName).returnStore()); }
}

/** Local factory with an isolated registry. Inject SignalStore for shared named stores and devtools. */
export function createStore<T extends object>(initial: T, options?: CreateStoreOptions): CreateStore<T> {
  const registry = new SignalStore();
  registry.createStore(initial, 'local', options);
  return registry.getStore<T>('local');
}
