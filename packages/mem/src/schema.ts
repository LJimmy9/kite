// Unified Struct-of-Arrays (SoA) table schema for Arena-backed state.
import { chk, pos, type Arena, type Slot, type TypedArrayCtor } from "./arena.ts";
import { sortU32 } from "./collections.ts";
import { TextHeap } from "./heap.ts";
import { FixedString, type ByteColumn, type Bytes } from "./text.ts";

const CTOR = { u8: Uint8Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, f32: Float32Array, f64: Float64Array } as const;
type ArrayByKind = { [K in keyof typeof CTOR]: InstanceType<(typeof CTOR)[K]> };
export type NumericKind = keyof ArrayByKind;
/** Type-only marker for the value type a numeric field reads as; never present at runtime. */
declare const VALUE: unique symbol;
type NumericField<K extends NumericKind, T extends number> = { readonly k: K; readonly v: number; readonly [VALUE]?: T };
export type Field<K extends NumericKind | "str" | "text" = NumericKind | "str" | "text", T extends number = number> =
  K extends NumericKind ? NumericField<K, T>
  : K extends "str" ? { readonly k: "str"; readonly cap: number } : { readonly k: "text" };
export type TableSchema = Readonly<Record<string, Field>>;

const num = <K extends NumericKind>(k: K) => <T extends number = number>(initial: NoInfer<T> = 0 as T): NumericField<K, T> => ({ k, v: initial });
/**
 * Numeric fields for defineTable/defineStruct; the argument is the initial value (default 0). A struct field can
 * be narrowed to a union of values at no runtime cost, e.g. `screen: u8<Screen>(Screen.Login)` reads as `Screen`.
 */
export const u8 = num("u8"), u16 = num("u16"), i32 = num("i32"), u32 = num("u32"), f32 = num("f32"), f64 = num("f64");
/** A variable-length UTF-8 text field, stored in a shared TextHeap (tables only). */
export const text = (): Field<"text"> => ({ k: "text" });
/** A FixedString field of `capacity` bytes. */
export function str(capacity: number): Field<"str"> { pos(capacity); return { k: "str", cap: capacity }; }

export interface TextColumn extends ByteColumn {
  readonly data: Uint8Array;
  /** Where row `row`'s bytes start in `data`. Positions move when the text heap compacts, so read them when drawing. */
  offset(row: number): number;
  /** Replaces row `row` with `value` as UTF-8. Returns false (unchanged) when the text heap is full. */
  set(row: number, value: string): boolean;
  setBytes(row: number, src: Uint8Array, offset?: number, len?: number): boolean;
  clear(row: number): void; length(row: number): number; appendTo(row: number, dst: FixedString): void;
  equals(row: number, other: Bytes, offset?: number, len?: number): boolean;
  /** Whether row `row` contains `query` (optionally `len` bytes from `offset` within it), ignoring ASCII case. */
  contains(row: number, query: Bytes, offset?: number, len?: number): boolean;
  decode(row: number): string;
}

const mkText = (i: Uint32Array, h: TextHeap): TextColumn => ({
  data: h.data,
  offset: (r) => h.offset(i[r]!),
  length: (r) => h.length(i[r]!),
  appendTo: (r, d) => h.appendTo(i[r]!, d),
  decode: (r) => h.decode(i[r]!),
  equals: (r, o, f = 0, l) => o instanceof Uint8Array ? h.equals(i[r]!, o, f, l ?? o.length - f) : h.equals(i[r]!, o.data, (o.offset ?? 0) + f, l ?? o.length - f),
  contains: (r, q, f = 0, l) => q instanceof Uint8Array ? h.contains(i[r]!, q, f, l ?? q.length - f) : h.contains(i[r]!, q.data, (q.offset ?? 0) + f, l ?? q.length - f),
  set: (r, v) => { const id = h.set(i[r]!, v); return id >= 0 && ((i[r] = id), true); },
  setBytes: (r, s, f, l) => { const id = h.setBytes(i[r]!, s, f, l); return id >= 0 && ((i[r] = id), true); },
  clear: (r) => { const id = i[r]!; if (id) { h.free(id); i[r] = 0; } },
});

type Col<F, S extends boolean> = F extends { readonly k: infer K extends NumericKind } ? (S extends true ? Slot<ArrayByKind[K]> : ArrayByKind[K])
  : F extends { readonly k: "str" } ? (S extends true ? FixedString : readonly FixedString[]) : F extends { readonly k: "text" } ? TextColumn : never;
export type SingleRowView<S extends TableSchema> = { readonly [K in keyof S]: Col<S[K], true> };
export type MultiRowView<S extends TableSchema> = { readonly [K in keyof S]: Col<S[K], false> };
/**
 * `textMaxStrings` / `textByteCapacity` size the text heap shared by the table's text() columns (default: one string
 * per text cell, 32 bytes each); TextColumn.set returns false when it is full.
 */
export type TableAllocOptions = { readonly hydrate?: boolean; readonly textHeap?: TextHeap; readonly textMaxStrings?: number; readonly textByteCapacity?: number };
export type TablePoolOptions = TableAllocOptions & { readonly generational?: boolean };

/**
 * The list half of a pool(): live rows form a doubly linked list in insertion order, and removed rows are reused.
 * Iterate with `for (let id = p.first(); id >= 0; id = p.next(id))`; to remove while iterating, read `next(id)`
 * before `remove(id)`. Field names must not clash with these members.
 */
export interface PoolControl {
  /** Live row count, as a slot: `pool.count[0]`. */
  readonly count: Slot<Uint32Array>;
  readonly capacity: number;
  isAlive(id: number): boolean;
  /** First / last live row, or -1 when empty. */
  first(): number; last(): number;
  /** The row after / before `id`, or -1 at the end. */
  next(id: number): number; prev(id: number): number;
  /** Adds a row at the end with the fields' default values (text cleared); returns its id, or -1 when full. */
  add(): number;
  /** Adds a row before `beforeId` (-1: at the end); returns its id, or -1 when full or `beforeId` is not alive. */
  insertBefore(beforeId: number): number;
  /** Removes a live row and frees its text; false if it was not alive. */
  remove(id: number): boolean;
  /** Moves live row `id` before `beforeId` (-1: to the end). */
  moveBefore(id: number, beforeId: number): boolean;
  /** Removes every row. */
  clear(): void;
  /** With `generational: true`: a handle that stops resolving once `id` is removed, even if the row is reused. */
  handle(id: number): number;
  /** The row id for a handle, or -1 if that row was removed since. */
  resolve(handle: number): number;
}

type NumCol = ArrayByKind[NumericKind];
type H4 = Int32Array & Record<0 | 1 | 2 | 3, number>;

function mkPool(arena: Arena, cap: number, hyd: boolean, gen: boolean, nc: NumCol[], nv: number[], sc: (readonly FixedString[])[], tc: TextColumn[]): PoolControl {
  chk(!gen || cap <= 65536);
  const I = Int32Array, h = arena.view(I, 4) as H4, count = arena.slot(Uint32Array, hyd ? undefined : 0);
  const p = arena.view(I, cap), n = arena.view(I, cap), g = gen ? arena.view(Uint16Array, cap) : null;
  if (!hyd) { h.fill(-1, 0, 3); h[3] = 0; }
  const isAlive = (id: number): boolean => id >= 0 && id < h[3] && p[id] !== -2;
  const link = (id: number, bid: number): void => {
    const np = bid < 0 ? h[1] : p[bid]!;
    p[id] = np; n[id] = bid;
    np < 0 ? (h[0] = id) : (n[np] = id);
    bid < 0 ? (h[1] = id) : (p[bid] = id);
  };
  const unlink = (id: number): void => {
    const op = p[id]!, on = n[id]!;
    op < 0 ? (h[0] = on) : (n[op] = on);
    on < 0 ? (h[1] = op) : (p[on] = op);
  };
  const drop = (id: number): void => {
    if (tc.length === 1) tc[0]!.clear(id);
    else for (let i = 0; i < tc.length; i++) tc[i]!.clear(id);
    if (g) g[id] = (g[id]! + 1) & 32767;
  };
  const add = (): number => {
    let id = h[2];
    if (id >= 0) h[2] = n[id]!;
    else { if ((id = h[3]) >= cap) return -1; h[3] = id + 1; }
    if (!sc.length && nc.length === 2) { nc[0]![id] = nv[0]!; nc[1]![id] = nv[1]!; }
    else {
      for (let i = 0; i < nc.length; i++) nc[i]![id] = nv[i]!;
      for (let i = 0; i < sc.length; i++) sc[i]![id]!.clear();
    }
    return link(id, -1), count[0]++, id;
  };
  const moveBefore = (id: number, bid: number): boolean => {
    if (!isAlive(id) || (bid >= 0 && !isAlive(bid))) return false;
    if (id !== bid && n[id] !== bid) { unlink(id); link(id, bid); }
    return true;
  };
  const needGen = (): Uint16Array => { if (!g) throw Error("pool: generational: true needed"); return g; };
  return {
    count, capacity: cap, isAlive,
    first: () => h[0], last: () => h[1], next: (id) => n[id]!, prev: (id) => p[id]!,
    add, moveBefore,
    insertBefore: (bid) => { const id = bid < 0 || isAlive(bid) ? add() : -1; return id >= 0 && bid >= 0 && moveBefore(id, bid), id; },
    remove: (id) => isAlive(id) && (unlink(id), drop(id), (p[id] = -2), (n[id] = h[2]), (h[2] = id), count[0]--, true),
    clear() {
      if (tc.length || g) for (let id = h[0]; id >= 0; id = n[id]!) drop(id);
      h.fill(-1, 0, 3); h[3] = 0; count[0] = 0;
    },
    handle: (id) => { const gv = needGen(); return isAlive(id) ? (gv[id]! << 16) | id : -1; },
    resolve: (hdl) => { const gv = needGen(), id = hdl & 65535; return hdl >= 0 && isAlive(id) && gv[id] === (hdl >>> 16) ? id : -1; },
  };
}

export type TablePool<S extends TableSchema> = MultiRowView<S> & PoolControl;

/**
 * The list half of a list(): rows 0 … length-1 in order, like a JS array of objects stored column by column.
 * Removing or inserting a row shifts the rows after it (their text moves with them). Field names must not clash
 * with these members. @kite/compile turns object arrays declared with `@cap` into these.
 */
export interface ListControl {
  /** Row count, as a slot: `list.count[0]`. */
  readonly count: Slot<Uint32Array>;
  readonly length: number;
  readonly capacity: number;
  /** Appends a row with the fields' default values (text cleared); returns its index, or -1 when full. */
  push(): number;
  /** Inserts a row with default values before row `at` (0 … length); returns `at`, or -1 when full or out of range. */
  insertAt(at: number): number;
  /** Removes row `at` and frees its text; false when out of range. */
  removeAt(at: number): boolean;
  /** Removes `count` rows from `at`, like `splice(at, count)` without the returned array. */
  removeRange(at: number, count: number): void;
  /** Removes the rows from `n` on. */
  truncate(n: number): void;
  clear(): void;
  /** Moves row `from` to position `to`, shifting the rows between. */
  move(from: number, to: number): void;
  /** Sorts the rows with a comparator over two row indexes (stable; allocation-free after the first call). */
  sortBy(cmp: (a: number, b: number) => number): void;
  /** Keeps only the rows `keep(row)` accepts, in order: an in-place `filter`. */
  retain(keep: (row: number) => boolean): void;
  some(pred: (row: number) => boolean): boolean;
  every(pred: (row: number) => boolean): boolean;
  findIndex(pred: (row: number) => boolean): number;
  reduce(fn: (acc: number, row: number) => number, init: number): number;
}
export type TableList<S extends TableSchema> = MultiRowView<S> & ListControl;

function mkList(arena: Arena, cap: number, hyd: boolean, nc: NumCol[], nv: number[], tc: TextColumn[], ti: Uint32Array[]): ListControl {
  const count = arena.slot(Uint32Array, hyd ? undefined : 0);
  // Sort scratch, outside the Arena: created on the first sort.
  let ord: Uint32Array | null = null, tmp: Float64Array | null = null, cur: ((a: number, b: number) => number) | null = null;
  const stable = (a: number, b: number): number => cur!(a, b) || a - b;
  // Columns are bound after this list is made, so gather them on first use.
  let all: (NumCol | Uint32Array)[] | null = null;
  const colsOf = (): (NumCol | Uint32Array)[] => all ?? (all = [...nc, ...ti]);
  const reset = (r: number): void => {
    for (let i = 0; i < nc.length; i++) nc[i]![r] = nv[i]!;
    for (let i = 0; i < ti.length; i++) ti[i]![r] = 0;
  };
  const free = (r: number): void => { for (let i = 0; i < tc.length; i++) tc[i]!.clear(r); };
  const shift = (to: number, from: number, end: number): void => { const c = colsOf(); for (let i = 0; i < c.length; i++) c[i]!.copyWithin(to, from, end); };
  const removeRange = (at: number, k: number): void => {
    const n = count[0]; if (at < 0) at = at + n < 0 ? 0 : at + n;
    if (at >= n || k <= 0) return;
    if (k > n - at) k = n - at;
    for (let r = at; r < at + k; r++) free(r);
    shift(at, at + k, n);
    for (let i = 0; i < ti.length; i++) ti[i]!.fill(0, n - k, n);
    count[0] = n - k;
  };
  const truncate = (m: number): void => { const n = count[0]; if (m < n) removeRange(m > 0 ? m : 0, n); };
  const findIndex = (pred: (row: number) => boolean): number => { for (let r = 0, n = count[0]; r < n; r++) if (pred(r)) return r; return -1; };
  return {
    count, capacity: cap,
    get length() { return count[0]; },
    push: () => { const n = count[0]; return n < cap ? (reset(n), (count[0] = n + 1), n) : -1; },
    insertAt: (at) => {
      const n = count[0]; if (n >= cap || at < 0 || at > n) return -1;
      shift(at + 1, at, n); reset(at); count[0] = n + 1; return at;
    },
    removeAt: (at) => at >= 0 && at < count[0] && (removeRange(at, 1), true),
    removeRange, truncate,
    clear: () => truncate(0),
    move(from, to) {
      const n = count[0]; if (from < 0 || from >= n || to < 0 || to >= n || from === to) return;
      const c = colsOf();
      for (let i = 0; i < c.length; i++) {
        const col = c[i]!, v = col[from]!;
        if (from < to) col.copyWithin(from, from + 1, to + 1); else col.copyWithin(to + 1, to, from);
        col[to] = v;
      }
    },
    sortBy(cmp) {
      const n = count[0]; if (n < 2) return;
      if (!ord) { ord = new Uint32Array(cap); tmp = new Float64Array(cap); }
      const o = ord, t = tmp!, c = colsOf();
      for (let r = 0; r < n; r++) o[r] = r;
      cur = cmp; sortU32(o, n, stable); cur = null;
      for (let i = 0; i < c.length; i++) {
        const col = c[i]!;
        for (let r = 0; r < n; r++) t[r] = col[o[r]!]!;
        for (let r = 0; r < n; r++) col[r] = t[r]!;
      }
    },
    retain(keep) {
      const n = count[0], c = colsOf(); let w = 0;
      for (let r = 0; r < n; r++) {
        if (!keep(r)) { free(r); continue; }
        if (w !== r) for (let i = 0; i < c.length; i++) { const col = c[i]!; col[w] = col[r]!; }
        w++;
      }
      for (let i = 0; i < ti.length; i++) ti[i]!.fill(0, w, n);
      count[0] = w;
    },
    some: (pred) => findIndex(pred) >= 0,
    every: (pred) => { for (let r = 0, n = count[0]; r < n; r++) if (!pred(r)) return false; return true; },
    findIndex,
    reduce: (fn, init) => { for (let r = 0, n = count[0]; r < n; r++) init = fn(init, r); return init; },
  };
}

export interface TableDef<S extends TableSchema> {
  readonly schema: S;
  alloc(arena: Arena, rows?: 1, options?: TableAllocOptions): SingleRowView<S>;
  alloc(arena: Arena, rows: number, options?: TableAllocOptions): MultiRowView<S>;
  /** A table whose rows are added and removed at runtime (see PoolControl), for lists that change size. */
  pool(arena: Arena, capacity: number, options?: TablePoolOptions): TablePool<S>;
  /**
   * A table used like an array of objects: rows 0 … length-1 in order, pushed, inserted, removed, sorted and
   * filtered in place (see ListControl). Only numeric and text() fields.
   */
  list(arena: Arena, capacity: number, options?: TableAllocOptions): TableList<S>;
}
export type RowOf<T> = T extends TableDef<infer S> ? SingleRowView<S> : never;
export type PoolOf<T> = T extends TableDef<infer S> ? TablePool<S> : never;

/**
 * Describes a Struct-of-Arrays table: one typed array (or text column) per field, one element per row.
 *
 *     const Accounts = defineTable({ id: u32(), name: text() });
 *     const accounts = Accounts.alloc(arena, 256);   // accounts.id[row], accounts.name.set(row, "…")
 */
export function defineTable<const S extends TableSchema>(schema: S): TableDef<S> {
  const ent = Object.entries(schema) as Array<[string, Field]>;
  let tCnt = 0; for (const [, f] of ent) if (f.k === "text") tCnt++;
  const bind = (tgt: Record<string, unknown>, a: Arena, rows: number, single: boolean, o?: TableAllocOptions, nc?: NumCol[], nv?: number[], sc?: (readonly FixedString[])[], tc?: TextColumn[], ti?: Uint32Array[]) => {
    const hyd = !!o?.hydrate, n = rows * tCnt;
    const heap = n ? (o?.textHeap ?? new TextHeap(a, o?.textMaxStrings ?? (n > 64 ? n : 64), o?.textByteCapacity ?? (n * 32 > 4096 ? n * 32 : 4096), hyd)) : undefined;
    for (const [k, f] of ent) {
      if (nc && k in tgt) throw Error((ti ? "list" : "pool") + ": reserved field name " + k);
      if (f.k === "str") {
        if (ti) throw Error("list: str() fields are not supported; use text()");
        const v = single ? new FixedString(a, f.cap) : Array.from({ length: rows }, () => new FixedString(a, f.cap));
        tgt[k] = v; if (!single) sc?.push(v as FixedString[]);
      } else if (f.k === "text") { const ids = a.view(Uint32Array, rows), c = mkText(ids, heap!); tgt[k] = c; tc?.push(c); ti?.push(ids); }
      else { const v = a.view(CTOR[f.k] as TypedArrayCtor<NumCol>, rows); if (!hyd && f.v) v.fill(f.v); tgt[k] = v; nc?.push(v); nv?.push(f.v); }
    }
    return tgt;
  };
  return {
    schema,
    alloc: ((a: Arena, r = 1, o?: TableAllocOptions) => (pos(r), bind({}, a, r, r === 1, o))) as TableDef<S>["alloc"],
    pool: (a, cap, o) => {
      pos(cap);
      const nc: NumCol[] = [], nv: number[] = [], sc: (readonly FixedString[])[] = [], tc: TextColumn[] = [];
      return bind(mkPool(a, cap, !!o?.hydrate, !!o?.generational, nc, nv, sc, tc) as unknown as Record<string, unknown>, a, cap, false, o, nc, nv, sc, tc) as unknown as TablePool<S>;
    },
    list: (a, cap, o) => {
      pos(cap);
      const nc: NumCol[] = [], nv: number[] = [], tc: TextColumn[] = [], ti: Uint32Array[] = [];
      return bind(mkList(a, cap, !!o?.hydrate, nc, nv, tc, ti) as unknown as Record<string, unknown>, a, cap, false, o, nc, nv, undefined, tc, ti) as unknown as TableList<S>;
    },
  };
}

export type StructSchema = Readonly<Record<string, Field<NumericKind | "str">>>;
type NumericKeys<S> = { [K in keyof S]: S[K] extends { readonly k: NumericKind } ? K : never }[keyof S];
type StrKeys<S> = { [K in keyof S]: S[K] extends { readonly k: "str" } ? K : never }[keyof S];
type ValueOf<F> = F extends { readonly [VALUE]?: infer T extends number } ? T : number;
/** Named state in an Arena: numeric fields read and write like plain properties; str fields are FixedStrings. */
export type StructView<S extends StructSchema> =
  { -readonly [K in NumericKeys<S>]: ValueOf<S[K]> } &
  { readonly [K in StrKeys<S>]: FixedString } &
  { /** The one-element arrays behind the numeric fields, for APIs that take a Slot (compileFormat). */
    readonly slots: { readonly [K in NumericKeys<S>]: Col<S[K], true> } };
export interface StructDef<S extends StructSchema> {
  readonly schema: S;
  /** Allocates the fields in `arena`, in schema order. With `hydrate`, keeps the values already in the buffer. */
  alloc(arena: Arena, options?: { readonly hydrate?: boolean }): StructView<S>;
}
export type StructOf<T> = T extends StructDef<infer S> ? StructView<S> : never;

type Accessors = new (slots: Record<string, NumCol>, strings: Record<string, FixedString>) => object;
const IDENT = /^[A-Za-z_][\w]*$/;

/** One class per struct, with a separate getter/setter per field so each stays monomorphic once optimized. */
function accessorClass(numeric: readonly string[], strings: readonly string[]): Accessors {
  const body = [
    "return class {",
    "constructor(n, s) { this.slots = n;",
    ...numeric.map((k) => `this.$${k} = n.${k};`),
    ...strings.map((k) => `this.${k} = s.${k};`),
    "}",
    ...numeric.map((k) => `get ${k}() { return this.$${k}[0]; } set ${k}(v) { this.$${k}[0] = v; }`),
    "}",
  ].join("\n");
  try { return new Function(body)() as Accessors; } catch { /* CSP without unsafe-eval: shared accessors below */ }
  class Fallback { constructor(n: Record<string, NumCol>, s: Record<string, FixedString>) { Object.assign(this, s, { slots: n }); } }
  for (const k of numeric) {
    Object.defineProperty(Fallback.prototype, k, {
      get(this: { slots: Record<string, NumCol> }) { return this.slots[k]![0]; },
      set(this: { slots: Record<string, NumCol> }, v: number) { this.slots[k]![0] = v; },
    });
  }
  return Fallback;
}

/**
 * Describes named scalar state kept in an Arena, so it is snapshotted, restored and undone with everything else.
 *
 *     const Session = defineStruct({ screen: u8(), selectedRow: i32(-1), status: str(128) });
 *     const session = Session.alloc(arena);
 *     session.screen = 2; session.selectedRow++; session.status.set("Ready");
 */
export function defineStruct<const S extends StructSchema>(schema: S): StructDef<S> {
  const numeric: string[] = [], strings: string[] = [];
  for (const [key, field] of Object.entries(schema)) {
    if (!IDENT.test(key) || key === "slots") throw Error(`defineStruct: invalid field name "${key}"`);
    (field.k === "str" ? strings : numeric).push(key);
  }
  const Accessors = accessorClass(numeric, strings);
  return {
    schema,
    alloc(arena, options) {
      const hydrate = !!options?.hydrate, slots: Record<string, NumCol> = {}, fixed: Record<string, FixedString> = {};
      for (const [key, field] of Object.entries(schema) as Array<[string, Field<NumericKind | "str">]>) {
        if (field.k === "str") fixed[key] = new FixedString(arena, field.cap);
        else slots[key] = arena.slot(CTOR[field.k] as TypedArrayCtor<NumCol>, hydrate ? undefined : field.v);
      }
      return new Accessors(slots, fixed) as StructView<S>;
    },
  };
}