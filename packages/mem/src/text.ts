// Arena-backed UTF-8 text: FixedString, staticBytes and UTF-8 codecs.
import { pos, type Arena, type Slot } from "./arena.ts";

const enc = /* @__PURE__ */ (() => new TextEncoder())();
const dec = /* @__PURE__ */ (() => new TextDecoder())();
/** The two digits of 0 … 99, side by side. */
const D2 = /* @__PURE__ */ (() => { const t = new Uint8Array(200); for (let i = 0; i < 200; i++) t[i] = 48 + (i & 1 ? (i >> 1) % 10 : (i / 20) | 0); return t; })();

/**
 * UTF-8 text without a JS string: a whole Uint8Array, or `length` bytes of `data` starting at `offset` (default 0).
 * FixedString and FrameTextWriter (after end()) are Bytes. @kite/gpu declares the same shape, so the packages
 * interoperate without depending on each other.
 */
export type Bytes = Uint8Array | { readonly data: Uint8Array; readonly length: number; readonly offset?: number };
/** Text stored per row, such as a TextColumn: row `r` is `length(r)` bytes of `data` starting at `offset(r)`. */
export interface ByteColumn { readonly data: Uint8Array; offset(row: number): number; length(row: number): number }

/** Encodes a string once, at startup, for drawing or comparing without per-frame encoding. */
export const staticBytes = (s: string): Uint8Array => enc.encode(s);
/** Encodes every value of a record once: `labels({ save: "Save" }).save` is the UTF-8 bytes of "Save". */
export const labels = <const T extends Record<string, string>>(strings: T): { readonly [K in keyof T]: Uint8Array } => {
  const out: Record<string, Uint8Array> = {};
  for (const key in strings) out[key] = enc.encode(strings[key]!);
  return out as { [K in keyof T]: Uint8Array };
};
/** Decodes `l` bytes of UTF-8 from `b` at `o` into a string (allocates: for boundaries such as clipboard or URLs). */
export const decodeUtf8 = (b: Uint8Array, o: number, l: number): string => dec.decode(b.subarray(o, o + l));

/**
 * Encodes `s` as UTF-8 into `d` from `off`, writing no further than `lim`; returns the byte count, or -1 if it didn't
 * fit. With `d` = null it only counts the bytes. Allocation-free (lone surrogates become U+FFFD).
 */
export function encodeUtf8Into(s: string, d: Uint8Array | null, off: number, lim: number): number {
  const l = s.length; let i = 0, o = off;
  if (d) for (const e = lim - o < l ? lim - o : l; i < e; i++) { const c = s.charCodeAt(i); if (c > 127) break; d[o++] = c; }
  for (; i < l; i++) {
    let c = s.charCodeAt(i);
    if (c < 128) { if (d) { if (o >= lim) return -1; d[o] = c; } o++; }
    else if (c < 2048) { if (d) { if (o + 2 > lim) return -1; d[o] = 192 | (c >> 6); d[o + 1] = 128 | (c & 63); } o += 2; }
    else if ((c & 64512) === 55296 && i + 1 < l && (s.charCodeAt(i + 1) & 64512) === 56320) {
      c = 65536 + ((c - 55296) << 10) + (s.charCodeAt(++i) - 56320);
      if (d) { if (o + 4 > lim) return -1; d[o] = 240 | (c >> 18); d[o + 1] = 128 | ((c >> 12) & 63); d[o + 2] = 128 | ((c >> 6) & 63); d[o + 3] = 128 | (c & 63); }
      o += 4;
    } else {
      if ((c & 63488) === 55296) c = 65533;
      if (d) { if (o + 3 > lim) return -1; d[o] = 224 | (c >> 12); d[o + 1] = 128 | ((c >> 6) & 63); d[o + 2] = 128 | (c & 63); }
      o += 3;
    }
  }
  return o - off;
}

/**
 * Writes hi × 10^8 + lo in decimal into `d` at `p`, two digits at a time; digits past the end of `d` are dropped.
 * Returns where the next byte goes. (Two parts, each a small integer: a whole u32 passed into a call may be boxed.)
 */
export function writeU32(d: Uint8Array, p: number, hi: number, lo: number): number {
  let v = lo | 0;
  const n = hi ? 8 : v < 10 ? 1 : v < 100 ? 2 : v < 1e3 ? 3 : v < 1e4 ? 4 : v < 1e5 ? 5 : v < 1e6 ? 6 : v < 1e7 ? 7 : 8;
  if (hi) { if (hi > 9) d[p++] = D2[hi << 1]!; d[p++] = D2[(hi << 1) + 1]!; }
  const e = p + n;
  if (e > d.length) { for (let i = e; i-- > p; v = (v / 10) | 0) if (i < d.length) d[i] = 48 + v % 10; return d.length; }
  for (let i = e; i > p + 1; ) { const q = (v / 100) | 0, r = (v - q * 100) << 1; d[--i] = D2[r + 1]!; d[--i] = D2[r]!; v = q; }
  if (n & 1) d[p] = 48 + v;
  return e;
}

/**
 * A UTF-8 string with a fixed byte capacity, allocated in an Arena. Its length lives in the Arena too, so it is part
 * of snapshots and history when allocated before markPersistent(). Appends past the capacity are truncated.
 */
export class FixedString {
  /** @internal The length slot; use `length`, `clear()`, `popChar()`. */
  declare readonly _len: Slot<Uint32Array>;
  declare readonly data: Uint8Array;
  constructor(arena: Arena, capacity: number) {
    pos(capacity);
    this._len = arena.slot(Uint32Array);
    this.data = arena.view(Uint8Array, capacity, 1);
  }
  get capacity(): number { return this.data.length; }
  get length(): number { return this._len[0]; }
  clear(): this { this._len[0] = 0; return this; }
  /** Removes the last UTF-8 character (all of its bytes), as Backspace does. */
  popChar(): this {
    const d = this.data;
    let n = this._len[0];
    while (n > 0 && (d[--n]! & 0xc0) === 0x80);
    this._len[0] = n;
    return this;
  }
  byte(value: number): this { const n = this._len[0]; if (n < this.data.length) { this.data[n] = value; this._len[0] = n + 1; } return this; }
  /** Appends `length` bytes of `source` from `offset`. */
  bytes(source: Uint8Array, offset = 0, length = source.length - offset): this {
    const d = this.data; let p = this._len[0], e = p + length;
    if (e > d.length) e = d.length;
    while (p < e) d[p++] = source[offset++]!;
    return (this._len[0] = p), this;
  }
  /** Appends any Bytes (another FixedString, a writer segment, a Uint8Array). */
  str(source: Bytes): this {
    return source instanceof Uint8Array ? this.bytes(source) : this.bytes(source.data, source.offset ?? 0, source.length);
  }
  u32(val: number): this { const v = val >>> 0, hi = v < 1e8 ? 0 : (v / 1e8) | 0; this._len[0] = writeU32(this.data, this._len[0], hi, v - hi * 1e8); return this; }
  /** As u32(), for the number in `s[i]`: read here, a value of 2^30 or more is never boxed on its way in. */
  u32From(s: Uint32Array, i = 0): this { const v = s[i]!, hi = v < 1e8 ? 0 : (v / 1e8) | 0; this._len[0] = writeU32(this.data, this._len[0], hi, v - hi * 1e8); return this; }
  i32(val: number): this { const s = val | 0; return this.u32(s < 0 ? (this.byte(45), -s) : s); }
  i32From(s: Int32Array, i = 0): this {
    const n = s[i]!, v = n < 0 ? (this.byte(45), -n) : n, hi = v < 1e8 ? 0 : (v / 1e8) | 0;
    this._len[0] = writeU32(this.data, this._len[0], hi, v - hi * 1e8); return this;
  }
  /** Replaces the contents with `value` encoded as UTF-8. Returns false (unchanged) if it doesn't fit. */
  set(value: string): boolean { const w = encodeUtf8Into(value, this.data, 0, this.data.length); return w >= 0 && ((this._len[0] = w), true); }
  /** Whether the contents equal `length` bytes of `other` from `offset`. */
  equals(o: Uint8Array, off = 0, len = o.length - off): boolean {
    const n = this._len[0]; if (n !== len) return false;
    for (let i = 0, d = this.data; i < n; i++) if (d[i] !== o[off + i]) return false;
    return true;
  }
  decode(): string { return decodeUtf8(this.data, 0, this._len[0]); }
}
