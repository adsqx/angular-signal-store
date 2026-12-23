/** Angular signals for observed paths, with sparse invalidation of array ranges. */
import { signal, type Signal, type WritableSignal } from '@angular/core';
import {
  isNumericSegment as isIndex, mergeJsonArrayRanges, type JsonArrayRange as Range,
} from '@adsq/jsnq/data-engine';
import { type Data, getIn, isObj, ownChild, segmentsOf } from '../internal/path';

interface Node {
  readonly key: string;
  readonly parent: Node | null;
  /** A structural ancestor or RxJS-only path needs no Angular producer. */
  value?: WritableSignal<unknown>;
  queueSubject?: () => void;
  /** What consumers read: marks the data as observed, then reads `value`. */
  read?: Signal<unknown>;
  /** Existing child nodes. */
  readonly children: Set<Node>;
  /** A canonical array index, or null for a named child. */
  readonly index: number | null;
  /** The non-index ones among them (`length`, named keys), refreshed also by a ranged array write. */
  readonly named: Set<Node>;
  /** The commit that last queued this node for a refresh. */
  mark: number;
  /** The commit that last queued this node's whole subtree. */
  tree: number;
  /** Its value in the commit `seen` (memoized during a commit, so each node reads one key of its parent). */
  seen: number;
  next: unknown;
}

export class SignalTree {
  private readonly nodes = new Map<string, Node>();
  private readonly topLevel = new Set<Node>();
  /** Commit counter: `Node.mark` / `Node.seen` compare against it. */
  private mark = 0;
  private committed: Data | null = null;
  private readonly queue: Node[] = [];
  /**
   * Paths written in the open transaction with the array range that can have changed (`null`: the whole
   * subtree). The first one is kept in fields, so a single write allocates no map.
   */
  private firstPath: string | null = null;
  private firstRange: Range | null = null;
  private moreTouched: Map<string, Range | null> | null = null;

  constructor(private readonly raw: () => Data, private readonly observe: () => void) {}

  /** The signal of a normalized path (its ancestors get nodes too, so the tree has no gaps). */
  node(path: string): Signal<unknown> {
    const node = this.ensure(path);
    if (node.read) return node.read;
    node.value = signal<unknown>(getIn(this.raw(), segmentsOf(path)));
    return node.read = new Proxy(node.value.asReadonly(), this.reader);
  }

  // Read the source producer directly. An extra computed here makes Angular poll two
  // layers for every sibling on each epoch. Forward the readonly signal's identity
  // and seal only when a consumer actually receives a container.
  private readonly reader: ProxyHandler<Signal<unknown>> = {
    apply: read => {
      const current = read();
      if (isObj(current)) this.observe();
      return current;
    },
  };

  /** Queue the RxJS path only. Subscribers run after the entire signal tree is current. */
  watchSubject(path: string, queue: () => void): void {
    this.ensure(path).queueSubject = queue;
  }

  unwatchSubject(path: string): void {
    let node: Node | null | undefined = this.nodes.get(path);
    if (!node) return;
    node.queueSubject = undefined;
    while (node && !node.value && !node.queueSubject && !node.children.size) {
      this.nodes.delete(path);
      if (!node.parent) this.topLevel.delete(node);
      else {
        node.parent.children.delete(node);
        node.parent.named.delete(node);
        path = path.slice(0, path.lastIndexOf('.'));
      }
      node = node.parent;
    }
  }

  private ensure(path: string): Node {
    let n = this.nodes.get(path);
    if (n) return n;
    const dot = path.lastIndexOf('.');
    const parent = dot < 0 ? null : this.ensure(path.slice(0, dot));
    const key = path.slice(dot + 1);
    const index = isIndex(key) ? Number(key) : null;
    n = {
      key,
      parent,
      index: index !== null && String(index) === key && index < 0xffffffff ? index : null,
      mark: 0,
      tree: 0,
      seen: 0,
      next: undefined,
      value: undefined,
      queueSubject: undefined,
      children: new Set(),
      named: new Set(),
    };
    this.nodes.set(path, n);
    if (!parent) this.topLevel.add(n);
    else {
      parent.children.add(n);
      if (n.index === null) parent.named.add(n);
    }
    return n;
  }

  touch(path: string, range: Range | null): void {
    if (!this.nodes.size) return; // A first read later in this batch starts from pending data.
    if (this.firstPath === null || this.firstPath === path) {
      this.firstRange = this.firstPath === null ? range : mergeJsonArrayRanges(this.firstRange, range);
      this.firstPath = path;
      return;
    }
    const more = (this.moreTouched ??= new Map());
    more.set(path, more.has(path) ? mergeJsonArrayRanges(more.get(path)!, range) : range);
  }

  publish(next: Data): void {
    const first = this.firstPath;
    if (first === null) return;
    const firstRange = this.firstRange;
    const more = this.moreTouched;
    this.firstPath = this.firstRange = this.moreTouched = null;
    // Nodes to refresh: the existing ancestors-or-self of each written path and the changed part of its subtree.
    this.mark++;
    this.committed = next;
    const queue = this.queue;
    this.visit(first, firstRange);
    if (more) for (const [path, range] of more) this.visit(path, range);
    for (const node of queue) {
      node.value?.set(this.valueOf(node));
      node.queueSubject?.();
    }
    for (let i = 0; i < queue.length; i++) queue[i]!.next = undefined; // holds no data between commits
    queue.length = 0;
    this.committed = null;
  }

  private queueNode(n: Node): void {
    if (n.mark === this.mark) return;
    n.mark = this.mark;
    this.queue.push(n);
  }

  /** `n` and its existing descendants. */
  private queueTree(n: Node): void {
    if (n.tree === this.mark) return; // an ancestor queued alone can still need its subtree queued
    n.tree = this.mark;
    this.queueNode(n);
    for (const c of n.children) this.queueTree(c);
  }

  /** Value of `n` in the data being committed (each node reads one key of its parent's memoized value). */
  private valueOf(n: Node): unknown {
    if (n.seen === this.mark) return n.next;
    const holder = n.parent ? this.valueOf(n.parent) : this.committed;
    n.seen = this.mark;
    return (n.next = ownChild(holder, n.key));
  }

  private visit(path: string, range: Range | null): void {
    const self = path ? this.nodes.get(path) : undefined;
    let up: Node | null | undefined = self;
    for (let end = path.lastIndexOf('.'); !up && end > 0; end = path.lastIndexOf('.', end - 1)) up = this.nodes.get(path.slice(0, end));
    for (; up; up = up.parent) {
      this.queueNode(up);
      // An array's named children can change with any write below it: `length`, and keys a copy drops.
      if (up !== self && up.named.size && Array.isArray(this.valueOf(up))) for (const c of up.named) this.queueTree(c);
    }
    if (!path) for (const c of this.topLevel) this.queueTree(c);
    else if (self && range === null) for (const c of self.children) this.queueTree(c);
    else if (self) {
      for (const c of self.named) this.queueTree(c);
      const { from, until } = range!;
      if (until - from < self.children.size) {
        for (let i = from; i < until; i++) {
          const child = this.nodes.get(`${path}.${i}`);
          if (child) this.queueTree(child);
        }
      } else {
        // A wide splice in a huge array only pays for the children observed by consumers.
        for (const child of self.children) {
          const index = child.index;
          if (index !== null && index >= from && index < until) this.queueTree(child);
        }
      }
    }
  }
}
