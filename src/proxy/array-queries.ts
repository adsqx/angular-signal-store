import { computed, type Signal } from '@angular/core';
import { runQuery } from '../array/array-ops';

const QUERY_CAP = 16;
type CachedQuery = { args: unknown[]; value: Signal<unknown> };

export class ArrayQueries {
  private readonly queries: Record<string, CachedQuery[]> = Object.create(null);

  constructor(private readonly value: () => unknown) {}

  /** `list.filter(fn)`: a memoized computed per (method, arguments). */
  query(method: string, args: unknown[]): Signal<unknown> {
    const entries = (this.queries[method] ??= []);
    // Closure source and serialized objects collapse distinct selectors. Compare
    // arguments by identity and bound the number of captured values we retain.
    const hit = entries.find((entry) => entry.args.length === args.length &&
      entry.args.every((arg, i) => Object.is(arg, args[i])));
    if (hit) return hit.value;
    const value = computed(() => {
      const result = runQuery(this.value(), method, args[0], args.slice(1));
      if (method !== 'find' || !result || typeof result !== 'object') return result;
      return Array.isArray(result) ? result.slice() : { ...result };
    });
    if (entries.length >= QUERY_CAP) entries.pop();
    entries.unshift({ args, value });
    return value;
  }
}
