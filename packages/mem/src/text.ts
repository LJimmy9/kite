// Arena-backed UTF-8 text: FixedString, staticBytes, UTF-8 codecs, and compileFormat.
import { pos, type Arena, type Slot } from "./arena.ts";

const enc = /* @__PURE__ */ (() => new TextEncoder())();
const dec = /* @__PURE__ */ (() => new TextDecoder())();
const P16 = /* @__PURE__ */ (() => {
  const p = new Uint16Array(100);
  for (let i = 0; i < 100; i++) p[i] = (48 + ((i / 10) | 0)) | ((48 + (i % 10)) << 8);
  return p;
})();
const L4 = /* @__PURE__ */ (() => {
  const l = new Uint32Array(10000);
  for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) l[i * 100 + j] = P16[i]! | (P16[j]! << 16);
  return l;
})();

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

export function writeU32TruncBuf(b: Uint8Array, cap: number, v: number, n: number): number {
  const s = "" + v, k = cap - n < s.length ? cap - n : s.length;
  for (let i = 0; i < k; i++) b[n + i] = s.charCodeAt(i);
  return n + k;
}

const w4 = (dv: DataView, p: number, v: number): number => {
  if (v < 10) return dv.setUint8(p, 48 + v), p + 1;
  if (v < 100) return dv.setUint16(p, P16[v]!, true), p + 2;
  if (v < 1e3) { const q = (v * 5243) >>> 19; return dv.setUint8(p, 48 + q), dv.setUint16(p + 1, P16[v - q * 100]!, true), p + 3; }
  return dv.setUint32(p, L4[v]!, true), p + 4;
};

export function writeU32SmiDV(dv: DataView, p: number, v: number): number {
  if (v < 1e4) return w4(dv, p, v);
  const h = (v / 1e4) | 0;
  p = w4(dv, p, h);
  return dv.setUint32(p, L4[v - h * 1e4]!, true), p + 4;
}

export function writeU32BigDV(dv: DataView, p: number, t: number, r: number): number {
  const m = (r / 1e4) | 0;
  t < 10 ? dv.setUint8(p++, 48 + t) : (dv.setUint16(p, P16[t]!, true), (p += 2));
  return dv.setUint32(p, L4[m]!, true), dv.setUint32(p + 4, L4[r - m * 1e4]!, true), p + 8;
}

/**
 * A UTF-8 string with a fixed byte capacity, allocated in an Arena. Its length lives in the Arena too, so it is part
 * of snapshots and history when allocated before markPersistent(). Appends past the capacity are truncated.
 */
export class FixedString {
  /** @internal The length slot; use `length`, `clear()`, `popChar()`. */
  declare readonly _len: Slot<Uint32Array>;
  declare readonly data: Uint8Array;
  /** @internal */
  declare readonly _dv: DataView;
  constructor(arena: Arena, capacity: number) {
    pos(capacity);
    this._len = arena.slot(Uint32Array);
    this.data = arena.view(Uint8Array, capacity, 1);
    this._dv = new DataView(this.data.buffer, this.data.byteOffset, capacity);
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
  u32(val: number): this {
    const v = val >>> 0, p = this._len[0], d = this.data;
    this._len[0] = p + 10 > d.length ? writeU32TruncBuf(d, d.length, v, p)
      : v >= 1e8 ? ((val = (v / 1e8) >>> 0), writeU32BigDV(this._dv, p, val, v - val * 1e8))
      : writeU32SmiDV(this._dv, p, v);
    return this;
  }
  u32From(s: Uint32Array, i = 0): this {
    const v = s[i]!, p = this._len[0], d = this.data;
    this._len[0] = p + 10 > d.length ? writeU32TruncBuf(d, d.length, v, p)
      : v >= 1e8 ? ((i = (v / 1e8) >>> 0), writeU32BigDV(this._dv, p, i, v - i * 1e8))
      : writeU32SmiDV(this._dv, p, v);
    return this;
  }
  i32(val: number): this { const s = val | 0; return this.u32(s < 0 ? (this.byte(45), -s) : s); }
  i32From(s: Int32Array, i = 0): this {
    const n = s[i]!, d = this.data; let p = this._len[0], v = n;
    if (n < 0) { if (p < d.length) d[p++] = 45; v = (-n) >>> 0; }
    this._len[0] = p + 10 > d.length ? writeU32TruncBuf(d, d.length, v, p)
      : v >= 1e8 ? ((i = (v / 1e8) >>> 0), writeU32BigDV(this._dv, p, i, v - i * 1e8))
      : writeU32SmiDV(this._dv, p, v);
    return this;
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

export type FormatPart = Int32Array | Uint32Array | Uint8Array | FixedString;
export type CompiledFormat = (dst: FixedString) => void;

const EMIT = `if(v<10)d[p++]=48+v;else if(v<100){dv.setUint16(p,P16[v],!0);p+=2;}else if(v>=1e8){t=(v/1e8)>>>0;p=wB(dv,p,t,v-t*1e8);}else p=wS(dv,p,v);`;

export function compileFormat(strings: TemplateStringsArray, ...parts: readonly FormatPart[]): CompiledFormat {
  const toks: FormatPart[] = [], names = ["P16", "wS", "wB", "fb"], vals: unknown[] = [P16, writeU32SmiDV, writeU32BigDV, null];
  const dyn: string[] = [], ops: string[] = [];
  let stat = 0;
  const add = (t: FormatPart): void => {
    const i = toks.push(t), n = `r${i}`;
    if (t instanceof Uint8Array) {
      stat += t.length;
      if (t.length <= 16) {
        let j = 0;
        for (; j + 4 <= t.length; j += 4) ops.push(`dv.setUint32(p,${t[j]! | (t[j + 1]! << 8) | (t[j + 2]! << 16) | (t[j + 3]! << 24)},!0);p+=4;`);
        for (; j < t.length; j++) ops.push(`d[p++]=${t[j]!};`);
      } else { names.push(n); vals.push(t); ops.push(`d.set(${n},p);p+=${t.length};`); }
    } else {
      names.push(n); vals.push(t);
      if (t instanceof Uint32Array || t instanceof Int32Array) {
        const sg = t instanceof Int32Array; stat += sg ? 11 : 10;
        ops.push(`v=${n}[0];${sg ? "if(v<0){d[p++]=45;v=(-v)>>>0;}" : ""}${EMIT}`);
      } else { dyn.push(`${n}._len[0]`); ops.push(`s=${n}.data;l=${n}._len[0];for(j=0;j<l;j++)d[p+j]=s[j];p+=l;`); }
    }
  };
  for (let i = 0; i < strings.length; i++) {
    if (strings[i]) add(staticBytes(strings[i]!));
    if (parts[i] !== undefined) add(parts[i]!);
  }
  const fb: CompiledFormat = (dst) => {
    dst.clear();
    for (const t of toks)
      t instanceof Uint8Array ? dst.bytes(t) : t instanceof Int32Array ? dst.i32From(t) : t instanceof Uint32Array ? dst.u32From(t) : dst.str(t);
  };
  vals[3] = fb;
  try {
    return (new Function(...names, `return function(dst){const d=dst.data,dv=dst._dv;if(d.length<${dyn.length ? `${stat}+${dyn.join("+")}` : stat})return fb(dst);let p=0,v,t,s,l,j;${ops.join("")}dst._len[0]=p;}`) as (...a: unknown[]) => CompiledFormat)(...vals);
  } catch { return fb; }
}
