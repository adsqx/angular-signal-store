import { BehaviorSubject } from 'rxjs';
import type { SignalTree } from './signal-tree';

interface Entry {
  readonly path: string;
  readonly subject: BehaviorSubject<unknown>;
  readonly order: number;
}

/** RxJS delivery shares the signal tree's range and ancestor checks. */
export class PathSubjects {
  private readonly entries = new Map<string, Entry>();
  private pending?: Set<Entry>;
  private serial = 0;

  constructor(private readonly tree: SignalTree, private readonly read: (path: string) => unknown) {}

  get(path: string): BehaviorSubject<unknown> {
    const found = this.entries.get(path);
    if (found) return found.subject;
    const subject = new BehaviorSubject(this.read(path));
    const entry = { path, subject, order: this.serial++ };
    this.entries.set(path, entry);
    if (this.pending) this.index(entry, this.pending);
    else if (this.entries.size === 2) {
      // One hot setValue path needs no index. On promotion include any changes
      // made before the second subscription, even mid-batch or while paused.
      const pending = this.pending = new Set(this.entries.values());
      for (const e of pending) this.index(e, pending);
    }
    return subject;
  }

  private index(entry: Entry, pending: Set<Entry>): void {
    this.tree.watchSubject(entry.path, () => pending.add(entry));
  }

  flush(): void {
    if (!this.pending) {
      for (const entry of this.entries.values()) this.emit(entry);
      return;
    }
    if (!this.pending.size) return;
    // Keep creation order even when writes happened in reverse. Detach the
    // current work before notifying: a subscriber can write or clean up paths.
    const ready = [...this.pending];
    this.pending.clear();
    if (ready.length > 1) ready.sort((a, b) => a.order - b.order);
    for (const entry of ready) {
      if (this.entries.get(entry.path) === entry) this.emit(entry);
    }
  }

  private emit({ path, subject }: Entry): void {
    const value = this.read(path);
    if (!Object.is(value, subject.value)) subject.next(value);
  }

  snapshot(): Record<string, BehaviorSubject<unknown>> {
    return Object.fromEntries([...this.entries].map(([path, entry]) => [path, entry.subject]));
  }

  cleanup(path?: string): void {
    for (const [key, entry] of this.entries) {
      if (path && key !== path && !key.startsWith(path + '.')) continue;
      // A completion callback can look up this path again. Keep the stopped
      // subject visible so the lookup cannot append a fresh entry mid-loop.
      entry.subject.complete();
      if (this.pending) {
        this.tree.unwatchSubject(key);
        this.pending.delete(entry);
      }
      this.entries.delete(key);
    }
    if (!this.entries.size) this.pending = undefined;
  }
}
