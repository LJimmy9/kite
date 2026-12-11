// What code compiled by @kite/compile imports. Also usable by hand: `fonts` and `run` mount a compiled app.
import { Arena, IndexList, NumList, PAGE_SIZE, defineTable, encodeUtf8Into, f32, f64, fmt, i32, labels, text, u16, u32, u8, type Field, type ListControl, type TypedArrayCtor } from "@kite/mem";
import { mount, styles, type FontSpec, type MountOptions, type MountedApp, type Style, type StyleInput, type Ui } from "@kite/gpu";

export { labels, styles };
/** Starts a text segment in @kite/mem's shared per-frame writer. */
export const begin = fmt.begin;

/**
 * Every font the compiled stylesheets use, in registration order; pass it to mount() (`run()` does). Complete once
 * the compiled modules have been imported.
 */
export const fonts: FontSpec[] = [];
const fontKeys = new Map<string, number>();
/** Registers a font (once per distinct spec) and returns its index in `fonts`. */
export function font(family: string, size: number, weight?: number, style?: "italic", lineHeight?: number): number {
  const key = `${family}|${size}|${weight ?? 400}|${style ?? ""}|${lineHeight ?? ""}`;
  let i = fontKeys.get(key);
  if (i === undefined) {
    const spec: { -readonly [K in keyof FontSpec]: FontSpec[K] } = { family, size };
    if (weight !== undefined) spec.weight = weight;
    if (style !== undefined) spec.style = style;
    if (lineHeight !== undefined) spec.lineHeight = lineHeight;
    fontKeys.set(key, (i = fonts.length));
    fonts.push(spec);
  }
  return i;
}

/** The page background from the stylesheets (body, else html), 0xRRGGBBAA; white when neither sets one. */
export let background = 0xffffffff;
export function setBackground(color: number): void { background = color; }

// ---------------------------------------------------------------------------------------------------------------
// Themes: classes on <html>/<body> (`:root.dark { … }`) switch every compiled style in place
// ---------------------------------------------------------------------------------------------------------------

type StyleRecord = Readonly<Record<string, Style>>;
const themedModules: { S: StyleRecord; variants: readonly Readonly<Record<string, StyleInput>>[] }[] = [];
let modeNames: readonly string[] = [], mode = 0, backgrounds: readonly number[] = [];
/**
 * Registers a module's styles for every combination of root classes (compiled code calls this). `variants[m]` holds
 * the styles when the root classes whose bit is set in `m` are on.
 */
export function themed(S: StyleRecord, names: readonly string[], variants: readonly Readonly<Record<string, StyleInput>>[], bgs?: readonly number[]): void {
  modeNames = names;
  themedModules.push({ S, variants });
  if (bgs) backgrounds = bgs;
  if (mode) styles(variants[mode]!, S);
}
/** The root classes stylesheets switch on (`:root.dark`, `html.compact`…), in bit order. */
export function rootClasses(): readonly string[] { return modeNames; }
/** Whether root class `name` is on. */
export function hasRootClass(name: string): boolean { const i = modeNames.indexOf(name); return i >= 0 && (mode & (1 << i)) !== 0; }
/**
 * Turns a root class on or off, like `document.documentElement.classList.toggle(name, on)`: every compiled style
 * is rewritten in place for the new combination. Redraw afterwards (`app.invalidate()`).
 */
export function setRootClass(name: string, on: boolean): void {
  const i = modeNames.indexOf(name);
  if (i < 0) return;
  const next = on ? mode | (1 << i) : mode & ~(1 << i);
  if (next === mode) return;
  mode = next;
  for (let k = 0; k < themedModules.length; k++) { const m = themedModules[k]!; styles(m.variants[mode]!, m.S); }
  if (backgrounds.length) background = backgrounds[mode]!;
}
export function toggleRootClass(name: string): boolean { setRootClass(name, !hasRootClass(name)); return hasRootClass(name); }

/**
 * Mounts a compiled app: `run(canvas, App)` with the compiled fonts and the page background. `options` adds or
 * overrides mount options (onKeyDown, onFrame…).
 */
export function run(canvas: HTMLCanvasElement, draw: (ui: Ui) => void, options?: Partial<MountOptions>): Promise<MountedApp> {
  const opts = { fonts: fonts.length ? fonts : [{ family: "system-ui, sans-serif", size: 16 }], ...options, draw };
  // A getter: mount reads the clear colour every frame, so it follows setRootClass().
  Object.defineProperty(opts, "clearColor", { get: () => options?.clearColor ?? background, enumerable: true });
  return mount(canvas, opts as MountOptions);
}

/** The numeric id compiled code uses for `id="name"`: a stable hash below 2^29 (never 0). */
export { id } from "./ids.ts";

// ---------------------------------------------------------------------------------------------------------------
// Lists: what `@cap` arrays compile to
// ---------------------------------------------------------------------------------------------------------------

type Store = "u8" | "u16" | "i32" | "u32" | "f32" | "f64";
/** A field of a compiled object array: a numeric store, "bool" (0/1 in a u8) or "text". */
export type FieldKind = Store | "bool" | "text";
type Schema = Readonly<Record<string, FieldKind>>;
const CTORS = { u8: Uint8Array, u16: Uint16Array, i32: Int32Array, u32: Uint32Array, f32: Float32Array, f64: Float64Array } as const;
const FIELDS = { u8, u16, i32, u32, f32, f64 } as const;
const SCHEMA = Symbol("schema"), NAME = Symbol("name");

/** A compiled object array: a TableList that remembers its field kinds and name (for errors). */
export type Rows = ListControl & { [SCHEMA]: Schema; [NAME]: string; readonly [field: string]: unknown };
type NumRows = NumList<Uint8Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array> & { [NAME]: string; bool: boolean };

/** A boolean list's stored 0/1 as a boolean (undefined stays undefined). */
export function asBool(v: number | undefined): boolean | undefined { return v === undefined ? undefined : v !== 0; }
/** A splice() start: negative counts back from the end; it is clamped to 0 … length. */
export function spliceAt(list: { readonly length: number }, at: number): number {
  const n = list.length;
  return at < 0 ? Math.max(0, n + at) : Math.min(at, n);
}

/** Throws the error for a full list: raise its `@cap`. */
export function full(name: string): never {
  throw new RangeError(`${name} is full: raise its @cap`);
}

const arenaFor = (bytes: number): Arena => new Arena(Math.ceil(bytes / PAGE_SIZE) + 1);

/** A `number[]` or `boolean[]` declared with `@cap`. */
export function numList(name: string, store: Store | "bool", cap: number, init?: readonly (number | boolean)[]): NumRows {
  const Type = CTORS[store === "bool" ? "u8" : store] as unknown as TypedArrayCtor<Float64Array>;
  const list = new NumList(arenaFor(cap * Type.BYTES_PER_ELEMENT + 64), Type, cap) as unknown as NumRows;
  list[NAME] = name; list.bool = store === "bool";
  if (init) for (const v of init) push1(list, +v);
  return list;
}

/** An object array declared with `@cap`: one column per field. Text fields average `textBytes` bytes. */
export function tableList(name: string, schema: Schema, cap: number, init?: readonly Record<string, unknown>[], textBytes = 32): Rows {
  const def: Record<string, Field> = {};
  let bytes = 256, texts = 0;
  for (const key in schema) {
    const k = schema[key]!;
    if (k === "text") { def[key] = text(); texts++; bytes += cap * 4; }
    else { const s = k === "bool" ? "u8" : k; def[key] = FIELDS[s](); bytes += cap * CTORS[s].BYTES_PER_ELEMENT + 8; }
  }
  const textByteCapacity = Math.max(4096, cap * texts * textBytes), textMaxStrings = Math.max(64, cap * texts);
  if (texts) bytes += textByteCapacity + (textMaxStrings + 1) * 8 + 64;
  const list = defineTable(def).list(arenaFor(bytes), cap, { textByteCapacity, textMaxStrings }) as unknown as Rows;
  list[SCHEMA] = schema; list[NAME] = name;
  if (init) for (const row of init) pushRow(list, row);
  return list;
}

/** A `string[]` declared with `@cap`: a one-column table whose column is `v`. */
export function textList(name: string, cap: number, init?: readonly string[], textBytes = 32): Rows {
  const list = tableList(name, { v: "text" }, cap, undefined, textBytes);
  if (init) for (const s of init) pushText(list, s);
  return list;
}

export function push1(list: NumRows, v: number): number { const n = list.push(v); return n < 0 ? full(list[NAME]) : n; }
export function insert1(list: NumRows, at: number, v: number): number { return list.insertAt(at, v) ? list.length : full(list[NAME]); }

type TextCol = { set(row: number, s: string): boolean; decode(row: number): string; clear(row: number): void };
function setField(list: Rows, row: number, key: string, kind: FieldKind, v: unknown): void {
  if (kind === "text") { if (!(list[key] as TextCol).set(row, String(v ?? ""))) full(list[NAME] + "." + key + " text"); }
  else (list[key] as Float64Array)[row] = kind === "bool" ? (v ? 1 : 0) : Number(v ?? 0);
}
/** Copies the fields of a plain object into row `row`. */
export function setRow(list: Rows, row: number, obj: Readonly<Record<string, unknown>>): void {
  const schema = list[SCHEMA];
  for (const key in schema) setField(list, row, key, schema[key]!, obj[key]);
}
export function pushRow(list: Rows, obj: Readonly<Record<string, unknown>>): number {
  const r = list.push();
  if (r < 0) full(list[NAME]);
  setRow(list, r, obj);
  return list.length;
}
export function insertRow(list: Rows, at: number, obj: Readonly<Record<string, unknown>>): number {
  if (list.insertAt(at) < 0) full(list[NAME]);
  setRow(list, at, obj);
  return list.length;
}
export function pushText(list: Rows, s: string): number {
  const r = list.push();
  if (r < 0) full(list[NAME]);
  setField(list, r, "v", "text", s);
  return list.length;
}
export function insertText(list: Rows, at: number, s: string): number {
  if (list.insertAt(at) < 0) full(list[NAME]);
  setField(list, at, "v", "text", s);
  return list.length;
}
export function setText(list: Rows, row: number, s: string): void { setField(list, row, "v", "text", s); }

/** Row `row` as a plain object (for code at the boundary: event handlers, saving). Allocates. */
export function rowObject(list: Rows, row: number): Record<string, unknown> {
  const out: Record<string, unknown> = {}, schema = list[SCHEMA];
  for (const key in schema) {
    const k = schema[key]!;
    out[key] = k === "text" ? (list[key] as TextCol).decode(row) : k === "bool" ? (list[key] as Uint8Array)[row] !== 0 : (list[key] as Float64Array)[row];
  }
  return out;
}

/** A compiled list as a plain JS array (for code at the boundary: event handlers, saving). Allocates. */
export function toArray(list: Rows | NumRows): unknown[] {
  const out: unknown[] = [];
  if (list instanceof NumList) {
    const nl = list as NumRows;
    for (let i = 0; i < nl.length; i++) out.push(nl.bool ? nl.items[i] !== 0 : nl.items[i]);
    return out;
  }
  const rows = list as Rows, schema = rows[SCHEMA], single = Object.keys(schema).length === 1 && "v" in schema && schema.v === "text";
  for (let r = 0; r < rows.length; r++) out.push(single ? (rows.v as TextCol).decode(r) : rowObject(rows, r));
  return out;
}

export function popRow(list: Rows): unknown {
  const n = list.length;
  if (!n) return undefined;
  const v = toArray1(list, n - 1);
  list.truncate(n - 1);
  return v;
}
export function shiftRow(list: Rows): unknown {
  if (!list.length) return undefined;
  const v = toArray1(list, 0);
  list.removeAt(0);
  return v;
}
function toArray1(list: Rows, row: number): unknown {
  const schema = list[SCHEMA];
  return Object.keys(schema).length === 1 && schema.v === "text" ? (list.v as TextCol).decode(row) : rowObject(list, row);
}

/** `find` on a number list: the first value `pred` accepts, or undefined. */
export function findNum(list: NumRows, pred: (v: number, i: number) => boolean): number | boolean | undefined {
  const i = list.findIndex(pred);
  return i < 0 ? undefined : list.bool ? list.items[i] !== 0 : list.items[i];
}

/**
 * A per-call-site list of row indexes, refilled every frame: what `const open = todos.filter(…)` inside a component
 * compiles to.
 */
export function view(cap: number): IndexList {
  return new IndexList(new Arena(Math.ceil((cap * 4 + 64) / PAGE_SIZE) + 1), cap);
}
export function viewPush(v: IndexList, row: number, name: string): void { if (!v.push(row)) full(name); }

/** Throws for a text column that ran out of room. */
export function setTextOrThrow(col: TextCol, row: number, s: string, name: string): void {
  if (!col.set(row, s)) full(name + " text");
}

// Text searches over a compiled text column, without decoding it.
type ByteCol = { readonly data: Uint8Array; offset(row: number): number; length(row: number): number; contains(row: number, q: Uint8Array, off?: number, len?: number): boolean };
let scratch = new Uint8Array(256);
/** Encodes `s` into a reused buffer; returns the byte length. */
function utf8(s: string): number {
  let n = encodeUtf8Into(s, scratch, 0, scratch.length);
  if (n < 0) { scratch = new Uint8Array(encodeUtf8Into(s, null, 0, 0) * 2); n = encodeUtf8Into(s, scratch, 0, scratch.length); }
  return n;
}
function at(col: ByteCol, row: number, from: number, n: number): boolean {
  const d = col.data;
  for (let i = 0; i < n; i++) if (d[from + i] !== scratch[i]) return false;
  return true;
}
export function textEquals(col: ByteCol, row: number, s: string): boolean {
  const n = utf8(s);
  return col.length(row) === n && at(col, row, col.offset(row), n);
}
export function textIncludes(col: ByteCol, row: number, s: string): boolean {
  const n = utf8(s), o = col.offset(row), len = col.length(row);
  for (let p = o, end = o + len - n; p <= end; p++) if (at(col, row, p, n)) return true;
  return false;
}
export function textStartsWith(col: ByteCol, row: number, s: string): boolean {
  const n = utf8(s);
  return col.length(row) >= n && at(col, row, col.offset(row), n);
}
export function textEndsWith(col: ByteCol, row: number, s: string): boolean {
  const n = utf8(s), len = col.length(row);
  return len >= n && at(col, row, col.offset(row) + len - n, n);
}
/** `a.toLowerCase().includes(b.toLowerCase())`: ignores ASCII case. */
export function textContains(col: ByteCol, row: number, s: string): boolean {
  const n = utf8(s);
  return col.contains(row, scratch, 0, n);
}
