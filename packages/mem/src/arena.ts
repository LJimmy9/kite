// The Arena: one fixed-size ArrayBuffer that every typed view, string and table is carved out of at startup.
// After seal() nothing more can be allocated, so steady-state code never creates garbage, and the whole state is
// one block of bytes that can be saved, loaded, transferred to a Worker, or undone/redone with History.

/** Arena sizes are whole pages of this many bytes. */
export const PAGE_SIZE = 4096;

export type TypedArray = Uint8Array | Uint16Array | Uint32Array | Int32Array | Float32Array | Float64Array;
export type TypedArrayCtor<T extends TypedArray = TypedArray> = {
  readonly BYTES_PER_ELEMENT: number;
  new (buffer: ArrayBuffer, byteOffset: number, length: number): T;
  new (length: number): T;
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

/**
 * The bytes of `of` as a `Type`: a second view of what an Arena has given out, for records that hold numbers of two
 * kinds side by side (floats at some places, integers at others).
 */
export const alias = <T extends TypedArray>(Type: TypedArrayCtor<T>, of: TypedArray): T =>
  new Type(of.buffer as ArrayBuffer, of.byteOffset, of.byteLength / Type.BYTES_PER_ELEMENT);

export const chk = (ok: boolean): void => { if (!ok) throw RangeError(); };
export const pos = (n: number): void => chk(Number.isInteger(n) && n > 0);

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

/**
 * One fixed-size ArrayBuffer that every typed view, string and table is carved out of at startup. After seal()
 * nothing more can be allocated, so the whole state is one block of bytes to save, load, hand to a Worker or undo.
 */
export class Arena {
  /** The whole buffer, and the same bytes as a Uint8Array. */
  declare readonly buffer: ArrayBuffer;
  declare readonly bytes: Uint8Array;
  private declare used: number;
  private declare isSealed: boolean;
  private declare persistent: Uint8Array;
  /** Only being measured (fit()): nothing is too much, and each view is given bytes of its own. */
  private declare dry: boolean;

  /** Creates an Arena of `pages` × PAGE_SIZE bytes, or wraps (hydrates) an existing page-sized buffer. */
  constructor(pagesOrBuffer: number | ArrayBuffer) {
    let buffer: ArrayBuffer;
    if (typeof pagesOrBuffer === "number") { pos(pagesOrBuffer); buffer = new ArrayBuffer(pagesOrBuffer * PAGE_SIZE); }
    else { buffer = pagesOrBuffer; chk(buffer.byteLength > 0 && !(buffer.byteLength & (PAGE_SIZE - 1))); }
    this.used = 0; this.isSealed = this.dry = false;
    this.bytes = this.persistent = new Uint8Array((this.buffer = buffer));
  }
  get byteLength(): number { return this.bytes.length; }
  get usedBytes(): number { return this.used; }
  get persistentBytes(): number { return this.persistent.length; }
  get sealed(): boolean { return this.isSealed; }
  /**
   * Runs `carve` on an Arena exactly as large (to the page) as what it takes from it, seals that, and returns what
   * `carve` returned. `carve` runs twice, the first time only to be measured, with views that are then thrown away:
   * have it do nothing but allocate. No page count to work out by hand; and what is outgrown at runtime is carved
   * anew, larger, and the old bytes copied in.
   */
  static fit<T>(carve: (arena: Arena) => T): T {
    const dry = new Arena(1); dry.dry = true; carve(dry);
    const arena = new Arena(Math.ceil(dry.used / PAGE_SIZE) || 1), out = carve(arena);
    return arena.seal(), out;
  }

  /** Reserves `byteLength` bytes aligned to `align` and returns their byte offset. Throws once sealed or full. */
  alloc(byteLength: number, align = 4): number {
    if (this.isSealed) throw Error("Arena is sealed: allocate everything before seal()");
    const offset = (this.used + align - 1) & ~(align - 1), end = offset + byteLength;
    if (end > this.bytes.length && !this.dry) throw Error(`Arena exhausted: need ${end} bytes of ${this.bytes.length}`);
    this.used = end;
    return offset;
  }
  /** A new `Type` view of `length` elements (aligned to its element size unless `align` is given). */
  view<T extends TypedArray>(Type: TypedArrayCtor<T>, length: number, align?: number): T {
    const size = Type.BYTES_PER_ELEMENT, at = this.alloc(length * size, align ?? size);
    return this.dry ? new Type(length) : new Type(this.buffer, at, length);
  }
  /** A one-element view, optionally set to `initial` (leave it undefined when hydrating). */
  slot<T extends TypedArray>(Type: TypedArrayCtor<T>, initial?: number): Slot<T> {
    const view = this.view(Type, 1);
    if (initial !== undefined) view[0] = initial;
    return view as Slot<T>;
  }
  /** Marks everything allocated so far as persistent: the bytes save(), load() and history() cover. */
  markPersistent(): void { const n = this.alloc(0, 1); if (!this.dry) this.persistent = new Uint8Array(this.buffer, 0, n); }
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
    return bulkHistory(this.buffer, this.persistent.length, capacity);
  }
}
