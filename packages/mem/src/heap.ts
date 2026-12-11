// Shared indirected UTF-8 slab with 4-byte handles and zero-alloc compaction.
import { pos, type Arena } from "./arena.ts";
import { sortByU32 } from "./collections.ts";
import { type FixedString, decodeUtf8, encodeUtf8Into } from "./text.ts";

const FREE = -1 >>> 0;
type H5 = Uint32Array & Record<0 | 1 | 2 | 3 | 4, number>;

/**
 * Variable-length UTF-8 strings in one byte slab, addressed by integer ids (1 and up; 0 is the empty string).
 * String `id` is `length(id)` bytes of `data` from `offset(id)`, so `ui.text(heap.data, style, heap.offset(id),
 * heap.length(id))` draws it without copying.
 *
 * setBytes()/set() take the current id (0 for a new string) and return the id to keep, which may differ, or -1 when
 * the heap is full. Shrinking reuses the bytes in place; growing appends a fresh copy and leaves the old bytes dead
 * (`deadBytes`). When the slab runs out, the next write compacts it first, which costs time proportional to the
 * live strings (milliseconds at ~100k), so size `byteCap` with room to spare. The compaction scratch (4 B per
 * string) is the only memory outside the Arena.
 */
export class TextHeap {
  private declare readonly h: H5;
  private declare readonly o: Uint32Array;
  private declare readonly l: Uint32Array;
  private declare readonly b: Uint8Array;
  private declare readonly s: Uint32Array;

  constructor(arena: Arena, maxStrings: number, byteCap: number, hyd = false) {
    pos(maxStrings); pos(byteCap);
    const U = Uint32Array;
    this.h = arena.view(U, 5) as H5;
    this.o = arena.view(U, maxStrings + 1);
    this.l = arena.view(U, maxStrings + 1);
    this.b = arena.view(Uint8Array, byteCap, 4);
    this.s = new U(maxStrings);
    if (!hyd) this.clear();
  }
  get data(): Uint8Array { return this.b; }
  get byteCapacity(): number { return this.b.length; }
  get usedBytes(): number { return this.h[0]; }
  get deadBytes(): number { return this.h[1]; }
  get liveCount(): number { return this.h[4]; }
  private ok(id: number): boolean { return id > 0 && id < this.h[3] && this.l[id] !== FREE; }
  offset(id: number): number { return this.ok(id) ? this.o[id]! : 0; }
  length(id: number): number { return this.ok(id) ? this.l[id]! : 0; }

  free(id: number): void {
    if (!this.ok(id)) return;
    const { h, o, l } = this, ln = l[id]!, of = o[id]!;
    if (of + ln === h[0]) h[0] = of; else h[1] += ln;
    l[id] = FREE; o[id] = h[2]; h[2] = id; h[4]--;
  }

  compact(): void {
    const { h, o, l, s, b } = this;
    let n = 0, w = 0;
    for (let i = 1; i < h[3]; i++) if (l[i] !== FREE && l[i]) s[n++] = i;
    sortByU32(s, n, o);
    for (let i = 0; i < n; i++) { const id = s[i]!, of = o[id]!, ln = l[id]!; b.copyWithin(w, of, of + ln); o[id] = w; w += ln; }
    h[0] = w; h[1] = 0;
  }

  private alloc(): number {
    const { h, o } = this, id = h[2] || h[3];
    if (h[2]) h[2] = o[id]!;
    else { if (id >= o.length) return -1; h[3] = id + 1; }
    return h[4]++, id;
  }

  private res(eid: number, len: number): number {
    const { h, o, l, b } = this, ok = this.ok(eid), old = ok ? l[eid]! : 0;
    if (ok && len <= old) return (h[1] += old - len), (l[eid] = len), eid;
    if (h[0] - h[1] - old + len > b.length) return -1;
    const id = ok ? eid : this.alloc(); if (id < 0) return -1;
    if (ok) h[1] += old;
    l[id] = 0;
    if (h[0] + len > b.length) this.compact();
    return (o[id] = h[0]), (l[id] = len), (h[0] += len), id;
  }

  setBytes(eid: number, src: Uint8Array, off = 0, len = src.length - off): number {
    if (len <= 0) return eid && this.free(eid), 0;
    const id = this.res(eid, len);
    if (id >= 0) for (let i = 0, of = this.o[id]!; i < len; i++) this.b[of + i] = src[off + i]!;
    return id;
  }

  set(eid: number, s: string): number {
    if (!s) return eid && this.free(eid), 0;
    const { h, o, l, b } = this, cur = h[0];
    if (!eid && cur + s.length * 3 <= b.length) {
      const id = this.alloc();
      return id < 0 ? -1 : ((o[id] = cur), (h[0] = cur + (l[id] = encodeUtf8Into(s, b, cur, b.length))), id);
    }
    const bl = encodeUtf8Into(s, null, 0, 0), id = this.res(eid, bl);
    return id < 0 ? -1 : (encodeUtf8Into(s, b, o[id]!, o[id]! + bl), id);
  }

  appendTo(id: number, dst: FixedString): void { dst.bytes(this.b, this.offset(id), this.length(id)); }
  equals(id: number, o: Uint8Array, off = 0, len = o.length - off): boolean {
    if (this.length(id) !== len) return false;
    for (let i = 0, p = this.o[id]!; i < len; i++) if (this.b[p + i] !== o[off + i]) return false;
    return true;
  }
  contains(id: number, q: Uint8Array, off = 0, len = q.length - off): boolean {
    if (len <= 0) return true;
    const hLen = this.ok(id) ? this.l[id]! : 0;
    if (len > hLen) return false;
    const b = this.b, f = q[off]! | 32, last = len - 1, e = q[off + last]! | 32;
    for (let p = this.o[id]!, end = p + hLen - len; p <= end; p++) {
      if ((b[p]! | 32) !== f || (b[p + last]! | 32) !== e) continue;
      let j = 1;
      while (j < last && (b[p + j]! | 32) === (q[off + j]! | 32)) j++;
      if (j >= last) return true;
    }
    return false;
  }
  clear(): void { this.h.fill(0)[3] = 1; }
  decode(id: number): string { const ln = this.length(id); return ln ? decodeUtf8(this.b, this.o[id]!, ln) : ""; }
}
