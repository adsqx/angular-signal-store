/** Callable proxies over the immutable core: `node()` reads (tracked), assignment writes, arrays expose their methods. */
import type { Signal } from '@angular/core';
import { getActiveConsumer } from '@angular/core/primitives/signals';
import type { Observable, OperatorFunction } from 'rxjs';
import { isValidDotPath, normalizeDotPath } from '@adsq/jsnq/data-engine';
import { MUTATIONS, QUERIES } from '../array/array-ops';
import { ROOT_METHODS } from './types';
import { ArrayQueries } from './array-queries';
import type { DraftHost } from './draft';
import { childPath } from '../internal/path';

/** What a proxy tree needs from its store instance. */
export interface ProxyHost extends DraftHost {
  cacheLimit?: number;
  metrics?: { hits: number; misses: number; lastSample: number };
  readonly strictInvalidPath: boolean;
  readonly strictDeleteUndefined: boolean;
  draft(): unknown;
  member(key: string): unknown;
  apiMethod(key: string, path: string): unknown;
  /** The computed of a proxy path, registered in the store's computed map on first use. */
  signalOf(path: string): Signal<unknown>;
}

export const API_KEYS = new Set(['mutate', '$mutate', 'query', 'pipeline', '$query', '$queryOne', '$liveQuery', '$liveQueryOne']);
const CHILD_CAP = 200;
// The symbol is private and used only by explicit diagnostics or cache reconfiguration.
// Do not keep a second strong reference to every proxy created by a store.
const INSPECT = Symbol();
interface CachedChild {
  proxy: unknown;
  version: number;
}

const stringify = (v: unknown): string => {
  try { return typeof v === 'object' ? JSON.stringify(v) : String(v); } catch { return String(v); }
};
const toPrimitive = (v: unknown, hint?: string): unknown => {
  if (typeof v !== 'object' && typeof v !== 'function') return v;
  if (hint === 'number') return NaN;
  try { return JSON.stringify(v); } catch { return '[object Object]'; }
};

class Node implements ProxyHandler<object> {
  private children?: Record<string, CachedChild>;
  private childCount = 0;
  private sig?: Signal<unknown>;
  private length?: Signal<unknown>;
  private methods?: Record<string, unknown>;
  private queries?: ArrayQueries;

  constructor(readonly host: ProxyHost, readonly path: string, readonly isRoot: boolean) {}

  value(): unknown {
    return (this.sig ??= this.host.signalOf(normalizeDotPath(this.path)))();
  }

  get(target: object, key: string | symbol): unknown {
    if (typeof key === 'symbol') {
      if (key === INSPECT) return this;
      if (this.isRoot) return undefined;
      if (key === Symbol.toPrimitive) return this.method('@prim', () => (hint?: string) => toPrimitive(this.value(), hint));
      return key === Symbol.toStringTag ? Reflect.get(target, key) : undefined;
    }
    const hit = this.children?.[key];
    if (!hit || hit.version !== this.host.core.structureVersion) return this.miss(key, hit);
    if (this.host.metrics) this.host.metrics.hits++;
    return hit.proxy;
  }

  private miss(key: string, hit?: CachedChild): unknown {
    const { host, path } = this;
    if (key === '$val') return path ? host.core.read(path) : undefined;
    if (key === '$signal') return path ? host.core.node(normalizeDotPath(path)) : undefined;
    if (key === '$draft' && this.isRoot) return host.draft();
    if (API_KEYS.has(key)) {
      // The unprefixed aliases can also be JSON fields (e.g. search.query).
      // Match the declared proxy type and leave $-prefixed operations available.
      const owner = key[0] === '$' ? null : host.core.peek(path);
      if (owner == null || typeof owner !== 'object' || Array.isArray(owner) ||
          !Object.prototype.hasOwnProperty.call(owner, key)) return host.apiMethod(key, path);
    }
    if (!this.isRoot) {
      if (key === 'toString') return this.method(key, () => () => stringify(this.value()));
      if (key === 'valueOf') return this.method(key, () => () => Object(this.value()));
      if (key === 'toJSON') return this.method(key, () => () => this.value());
    } else if (ROOT_METHODS.has(key)) {
      return this.method(key, () => host.member(key));
    }
    if (path && (key === 'pipe' || key === 'subscribe')) return this.rx(key);

    const current = path ? host.core.peek(path) : undefined;
    if (Array.isArray(current)) {
      if (MUTATIONS.has(key)) {
        return this.method(key, () => (...args: unknown[]) => host.arrayMutation(path, key, args));
      }
      if (QUERIES.has(key)) {
        return this.method(key, () => (...args: unknown[]) =>
          (this.queries ??= new ArrayQueries(() => this.value())).query(key, args));
      }
      if (key === 'length') return (this.length ??= host.core.node(normalizeDotPath(childPath(path, key))))();
    }

    const child = childPath(path, key);
    if (host.core.peek(child) === undefined) {
      // A reactive probe depends on the missing key so it runs again once the key exists.
      if (getActiveConsumer() !== null && isValidDotPath(child)) host.core.node(normalizeDotPath(child))();
      return undefined;
    }
    if (host.metrics) host.metrics.misses++;
    if (host.cacheLimit === 0) return createNode(host, child);
    // A data property called "push" or "length" may become an array member after a reorder.
    const version = path && (key === 'length' || MUTATIONS.has(key) || QUERIES.has(key))
      ? -1 : host.core.structureVersion;
    if (hit) {
      hit.version = version;
      return hit.proxy;
    }
    if (!this.children || this.childCount >= (host.cacheLimit ?? CHILD_CAP)) {
      this.children = Object.create(null) as Record<string, CachedChild>;
      this.childCount = 0;
    }
    this.childCount++;
    const proxy = createNode(host, child);
    this.children[key] = { proxy, version };
    return proxy;
  }

  static inspect(root: unknown, clear: boolean): number {
    const stack = [root];
    let size = 0;
    while (stack.length) {
      const node = (stack.pop() as { [INSPECT]: Node })[INSPECT];
      if (!node.children) continue;
      size += node.childCount;
      for (const key in node.children) stack.push(node.children[key].proxy);
      if (clear) { node.children = undefined; node.childCount = 0; }
    }
    return size;
  }

  /** Stable per node, so detached calls (`const push = list.push`) keep working. */
  private method(key: string, make: () => unknown): unknown {
    const methods = (this.methods ??= Object.create(null) as Record<string, unknown>);
    return (methods[key] ??= make());
  }

  private rx(key: 'pipe' | 'subscribe'): unknown {
    return this.method(key, () => {
      const source = () => this.host.core.subject(normalizeDotPath(this.path)).asObservable();
      return key === 'pipe'
        ? (...ops: OperatorFunction<unknown, unknown>[]) => ops.reduce<Observable<unknown>>((acc, op) => acc.pipe(op), source())
        : (...args: Parameters<Observable<unknown>['subscribe']>) => source().subscribe(...args);
    });
  }

  set(_target: object, key: string | symbol, value: unknown): boolean {
    if (typeof key === 'symbol') return false;
    this.host.set(childPath(this.path, key), value);
    return true;
  }

  deleteProperty(_target: object, key: string | symbol): boolean {
    if (typeof key === 'symbol') return false;
    this.host.remove(childPath(this.path, key));
    return true;
  }
}

export function createNode(host: ProxyHost, path: string): unknown {
  const node = new Node(host, path, false);
  const { callable } = { callable: (): unknown => node.value() };
  return new Proxy(callable, node);
}

export function createRoot(host: ProxyHost): unknown {
  return new Proxy({}, new Node(host, '', true));
}


/** Number of child entries reachable from the root, excluding detached proxies. */
export function inspectCache(root: unknown, clear = false): number {
  return Node.inspect(root, clear);
}
