// Fixed-capacity Arena collections: sortU32, sortByI32/U32/F64, IndexList, NumList, ByteRing.
import { pos, type Arena, type Slot, type TypedArray, type TypedArrayCtor } from "./arena.ts";

/**
 * Sorts the first `n` items of `a` with a comparator (Shellsort: in place, no allocation, not stable). For large `n`
 * with an expensive comparator, the built-in `a.subarray(0, n).sort(cmp)` is often several times faster but
 * allocates the subarray view.
 */
export function sortU32(a: Uint32Array, n: number, cmp: (a: number, b: number) => number): void {
  let g = 1; while (g * 3 < n) g = g * 3 + 1;
  for (; g > 0; g = (g / 3) | 0) {
    for (let i = g; i < n; i++) {
      const v = a[i]!; let j = i;
      while (j >= g) { const p = a[j - g]!; if (cmp(p, v) <= 0) break; a[j] = p; j -= g; }
      a[j] = v;
    }
  }
}

const QS = new Int32Array(64);

function sortByNum(a: Uint32Array, n: number, k: ArrayLike<number>, asc = true): void {
  if (n < 2) return;
  let sp = 0;
  QS[sp++] = 0; QS[sp++] = n - 1;
  while (sp > 0) {
    const hi = QS[--sp]!, lo = QS[--sp]!;
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const v = a[i]!, kv = k[v]!; let j = i - 1;
        while (j >= lo) { const p = a[j]!, kp = k[p]!; if (asc ? kp <= kv : kp >= kv) break; a[j + 1] = p; j--; }
        a[j + 1] = v;
      }
      continue;
    }
    const mid = (lo + hi) >>> 1;
    let ka = k[a[lo]!]!, kb = k[a[mid]!]!, kc = k[a[hi]!]!;
    const piv = (ka < kb) ? (kb < kc ? kb : (ka < kc ? kc : ka)) : (ka < kc ? ka : (kb < kc ? kc : kb));
    let i = lo - 1, j = hi + 1;
    for (;;) {
      if (asc) { do i++; while (k[a[i]!]! < piv); do j--; while (k[a[j]!]! > piv); }
      else { do i++; while (k[a[i]!]! > piv); do j--; while (k[a[j]!]! < piv); }
      if (i >= j) break;
      const t = a[i]!; a[i] = a[j]!; a[j] = t;
    }
    if (j - lo > hi - j) { QS[sp++] = lo; QS[sp++] = j; QS[sp++] = j + 1; QS[sp++] = hi; }
    else { QS[sp++] = j + 1; QS[sp++] = hi; QS[sp++] = lo; QS[sp++] = j; }
  }
}
/** Numeric key arrays the key sorts accept: any typed array except BigInt ones. */
type NumericKeys = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;

/**
 * Sorts the first `n` row indexes in `a` by `k[index]`, ascending unless `asc` is false (quicksort: in place, no
 * allocation, not stable; equal keys may swap places). For a stable order, break ties in the key itself, e.g.
 * `key * 2^17 + row` in a Float64Array.
 */
export const sortByI32: (a: Uint32Array, n: number, k: Int32Array, asc?: boolean) => void = sortByNum;
/** As sortByI32, for Uint32Array keys. */
export const sortByU32: (a: Uint32Array, n: number, k: Uint32Array, asc?: boolean) => void = sortByNum;
/** As sortByI32, for Float64Array keys. */
export const sortByF64: (a: Uint32Array, n: number, k: Float64Array, asc?: boolean) => void = sortByNum;

/** A fixed-capacity list of row indexes (e.g. the visible, filtered order of a table) living in an Arena. */
export class IndexList {
  declare readonly count: Slot<Uint32Array>;
  declare readonly items: Uint32Array;
  constructor(arena: Arena, cap: number, hyd = false) {
    pos(cap);
    this.count = arena.slot(Uint32Array, hyd ? undefined : 0);
    this.items = arena.view(Uint32Array, cap);
  }
  get capacity(): number { return this.items.length; }
  clear(): void { this.count[0] = 0; }
  push(v: number): boolean { const c = this.count, n = c[0]; return n < this.items.length && ((this.items[n] = v), (c[0] = n + 1), true); }
  pop(): number { const c = this.count, n = c[0]; return n ? this.items[(c[0] = n - 1)]! : -1; }
  peek(): number { const n = this.count[0]; return n ? this.items[n - 1]! : -1; }
  insertAt(p: number, v: number): boolean {
    const c = this.count, n = c[0], a = this.items;
    return n < a.length && p >= 0 && p <= n && (a.copyWithin(p + 1, p, n), (a[p] = v), (c[0] = n + 1), true);
  }
  removeAt(p: number): number {
    const c = this.count, n = c[0], a = this.items; if (p < 0 || p >= n) return -1;
    const v = a[p]!; return a.copyWithin(p, p + 1, n), (c[0] = n - 1), v;
  }
  /** Sorts the items with a comparator over two items (see sortU32: not stable). */
  sortBy(cmp: (a: number, b: number) => number): void { sortU32(this.items, this.count[0], cmp); }
  /** Sorts the items by `k[item]`, e.g. a table column (see sortByI32: not stable). */
  sortByKey(k: NumericKeys, asc = true): void { sortByNum(this.items, this.count[0], k, asc); }
}

/** Sorts the first `n` values of `a` in place by value (quicksort, no allocation). */
function sortVals(a: TypedArray, n: number, asc: boolean): void {
  if (n < 2) return;
  let sp = 0;
  QS[sp++] = 0; QS[sp++] = n - 1;
  while (sp > 0) {
    const hi = QS[--sp]!, lo = QS[--sp]!;
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const v = a[i]!; let j = i - 1;
        while (j >= lo) { const p = a[j]!; if (asc ? p <= v : p >= v) break; a[j + 1] = p; j--; }
        a[j + 1] = v;
      }
      continue;
    }
    const x = a[lo]!, y = a[(lo + hi) >>> 1]!, z = a[hi]!;
    const piv = (x < y) ? (y < z ? y : (x < z ? z : x)) : (x < z ? x : (y < z ? z : y));
    let i = lo - 1, j = hi + 1;
    for (;;) {
      if (asc) { do i++; while (a[i]! < piv); do j--; while (a[j]! > piv); }
      else { do i++; while (a[i]! > piv); do j--; while (a[j]! < piv); }
      if (i >= j) break;
      const t = a[i]!; a[i] = a[j]!; a[j] = t;
    }
    if (j - lo > hi - j) { QS[sp++] = lo; QS[sp++] = j; QS[sp++] = j + 1; QS[sp++] = hi; }
    else { QS[sp++] = j + 1; QS[sp++] = hi; QS[sp++] = lo; QS[sp++] = j; }
  }
}

/**
 * A fixed-capacity list of numbers in an Arena, with the methods of a JS array that don't allocate: `items[i]` is
 * element `i` (valid below `length`). `push` returns the new length, or -1 when full. Booleans store as 0/1 in a
 * Uint8Array. @kite/compile turns `number[]` and `boolean[]` declared with `@cap` into these.
 */
export class NumList<T extends TypedArray = Float64Array> {
  declare readonly count: Slot<Uint32Array>;
  declare readonly items: T;
  constructor(arena: Arena, Type: TypedArrayCtor<T>, cap: number, hyd = false) {
    pos(cap);
    this.count = arena.slot(Uint32Array, hyd ? undefined : 0);
    this.items = arena.view(Type, cap);
  }
  get length(): number { return this.count[0]; }
  get capacity(): number { return this.items.length; }
  clear(): void { this.count[0] = 0; }
  /** Drops the items from `n` on (no-op when `n` ≥ length). */
  truncate(n: number): void { if (n < this.count[0]) this.count[0] = n > 0 ? n : 0; }
  push(v: number): number { const c = this.count, n = c[0]; return n < this.items.length ? ((this.items[n] = v), (c[0] = n + 1)) : -1; }
  pop(): number | undefined { const c = this.count, n = c[0]; return n ? this.items[(c[0] = n - 1)] : undefined; }
  at(i: number): number | undefined { const n = this.count[0]; if (i < 0) i += n; return i >= 0 && i < n ? this.items[i] : undefined; }
  /** Inserts `v` before position `p` (0 … length); false when full or out of range. */
  insertAt(p: number, v: number): boolean {
    const c = this.count, n = c[0], a = this.items;
    return n < a.length && p >= 0 && p <= n && (a.copyWithin(p + 1, p, n), (a[p] = v), (c[0] = n + 1), true);
  }
  /** Removes and returns the item at `p`, or undefined when out of range. */
  removeAt(p: number): number | undefined {
    const c = this.count, n = c[0], a = this.items; if (p < 0 || p >= n) return undefined;
    const v = a[p]; return a.copyWithin(p, p + 1, n), (c[0] = n - 1), v;
  }
  /** Removes `k` items from position `p`, like `splice(p, k)` without the returned array. */
  removeRange(p: number, k: number): void {
    const c = this.count, n = c[0]; if (p < 0) p = p + n < 0 ? 0 : p + n;
    if (p >= n || k <= 0) return;
    if (k > n - p) k = n - p;
    this.items.copyWithin(p, p + k, n); c[0] = n - k;
  }
  indexOf(v: number, from = 0): number { const a = this.items; for (let i = from < 0 ? 0 : from, n = this.count[0]; i < n; i++) if (a[i] === v) return i; return -1; }
  includes(v: number): boolean { return this.indexOf(v) >= 0 || (v !== v && this.some(isNaN2)); }
  fill(v: number): void { this.items.fill(v, 0, this.count[0]); }
  reverse(): void { const a = this.items; for (let i = 0, j = this.count[0] - 1; i < j; i++, j--) { const t = a[i]!; a[i] = a[j]!; a[j] = t; } }
  sortAsc(): void { sortVals(this.items, this.count[0], true); }
  sortDesc(): void { sortVals(this.items, this.count[0], false); }
  /** Sorts with a comparator over two values (Shellsort: no allocation, not stable). */
  sortBy(cmp: (a: number, b: number) => number): void {
    const a = this.items, n = this.count[0];
    let g = 1; while (g * 3 < n) g = g * 3 + 1;
    for (; g > 0; g = (g / 3) | 0) {
      for (let i = g; i < n; i++) {
        const v = a[i]!; let j = i;
        while (j >= g) { const p = a[j - g]!; if (cmp(p, v) <= 0) break; a[j] = p; j -= g; }
        a[j] = v;
      }
    }
  }
  /** Keeps only the items `keep(value, index)` accepts, in order: an in-place `filter`. */
  retain(keep: (v: number, i: number) => boolean): void {
    const a = this.items, n = this.count[0]; let w = 0;
    for (let i = 0; i < n; i++) { const v = a[i]!; if (keep(v, i)) a[w++] = v; }
    this.count[0] = w;
  }
  some(pred: (v: number, i: number) => boolean): boolean { return this.findIndex(pred) >= 0; }
  every(pred: (v: number, i: number) => boolean): boolean { const a = this.items; for (let i = 0, n = this.count[0]; i < n; i++) if (!pred(a[i]!, i)) return false; return true; }
  findIndex(pred: (v: number, i: number) => boolean): number { const a = this.items; for (let i = 0, n = this.count[0]; i < n; i++) if (pred(a[i]!, i)) return i; return -1; }
  reduce(fn: (acc: number, v: number, i: number) => number, init: number): number { const a = this.items; for (let i = 0, n = this.count[0]; i < n; i++) init = fn(init, a[i]!, i); return init; }
}
const isNaN2 = (v: number): boolean => v !== v;

export class ByteRing {
  private declare readonly h: Uint32Array;
  private declare readonly b: Uint8Array;
  constructor(arena: Arena, cap: number, hyd = false) {
    pos(cap);
    this.h = arena.view(Uint32Array, 3);
    this.b = arena.view(Uint8Array, cap, 1);
    if (!hyd) this.clear();
  }
  get capacity(): number { return this.b.length; }
  get count(): number { return this.h[2]!; }
  clear(): void { this.h[0] = this.h[1] = this.h[2] = 0; }
  private io(a: Uint8Array, o: number, l: number, w: number): number {
    const { h, b } = this, cap = b.length, c = h[2]!, av = w ? cap - c : c, n = l < av ? l : av;
    if (n <= 0) return 0;
    let p = h[w]!;
    for (let i = 0; i < n; i++) {
      if (w) b[p] = a[o + i]!; else a[o + i] = b[p]!;
      if (++p === cap) p = 0;
    }
    return (h[w] = p), (h[2] = w ? c + n : c - n), n;
  }
  write(s: Uint8Array, off = 0, len = s.length - off): number { return this.io(s, off, len, 1); }
  read(d: Uint8Array, off = 0, max = d.length - off): number { return this.io(d, off, max, 0); }
}
