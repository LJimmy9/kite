// Zero-alloc per-frame UTF-8 text formatting into one Arena-backed buffer.
import { pos, type Arena } from "./arena.ts";
import { type ByteColumn, type FixedString, encodeUtf8Into, writeU32BigDV, writeU32SmiDV, writeU32TruncBuf } from "./text.ts";

const R = Math.round, INF = "Infinity";
const POW10 = new Float64Array([1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9]);
const BIG = new Float64Array(40);

/**
 * Formats numbers and text into one buffer that is reset once per frame. Each piece of text is a segment:
 *
 *     ui.text(writer.begin().usdCompact(balance).end(), style);
 *
 * After end(), the writer is Bytes for that segment (`data`, `offset`, `length`), valid until reset().
 */
export class FrameTextWriter {
  declare readonly data: Uint8Array;
  private declare readonly dv: DataView;
  /** Where the next byte is written. */
  declare pos: number;
  /** Start of the last segment (set by begin()). */
  declare offset: number;
  /** Byte length of the last segment (set by end()). */
  declare length: number;

  constructor(arena: Arena, capacity: number) {
    pos(capacity);
    const b = arena.view(Uint8Array, capacity, 4);
    this.data = b; this.dv = new DataView(b.buffer, b.byteOffset, capacity);
    this.reset();
  }
  /** Discards everything written; call once at the start of each frame. */
  reset(): void { this.pos = this.offset = this.length = 0; }
  /** Starts a new segment. */
  begin(): this { this.offset = this.pos; this.length = 0; return this; }
  /** Ends the segment started by begin(); the writer is now Bytes for it. */
  end(): this { this.length = this.pos - this.offset; return this; }
  byte(b: number): this { if (this.pos < this.data.length) this.data[this.pos++] = b; return this; }
  bytes(s: Uint8Array, off = 0, len = s.length - off): this {
    const d = this.data; let p = this.pos, e = p + len;
    if (e > d.length) e = d.length;
    while (p < e) d[p++] = s[off++]!;
    return (this.pos = p), this;
  }
  fixed(fs: FixedString): this { return this.bytes(fs.data, 0, fs.length); }
  /** Appends row `row` of a text column, cut to at most `maxBytes`. */
  col(column: ByteColumn, row: number, maxBytes = 1e9): this {
    const l = column.length(row); return this.bytes(column.data, column.offset(row), l < maxBytes ? l : maxBytes);
  }
  /** Two digits, zero-padded: 7 → "07". */
  private p2(twoDigits: number): this { return this.byte(48 /* "0" */ + ((twoDigits / 10) | 0)).byte(48 /* "0" */ + (twoDigits % 10)); }
  /** Writes "-" when `n` ≤ -`half` (so a value that rounds to zero gets no sign); returns the magnitude. */
  private sgn(n: number, half: number): number { return n < 0 ? (n <= -half && this.byte(45 /* "-" */), -n) : n; }
  /** `scaled` / 100 (or / 10 with `twoDecimals` = 0) as "whole.frac", then the `suffix` byte. */
  private dec(scaled: number, suffix: number, twoDecimals = 1): this {
    const unit = twoDecimals ? 100 : 10, whole = (scaled / unit) >>> 0, frac = scaled - whole * unit;
    return this.u32(whole).byte(46 /* "." */), (twoDecimals ? this.p2(frac) : this.byte(48 /* "0" */ + frac)).byte(suffix);
  }
  /** Signed `value` × `scale`, rounded, as dec() decimals followed by `suffix`. */
  private fmt(value: number, scale: number, suffix: number, twoDecimals = 1): this { return this.dec(R(this.sgn(value, 0.5 / scale) * scale), suffix, twoDecimals); }
  /** A thousands group: "," then three digits. */
  private w3(group: number): this { return this.byte(44 /* "," */).byte(48 /* "0" */ + ((group / 100) | 0)).p2(group % 100); }
  u32(val: number): this {
    const v = val >>> 0, b = this.data, p = this.pos;
    this.pos = p + 10 > b.length ? writeU32TruncBuf(b, b.length, v, p)
      : v >= 1e8 ? ((val = (v / 1e8) >>> 0), writeU32BigDV(this.dv, p, val, v - val * 1e8))
      : writeU32SmiDV(this.dv, p, v);
    return this;
  }
  i32(val: number): this { const s = val | 0; return this.u32(s < 0 ? (this.byte(45 /* "-" */), -s) : s); }
  /**
   * Any number the way JavaScript prints typical values: whole numbers in full, fractions with up to `maxDecimals`
   * digits (0 … 9; trailing zeros dropped), "NaN" and "Infinity". No exponent notation.
   */
  num(val: number, maxDecimals = 6): this {
    if (val !== val) return this.byte(78 /* N */).byte(97 /* a */).byte(78 /* N */);
    const neg = val < 0;
    if (neg) val = -val;
    if (val === Infinity) { if (neg) this.byte(45 /* "-" */); for (let i = 0; i < 8; i++) this.byte(INF.charCodeAt(i)); return this; }
    const scale = POW10[maxDecimals] ?? 1e6;
    let whole = Math.floor(val), frac = R((val - whole) * scale), digits = maxDecimals;
    if (frac >= scale) { whole++; frac -= scale; }
    // A negative value that rounds to zero prints as "0", not "-0".
    if (neg && (whole || frac)) this.byte(45 /* "-" */);
    if (whole < 4294967296) this.u32(whole);
    else {
      let n = 0;
      while (whole >= 1e9 && n < BIG.length) { const q = Math.floor(whole / 1e9); BIG[n++] = whole - q * 1e9; whole = q; }
      this.u32(whole);
      while (n) this.pad(BIG[--n]!, 9);
    }
    if (!frac) return this;
    while (frac % 10 === 0) { frac /= 10; digits--; }
    return this.byte(46 /* "." */).pad(frac, digits);
  }
  /** `v` with leading zeros to `width` digits. */
  private pad(v: number, width: number): this {
    for (let p = POW10[width - 1] ?? 1; p > 1 && v < p; p /= 10) this.byte(48 /* "0" */);
    return this.u32(v);
  }
  /** A JS string as UTF-8 (nothing when it doesn't fit). Encoding an existing string allocates nothing. */
  str(s: string): this {
    const w = encodeUtf8Into(s, this.data, this.pos, this.data.length);
    if (w > 0) this.pos += w;
    return this;
  }
  /** 1234567 → "1,234,567". For 0 … 4,294,967,295: like u32(), larger values wrap (use usdCompact for big totals). */
  u32Comma(val: number): this {
    const v = val >>> 0;
    if (v < 1e3) return this.u32(v);
    if (v < 1e6) { const thousands = (v / 1e3) >>> 0; return this.u32(thousands).w3(v - thousands * 1e3); }
    if (v < 1e9) {
      const millions = (v / 1e6) >>> 0, rest = v - millions * 1e6, thousands = (rest / 1e3) >>> 0;
      return this.u32(millions).w3(thousands).w3(rest - thousands * 1e3);
    }
    const billions = (v / 1e9) >>> 0, rest1 = v - billions * 1e9, millions = (rest1 / 1e6) >>> 0, rest2 = rest1 - millions * 1e6;
    const thousands = (rest2 / 1e3) >>> 0;
    return this.u32(billions).w3(millions).w3(thousands).w3(rest2 - thousands * 1e3);
  }
  /** Dollars, compact: 6875 → "$6,875", 231000 → "$231.0K", 1250000 → "$1.25M", 1.5e9 → "$1.50B". */
  usdCompact(dollars: number): this {
    dollars = this.sgn(dollars, 0.5); this.byte(36 /* "$" */);
    // Thresholds are where rounding would carry into the next unit (99,999.5 → "$100.0K", not "$100,000").
    return dollars < 99999.5 ? this.u32Comma(R(dollars))
      : dollars < 999950 ? this.dec(R(dollars / 100), 75 /* "K" */, 0)
      : dollars < 999995e3 ? this.dec(R(dollars / 1e4), 77 /* "M" */)
      : this.dec(R(dollars / 1e7), 66 /* "B" */);
  }
  /** Basis points as a percent with one decimal: 7230 → "72.3%". */
  pct1(bps: number): this { return this.fmt(bps, 0.1, 37 /* "%" */, 0); }
  /** Basis points as a percent with two decimals: 418 → "4.18%". */
  pct2(bps: number): this { return this.fmt(bps, 1, 37 /* "%" */); }
  /** Milliseconds with two decimals: 0.42 → "0.42 ms". A fractional argument may be boxed in hot code; see fmt.msFromUs. */
  ms2(ms: number): this { return this.fmt(ms, 100, 32 /* " " */).byte(109 /* "m" */).byte(115 /* "s" */); }
}
