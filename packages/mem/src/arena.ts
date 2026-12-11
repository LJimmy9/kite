// The Arena: one fixed-size ArrayBuffer that every typed view, string and table is carved out of at startup.
// After seal() nothing more can be allocated, so steady-state code never creates garbage, and the whole state is
// one block of bytes that can be saved, loaded, transferred to a Worker, or undone/redone with History.

/** Arena sizes are whole pages of this many bytes. */
export const PAGE_SIZE = 4096;

export type TypedArray = Uint8Array | Uint16Array | Uint32Array | Int32Array | Float32Array | Float64Array;
export type TypedArrayCtor<T extends TypedArray = TypedArray> = {
  readonly BYTES_PER_ELEMENT: number;
  new (buffer: ArrayBuffer, byteOffset: number, length: number): T;
};
/** A one-element typed array holding a single number at index 0. */
export type Slot<T extends TypedArray> = T & { 0: number };

/** Undo/redo over the Arena's persistent bytes (everything allocated before markPersistent()). */
export interface History {
  readonly capacity: number;
  readonly byteLength: number;
  readonly undoCount: number;
  readonly redoCount: number;
  /** Records the current persistent bytes as a new undo step and drops any redo steps. */
  commit(): void;
  /** Restores the previous step. Returns false if there is nothing to undo. */
  undo(): boolean;
  /** Re-applies the next step. Returns false if there is nothing to redo. */
  redo(): boolean;
  /** Forgets all steps and records the current bytes as the starting point. */
  reset(): void;
}

export const chk = (ok: boolean): void => { if (!ok) throw RangeError(); };
export const pos = (n: number): void => chk(Number.isInteger(n) && n > 0);

/** History for a persistent region of at most 64 bytes, copied as Int32 words (3 words unrolled). */
class SmallHistory implements History {
  private declare undos: number;
  private declare total: number;
  private declare cursor: number;
  private declare readonly mask: number;
  private declare readonly isPowerOfTwo: boolean;
  private declare readonly live: Int32Array;
  private declare readonly steps: Int32Array;

  constructor(buffer: ArrayBuffer, words: number, capacity: number) {
    this.mask = capacity - 1; this.isPowerOfTwo = !(capacity & this.mask);
    this.live = new Int32Array(buffer, 0, words); this.steps = new Int32Array(capacity * words); this.reset();
  }
  get capacity(): number { return this.mask + 1; }
  get byteLength(): number { return this.steps.byteLength; }
  get undoCount(): number { return this.undos; }
  get redoCount(): number { return this.total - this.undos; }

  private move(direction: number): true {
    const m = this.mask, next = this.cursor + direction;
    const c = this.isPowerOfTwo ? next & m : next < 0 ? m : next > m ? 0 : next;
    const live = this.live, steps = this.steps, w = live.length, base = c * w;
    this.cursor = c; this.undos += direction;
    if (w === 3) { live[0] = steps[base]!; live[1] = steps[base + 1]!; live[2] = steps[base + 2]!; }
    else for (let i = 0; i < w; i++) live[i] = steps[base + i]!;
    return true;
  }
  commit(): void {
    const m = this.mask, next = this.cursor + 1, c = this.isPowerOfTwo ? next & m : next > m ? 0 : next;
    const live = this.live, steps = this.steps, w = live.length, base = c * w;
    this.cursor = c; if (this.undos < m) this.undos++; this.total = this.undos;
    if (w === 3) { steps[base] = live[0]!; steps[base + 1] = live[1]!; steps[base + 2] = live[2]!; }
    else for (let i = 0; i < w; i++) steps[base + i] = live[i]!;
  }
  undo(): boolean { return this.undos > 0 && this.move(-1); }
  redo(): boolean { return this.undos < this.total && this.move(1); }
  reset(): void { this.cursor = this.undos = this.total = 0; this.steps.set(this.live); }
}

/** History for any persistent region, copied with TypedArray.set (Float64 words when 8-byte aligned). */
function bulkHistory(buffer: ArrayBuffer, byteLength: number, capacity: number): History {
  const View = byteLength & 7 ? Uint8Array : Float64Array, words = byteLength / View.BYTES_PER_ELEMENT, last = capacity - 1;
  const live = new View(buffer, 0, words), steps = new View(capacity * words);
  const step = Array.from({ length: capacity }, (_, i) => new View(steps.buffer, i * byteLength, words));
  let cursor = 0, undos = 0, total = 0;
  steps.set(live);
  const move = (direction: number): true => {
    const next = cursor + direction;
    cursor = next < 0 ? last : next > last ? 0 : next; undos += direction; live.set(step[cursor]!);
    return true;
  };
  return {
    get capacity() { return capacity; },
    get byteLength() { return steps.byteLength; },
    get undoCount() { return undos; },
    get redoCount() { return total - undos; },
    commit() { cursor = cursor === last ? 0 : cursor + 1; if (undos < last) undos++; total = undos; steps.set(live, cursor * words); },
    undo: () => undos > 0 && move(-1),
    redo: () => undos < total && move(1),
    reset() { cursor = undos = total = 0; steps.set(live); },
  };
}

export class Arena {
  declare readonly buffer: ArrayBuffer;
  declare readonly bytes: Uint8Array;
  private declare used: number;
  private declare isSealed: boolean;
  private declare persistent: Uint8Array;

  /** Creates an Arena of `pages` × PAGE_SIZE bytes, or wraps (hydrates) an existing page-sized buffer. */
  constructor(pagesOrBuffer: number | ArrayBuffer) {
    let buffer: ArrayBuffer;
    if (typeof pagesOrBuffer === "number") { pos(pagesOrBuffer); buffer = new ArrayBuffer(pagesOrBuffer * PAGE_SIZE); }
    else { buffer = pagesOrBuffer; chk(buffer.byteLength > 0 && !(buffer.byteLength & (PAGE_SIZE - 1))); }
    this.used = 0; this.isSealed = false;
    this.bytes = this.persistent = new Uint8Array((this.buffer = buffer));
  }
  get byteLength(): number { return this.bytes.length; }
  get usedBytes(): number { return this.used; }
  get persistentBytes(): number { return this.persistent.length; }
  get sealed(): boolean { return this.isSealed; }

  /** Reserves `byteLength` bytes aligned to `align` and returns their byte offset. Throws once sealed or full. */
  alloc(byteLength: number, align = 4): number {
    if (this.isSealed) throw Error("Arena is sealed: allocate everything before seal()");
    const offset = (this.used + align - 1) & ~(align - 1), end = offset + byteLength;
    if (end > this.bytes.length) throw Error(`Arena exhausted: need ${end} bytes of ${this.bytes.length}`);
    this.used = end;
    return offset;
  }
  /** A new `Type` view of `length` elements (aligned to its element size unless `align` is given). */
  view<T extends TypedArray>(Type: TypedArrayCtor<T>, length: number, align?: number): T {
    const size = Type.BYTES_PER_ELEMENT;
    return new Type(this.buffer, this.alloc(length * size, align ?? size), length);
  }
  /** A one-element view, optionally set to `initial` (leave it undefined when hydrating). */
  slot<T extends TypedArray>(Type: TypedArrayCtor<T>, initial?: number): Slot<T> {
    const view = this.view(Type, 1);
    if (initial !== undefined) view[0] = initial;
    return view as Slot<T>;
  }
  /** Marks everything allocated so far as persistent: the bytes save(), load() and history() cover. */
  markPersistent(): void { this.persistent = new Uint8Array(this.buffer, 0, this.alloc(0, 1)); }
  seal(): void { this.isSealed = true; }
  /** Copies the persistent bytes into `target`. */
  save(target: Uint8Array): void { chk(target.length >= this.persistent.length); target.set(this.persistent); }
  /** Overwrites the persistent bytes from `source`. */
  load(source: Uint8Array): void {
    const p = this.persistent, n = p.length;
    chk(source.length >= n);
    if (source.length === n) p.set(source);
    else for (let i = 0; i < n; i++) p[i] = source[i]!;
  }
  /**
   * Undo/redo over the persistent bytes, keeping up to `capacity` steps. Snapshots: it reserves `capacity` ×
   * persistentBytes up front and each commit()/undo()/redo() copies all persistent bytes, so keep the persistent
   * region small (app state, not documents). For large buffers such as an editor's text, keep an operation log instead.
   */
  history(capacity: number): History {
    pos(capacity); chk(capacity > 1);
    const n = this.persistent.length;
    return n <= 64 && !(n & 3) ? new SmallHistory(this.buffer, n >> 2, capacity) : bulkHistory(this.buffer, n, capacity);
  }
}
