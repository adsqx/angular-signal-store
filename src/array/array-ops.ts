/** Array mutations and queries over the immutable core: a mutation edits an owned copy of the array. */
import { jsonSpliceStart, type JsonArrayRange as Range } from '@adsq/jsnq/data-engine';
import type { StoreCore } from '../core/store-core';
import { segmentsOf } from '../internal/path';

export type Predicate = (item: unknown, index: number, array: unknown[]) => unknown;
export const asPredicate = (input: unknown): Predicate =>
  typeof input === 'function' ? (input as Predicate) : (item) => item === input;

export const MUTATIONS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'reverse', 'sort', 'fill', 'copyWithin']);
export const QUERIES = new Set(['find', 'findIndex', 'filter', 'map', 'reduce', 'some', 'every', 'includes', 'indexOf']);

/** Runs a native array method on an owned copy of the array at `path`; undefined when it holds no array. */
export function arrayOp(core: StoreCore, path: string, method: string, args: unknown[]): unknown {
  if (!MUTATIONS.has(method)) throw new Error(`Unknown array mutation: ${method}`);
  const array = core.peek(path);
  if (!Array.isArray(array)) return undefined;
  if (!args.length && (method === 'push' || method === 'unshift')) return array.length;
  if (!array.length && (method === 'pop' || method === 'shift')) return undefined;
  let result: unknown;
  // Elements that can have changed: push/pop touch only the tail, splice starts at its index.
  const range: Range = { from: 0, until: 0 };
  core.update(segmentsOf(path), (current) => {
    const copy = core.own(current as unknown[]);
    const before = copy.length;
    result = (copy as unknown as Record<string, (...a: unknown[]) => unknown>)[method](...args);
    range.until = Math.max(before, copy.length);
    if (method === 'push' || method === 'pop') {
      range.from = Math.min(before, copy.length);
    } else if (method === 'splice') {
      const start = args[0];
      // Native splice already coerced its input. Avoid invoking user conversions a second time.
      if (start == null || typeof start === 'number' || typeof start === 'string' || typeof start === 'boolean') {
        range.from = jsonSpliceStart(start, before);
        // Equal-length replacements do not shift any later indices.
        if (before === copy.length && Array.isArray(result)) range.until = range.from + result.length;
      }
    }
    return copy;
  }, range, path);
  // reverse/sort return the edited receiver; removed items can also share nested state.
  if (result !== null && typeof result === 'object') core.seal();
  return result;
}

const QUERY_RUN: Record<string, (arr: unknown[], input: unknown, extra: unknown[]) => unknown> = {
  find: (a, i) => a.find(asPredicate(i)),
  findIndex: (a, i) => a.findIndex(asPredicate(i)),
  filter: (a, i) => a.filter(asPredicate(i)),
  map: (a, i) => a.map(i as Predicate),
  reduce: (a, i, x) => (x.length ? a.reduce(i as never, x[0]) : a.reduce(i as never)),
  some: (a, i) => a.some(asPredicate(i)),
  every: (a, i) => a.every(asPredicate(i)),
  includes: (a, i) => a.includes(i),
  indexOf: (a, i) => a.indexOf(i),
  length: (a) => a.length,
};

/** `method` over `array` (the store's queryArray semantics). */
export function runQuery(array: unknown, method: string, input: unknown, extra: unknown[] = []): unknown {
  if (!Array.isArray(array)) return method === 'length' ? 0 : method === 'filter' || method === 'map' ? [] : undefined;
  if (!Object.hasOwn(QUERY_RUN, method)) throw new Error(`Unknown array query: ${method}`);
  return QUERY_RUN[method]!(array, input, extra);
}

/** Store-API argument forms of setArrayMethod: (val, 'push', ...more) / ({start, deleteCount, items}, 'splice') / ('pop'). */
export function nativeArgs(method: string, val: unknown, extra: unknown[]): unknown[] {
  if (method === 'push' || method === 'unshift' || method === 'fill' || method === 'copyWithin') return [val, ...extra];
  if (method === 'sort') return val === undefined ? [] : [val];
  if (method === 'splice') {
    const op = val as { start: number; deleteCount?: number; items?: unknown[] };
    if (!op || typeof op !== 'object' || !('start' in op)) throw new Error('Invalid splice operation payload');
    return op.deleteCount === undefined ? [op.start] : [op.start, op.deleteCount, ...(op.items ?? [])];
  }
  return [];
}
