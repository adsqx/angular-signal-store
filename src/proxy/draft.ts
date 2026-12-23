/** `$draft`: a plain-JSON write view. Reads are untracked; writes and array mutators go through the store. */
import { isForbiddenSegment } from '@adsq/jsnq/data-engine';
import { childPath, isObj, segmentsOf, type Data } from '../internal/path';
import type { StoreCore } from '../core/store-core';
import { MUTATIONS } from '../array/array-ops';

// A property is one segment. Never reinterpret a literal key as a path into another branch.
function assertStateKey(key: string): void {
  if (!key || /[.\\\[]/.test(key)) throw new TypeError('Ambiguous state key: ' + JSON.stringify(key));
}

const RETURNS_RECEIVER = new Set(['sort', 'reverse', 'fill', 'copyWithin']);
const VIEWS = new WeakMap<object, { core: StoreCore; path: string }>();

export interface DraftHost {
  readonly core: StoreCore;
  set(path: string, value: unknown): void;
  remove(path: string): void;
  arrayMutation(path: string, method: string, args: unknown[]): unknown;
}

/** Resolve draft views against their source, even inside a new object/array.
 * Copy only containers with a substituted child. Ordinary data keeps its identity. */
export function unwrap(value: unknown): unknown {
  if (!isObj(value)) return value;
  return resolveViews(value);
}

function resolveViews(value: Record<string, unknown>, parents?: Set<object>): unknown {
  const view = VIEWS.get(value);
  if (view) return view.core.read(view.path);
  if (parents?.has(value)) throw new TypeError('Circular data cannot be written through a draft');
  let result = value;
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (!isObj(child)) continue;
    (parents ??= new Set()).add(value);
    const next = resolveViews(child, parents);
    if (child === next) continue;
    if (result === value) {
      result = Array.isArray(value) ? value.slice() as unknown as Record<string, unknown> : { ...value };
    }
    result[key] = next;
  }
  parents?.delete(value);
  return result;
}

/** Navigation never exposes a container, so it need not seal the write generation. */
export function draftView(host: DraftHost, path: string, cache: Map<string, object>, value = host.core.peek(path)): unknown {
  if (!isObj(value)) return value;
  const array = Array.isArray(value);
  let proxy = cache.get(path);
  if (!proxy || Array.isArray(proxy) !== array) {
    if (cache.size > 1000) cache.clear();
    proxy = new Proxy(array ? [] : {}, handler(host, path, cache));
    VIEWS.set(proxy, { core: host.core, path });
    cache.set(path, proxy);
  }
  return proxy;
}

function handler(host: DraftHost, path: string, cache: Map<string, object>): ProxyHandler<object> {
  // Retain path metadata only. Every access resolves the current container,
  // even when an array is reordered or an ancestor is replaced mid-batch.
  const segments = segmentsOf(path);
  let lastKey: string | undefined;
  let lastPath: string;
  const child = (key: string) => {
    if (key === lastKey) return lastPath;
    assertStateKey(key);
    lastKey = key;
    return lastPath = childPath(path, key);
  };
  const raw = (target: object): object => {
    const value = host.core.peek(segments);
    return isObj(value) ? value : target;
  };
  let methods: Record<string, unknown> | undefined;
  const h: ProxyHandler<object> = {
    get(target, key, receiver) {
      if (typeof key === 'symbol') return Reflect.get(target, key, receiver);
      if (isForbiddenSegment(key)) return undefined;
      if (Array.isArray(target) && MUTATIONS.has(key)) {
        const bound = methods ??= Object.create(null) as Record<string, unknown>;
        return bound[key] ??= (...args: unknown[]) => {
          const result = host.arrayMutation(path, key, args);
          return RETURNS_RECEIVER.has(key) ? receiver : result;
        };
      }
      const cur = raw(target);
      if (!Object.hasOwn(cur, key)) return Reflect.get(target, key, receiver);
      const value = (cur as Data)[key];
      return isObj(value) ? draftView(host, child(key), cache, value) : value;
    },
    set(_target, key, value) {
      if (typeof key === 'symbol') return false;
      host.set(child(key), value);
      return true;
    },
    deleteProperty(_target, key) {
      if (typeof key === 'symbol') return false;
      host.remove(child(key));
      return true;
    },
    has: (target, key) => Reflect.has(raw(target), key),
    ownKeys(target) {
      const keys = Reflect.ownKeys(raw(target));
      if (Array.isArray(target) && !keys.includes('length')) keys.push('length');
      return keys;
    },
    getOwnPropertyDescriptor(target, key) {
      const cur = raw(target);
      if (Array.isArray(target) && key === 'length') {
        return { value: (cur as unknown[]).length ?? 0, writable: true, enumerable: false, configurable: false };
      }
      const descriptor = Reflect.getOwnPropertyDescriptor(cur, key);
      if (!descriptor) return undefined;
      if (typeof key === 'string' && isObj(descriptor.value)) descriptor.value = draftView(host, child(key), cache, descriptor.value);
      descriptor.configurable = true;
      return descriptor;
    },
    defineProperty: (target, key, descriptor) => 'value' in descriptor && h.set!(target, key, descriptor.value, target),
    preventExtensions: () => false,
  };
  return h;
}
