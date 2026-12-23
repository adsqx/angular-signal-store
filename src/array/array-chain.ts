import type { CreateStore } from '../core/create-store';

/** One path, multiple commands. All operations delegate to the same store as the proxy. */
export function arrayChain<T extends object>(s: CreateStore<T>, path: string) {
  const chain = {
    push: (v: unknown) => (s.setArrayMethod(path, v, 'push'), chain),
    unshift: (v: unknown) => (s.setArrayMethod(path, v, 'unshift'), chain),
    pop: () => (s.setArrayMethod(path, 'pop'), chain),
    shift: () => (s.setArrayMethod(path, 'shift'), chain),
    sort: (fn?: unknown) => (s.setArrayMethod(path, fn, 'sort'), chain),
    reverse: () => (s.setArrayMethod(path, undefined, 'reverse'), chain),
    splice: (start: number, deleteCount?: number, ...items: unknown[]) => (s.setArrayMethod(path, { start, deleteCount, items }, 'splice'), chain),
    update: (i: number, v: unknown) => (s.updateArrayItem(path, i, v), chain),
    updateByFind: (p: unknown, v: unknown) => (s.updateArrayItemByFind(path, p, v), chain),
    delete: (p: unknown) => (s.deleteFromArray(path, p), chain),
    deleteByIndex: (i: number) => (s.deleteByIndex(path, i), chain),
    find: (p: unknown) => s.queryArray(path, p, 'find'),
    findIndex: (p: unknown) => s.queryArray(path, p, 'findIndex'),
    filter: (p: unknown) => s.queryArray(path, p, 'filter'),
    map: (f: unknown) => s.queryArray(path, f, 'map'),
    reduce: (f: unknown, init: unknown) => s.queryArray(path, f, 'reduce', init),
    some: (p: unknown) => s.queryArray(path, p, 'some'),
    every: (p: unknown) => s.queryArray(path, p, 'every'),
    includes: (v: unknown) => s.queryArray(path, v, 'includes'),
    indexOf: (v: unknown) => s.queryArray(path, v, 'indexOf'),
    length: () => s.queryArray(path, undefined, 'length'),
  };
  return chain;
}
