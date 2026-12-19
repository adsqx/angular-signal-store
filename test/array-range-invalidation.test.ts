import { computed } from '@angular/core';
import { expect, test } from 'bun:test';
import { SignalStore } from '../src/public-api';

test('same-length splice updates the replaced item but not sibling or length', () => {
  const api = new SignalStore();
  const state = api.createStore({ entries: Array.from({ length: 4096 }, (_, id) => ({ id })) }, 'precise');
  let firstRuns = 0, targetRuns = 0, finalRuns = 0, lengthRuns = 0;
  const first = computed(() => (++firstRuns, state.entries[0].id()));
  const target = computed(() => (++targetRuns, state.entries[127].id()));
  const final = computed(() => (++finalRuns, state.entries[4095].id()));
  const lengthPath = state.getComputed('entries.length')!;
  const length = computed(() => (++lengthRuns, lengthPath()));
  const read = () => [first(), target(), final(), length()];
  expect(read()).toEqual([0, 127, 4095, 4096]);
  const snapshot = state.entries();
  expect(state.$draft.entries.splice(127, 1, { id: 7000 })).toEqual([{ id: 127 }]);
  expect(read()).toEqual([0, 7000, 4095, 4096]);
  expect([firstRuns, targetRuns, finalRuns, lengthRuns]).toEqual([1, 2, 1, 1]);
  expect(snapshot[127].id).toBe(127);
  api.destroyStore('precise');
});

test('sparse and dense observations stay coherent across shifts, negative starts and batches', () => {
  const api = new SignalStore();
  const state = api.createStore({ entries: Array.from({ length: 96 }, (_, id) => id) }, 'shifts');
  const indexPaths = [0, ...Array.from({ length: 32 }, (_, i) => i + 1), 95];
  const watch = indexPaths.map(i => state.getComputed(`entries.${i}`)!);
  const control = Array.from({ length: 96 }, (_, id) => id);
  const expectMatches = () => expect(watch.map(read => read())).toEqual(indexPaths.map(i => control[i]));
  expectMatches();
  expect(state.$draft.entries.splice(-5, 3, 900, 901)).toEqual(control.splice(-5, 3, 900, 901));
  expectMatches();
  state.batch(() => {
    state.$draft.entries.splice(2, 0, 700, 701);
    state.$draft.entries.splice(-1, 1, 800);
  });
  control.splice(2, 0, 700, 701);
  control.splice(-1, 1, 800);
  expectMatches();
  api.destroyStore('shifts');
});

test('splice invokes custom start coercion exactly once and invalidates affected observations', () => {
  const api = new SignalStore();
  const state = api.createStore({ entries: [0, 1, 2, 3, 4] }, 'coercion');
  const read = computed(() => state.entries[1]());
  expect(read()).toBe(1);
  let coerceCalls = 0;
  const start = { valueOf: () => (++coerceCalls, 1) } as unknown as number;
  expect(state.$draft.entries.splice(start, 1, 500)).toEqual([1]);
  expect(coerceCalls).toBe(1);
  expect(read()).toBe(500);
  api.destroyStore('coercion');
});

test('raw array results from reversing do not change after a later array write', () => {
  const arr = new SignalStore().createStore({ rows: [1, 2, 3] }, 'array-return');
  const reversed = arr.rows.reverse();
  arr.rows.push(4);
  expect(reversed).toEqual([3, 2, 1]);
  expect(arr.rows()).toEqual([3, 2, 1, 4]);
});
