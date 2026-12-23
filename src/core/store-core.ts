/**
 * v2 core: the store data is immutable and every read path has its own signal (a signal tree).
 *
 * - A write copies the path from the root to the target (structural sharing), then sets the signals of
 *   that path's existing nodes and of the changed part of its subtree. Sibling branches and untouched
 *   array elements get no notification at all, and `signal.set` skips values whose reference is unchanged.
 * - Copy only when someone has seen it: a copy made by a write stays editable in place (across commits)
 *   until the data is observed (a node read, or a raw read that hands out a reference). The next write
 *   after an observation starts a new generation and copies again. A loop of writes with no reads in
 *   between costs about what in-place mutation does; `batch()` makes one commit.
 */
import { signal, untracked, type Signal, type WritableSignal } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { isNumericSegment as isIndex, JsonWriteOwnership, type JsonArrayRange as Range } from '@adsq/jsnq/data-engine';
import { type Data, getIn, isObj, segmentsOf } from '../internal/path';
import { SignalTree } from './signal-tree';

export class StoreCore {
  /** The whole data, for root-level consumers; nodes are refreshed from it on every commit. */
  readonly root: WritableSignal<Data>;
  private pending: Data | null = null;
  private depth = 0;
  private readonly ownership = new JsonWriteOwnership();
  private readonly tree = new SignalTree(() => this.raw, () => this.seal());
  private readonly listeners = new Set<() => void>();
  private subjects?: Map<string, BehaviorSubject<unknown>>;
  behaviorUpdates = true;
  /** Cached paths only need rechecking after deletion or a branch replacement. */
  structureVersion = 0;

  constructor(initial: Data) {
    this.root = signal(initial);
  }

  /** Root read for root-level consumers: marks the data as observed. */
  readonly readRoot = (): Data => {
    this.ownership.observe();
    return this.root();
  };

  /** Current data, uncommitted transaction writes included (untracked); the caller may keep references. */
  get data(): Data {
    this.ownership.observe();
    return this.raw;
  }

  private get raw(): Data {
    return this.pending ?? untracked(this.root);
  }

  read(path: string): unknown {
    const current = this.peek(path);
    if (isObj(current)) this.seal();
    return current;
  }

  /** Value at `path` for checks only (type, existence, length): does not count as an observation. */
  peek(path: string): unknown {
    return path ? getIn(this.raw, segmentsOf(path)) : this.raw;
  }

  /** Marks the data as observed (the next write copies). */
  seal(): void {
    this.ownership.observe();
  }

  node(path: string): Signal<unknown> {
    return this.tree.node(path);
  }

  /** Runs `fn` as one transaction: signals change once, when the outermost one ends. */
  batch<R>(fn: () => R): R {
    this.depth++;
    try {
      return fn();
    } finally {
      if (--this.depth === 0) this.commit();
    }
  }

  /** Replaces the whole data root (one commit). */
  setRoot(next: Data): void {
    this.batch(() => {
      this.pending = next;
      this.structureVersion++;
      this.tree.touch('', null);
    });
  }

  /** Replaces the value at `segs` (missing or wrongly shaped parents are created); returns the previous value. */
  write(segs: readonly string[], value: unknown, path?: string): unknown {
    let previous: unknown;
    this.update(segs, current => {
      previous = current;
      if (value === undefined || isObj(current) || isObj(value)) this.structureVersion++;
      return value;
    }, null, path);
    return previous;
  }

  /**
   * `next(current)` becomes the value at `segs`. `range` limits which array elements can have changed,
   * so a push or pop does not revisit the array's other elements.
   */
  update(segs: readonly string[], next: (current: unknown) => unknown, range: Range | null = null, path = segs.join('.')): void {
    if (segs.length === 0) return;
    this.batch(() => {
      this.pending = this.ownership.update(this.raw, segs, next, depth => {
        this.structureVersion++;
        this.tree.touch(segs.slice(0, depth).join('.'), null);
      });
      // Writing length through a path can remove any number of observed indices.
      if (segs[segs.length - 1] === 'length' && Array.isArray(getIn(this.pending, segs.slice(0, -1)))) {
        this.structureVersion++;
        this.tree.touch(segs.slice(0, -1).join('.'), null);
      } else {
        this.tree.touch(path, range);
      }
    });
  }

  /** Removes the key (splices the index of an array) at `segs`; a missing parent is a no-op. */
  remove(segs: readonly string[]): unknown {
    const parent = segs.length > 1 ? getIn(this.raw, segs.slice(0, -1)) : this.raw;
    if (!isObj(parent)) return undefined;
    const key = segs[segs.length - 1]!;
    const splice = Array.isArray(parent) && isIndex(key);
    if (splice ? Number(key) >= parent.length : !Object.hasOwn(parent, key)) return undefined;
    const previous = parent[key];
    const length = Array.isArray(parent) ? parent.length : 0; // before the splice: `parent` may be edited in place
    this.batch(() => {
      this.pending = this.ownership.remove(this.raw, segs);
      this.structureVersion++;
      // Removing an array element shifts the ones after it.
      if (splice) this.tree.touch(segs.slice(0, -1).join('.'), { from: Number(key), until: length });
      else this.tree.touch(segs.join('.'), null);
    });
    return previous;
  }

  /** An owned (editable in this generation) copy of `o`. */
  own<T extends object>(value: T): T { return this.ownership.own(value); }

  private commit(): void {
    const next = this.pending;
    if (!next) return;
    this.pending = null;
    if (next !== untracked(this.root)) this.root.set(next);
    this.tree.publish(next);
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (e) {
        console.warn('SignalStore listener error:', e);
      }
    }
  }

  /** Called after every commit (behavior subjects, select). Returns the unsubscribe. */
  onCommit(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The BehaviorSubject of `path`, kept in sync after each commit when its value's reference changed. */
  subject(path: string): BehaviorSubject<unknown> {
    if (!this.subjects) {
      const subjects = (this.subjects = new Map());
      this.onCommit(() => {
        if (!this.behaviorUpdates) return;
        for (const [p, s] of subjects) {
          const v = this.read(p);
          if (!Object.is(v, s.value)) s.next(v);
        }
      });
    }
    let s = this.subjects.get(path);
    if (!s) this.subjects.set(path, (s = new BehaviorSubject(this.read(path))));
    return s;
  }

  subjectsObject(): Record<string, BehaviorSubject<unknown>> {
    return Object.fromEntries(this.subjects ?? []);
  }

  /** Completes and drops the subjects at and below `path` (all of them without one). Node signals stay valid. */
  cleanup(path?: string): void {
    const inside = (k: string) => !path || k === path || k.startsWith(`${path}.`);
    for (const [k, s] of this.subjects ?? []) if (inside(k)) { s.complete(); this.subjects!.delete(k); }
  }

  destroy(): void {
    this.cleanup();
    this.listeners.clear();
    this.subjects = undefined;
  }
}
