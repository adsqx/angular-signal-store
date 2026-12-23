import { computed, isSignal } from '@angular/core';
import { expect, test } from 'bun:test';
import { createStore } from '../src/public-api';

test('a path is one stable readonly Angular signal across shape changes', () => {
  const api = createStore<{ value: number | { n: number } }>({ value: 0 });
  const held = api.getComputed('value')!;
  expect(isSignal(held)).toBe(true);
  expect('set' in held).toBe(false);
  expect(api.getComputed('value')).toBe(held);
  expect(api.computedStore.value).toBe(held);
  const read = computed(() => held());
  expect(read()).toBe(0);
  api.setValue('value', { n: 1 });
  const snapshot = read();
  api.setValue('value.n', 2);
  expect(snapshot).toEqual({ n: 1 });
  expect(read()).toEqual({ n: 2 });
  api.destroy();
});

test('first read in a batch sees pending data, then waits for the outer commit', () => {
  const api = createStore({ branch: { n: 0 } });
  api.batch(state => {
    state.branch.n = 1;
    const leaf = api.getComputed('branch.n')!;
    expect(leaf()).toBe(1);
    api.batch(inner => { inner.branch.n = 2; });
    expect(leaf()).toBe(1);
    expect(state.branch.n).toBe(2);
  });
  expect(api.proxy.branch.n()).toBe(2);
  api.destroy();
});

test('a scalar write inspects only its own RxJS path and observed ancestors', () => {
  const api = createStore({ rows: Array.from({ length: 512 }, (_, n) => ({ n })) });
  const parent = api.getBehaviorSubject('rows.8');
  const snapshot = parent.value;
  const rows = api.state.rows;
  const subjects = Array.from({ length: 512 }, (_, i) => api.getBehaviorSubject('rows.' + i + '.n'));
  rows[8]!.n = 9;
  const inspected: string[] = [];
  const read = api.core.read.bind(api.core);
  api.core.read = path => { inspected.push(path); return read(path); };
  rows[8]!.n++;
  expect(inspected).toEqual(['rows.8', 'rows.8.n']);
  expect(snapshot).toEqual({ n: 8 });
  expect(parent.value).toEqual({ n: 10 });
  expect(subjects[8]!.value).toBe(10);
  expect(subjects[9]!.value).toBe(9);
  api.destroy();
});

test('a second subscription mid-batch and paused updates catch up in registration order', () => {
  const api = createStore({ a: 0, b: 0, c: 0 });
  const seen: string[] = [];
  api.getObservable('a').subscribe(n => seen.push('a' + n));
  api.batch(state => {
    state.a = 1;
    api.getObservable('b').subscribe(n => seen.push('b' + n));
    state.b = 1;
  });
  api.setBehaviorUpdatesEnabled(false);
  api.state.b = 2;
  api.state.a = 2;
  api.state.b = 3;
  expect(seen).toEqual(['a0', 'b0', 'a1', 'b1']);
  api.setBehaviorUpdatesEnabled(true);
  api.state.c++;
  expect(seen).toEqual(['a0', 'b0', 'a1', 'b1', 'a2', 'b3']);
  api.destroy();
});

test('cleanup keeps the completing subject visible until its callbacks return', () => {
  const api = createStore({ a: 1, b: 0 });
  const old = api.getBehaviorSubject('a');
  api.getBehaviorSubject('b');
  const seen: unknown[] = [];
  old.subscribe({ complete() {
    seen.push(api.getBehaviorSubject('a'));
    api.getObservable('a').subscribe({ next: v => seen.push(v), complete: () => seen.push('end') });
  } });
  api.cleanupPath('a');
  expect(seen[0]).toBe(old);
  expect(seen.slice(1)).toEqual(['end']);
  const renewed = api.getBehaviorSubject('a');
  expect(renewed).not.toBe(old);
  api.state.a++;
  expect(renewed.value).toBe(2);
  api.destroy();
});

test('range invalidation, reentrant writes and cleanup leave held signals current', () => {
  const api = createStore({ rows: [{ n: 1 }, { n: 2 }, { n: 3 }], tag: 0 });
  const held = api.getComputed('rows.1.n')!;
  const seen: unknown[] = [];
  api.getObservable('rows.length').subscribe(n => {
    seen.push(n);
    if (n === 2) {
      seen.push(held());
      api.state.tag++;
    }
  });
  api.getObservable('rows[1].n').subscribe(n => seen.push(n));
  api.getObservable('rows.2.n').subscribe({ next: n => seen.push(n), complete: () => seen.push('end') });
  api.getObservable('tag').subscribe(n => seen.push('tag' + n));
  api.state.rows.shift();
  expect(seen).toEqual([3, 2, 3, 'tag0', 2, 3, 'tag1', 3, undefined]);
  api.cleanupPath('rows');
  api.state.rows[1]!.n = 7;
  expect(seen.at(-1)).toBe('end');
  expect(held()).toBe(7);
  const renewed = api.getBehaviorSubject('rows.1.n');
  api.state.rows.length = 1;
  expect(renewed.value).toBeUndefined();
  expect(held()).toBeUndefined();
  api.destroy();
});
