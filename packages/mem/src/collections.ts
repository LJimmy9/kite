// Fixed-capacity Arena collections: sortU32, sortByKey, NumList, IndexList, KeyMap, ByteRing.
import { chk, pos, type Arena, type Slot, type TypedArray, type TypedArrayCtor } from "./arena.ts";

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

/** Reverses the first `n` items of `a`. */
function flip(a: TypedArray, n: number): void { for (let i = 0, j = n - 1; i < j; i++, j--) { const t = a[i]!; a[i] = a[j]!; a[j] = t; } }

/** Numeric key arrays the key sort accepts: any typed array except BigInt ones. */
type NumericKeys = Int8Array | Uint8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;
/**
 * Sorts the first `n` row indexes in `a` by `k[index]`, ascending unless `asc` is false (quicksort: in place, no
 * allocation, not stable; equal keys may swap places). For a stable order, break ties in the key itself, e.g.
 * `key * 2^17 + row` in a Float64Array.
 */
export function sortByKey(a: Uint32Array, n: number, k: NumericKeys, asc = true): void {
  if (n < 2) return;
  let sp = 0;
  QS[sp++] = 0; QS[sp++] = n - 1;
  while (sp > 0) {
    const hi = QS[--sp]!, lo = QS[--sp]!;
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const v = a[i]!, kv = k[v]!; let j = i - 1;
        while (j >= lo) { const p = a[j]!; if (k[p]! <= kv) break; a[j + 1] = p; j--; }
        a[j + 1] = v;
      }
      continue;
    }
    const mid = (lo + hi) >>> 1;
    let ka = k[a[lo]!]!, kb = k[a[mid]!]!, kc = k[a[hi]!]!;
    const piv = (ka < kb) ? (kb < kc ? kb : (ka < kc ? kc : ka)) : (ka < kc ? ka : (kb < kc ? kc : kb));
    let i = lo - 1, j = hi + 1;
    for (;;) {
      do i++; while (k[a[i]!]! < piv); do j--; while (k[a[j]!]! > piv);
      if (i >= j) break;
      const t = a[i]!; a[i] = a[j]!; a[j] = t;
    }
    if (j - lo > hi - j) { QS[sp++] = lo; QS[sp++] = j; QS[sp++] = j + 1; QS[sp++] = hi; }
    else { QS[sp++] = j + 1; QS[sp++] = hi; QS[sp++] = lo; QS[sp++] = j; }
  }
  if (!asc) flip(a, n);
}

/** Sorts the first `n` values of `a` in place by value, ascending (quicksort, no allocation). */
function sortVals(a: TypedArray, n: number): void {
  if (n < 2) return;
  let sp = 0;
  QS[sp++] = 0; QS[sp++] = n - 1;
  while (sp > 0) {
    const hi = QS[--sp]!, lo = QS[--sp]!;
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const v = a[i]!; let j = i - 1;
        while (j >= lo) { const p = a[j]!; if (p <= v) break; a[j + 1] = p; j--; }
        a[j + 1] = v;
      }
      continue;
    }
    const x = a[lo]!, y = a[(lo + hi) >>> 1]!, z = a[hi]!;
    const piv = (x < y) ? (y < z ? y : (x < z ? z : x)) : (x < z ? x : (y < z ? z : y));
    let i = lo - 1, j = hi + 1;
    for (;;) {
      do i++; while (a[i]! < piv); do j--; while (a[j]! > piv);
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
 * Uint8Array.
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
  includes(v: number): boolean { return this.indexOf(v) >= 0 || (v !== v && this.some(Number.isNaN)); }
  fill(v: number): void { this.items.fill(v, 0, this.count[0]); }
  reverse(): void { flip(this.items, this.count[0]); }
  sortAsc(): void { sortVals(this.items, this.count[0]); }
  sortDesc(): void { this.sortAsc(); this.reverse(); }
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

/** A NumList of row indexes (e.g. the visible, filtered order of a table), which a column can sort as well. */
export class IndexList extends NumList<Uint32Array> {
  constructor(arena: Arena, cap: number, hyd = false) { super(arena, Uint32Array, cap, hyd); }
  /** Sorts the items by `k[item]`, e.g. a table column (see sortByKey: not stable). */
  sortByKey(k: NumericKeys, asc = true): void { sortByKey(this.items, this.count[0], k, asc); }
}

/**
 * Whole-number keys (0 … 2^31 - 2), each with `width` Float64 values of its own, in an Arena: a hash table of a fixed
 * `capacity` (a power of two), which takes keys until three quarters of it are in use. A key's values are `width`
 * numbers of `values` from where find() says, and stay there until a key is removed, which may move others.
 */
export class KeyMap {
  declare readonly values: Float64Array;
  declare readonly width: number;
  private declare readonly k: Int32Array;
  private declare readonly c: Slot<Uint32Array>;
  constructor(arena: Arena, capacity: number, width = 1, hyd = false) {
    pos(capacity); chk(!(capacity & (capacity - 1)));
    this.c = arena.slot(Uint32Array, hyd ? undefined : 0);
    this.k = arena.view(Int32Array, capacity); this.values = arena.view(Float64Array, capacity * (this.width = width));
  }
  get length(): number { return this.c[0]; }
  get capacity(): number { return this.k.length; }
  clear(): void { this.k.fill(0); this.c[0] = 0; }
  /**
   * Where `key`'s values start in `values`, or -1 if it is not here. With `add`, a key that is not here is added,
   * its values 0, and -1 says there was no room for it.
   */
  find(key: number, add = false): number {
    const k = this.k, w = this.width, m = k.length - 1, kk = (key + 1) | 0;
    for (let i = (Math.imul(kk, 0x9e3779b1) >>> 8) & m, e: number; ; i = (i + 1) & m) {
      if (!(e = k[i]!)) return add && kk && this.c[0] < (k.length * 3) >> 2 ? (k[i] = kk, this.c[0]++, this.values.fill(0, i * w, i * w + w), i * w) : -1;
      if (e === kk) return i * w;
    }
  }
  /** Removes `key`; false if it was not here. */
  remove(key: number): boolean { const at = this.find(key); return at >= 0 && (this.cut(at / this.width), true); }
  /** Keeps only the keys `keep` accepts, given where each one's values start: a filter in place, which may ask about a key twice. */
  retain(keep: (at: number) => boolean): void {
    for (let k = this.k, w = this.width, i = 0; i < k.length; i++) while (k[i] && !keep(i * w)) this.cut(i);
  }
  /** Adds every key here, with its values, to `to`, which has room for them: a larger map, to grow into. */
  copyTo(to: KeyMap): void {
    for (let k = this.k, v = this.values, w = this.width, i = k.length; i--; ) if (k[i]) {
      const at = to.find(k[i]! - 1, true); chk(at >= 0);
      for (let c = 0; c < w; c++) to.values[at + c] = v[i * w + c]!;
    }
  }
  /** Empties place `i`, and moves up each key after it that was put further on only because a place was taken. */
  private cut(i: number): void {
    const k = this.k, v = this.values, w = this.width, m = k.length - 1;
    for (let j = i, e: number; (e = k[j = (j + 1) & m]!); ) {
      if (((j - (Math.imul(e, 0x9e3779b1) >>> 8)) & m) >= ((j - i) & m)) { k[i] = e; v.copyWithin(i * w, j * w, j * w + w); i = j; }
    }
    k[i] = 0; this.c[0]--;
  }
}

/**
 * A queue of bytes of a fixed capacity in an Arena: write() takes as many as there is room for and read() hands
 * out the oldest, each returning how many bytes it moved.
 */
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
