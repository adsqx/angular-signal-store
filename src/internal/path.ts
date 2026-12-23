import { isForbiddenSegment, normalizeDotPath, splitDotPath } from '@adsq/jsnq/data-engine';

export type Data = Record<string, unknown>;

export const isObj = (v: unknown): v is Data => v !== null && typeof v === 'object';
export const segmentsOf = (path: string): readonly string[] => splitDotPath(normalizeDotPath(path));
export const childPath = (path: string, key: string): string => path ? `${path}.${key}` : key;

/** State contains own JSON properties. Methods inherited from Object/Array are never paths. */
export function ownChild(value: unknown, key: string): unknown {
  return isObj(value) && !isForbiddenSegment(key) && Object.hasOwn(value, key) ? value[key] : undefined;
}

export function getIn(root: unknown, segs: readonly string[]): unknown {
  let current = root;
  for (const key of segs) {
    current = ownChild(current, key);
    if (current === undefined) break;
  }
  return current;
}
