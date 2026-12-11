import { FontAtlas, type FontSpec } from "./font.ts";
import { MAX_CLIPS, QUAD_BYTES, QUAD_GLYPH, packRadiusBorder } from "./quad.ts";

/**
 * UTF-8 text without a JS string: a whole Uint8Array, or `length` bytes of `data` starting at `offset` (default 0).
 * @kite/mem's FixedString and FrameTextWriter (after end()) have this shape.
 */
export type Bytes = Uint8Array | { readonly data: Uint8Array; readonly length: number; readonly offset?: number };
/** Text stored per row, such as @kite/mem's TextColumn: row `r` is `length(r)` bytes of `data` from `offset(r)`. */
export interface ByteColumn { readonly data: Uint8Array; offset(row: number): number; length(row: number): number }

/** Sizes (StyleInput `w`/`h`): FIT sizes to content, GROW shares the remaining space. Any positive number is pixels. */
export const FIT = 0, GROW = -1;
/** Cross-axis `align`: START, CENTER, END, STRETCH. Main-axis `justify`: START, CENTER, END, BETWEEN. */
export const START = 0, CENTER = 1, END = 2, STRETCH = 3, BETWEEN = 3;
/** Flags for interactive nodes: DISABLED dims and ignores input, SELECTED applies the selected colours. */
export const DISABLED = 1, SELECTED = 2;
/** Node flags; `false` means none, so `cond && SELECTED` works. */
export type Flags = number | false;
/**
 * Pass as an id to have the Ui assign one: ids are then numbered in draw order, so they stay stable while the
 * layout does. Ids you choose yourself must be below 2^29. Several nodes may share an id (e.g. the pieces of a
 * wrapped link): they hover and press together, and the first of them drawn reports the click.
 */
export const AUTO = -1;
/** A registered style; create once at startup with style(). */
export type Style = number & { readonly __brand: "Style" };
export interface StyleInput {
  /** Width: FIT (default), GROW, or pixels. */ readonly w?: number;
  /** Height: FIT (default), GROW, or pixels. */ readonly h?: number;
  readonly pad?: number; readonly padX?: number; readonly padY?: number;
  /** Space between children (may be negative, to overlap them). */ readonly gap?: number;
  /** Cross-axis alignment of children (START, CENTER, END, STRETCH); for text, its horizontal alignment. */ readonly align?: number;
  /** Main-axis distribution of children (START, CENTER, END, BETWEEN). */ readonly justify?: number;
  /** Index into the `fonts` given to Ui/mount. */ readonly font?: number;
  /** Clip children to this node's box. */ readonly clip?: boolean;
  /** Colours are 0xRRGGBBAA; 0 means none. */
  readonly bg?: number; readonly hoverBg?: number; readonly activeBg?: number; readonly selectedBg?: number;
  readonly border?: number; readonly hoverBorder?: number; readonly selectedBorder?: number;
  readonly color?: number; readonly selectedColor?: number; readonly radius?: number; readonly borderWidth?: number;
  /** The colour at the bottom of a top-to-bottom gradient that starts with `bg` (a gradient box draws no border). */
  readonly bg2?: number;
  /** A soft shadow behind the box: its blur in pixels (up to 255), colour (default 0x00000066) and downward offset (default blur / 3). */
  readonly shadow?: number; readonly shadowColor?: number; readonly shadowY?: number;
}
export interface UiOptions {
  /**
   * Every font the styles use, rasterized up front into one 1024 × 2048 device-pixel atlas. Below
   * devicePixelRatio 2, fonts whose size × devicePixelRatio is at most 36 get 4 subpixel phases, so 1.5× screens use
   * the most room: about 8 body-size fonts fit. Glyphs that don't fit draw as nothing, with a console warning.
   * setFonts() replaces them at runtime (e.g. to scale text).
   */
  readonly fonts: readonly FontSpec[];
  /**
   * Characters beyond ASCII to rasterize up front (é, €, ★, …), added to the default "−·". Others are added the
   * first time text uses them, by rebuilding the atlas within that frame (milliseconds per font); list the ones you
   * know to avoid that. Each one takes a glyph in every font. Once the atlas is full, further new characters draw
   * as "?", and the rarest glyphs (extra characters, not ASCII) are the ones that don't fit.
   */
  readonly extraChars?: string;
  /**
   * Starting capacities: nodes (each row/col/text/button/bar is one; default 256), quads (each glyph and painted box
   * is one; default 2048) and interactive hit boxes (default 128). All three grow on demand (allocating once), so
   * size them for your largest frame to keep steady state allocation-free. Clip containers are capped at 256 per
   * frame; beyond that, further `clip` styles are ignored.
   */
  readonly maxNodes?: number; readonly maxQuads?: number; readonly maxHits?: number;
  readonly rootStyle?: Style;
}
export interface UiInternal {
  a: FontAtlas; readonly quadBuffer: ArrayBuffer; readonly f: Float32Array;
  readonly K: number; V: number; z(dpr: number): void; readonly B: Float64Array;
  /** Set by mount: draws a frame soon (invalidate()). The draggable id under a press; hovers what is under a still pointer. */
  Z: (() => void) | null; readonly dg: number; readonly dh: number; h(): boolean; lf(): boolean; cs(): boolean;
}
export const UI_INTERNAL: unique symbol = Symbol("UiInternal");

const F32 = Float32Array, I32 = Int32Array, U32 = Uint32Array, EMPTY = new Uint8Array(0);
const MAX_DEPTH = 32, LAYOUT_UNDERFLOW = 1, LAYOUT_TOO_DEEP = 2;
/** AUTO ids start here, above any id an app picks, and stay small integers for V8 (below 2^30). */
const AUTO_BASE = 1 << 29;
/** Scrolling lists tracked per frame (more are drawn but don't scroll themselves); wheel pixels per row. */
const MAX_LISTS = 16, WHEEL_PX_PER_ROW = 32, NO_SLOT = new Uint32Array(1);

// Record layouts. The hot paths index these slots with literal offsets: named constants would not be inlined in the
// Vite bundle (esbuild only inlines a file's leading constants), so they would cost bytes and context loads.
//
// Node records: 16 slots each in the Float32 (F) and Int32 (I) views of one buffer, addressed by offset = index × 16.
// Node 0 is the root. Child and sibling links hold offsets; 0 means none.
//    0  meta: kind | flags << 3 | style id << 8 | clip index << 24 (the clip index is filled in while encoding).
//       Kinds: 0 col, 1 row, 2 bar, 3 text, 4 button. For col/row the kind doubles as the axis (0 = main axis y).
//       Flags: 1 DISABLED, 2 SELECTED, 4 interactive (has an id), 8 placed (place(): out of its parent's flow, at
//       the x/y in slots 5/6), 16 scrolls itself by the pixel (scrollSlot()). (meta >>> 4) & 0xffff0 is the style
//       offset.
//    1  id            2  first child     3  last child      4  next sibling
//    5  text start    6  text length (bytes in T[index]; containers: place() x and y)
//    7  measured text width (containers: scroll offset)
//    8  x             9  y              10  width          11  height
//   12–15 (containers, set by l()): child count (placed children excluded), GROW children on the main axis, the
//       other children's total main size, and whether any child grows on the cross axis.
// Style records: 16 slots each in sf (Float32) / si (Int32), at offset id × 16.
//    0  w   1  h   2  padX   3  padY   4  gap
//    5  bits: align | justify << 2 | font << 4 | 0x1000 clip | 0x2000 grow w | 0x4000 grow h | 0x8000 paints a rect
//    6  radius | border width << 16 (packRadiusBorder)
//    7  bg   8  hoverBg   9  activeBg   10  selectedBg   11  border   12  hoverBorder   13  selectedBorder
//   14  color   15  selectedColor
//    5  also: 0x10000 has a shadow, 0x20000 has a gradient. Those live in sx (Int32), 4 slots per style at
//       offset id × 4: gradient end colour, shadow colour, shadow blur | offset y << 8.
// With axis k (0 col, 1 row), a container's main-axis slots are node 11 - k (size) and 9 - k (position), cross-axis
// 10 + k and 8 + k; style main size 1 - k, cross size k, main padding 3 - k, cross padding 2 + k; main grow bit
// 0x4000 >> k, cross grow bit 0x2000 << k.
// Quads: 8 slots each in f/u: x, y, w, h, colour, border colour (glyphs: atlas x | y << 16), radius | border, tag.
//   The tag is clip index << 1 | QUAD_GLYPH, | 0x200 for a shadow (the border slot is its blur) and | 0x400 for a
//   gradient (the border colour slot is its end colour).
// Hit boxes: x1, y1, x2, y2 in H, with the id at the same index in D.
// B (Float64 scratch): 0–3 the bounding box of all hit boxes; 4–6 the pen x, line y and colour E() continues from;
//   7 the frame's time, 8 dt as draw sees it (0 on a second draw), 9–10 the pointer (-1: away), 11–12 where the
//   press began, 13 the frame's real dt, 14–15 the duration and bounce st() uses (fractions passed as arguments
//   would be boxed), 16 the time draw asked to be woken at (0: none), 17–18 the point being hit-tested,
//   19 `speed` (as a field, its first fraction would change the field's type and de-optimise every method),
//   20–21 how far the node dropped this frame was dragged.
// Modifiers (mo, Float64): 6 slots each, in node order: node offset, type, then up to four values. Types: 0 alpha
//   (0–255), 1 shift (dx, dy), 2 colour (high and low 16 bits), 3 glide (key, parent offset, ms, bounce), 4 size
//   (w, h), 5 raise.
// Motion table (open addressing; ak holds key + 1, 0 = empty; af the frame that last used the entry): 6 Float64 per
//   entry in av. spring(): value, velocity. glide(): offset x, velocity x, offset y, velocity y, then the node's
//   last position inside its parent (x, y). An entry not used during a frame starts over.
// Glyph records (FontAtlas): advance, x offset, y offset, w, h, atlas position; 8 slots per (code point, subpixel
// phase). Record 264 is "!" (33 × 8) in a font without subpixel phases.

let stCnt = 0, sf = new F32(1024), si = new I32(sf.buffer), sx = new I32(256);
/**
 * Registers a style and returns its id. Styles are global and permanent: create them once, at startup.
 * Pass an existing `id` to rewrite that style in place (a theme switch, a resized column), then redraw: every node
 * using it changes. For values that differ between nodes drawn at once (fade steps), register one style per value.
 */
export function style(s: StyleInput = {}, id: number = stCnt++): Style {
  const o = id << 4;
  if (o >= sf.length) {
    const nb = new ArrayBuffer(sf.byteLength * 2), nx = new I32(sx.length * 2); new I32(nb).set(si); nx.set(sx);
    sf = new F32(nb); si = new I32(nb); sx = nx;
  }
  // Slot by slot (no temporary arrays), so rewriting a style per frame allocates nothing.
  const { w = 0, h = 0, pad: p = 0, padX = p, padY = p, gap = 0, borderWidth: bw = 0 } = s, f = sf, n = si;
  f[o] = w; f[o + 1] = h; f[o + 2] = padX; f[o + 3] = padY; f[o + 4] = gap;
  n[o + 5] = (s.align! & 3) | ((s.justify! & 3) << 2) | ((s.font! & 255) << 4) | (s.clip ? 0x1000 : 0) | (w === -1 ? 0x2000 : 0) | (h === -1 ? 0x4000 : 0);
  n[o + 6] = packRadiusBorder(s.radius!, bw);
  n[o + 7] = s.bg!; n[o + 8] = s.hoverBg!; n[o + 9] = s.activeBg!; n[o + 10] = s.selectedBg!;
  n[o + 11] = s.border!; n[o + 12] = s.hoverBorder!; n[o + 13] = s.selectedBorder!;
  n[o + 14] = s.color ?? 0xe6edf3ff; n[o + 15] = s.selectedColor!;
  // Paints a rect when it has any background, or any border colour with a border width.
  if ((n[o + 7]! | n[o + 8]! | n[o + 9]! | n[o + 10]!) || ((n[o + 11]! | n[o + 12]! | n[o + 13]!) && bw > 0)) n[o + 5]! |= 0x8000;
  const x = id << 2, sh = s.shadow! > 255 ? 255 : s.shadow! | 0;
  if ((sx[x] = s.bg2!)) n[o + 5]! |= 0x20000;
  if (sh > 0) { n[o + 5]! |= 0x10000; sx[x + 1] = s.shadowColor ?? 0x66; sx[x + 2] = sh | ((s.shadowY ?? sh / 3) << 8); }
  return id as Style;
}

const S_DEF = style(), S_ROOT = style({ align: 1, justify: 1 });

/**
 * Registers a record of styles at once: `const S = styles({ title: {…}, body: {…} })` gives `S.title`, `S.body`.
 * `styles(light, S)` rewrites the styles of `S` in place instead, e.g. to switch themes.
 */
export function styles<const T extends Readonly<Record<string, StyleInput>>>(inputs: T, into?: { readonly [K in keyof T]: Style }): { readonly [K in keyof T]: Style } {
  const out: Record<string, Style> = {};
  for (const key in inputs) out[key] = style(inputs[key], into?.[key]);
  return out as { readonly [K in keyof T]: Style };
}
const dim = (c: number) => (c & ~255) | (((c & 255) * 102) >>> 8);
/** Colour `c` with its alpha scaled by `a` / 256. */
const fade = (c: number, a: number) => (c & ~255) | (((c & 255) * a) >> 8);
/** The channel at bit `s` of colours `a` and `b`, mixed `t` / 255 of the way from `a` to `b`. */
const ch = (a: number, b: number, t: number, s: number) => ((((a >>> s) & 255) * (255 - t) + ((b >>> s) & 255) * t + 127) / 255) | 0;
const TAU = 6.283185307179586;

/**
 * An immediate-mode UI: each frame, draw() describes the whole tree (row/col/end, text, button, bar); Ui lays it out
 * and encodes it into one quad buffer. Interactive nodes have numeric ids; a click is reported as true on its frame.
 */
export class Ui {
  // Private names are one or two letters because property names survive minification. Legend:
  //   a  font atlas            r  root style             quadBuffer  quads, 16 bytes of uniforms, then clip rects
  //   f/u/f6  quads as Float32/Int32/Float64              c  clip rects (x, y, w, h)
  //   F/I  node records (layout above)                    T  text bytes per node
  //   H  hit boxes (x1, y1, x2, y2)   D  hit ids          B  scratch (layout above)
  //   S  stack of open container offsets                  e  stack depth     P  innermost open container
  //   M  bit per depth: open container is interactive     L  1 while no interactive node is inside another
  //   N  node count    Q  quad count    C  hit count      K  clip count
  //   V  bumped when the quad buffer or font atlas is replaced, so the renderer rebuilds its GPU resources
  //   v/p/k  hovered/pressed/clicked id   d  pointer down  x/X  last hit index/id
  //   p0…p3  hovered box: pointer moves inside it skip hit testing (p2 = -1: none)
  //   y  a click was handled this frame, so draw again
  //   oQ  the quad buffer overflowed while encoding       lb  row()/col()/end() balance errors (LAYOUT_*)
  //   ai  next AUTO id (draw order)    sc  scroll lists this frame: container sn, slot ss, largest value sm,
  //       first row node sr (0 for scrollSlot(slot), which moves by the pixel)
  //   wa  wheel movement not yet turned into whole rows      W/G  frame width/height
  //   A  something asked for another frame   fc  frame number   Z  mount's "draw soon"   pd  draw read the pointer
  //   mo/mn  modifiers and their slot count   as  stack of alpha scopes (alpha, end offset)
  //   rl  raised subtrees found while encoding: first node, end, alpha in force, next modifier
  //   ak/af/av  motion table (keys, frames, values), ac entries used; aK/aF/aV the spare set a rebuild fills
  //   dl/dn  held nodes drawn (draggables, toggles): pairs of id and info (hold ms | 0x10000 toggle | 0x20000 on)
  //   dg/dh  the one pressed and its info   dm  its hold began (it is dragged; a sweep is on)   dk  dropped this frame
  //   tm/sp  toggles a sweep reached since the last draw   pv  what it sets them to
  // Methods: w build, l measure, R lay out + encode, E encode glyphs (slow path), n/o add node/container,
  // j "was id clicked", g pointer update, gN/gQ grow nodes/quads, z set device pixel ratio, am add modifier,
  // q motion entry for a key, gA rebuild the motion table, st spring step, h hover what is under the pointer.
  declare private a: FontAtlas; declare private r: Style; declare private quadBuffer: ArrayBuffer;
  declare private f: Float32Array; declare private u: Int32Array; declare private f6: Float64Array; declare private c: Float32Array;
  declare private F: Float32Array; declare private I: Int32Array;
  declare private H: Float32Array; declare private D: Uint32Array; declare private S: Int32Array;
  declare private B: Float64Array; declare private T: Uint8Array[];
  declare private v: number; declare private p: number; declare private k: number; declare private d: number;
  declare private N: number; declare private Q: number; declare private C: number; declare private K: number;
  declare private e: number; declare private P: number; declare private y: number; declare private V: number;
  declare private M: number; declare private L: number; declare private x: number; declare private X: number;
  declare private p0: number; declare private p1: number; declare private p2: number; declare private p3: number;
  declare private oQ: number; declare private lb: number;
  declare private ai: number; declare private sc: number; declare private wa: number;
  declare private W: number; declare private G: number;
  declare private A: number; declare private fc: number; declare private Z: (() => void) | null; declare private pd: number;
  declare private mo: Float64Array; declare private mn: number; declare private as: Float64Array; declare private rl: Int32Array;
  declare private ak: Int32Array; declare private af: Int32Array; declare private av: Float64Array; declare private ac: number;
  declare private aK: Int32Array; declare private aF: Int32Array; declare private aV: Float64Array;
  declare private dl: Int32Array; declare private dn: number; declare private dg: number; declare private dm: number; declare private dk: number;
  declare private dh: number; declare private pv: number; declare private tm: Int32Array; declare private sp: number;
  declare private sn: Int32Array; declare private sr: Int32Array; declare private sm: Uint32Array; declare private ss: Uint32Array[];
  declare readonly [UI_INTERNAL]: UiInternal;
  constructor(o: UiOptions) {
    const { maxNodes: mN = 256, maxQuads: mQ = 2048, maxHits: mH = 128, rootStyle: rSt = S_ROOT, fonts, extraChars } = o;
    const qB = mQ * QUAD_BYTES, qF = mQ << 3, buf = new ArrayBuffer(qB + 16 + MAX_CLIPS * 16), nf = new F32(mN << 4);
    this.a = FontAtlas.create(fonts, (globalThis as { devicePixelRatio?: number }).devicePixelRatio || 1, extraChars); this.r = rSt; this.quadBuffer = buf;
    this.f = new F32(buf, 0, qF); this.u = new I32(buf, 0, qF); this.f6 = new Float64Array(buf, 0, qF >> 1);
    this.c = new F32(buf, qB + 16, MAX_CLIPS * 4);
    this.F = nf; this.I = new I32(nf.buffer); this.H = new F32(mH << 2); this.D = new U32(mH); this.S = new I32(32);
    this.B = new Float64Array(22); this.B[19] = 1; this.rl = new I32(32); this.B[9] = this.B[10] = -1; this.T = new Array<Uint8Array>(mN).fill(EMPTY);
    this.mo = new Float64Array(192); this.as = new Float64Array(72); this.dl = new I32(32); this.tm = new I32(16);
    this.ak = this.aK = this.af = this.aF = new I32(0); this.av = this.aV = new Float64Array(0); this.Z = null;
    this.A = this.fc = this.pd = this.mn = this.ac = this.dn = this.dg = this.dm = this.dk = this.dh = this.pv = this.sp = 0;
    this.sn = new I32(MAX_LISTS); this.sr = new I32(MAX_LISTS); this.sm = new U32(MAX_LISTS); this.ss = new Array<Uint32Array>(MAX_LISTS).fill(NO_SLOT);
    this.v = this.p = this.k = this.d = this.N = this.Q = this.C = this.e = this.P = this.y = this.M = this.X = this.p0 = this.p1 = this.p3 = this.oQ = this.lb = 0;
    this.ai = this.sc = this.wa = this.W = this.G = 0;
    this.K = this.V = this.L = 1; this.x = this.p2 = -1;
    this[UI_INTERNAL] = this as unknown as UiInternal;
  }

  private gN() {
    const old = this.T.length, cap = old << 1, nf = new F32(cap << 4);
    nf.set(this.F); this.F = nf; this.I = new I32(nf.buffer);
    this.T.length = cap; this.T.fill(EMPTY, old);
  }

  private gQ() {
    const mQ = (this.f.length >>> 3) << 1, qB = mQ * QUAD_BYTES, qF = mQ << 3;
    const buf = new ArrayBuffer(qB + 16 + MAX_CLIPS * 16);
    this.quadBuffer = buf; this.f = new F32(buf, 0, qF); this.u = new I32(buf, 0, qF);
    this.f6 = new Float64Array(buf, 0, qF >> 1); this.c = new F32(buf, qB + 16, MAX_CLIPS * 4);
    this.V++;
  }

  get hoveredId() { return this.v; }
  get pressedId() { return this.p; }
  get clickedId() { return this.k; }
  get quadCount() { return this.Q; }
  get hitCount() { return this.C; }
  /**
   * The size in CSS pixels of the frame being drawn (or last drawn): read it in draw to virtualize or pick a layout.
   * It may be fractional (at devicePixelRatio 1.25, say); `| 0` it before passing it on in hot code, as fractional
   * numbers can be boxed.
   */
  get width() { return this.W; }
  get height() { return this.G; }
  /** The device pixel ratio the text is rasterized for (e.g. to snap offsets to device pixels). */
  get dpr() { return this.a.d; }
  /** The time of the frame being drawn, in milliseconds: the same value however often draw runs in the frame. */
  get now() { return this.B[7]!; }
  /**
   * Milliseconds since the previous frame (16.67 after a pause). It is 0 when draw runs a second time in a frame
   * (after a click), so state advanced by `dt` in draw moves once per frame. Call animate() to get a next frame.
   */
  get dt() { return this.B[8]!; }
  /**
   * How fast time passes for `dt`, spring() and glide(): 1 is real time, 0.2 plays every animation five times
   * slower (to see what one really does), 0 holds them still.
   */
  get speed() { return this.B[19]!; }
  set speed(v: number) { this.B[19] = v; }
  /** Whether the last frame asked for another: a spring() or glide() still moving, or animate(). */
  get animating() { return this.A > 0; }
  /**
   * The pointer's position in the canvas, in CSS pixels (-1 when it is away). A draw that reads it is redrawn
   * whenever the pointer moves.
   */
  get pointerX() { this.pd = 1; return this.B[9]!; }
  get pointerY() { this.pd = 1; return this.B[10]!; }
  /**
   * How far the pointer has moved since the press began, in CSS pixels: while pressed, and still on the frame a
   * drag is dropped (drag() returns 2), so a drop can be acted on with where it happened. Otherwise 0.
   */
  get dragX() { return this.d ? this.B[9]! - this.B[11]! : this.dk ? this.B[20]! : 0; }
  get dragY() { return this.d ? this.B[10]! - this.B[12]! : this.dk ? this.B[21]! : 0; }
  /**
   * Asks for another frame: the next one, or with `afterMs` one that many (whole) milliseconds from now, with none
   * drawn in between. Call it from draw for as long as something you animate yourself moves, or to come back when
   * something is due (a toast timing out, a caret blinking). Like everything in draw, it only lasts one frame.
   */
  animate(afterMs = 0) {
    const b = this.B, at = b[7]! + afterMs;
    if (afterMs <= 0) this.A = 1; else if (!b[16] || at < b[16]) b[16] = at;
  }
  /** Asks mount() to draw a frame soon, after state changed outside draw (network data, timers). Does nothing until mounted. */
  invalidate() { this.Z?.(); }
  private z(d: number) { if (this.a.d !== d) { this.a.rb(d); this.V++; } }

  /** The id of the topmost interactive node at (x, y) in the last frame, or 0. */
  hitTest(x: number, y: number): number { const b = this.B; b[17] = x; b[18] = y; return this.ht(); }
  // The point travels in B[17..18], not as arguments: a pointer between two pixels is a fractional number, and
  // those are boxed on their way into a call that isn't inlined.
  private ht(): number {
    const idx = this.x, hc = this.C, hf = this.H, hb = this.B, x = hb[17]!, y = hb[18]!;
    let stop = 0;
    if (idx >= 0) {
      const p = idx << 2;
      if (x >= hf[p]! && x <= hf[p + 2]! && y >= hf[p + 1]! && y <= hf[p + 3]!) {
        if (this.L || idx === hc - 1) return this.X;
        stop = idx + 1;
      }
    }
    if (!stop && (!hc || x < hb[0]! || x > hb[2]! || y < hb[1]! || y > hb[3]!)) return 0;
    for (let i = hc; --i >= stop; ) {
      const p = i << 2;
      if (x >= hf[p]! && x <= hf[p + 2]! && y >= hf[p + 1]! && y <= hf[p + 3]!) return this.x = i, this.X = this.D[i]!;
    }
    return stop ? this.X : 0;
  }

  /** Writes the visible part (inside any clip containers) of interactive node `id`'s box in the last frame into `out` as [x, y, width, height]; false if not drawn or clipped away. */
  hitRect(id: number, out: Float32Array): boolean {
    const hId = this.D, hf = this.H;
    for (let i = this.C; i--; ) {
      if (hId[i] === id) {
        const p = i << 2, x = hf[p]!, y = hf[p + 1]!;
        out[0] = x; out[1] = y; out[2] = hf[p + 2]! - x; out[3] = hf[p + 3]! - y;
        return true;
      }
    }
    return false;
  }

  /**
   * Feeds pointer input (x, y < 0 means the pointer left). Returns true when hover, press or click changed.
   * `pointer(-1, -1, false)` also cancels a press without a click, e.g. when a long-press or pinch takes over.
   */
  pointer(x: number, y: number, down: boolean): boolean {
    // A move redraws when draw read the pointer's position.
    const b = this.B, moved = this.pd > 0 && (x !== b[9] || y !== b[10]);
    if (!down && x >= this.p0 && x <= this.p2 && y >= this.p1 && y <= this.p3) { b[9] = x; b[10] = y; return moved; }
    b[17] = x; b[18] = y;
    return this.g(down) || moved;
  }

  /** Hovers whatever is under the pointer now, after a frame moved things under it; true when that changed. */
  private h(): boolean { const b = this.B; b[17] = b[9]!; b[18] = b[10]!; return b[9]! >= 0 && this.g(this.d > 0); }

  /** The pointer is at B[17..18] with the button `down`: updates hover, press, click and drag. */
  private g(down: boolean): boolean {
    const b = this.B, wasHovered = this.v, wasPressed = this.p, x = b[17]!, y = b[18]!;
    let hit = x < 0 || y < 0 ? 0 : this.ht(), dragged = 0;
    if (down && !this.d) {
      this.p = hit; b[11] = x; b[12] = y; this.dm = this.dg = this.dh = 0;
      for (let l = this.dl, i = this.dn << 1; hit && (i -= 2) >= 0; ) if (l[i] === hit) { this.dg = hit; this.dh = l[i + 1]!; }
    } else if (!down && this.d) {
      // A drag ends as a drop, never a click. A toggle that was only tapped is swept alone.
      // The drop's distance is kept apart: a lifted finger's pointer leaves before the drop's frame is drawn.
      // (And one that is cancelled is gone at the release: its drop is where it was last seen.)
      if (this.dm) { this.dk = this.dg; b[20] = (x < 0 ? b[9]! : x) - b[11]!; b[21] = (y < 0 ? b[10]! : y) - b[12]!; }
      else if (this.p && hit === this.p) { this.k = hit; this.sb(); }
      this.p = this.dg = this.dm = 0;
    } else if (this.dg) {
      const dx = x - b[11]!, dy = y - b[12]!, px = b[9]!, py = b[10]!;
      if (dx * dx + dy * dy > 16) this.lf();
      if (this.dm && (x !== px || y !== py)) {
        dragged = 1;
        if (this.dh & 0x10000) {
          // A sweep reaches every toggle between the last position and this one, in steps of 8 px or less, so a
          // fast one skips none.
          const n = ((Math.sqrt((x - px) * (x - px) + (y - py) * (y - py)) / 8) | 0) + 1;
          for (let i = 1, last = 0; i <= n; i++) {
            b[17] = px + (x - px) * i / n; b[18] = py + (y - py) * i / n;
            const over = this.ht(); if (over && over !== last) this.pt(last = over);
          }
        }
      }
    }
    // While something is dragged it stays the hovered node, whatever the pointer passes over.
    if (this.dg) hit = this.dg;
    b[9] = x; b[10] = y;
    this.d = down ? 1 : 0; this.v = hit;
    // Remember the hovered box so moves inside it can skip hit testing, unless boxes may overlap it.
    if (!down && !this.k && hit && (this.L || this.x === this.C - 1)) {
      const p = this.x << 2, hf = this.H, x1 = hf[p]!, y1 = hf[p + 1]!;
      this.p0 = x1 > 0 ? x1 : 0; this.p1 = y1 > 0 ? y1 : 0; this.p2 = hf[p + 2]!; this.p3 = hf[p + 3]!;
    } else this.p2 = -1;
    return hit !== wasHovered || this.p !== wasPressed || (this.k | this.dk | dragged) !== 0;
  }

  /**
   * The hold on the pressed node begins, by movement or because its host says the finger has rested long enough:
   * from here on it is dragged or, a toggle, flipped, with a sweep under way. False if there is nothing to begin.
   */
  private lf(): boolean {
    if (!this.dg || this.dm) return false;
    this.dm = 1; this.sb();
    return true;
  }
  /** Whether anything under the point the press began at can scroll: if nothing can, a swipe there is no scroll. */
  private cs(): boolean {
    const nf = this.F, b = this.B, x = b[11]!, y = b[12]!;
    for (let i = this.sc; i--; ) {
      const p = this.sn[i]!, left = nf[p + 8]!, top = nf[p + 9]!;
      if (this.sm[i]! > 0 && x >= left && y >= top && x <= left + nf[p + 10]! && y <= top + nf[p + 11]!) return true;
    }
    return false;
  }
  /** If the pressed node is a toggle, a sweep begins there: it flips, and the sweep sets the others to match. */
  private sb() {
    const info = this.ti(this.dg);
    if (info) { this.pv = info & 0x20000 ? 0 : 1; this.pt(this.dg); }
  }
  /** The info of toggle `id` as last drawn, or 0 if it is not one. */
  private ti(id: number): number {
    for (let l = this.dl, i = this.dn << 1; (i -= 2) >= 0; ) if (l[i] === id) return l[i + 1]! & 0x10000 ? l[i + 1]! : 0;
    return 0;
  }
  /** The sweep reached node `id`: if it is a toggle, the next draw sets it. */
  private pt(id: number) {
    let m = this.tm; const n = this.sp;
    if (!this.ti(id)) return;
    for (let i = n; i--; ) if (m[i] === id) return;
    if (n === m.length) { m = new I32(n << 1); m.set(this.tm); this.tm = m; }
    m[n] = id; this.sp = n + 1;
  }
  /** Lists held node `id` for this frame. */
  private hn(id: number, info: number) {
    let l = this.dl; const p = this.dn << 1;
    if (p === l.length) { l = new I32(p << 1); l.set(this.dl); this.dl = l; }
    l[p] = id; l[p + 1] = info; this.dn++;
  }

  /** Appends a node of `kind` as the last child of the innermost open container; returns its offset. */
  private n(kind: number, s: Style, id: number, flags: number): number {
    const idx = this.N; if (idx >= this.T.length) this.gN();
    this.N = idx + 1; const p = idx << 4, ni = this.I, parent = this.P, last = ni[parent + 3]!;
    ni[p] = kind | (((id ? 4 : 0) | flags) << 3) | (s << 8);
    if (id) { ni[p + 1] = id; if (!(flags & 1) && this.M) this.L = 0; }
    ni[p + 4] = 0;
    if (!last) ni[parent + 2] = p; else ni[last + 4] = p; ni[parent + 3] = p;
    return p;
  }

  /** Whether enabled node `id` was clicked; if so, flags the frame for a second draw. True once per draw, for the first node with the id. */
  private j(id: number, flags: number) { return !!(id && !(flags & 1) && this.k === id && !this.y && (this.y = 1)); }

  /** Appends a container node and makes it the innermost open one. */
  private o(kind: number, s: Style, id: number, flags: number): boolean {
    if (id === AUTO) id = AUTO_BASE + this.ai++;
    const p = this.n(kind, s, id, flags);
    if (p >= 0) {
      this.I[p + 2] = this.I[p + 3] = 0; this.F[p + 7] = 0;
      if (this.e < MAX_DEPTH) { if (id && !(flags & 1)) this.M |= 1 << this.e; this.S[this.e++] = this.P; this.P = p; }
      else this.lb |= LAYOUT_TOO_DEEP;
    }
    return this.j(id, flags);
  }

  /** Text bytes for node `p`: stores the buffer, start and length of `src` (after `offset`, at most `length`). */
  private setText(p: number, src: Bytes, offset: number, length: number | undefined) {
    const ni = this.I;
    let data: Uint8Array, start = offset;
    if (src instanceof Uint8Array) data = src;
    else {
      if (typeof src === "string") throw TypeError("Ui: text must be Bytes (labels, staticBytes or fmt), not a string");
      data = src.data; start += src.offset ?? 0;
    }
    const n = length === undefined ? src.length - offset : length;
    this.T[p >> 4] = data; ni[p + 5] = start; ni[p + 6] = n > 0 ? n : 0;
  }

  /**
   * Opens a column (children stacked vertically); close it with end(). With a non-zero `id` (or AUTO) the column is
   * interactive (hover, press, selection colours) and this returns true on the frame it was clicked.
   */
  col(style: Style = S_DEF, id = 0, flags: Flags = 0) { return this.o(0, style, id, flags as number); }
  /** Opens a row (children side by side); close it with end(). `id` and `flags` work as for col(). */
  row(style: Style = S_DEF, id = 0, flags: Flags = 0) { return this.o(1, style, id, flags as number); }
  /**
   * Scrolls the innermost open row() or col(): its children move `px` pixels back along its main axis (left for a
   * row, up for a col; negative moves them forward). Give the container a `clip` style so they stay inside it.
   * To have the container scroll itself, use scrollSlot().
   */
  scroll(px: number) { this.F[this.P + 7] = px; }
  /**
   * Makes the innermost open row() or col() scroll itself by the pixel, keeping its offset in `slot` (a one-element
   * Uint32Array, such as a defineStruct field's `slots.x`): wheel, touch drags and flings over it move the slot,
   * and layout clamps it to the drawn content's overflow. Give the container a `clip` style. Clamping happens after
   * draw, so draw may see a slot past the end once (after the content shrank). It scrolls one axis, and only what
   * is drawn: for virtualized content or two axes, keep offsets yourself from onWheel and use scroll() or place().
   */
  scrollSlot(slot: Uint32Array) {
    const p = this.P;
    if (this.sc < MAX_LISTS) { const i = this.sc++; this.sn[i] = p; this.ss[i] = slot; this.sr[i] = this.sm[i] = 0; this.I[p]! |= 128; }
    this.F[p + 7] = slot[0]!;
  }
  /**
   * Takes the innermost open row() or col() out of its parent's layout and puts it at (x, y) from the parent's
   * top-left corner. It moves with the parent's scroll on the parent's main axis (y in a col, x in a row). It takes
   * no space in the parent; a GROW size fills the parent's. Use it for sprites, overlays, popovers and stacked
   * layers. Nodes drawn later are on top and take clicks first, so draw overlays last.
   */
  place(x: number, y: number) {
    const p = this.P, nf = this.F;
    this.I[p]! |= 64; nf[p + 5] = x; nf[p + 6] = y; this.L = 0;
  }
  /** Closes the innermost open row() or col(). */
  end() {
    if (this.e > 1) { this.P = this.S[--this.e]!; this.M &= ~(1 << this.e); }
    else this.lb |= LAYOUT_UNDERFLOW;
  }

  // Modifiers change the node added last: a row() or col() right after opening it, or the text(), bar() or
  // button() just drawn. Whole numbers never allocate, so springs return them and modifiers are meant to take them.

  /** Adds modifier `type` with values a…d for the node added last. */
  private am(type: number, a: number, b: number, c: number, d: number) {
    let m = this.mo; const n = this.mn;
    if (n === m.length) { m = new Float64Array(n << 1); m.set(this.mo); this.mo = m; }
    m[n] = (this.N - 1) << 4; m[n + 1] = type; m[n + 2] = a; m[n + 3] = b; m[n + 4] = c; m[n + 5] = d; this.mn = n + 6;
  }
  /**
   * Fades the node added last, and everything inside it, to `a` / 255 of its opacity (0 … 255, like a colour's
   * alpha byte). Fades nest by multiplying. At 0 nothing is drawn and nothing takes clicks, but it keeps its place
   * in the layout.
   */
  alpha(a: number) { this.am(0, a < 0 ? 0 : a > 255 ? 255 : a, 0, 0, 0); }
  /**
   * Moves the node added last, and everything inside it, by (dx, dy) pixels from where layout put it, without
   * moving anything else: a slide, a shake, a lift on hover, a drag.
   */
  shift(dx: number, dy: number) { this.am(1, dx, dy, 0, 0); this.L = 0; }
  /**
   * Paints the node added last in `rgba` instead of its style's colour: the background of a row, col, bar or
   * button, the glyphs of a text. With `to` and `t` (0 … 255) the colour is the mix `t` / 255 of the way from
   * `rgba` to `to`, e.g. `ui.color(grey, green, ui.spring(key, on ? 255 : 0))`. Hover, press and selection colours
   * of the style still apply over it. Pass colours as literals or constants: one computed at runtime is a number
   * too large to pass without boxing it (for one colour per item, register a style each; for a scale, mix two).
   */
  color(rgba: number, to = rgba, t = 0) {
    // Stored as two 16-bit halves: a whole colour is too large for a small integer, and would be boxed on the way.
    if (t > 0) this.am(2, (ch(rgba, to, t, 24) << 8) | ch(rgba, to, t, 16), (ch(rgba, to, t, 8) << 8) | ch(rgba, to, t, 0), 0, 0);
    else this.am(2, rgba >>> 16, rgba & 0xffff, 0, 0);
  }
  /**
   * Sizes the node added last to `w` × `h` pixels instead of what its style and content give (a negative one keeps
   * that). With a spring this animates a size: `ui.col(S.panel); ui.size(-1, ui.spring(key, open ? 240 : 0))`.
   * A GROW style still grows.
   */
  size(w: number, h: number) { this.am(4, w, h, 0, 0); }
  /**
   * Draws the node added last, and everything inside it, on top of everything else in the frame and outside the
   * clips around it; it takes clicks first too. Its layout doesn't change. For what must float above its
   * surroundings from wherever it is in the tree: a row being dragged, a menu under its button, a tooltip.
   * Several raised nodes stack in draw order.
   */
  raise() { this.am(5, 0, 0, 0, 0); this.L = 0; }
  /**
   * Animates the node added last (and everything inside it) to wherever it is laid out: when its position inside
   * its parent differs from the previous frame's, it travels there over about `ms` milliseconds instead of jumping.
   * Reordered rows, a list closing a gap, a panel that place() moved, a dropped drag: one call each. `key` names the
   * node from frame to frame (as for spring(); the two don't clash). Scrolling the parent doesn't count as moving,
   * and a node drawn for the first time starts where it is. glide() also eases a shift() made before it, and none
   * made after it: `ui.shift(ui.dragX, ui.dragY); ui.glide(key, dragging ? 0 : 250)` follows the pointer exactly,
   * then eases home once released.
   */
  glide(key: number, ms = 250, bounce = 0) {
    const p = this.P;
    this.am(3, key, (this.N - 1) << 4 === p ? this.S[this.e - 1]! : p, ms, bounce); this.L = 0;
  }

  /** The motion table index for `key` of a spring (`type` 0) or a glide (1), adding an entry (frame -2: never used) when there is none. */
  private q(key: number, type: number): number {
    const kk = (((key << 1) | type) + 1) | 0;
    for (;;) {
      const k = this.ak, m = k.length - 1;
      if (m > 0) for (let i = (Math.imul(kk, 0x9e3779b1) >>> 8) & m, e: number; ; i = (i + 1) & m) {
        if ((e = k[i]!) === kk) return i;
        if (!e) { if (this.ac < (m * 3) >> 2) { k[i] = kk; this.af[i] = -2; this.ac++; return i; } break; }
      }
      this.gA();
    }
  }
  /**
   * Rebuilds the motion table in the spare arrays, without the entries the last frame didn't use, and swaps the two.
   * Allocates only when the table has to grow (it is kept at most a quarter full of live entries).
   */
  private gA() {
    const k = this.ak, f = this.af, v = this.av, live = this.fc - 1;
    let n = 0, cap = k.length || 64;
    for (let i = k.length; i--; ) if (k[i] && f[i]! >= live) n++;
    while (n > cap >> 2) cap <<= 1;
    if (this.aK.length !== cap) { this.aK = new I32(cap); this.aF = new I32(cap); this.aV = new Float64Array(cap * 6); }
    const nk = this.aK, nf = this.aF, nv = this.aV, m = cap - 1;
    nk.fill(0);
    for (let i = k.length; i--; ) {
      const kk = k[i]!; if (!kk || f[i]! < live) continue;
      let j = (Math.imul(kk, 0x9e3779b1) >>> 8) & m; while (nk[j]) j = (j + 1) & m;
      nk[j] = kk; nf[j] = f[i]!;
      for (let c = 0; c < 6; c++) nv[j * 6 + c] = v[i * 6 + c]!;
    }
    this.aK = k; this.aF = f; this.aV = v; this.ak = nk; this.af = nf; this.av = nv; this.ac = n;
  }
  /**
   * Advances the spring at av[o] (value, velocity per ms) toward `target` by the frame's dt, exactly (so the result
   * doesn't depend on the frame rate), and settles it on the target once neither its distance nor the swing its
   * velocity could still cause reaches half a unit. The duration and bounce are in B[14] and B[15].
   */
  private st(o: number, target: number) {
    const v = this.av, k = this.B, t = k[13]!, ms = k[14]!, bounce = k[15]!;
    const w = TAU / (ms > 1 ? ms : 1), z = 1 - (bounce > .95 ? .95 : bounce), d = v[o]! - target, vel = v[o + 1]!;
    let x: number, nv: number;
    if (z >= 1) { const e = Math.exp(-w * t), c = vel + w * d; x = (d + c * t) * e; nv = (vel - c * w * t) * e; }
    else {
      const wd = w * Math.sqrt(1 - z * z), e = Math.exp(-z * w * t), c = Math.cos(wd * t), n = Math.sin(wd * t), b = (vel + z * w * d) / wd;
      x = e * (d * c + b * n); nv = e * ((b * wd - z * w * d) * c - (d * wd + z * w * b) * n);
    }
    if (x * x + (nv / w) * (nv / w) < .25) { v[o] = target; v[o + 1] = 0; } else { v[o] = target + x; v[o + 1] = nv; }
  }
  /**
   * A number that follows `target` like a spring: call it every frame and use what it returns. When `target`
   * changes, the value travels there over about `ms` milliseconds; `bounce` (0 … 1) makes it overshoot and settle.
   * Frames keep coming until it rests, and it advances once per frame however often draw runs.
   *
   * It returns a whole number, so nothing is allocated: pick units whole numbers resolve, such as pixels, 0 … 255
   * for alpha() or color(), or 0 … 1000 for a fraction. `key` names the spring from frame to frame (a whole number
   * below 2^30; number them as you number ids). The first frame a key is used, and again after any frame that didn't
   * use it, the value starts at `from` (default: at the target, so nothing moves): pass `from` to animate something
   * in when it appears, e.g. `ui.alpha(ui.spring(key, 255, 200, 0, 0))`.
   */
  spring(key: number, target: number, ms = 250, bounce = 0, from = target): number {
    const i = this.q(key, 0), o = i * 6, f = this.fc, v = this.av, af = this.af;
    if (af[i]! < f - 1) { v[o] = from; v[o + 1] = 0; }
    else if (af[i] !== f) { this.B[14] = ms; this.B[15] = bounce; this.st(o, target); }
    af[i] = f;
    const x = v[o]!;
    if (x !== target || v[o + 1] !== 0) this.A = 1;
    return x < 0 ? 0 - ((.5 - x) | 0) : (x + .5) | 0;
  }
  /**
   * Makes interactive node `id` draggable; call it every frame the node is drawn. Returns 1 while it is being
   * dragged (pressed and moved more than 4 px; dragX/dragY say how far), 2 on the frame it is dropped, else 0. A
   * drag never clicks, the dragged node stays the hovered one, and a touch that starts on it drags it instead of
   * scrolling. Inside something that scrolls, give it a `holdMs` (250 is usual): a swipe up or down then scrolls,
   * and the finger lifts the node by resting on it that long (drag() returns 1 from that moment) or by moving
   * sideways, which is no scroll. Where nothing can scroll, and with a mouse, it drags at once either way.
   */
  drag(id: number, holdMs = 0): number {
    this.hn(id, holdMs);
    return this.dk === id && !this.y ? (this.y = 2) : this.dg === id ? this.dm : 0;
  }
  /**
   * Makes interactive node `id` a toggle and returns what `on` should be now: `on = ui.toggle(id, on)`. A click or
   * tap flips it. Pressing one and sweeping across others sets each of them to what the first became: a run of
   * switches, checkboxes or list rows changes in one gesture. Under a finger, where the page can scroll, a swipe
   * up or down scrolls it: the sweep starts by moving sideways first, or by resting `holdMs` on the first one
   * (which flips at that moment). Call it every frame the node is drawn, and don't act on the node's own click
   * as well.
   */
  toggle(id: number, on: boolean, holdMs = 250): boolean {
    this.hn(id, holdMs | 0x10000 | (on ? 0x20000 : 0));
    for (let m = this.tm, i = this.sp; i--; ) if (m[i] === id) {
      const to = this.pv > 0;
      if (to !== on && !this.y) this.y = 1;   // draw again, so what was drawn before this call shows the change too
      return to;
    }
    return on;
  }

  /**
   * Draws one line of text: Bytes, optionally narrowed to `length` bytes from `offset` (byte counts, not characters:
   * "é" is 2 bytes, "♥" 3). There is no wrapping, "\n" is not a line break and "\t" has no width; to wrap, break
   * lines yourself with measure(). Never interactive; wrap it in an interactive row() to make it clickable.
   */
  text(text: Bytes, style: Style = S_DEF, offset = 0, length?: number) {
    // n() inlined: text is the most common node, and it is never interactive.
    const idx = this.N; if (idx >= this.T.length) this.gN();
    this.N = idx + 1; const p = idx << 4, ni = this.I, parent = this.P, last = ni[parent + 3]!;
    ni[p] = 3 | (style << 8); ni[p + 4] = 0;
    this.setText(p, text, offset, length);
    if (!last) ni[parent + 2] = p; else ni[last + 4] = p; ni[parent + 3] = p;
  }

  /** Draws row `row` of a text column (such as a TextColumn), e.g. one table cell. */
  cell(column: ByteColumn, row: number, style: Style = S_DEF) {
    this.text(column.data, style, column.offset(row), column.length(row));
  }

  /**
   * Draws a button; returns true on the frame it was clicked. Without an id (or with AUTO) the Ui assigns one.
   * `offset`/`length` narrow `label` to part of its bytes. The label is always centred; for a left- or right-aligned
   * clickable label, use an interactive row(style, id) holding text().
   */
  button(label: Bytes, style: Style, flags?: Flags): boolean;
  button(id: number, label: Bytes, style: Style, flags?: Flags, offset?: number, length?: number): boolean;
  button(id: number | Bytes, label: Bytes | Style, style?: Style | Flags, flags: Flags = 0, offset = 0, length?: number): boolean {
    if (typeof id !== "number") return this.button(AUTO, id, label as Style, style as Flags | undefined);
    if (id === AUTO) id = AUTO_BASE + this.ai++;
    const p = this.n(4, style as Style, id, flags as number);
    if (p >= 0) this.setText(p, label as Bytes, offset, length);
    return this.j(id, flags as number);
  }

  /**
   * Draws a filled box of `width` × `height` (e.g. a chart bar, or a placeholder whose hitRect() positions a DOM
   * element); interactive when `id` is non-zero (or AUTO). A negative width or height comes from the style (its
   * fixed size, else twice its padding); a GROW style still grows.
   */
  bar(width: number, height: number, style: Style, id = 0, flags: Flags = 0): boolean {
    if (id === AUTO) id = AUTO_BASE + this.ai++;
    const p = this.n(2, style, id, flags as number);
    if (p >= 0) { this.F[p + 10] = width; this.F[p + 11] = height; }
    return this.j(id, flags as number);
  }

  /**
   * Draws a box of `width` × `height` at (x, y) from the innermost open container's corner, outside its layout:
   * a one-call place() for a particle, a caret, a marker. It takes no space and moves with the container's scroll.
   */
  sprite(x: number, y: number, width: number, height: number, style: Style) {
    const p = this.n(2, style, 0, 8), nf = this.F;
    nf[p + 5] = x; nf[p + 6] = y; nf[p + 10] = width; nf[p + 11] = height; this.L = 0;
  }

  /**
   * Draws the visible window of a list: calls `drawRow(slot, index, ui)` for up to `count` items starting at `first`
   * (clamped to `total`). `slot` counts from 0 on screen, e.g. for zebra striping and stable row ids. Define
   * drawRow once, outside draw: an arrow function created inside draw allocates every frame.
   * Pass a scroll slot (a one-element Uint32Array, such as a defineStruct field's `slots.x`) instead of a number
   * and the list scrolls itself: wheel and touch-drag movement over its container moves and clamps the slot, one
   * whole row per row height. For pixel-smooth or variable-height content, use a container with scrollSlot(slot).
   */
  vlist(total: number, first: number | Uint32Array, count: number, drawRow: (slot: number, index: number, ui: Ui) => void) {
    total |= 0; count |= 0;
    let start: number;
    if (typeof first === "number") start = first;
    else {
      const max = total > count ? total - count : 0;
      if (first[0]! > max) first[0] = max;
      start = first[0]!;
      if (this.sc < MAX_LISTS) { const i = this.sc++; this.sn[i] = this.P; this.ss[i] = first; this.sm[i] = max; this.sr[i] = this.N << 4; }
    }
    start = start < 0 ? 0 : start > total ? total : start | 0;
    for (let i = 0, n = count < total - start ? count : total - start; i < n; i++) drawRow(i, start + i, this);
  }

  /**
   * Scrolls the innermost self-scrolling container under (x, y) (a vlist given a slot, or scrollSlot(slot)) by `dy`
   * pixels of wheel or drag movement: whole rows for a vlist, pixels otherwise. Returns true when one took the
   * movement (redraw); false when there is none under the pointer or it is already at its end, so the movement can
   * scroll something else.
   */
  wheel(x: number, y: number, dy: number): boolean {
    const nf = this.F;
    for (let i = this.sc; i--; ) {
      const p = this.sn[i]!, left = nf[p + 8]!, top = nf[p + 9]!;
      if (x < left || y < top || x > left + nf[p + 10]! || y > top + nf[p + 11]!) continue;
      const slot = this.ss[i]!, at = slot[0]!, max = this.sm[i]!, r = this.sr[i]!;
      if (dy > 0 ? at >= max : dy < 0 ? at <= 0 : true) { this.wa = 0; return false; }
      // A vlist moves by its first row's height on its main axis; scrollSlot(slot) (r = 0, the root) by the pixel.
      const unit = r ? nf[r + 11 - (this.I[p]! & 7)]! || WHEEL_PX_PER_ROW : 1;
      const rows = Math.trunc((this.wa += dy) / unit), next = at + rows;
      this.wa -= rows * unit;
      slot[0] = next < 0 ? 0 : next > max ? max : next;
      return true;
    }
    return false;
  }

  /**
   * The width in CSS pixels of `text` (optionally `length` bytes from `offset`) in font `font`, kerned, excluding the
   * style's padding. Usually fractional: round with `(x + .5) | 0` before passing it on in hot code. Without a DOM
   * (Node), every glyph is 0.6 × the font size wide, so results are deterministic but not the browser's.
   */
  measure(font: number, text: Bytes, offset = 0, length?: number): number {
    const n = length === undefined ? text.length - offset : length;
    if (n <= 0) return 0;
    const data = text instanceof Uint8Array ? text : text.data, start = text instanceof Uint8Array ? offset : offset + (text.offset ?? 0);
    return this.a.measureUtf8(font, data, start, n);
  }

  /** Line height of `font` in CSS pixels: FontSpec.lineHeight if set, else a whole number derived from the font's metrics. */
  lineHeight(font: number) { return this.a.lh[font] ?? 0; }

  /**
   * Builds, lays out and encodes one frame of `width` × `height` CSS pixels by calling `draw`. When the pointer
   * clicked something, `draw` runs twice so the click's effects show in the same frame. Returns the quad count.
   * Throws if `draw` throws, leaves a row()/col() open, calls end() too often, or nests deeper than 32; the click is
   * still consumed and the previous frame's quads stay, so the next frame starts clean.
   * `now` is the frame's time in milliseconds, which springs and `dt` advance by; left out, each frame is 16.67 ms
   * after the one before (so headless frames animate the same way every run).
   */
  frame(width: number, height: number, dpr: number, draw: (ui: Ui) => void, now?: number): number {
    // `+now` keeps the time a float in both branches (a default parameter would box it, 16 bytes a frame).
    const b = this.B, t = now === undefined ? b[7]! + 16.67 : +now, dt = t - b[7]!;
    b[7] = t; b[8] = b[13] = (dt > 100 || dt < 0 ? 16.67 : dt) * b[19]!; b[16] = this.A = 0; this.fc++;
    if (this.ac > this.ak.length >> 1) this.gA();
    this.W = width; this.G = height; this.z(dpr);
    try { this.w(draw); } finally { this.k = this.dk = this.sp = 0; }
    // Draw again after a click or drop, or after the atlas gained characters (so draw's measure() calls see them).
    if (this.m() || this.y) { b[8] = 0; this.w(draw); }
    this.l(); if (this.m()) this.l();
    for (let tries = 0; tries < 4; tries++) {
      this.oQ = 0; this.R(width, height);
      if (this.m()) continue;
      if (!this.oQ) break;
      this.gQ();
    }
    return this.Q;
  }

  /** Rebuilds the atlas with the characters text used that had no glyph; 1 if it did. */
  private m() {
    const a = this.a; if (!a.mx) return 0;
    this.a = FontAtlas.create(a.fs, a.d, a.xs + a.mx); this.V++; return 1;
  }

  /** Runs `draw` to build the node tree, starting from an empty root, and checks row()/col()/end() balance. */
  private w(draw: (ui: Ui) => void) {
    // Reset the root (node 0): no children, the root style.
    this.B[16] = 0; this.N = this.e = this.L = 1; this.P = this.M = this.y = this.lb = this.ai = this.sc = this.mn = this.dn = this.pd = this.I[2] = this.I[3] = this.I[4] = this.S[0] = this.F[7] = 0;
    this.I[0] = this.r << 8;
    draw(this);
    const open = this.e - 1, errors = this.lb;
    this.e = this.P = this.M = 0;
    if (open || errors) {
      throw Error(errors & LAYOUT_TOO_DEEP ? `Ui: row()/col() nested deeper than ${MAX_DEPTH - 1} levels`
        : errors & LAYOUT_UNDERFLOW ? "Ui: end() called with no open row()/col()"
        : `Ui: draw() left ${open} row()/col() open; close each with end()`);
    }
  }

  /** Measure pass, children before parents (reverse build order): sets each node's width and height (slots 10, 11). */
  private l() {
    const { a: at, F: nf, I: ni, T: tB, mo } = this, lh = at.lh, mono = at.ma, sF = sf, sI = si;
    // mc/nx: the last modifier not yet passed, and its node (modifiers are in node order; this loop runs backwards).
    let mc = this.mn - 6, nx = mc < 0 ? -1 : mo[mc]!;
    for (let i = this.N; i--; ) {
      const no = i << 4, m = ni[no]!, kind = m & 7, so = (m >>> 4) & ~15, sw = sF[so]!, sh = sF[so + 1]!;
      if (kind >= 3) {
        const sm = sI[so + 5]!, f = (sm >>> 4) & 255;
        // Fixed-width, start-aligned text never needs its own width.
        if (sw > 0 && kind === 3 && !(sm & 3)) nf[no + 10] = sw;
        else {
          const len = ni[no + 6]!;
          if (len > 0) {
            const b = tB[i]!, off = ni[no + 5]!, end = (off + len) | 0, ma = mono[f]!;
            // Monospace fonts measure printable ASCII (32–127) as length × advance; anything else goes to the atlas.
            let bad = ma > 0 ? 0 : -1;
            if (!bad) for (let j = off; j < end; j++) { const c = b[j]!; bad |= (c - 32) | (127 - c); }
            if (bad >= 0) nf[no + 7] = len * ma; else at.mi(f, b, off, len, nf, no + 7);
          } else nf[no + 7] = 0;
          nf[no + 10] = sw > 0 ? sw : nf[no + 7]! + sF[so + 2]! * 2;
        }
        nf[no + 11] = sh > 0 ? sh : lh[f]! + sF[so + 3]! * 2;
      } else if (kind === 2) {
        if (nf[no + 10]! < 0) nf[no + 10] = sw > 0 ? sw : sF[so + 2]! * 2;
        if (nf[no + 11]! < 0) nf[no + 11] = sh > 0 ? sh : sF[so + 3]! * 2;
      } else {
        // A container: `kind` is its axis (0 col stacks on y, 1 row on x), so the main-axis size slot is 11 - kind and
        // the cross-axis one 10 + kind; style slots and grow bits flip the same way.
        const mainSize = 11 - kind, crossSize = 10 + kind, growMain = 0x4000 >> kind, growCross = 0x2000 << kind;
        let sum = 0, maxCross = 0, kids = 0, growKids = 0, fixedMain = 0, crossGrow = 0;
        for (let co = ni[no + 2]!; co; co = ni[co + 4]!) {
          const cMeta = ni[co]!; if (cMeta & 64) continue;
          const cm = nf[co + mainSize]!, cc = nf[co + crossSize]!, csm = sI[((cMeta >>> 4) & ~15) + 5]!;
          kids++; sum += cm; if (cc > maxCross) maxCross = cc;
          if (csm & growMain) growKids++; else fixedMain += cm;
          if (csm & growCross) crossGrow = 1;
        }
        ni[no + 12] = kids; ni[no + 13] = growKids; nf[no + 14] = fixedMain; ni[no + 15] = crossGrow;
        const total = sum + (kids > 1 ? sF[so + 4]! * (kids - 1) : 0), styleMain = sF[so + 1 - kind]!, styleCross = sF[so + kind]!;
        nf[no + mainSize] = styleMain > 0 ? styleMain : total + sF[so + 3 - kind]! * 2;
        nf[no + crossSize] = styleCross > 0 ? styleCross : maxCross + sF[so + 2 + kind]! * 2;
      }
      for (; no <= nx; nx = (mc -= 6) < 0 ? -1 : mo[mc]!) {
        // size(): replaces what the style and content gave.
        if (mo[mc + 1] === 4) { if (mo[mc + 2]! >= 0) nf[no + 10] = mo[mc + 2]!; if (mo[mc + 3]! >= 0) nf[no + 11] = mo[mc + 3]!; }
      }
    }
  }

  /**
   * Slow-path glyph encoding for bytes [j, end) of `b` in font `f`: UTF-8, kerning, subpixel positions. Continues
   * from the pen state in B and returns the next quad offset.
   */
  private E(b: Uint8Array, j: number, end: number, f: number, tag: number, qO: number): number {
    const { a: at, f: qf, u: qi, B: hb } = this, g = at.g, gu = at.gu, fontBase = at.fo[f]!, kern = at.kern;
    // Glyph records are 8 slots per (code point, subpixel phase); a font has 2^shift phases per pixel.
    const shift = at.sh[f]!, kernBase = at.kernBase[f]!, inv = at.id, maxQ = qf.length, codeShift = shift + 3;
    const phases = 1 << shift, phaseMask = phases - 1;
    let pen = hb[4]!, prev = -1;
    const lineY = hb[5]!, color = hb[6]! | 0;
    for (; j < end; ) {
      const c = b[j]!; let cp: number;
      if (c < 128) { cp = c; j++; } else { const d = at.dc(b, j, end); cp = d >>> 3; j += d & 7; }
      // Kerning pairs cover printable ASCII only (96 × 96).
      if (kernBase >= 0 && prev > 31 && prev < 128 && cp > 31 && cp < 128) pen += kern[kernBase + (prev - 32) * 96 + cp - 32]!;
      prev = cp;
      const scaled = pen * phases, q = scaled >= 0 ? (scaled + .5) | 0 : Math.round(scaled);
      const gi = fontBase + (cp << codeShift) + ((q & phaseMask) << 3), h = g[gi + 4]!;
      if (h > 0) {
        if (qO < maxQ) {
          qf[qO + 3] = h; qf[qO + 2] = g[gi + 3]!; qf[qO + 1] = lineY + g[gi + 2]!; qf[qO] = ((q >> shift) + g[gi + 1]!) * inv;
          qi[qO + 7] = tag; qi[qO + 5] = gu[gi + 5]!; qi[qO + 4] = color; qO += 8;
        } else this.oQ = 1;
      }
      pen += g[gi]!;
    }
    return qO;
  }

  /** Layout + encode pass, parents before children: positions each node's children, then emits its quads. */
  private R(vw: number, vh: number) {
    const { a: at, F: nf, I: ni, f: qf, u: qi, f6: q6, c: cl, T: tB, v: hovered, p: pressed, N: count, B: hb } = this;
    const ag = at.g, fo = at.fo, fast = at.ff, lh = at.lh, maxQ = qf.length, dpr = at.d, inv = at.id, sF = sf, sI = si, sX = sx;
    const { mo, mn, as: fades, fc: frameNo } = this;
    // Raised subtrees are skipped where they stand and encoded afterwards, one layer each: [lo, hi) is the range of
    // nodes being encoded, layer -1 the tree itself.
    let raised = this.rl, layers = 0, layer = -1, lo = 0, hi = count;
    let hf = this.H, hId = this.D, qO = 0, hitCount = 0, clipCount = 1, xMin = 1e9, yMin = 1e9, xMax = -1e9, yMax = -1e9;
    // Modifiers: mc is the next one (they are in node order); al the opacity in force (0 … 256) until node fadeEnd,
    // with the scopes around it stacked in `fades`; ev the next node at which either changes.
    let mc = 0, sp = 0, al = 256, fadeEnd = 1e9, ev = mn ? mo[0]! : 1e9;
    // The fast glyph path's template (W/H, colour/atlas, radius/tag as three Float64 words) and what it was built for.
    let lastFont = -1, lastColor = 0, lastTag = 0, w1 = 0, w2 = 0, w3 = 0;
    // The root fills the viewport, and clip rect 0 (x, y, w, h) is the viewport.
    nf[8] = nf[9] = cl[0] = cl[1] = 0; nf[10] = cl[2] = vw; nf[11] = cl[3] = vh;

    for (;;) {
    for (let i = lo; i < hi; i++) {
      const no = i << 4, meta = ni[no]!, kind = meta & 7, flags = (meta >>> 3) & 7;
      const so = (meta >>> 4) & 0xffff0, sm = sI[so + 5]!;
      let clip = meta >>> 24, x = nf[no + 8]!, y = nf[no + 9]!, ovr = 0;
      const w = nf[no + 10]!, h = nf[no + 11]!;
      if (no >= ev) {
        let skipTo = 0;
        for (; no >= fadeEnd; fadeEnd = fades[sp + 1]!) al = fades[sp -= 2]!;
        for (; mc < mn && mo[mc] === no; mc += 6) {
          const type = mo[mc + 1]!, a = mo[mc + 2]!, b = mo[mc + 3]!;
          if (!type || type > 4) {
            // alpha() and raise() cover this node's subtree; its end is found by following last children down.
            let last = no; while ((ni[last]! & 7) < 2 && ni[last + 3]) last = ni[last + 3]!;
            if (!type) { if (sp < 70) { fades[sp] = al; fades[sp + 1] = fadeEnd; sp += 2; al = (al * a / 255 + .5) | 0; fadeEnd = last + 16; } }
            else if (layer < 0) {
              // raise(): remember the subtree and go on after it. Inside a layer, it is already on top.
              const r = layers++ << 2;
              if (r === raised.length) { raised = new I32(r << 1); raised.set(this.rl); this.rl = raised; }
              raised[r] = no; raised[r + 1] = skipTo = last + 16; raised[r + 2] = al; raised[r + 3] = mc + 6;
              break;
            }
          } else if (type < 2) { nf[no + 8] = x += a; nf[no + 9] = y += b; }
          else if (type < 3) ovr = (a << 16) | b;
          else if (type < 4) {
            // glide(): the offset from the laid-out position springs to 0. Positions are kept relative to the
            // parent's content (its scroll added back), so scrolling and a moving parent don't start a glide.
            const scrolled = nf[b + 7]!, col = (ni[b]! & 7) < 1;
            const rx = x - nf[b + 8]! + (col ? 0 : scrolled), ry = y - nf[b + 9]! + (col ? scrolled : 0);
            const e = this.q(a, 1), o = e * 6, v = this.av, used = this.af, t = this.B;
            if (used[e]! < frameNo - 1) v[o] = v[o + 1] = v[o + 2] = v[o + 3] = 0;
            else if (used[e] !== frameNo) {
              // Where it was drawn last frame, seen from where it is laid out now.
              v[o] = v[o]! + v[o + 4]! - rx; v[o + 2] = v[o + 2]! + v[o + 5]! - ry;
              t[14] = mo[mc + 4]!; t[15] = mo[mc + 5]!; this.st(o, 0); this.st(o + 2, 0);
            }
            used[e] = frameNo; v[o + 4] = rx; v[o + 5] = ry;
            if (v[o] || v[o + 1] || v[o + 2] || v[o + 3]) this.A = 1;
            nf[no + 8] = x += v[o]!; nf[no + 9] = y += v[o + 2]!;
          }
        }
        if (skipTo) { i = (skipTo >> 4) - 1; while (mc < mn && mo[mc]! < skipTo) mc += 6; }
        ev = mc < mn && mo[mc]! < fadeEnd ? mo[mc]! : fadeEnd;
        if (skipTo) continue;
      }
      let drawY = y, isHovered = false, isPressed = false, disabled = 0, selected = 0;
      if (flags) {
        disabled = flags & 1; selected = flags & 2;
        if (!disabled && (flags & 4) && al) {
          const id = ni[no + 1]! >>> 0;
          isHovered = hovered === id; if ((isPressed = pressed === id)) drawY = y + 1;
          // Only the visible part takes clicks: clip the box to the inherited clip rect (content scrolled or
          // overflowing out of a clip container can't sit on top of what is drawn there).
          const cp = clip << 2, cx = cl[cp]!, cy = cl[cp + 1]!, cr = cx + cl[cp + 2]!, cb = cy + cl[cp + 3]!;
          const x1 = x > cx ? x : cx, y1 = y > cy ? y : cy, x2 = x + w < cr ? x + w : cr, y2 = y + h < cb ? y + h : cb;
          if (x2 >= x1 && y2 >= y1) {
            if (hitCount === hId.length) {
              const nh = new F32((hitCount + 8) << 3), nd = new U32((hitCount + 8) << 1);
              nh.set(hf); nd.set(hId); this.H = hf = nh; this.D = hId = nd;
            }
            const ho = hitCount << 2;
            hId[hitCount++] = id; hf[ho + 3] = y2; hf[ho + 2] = x2; hf[ho + 1] = y1; hf[ho] = x1;
            if (x1 < xMin) xMin = x1; if (y1 < yMin) yMin = y1; if (x2 > xMax) xMax = x2; if (y2 > yMax) yMax = y2;
          }
        }
      }

      if ((sm & 0x19000) || ovr) {
        const outer = clip;
        if ((sm & 0x1000) && clipCount < MAX_CLIPS) {
          // New clip rect: this box intersected with the current one.
          const p = clip << 2, cx = cl[p]!, cy = cl[p + 1]!, rx = cx + cl[p + 2]!, ry = cy + cl[p + 3]!;
          const x1 = x > cx ? x : cx, y1 = y > cy ? y : cy, x2 = x + w < rx ? x + w : rx, y2 = y + h < ry ? y + h : ry, nc = (clip = clipCount++) << 2;
          cl[nc] = x1; cl[nc + 1] = y1; cl[nc + 2] = x2 > x1 ? x2 - x1 : 0; cl[nc + 3] = y2 > y1 ? y2 - y1 : 0;
        }
        if (al && ((sm & 0x18000) || (ovr && kind !== 3))) {
          // Colours stay integers from array to array. One that meets a boolean on the way (`pressed && colour`) is
          // boxed: half of all colours don't fit the 31-bit small integers of V8 in Chrome (in Node they do).
          let bg = ovr && kind !== 3 ? ovr : sI[so + 7]!, border = sI[so + 11]!, radiusBorder = sI[so + 6]!, tag = clip << 1;
          // A gradient's end colour travels in the border colour slot, without a border width.
          if (sm & 0x20000) { border = sX[so >> 2]!; radiusBorder &= 0xffff; tag |= 0x400; }
          if (flags) {
            const hot = isHovered && !selected ? 1 : 0;
            const pressedBg = isPressed ? sI[so + 9]! : 0, selectedBg = selected ? sI[so + 10]! : 0, hoverBg = hot ? sI[so + 8]! : 0;
            bg = pressedBg ? pressedBg : selectedBg ? selectedBg : hoverBg ? hoverBg : bg;
            if (!(tag & 0x400)) {
              const selectedBorder = selected ? sI[so + 13]! : 0, hoverBorder = hot ? sI[so + 12]! : 0;
              border = selectedBorder ? selectedBorder : hoverBorder ? hoverBorder : border;
            }
            if (disabled) { bg = dim(bg); border = dim(border); }
          }
          if (al < 256) { bg = fade(bg, al); border = fade(border, al); }
          if (sm & 0x10000) {
            // The shadow: a quad `blur` larger on each side, under the box and outside the box's own clip.
            const shadow = sX[(so >> 2) + 2]!, blur = shadow & 255;
            if (qO < maxQ) {
              qf[qO + 3] = h + blur * 2; qf[qO + 2] = w + blur * 2; qf[qO + 1] = drawY - blur + (shadow >> 8); qf[qO] = x - blur;
              qi[qO + 7] = (outer << 1) | 0x200; qi[qO + 6] = (radiusBorder & 0xffff) | (blur << 18); qi[qO + 5] = 0;
              qi[qO + 4] = fade(sX[(so >> 2) + 1]!, al); qO += 8;
            } else this.oQ = 1;
          }
          if (bg || (border && (tag & 0x400 || radiusBorder >>> 16))) {
            if (qO < maxQ) {
              qf[qO + 3] = h; qf[qO + 2] = w; qf[qO + 1] = drawY; qf[qO] = x;
              qi[qO + 7] = tag; qi[qO + 6] = radiusBorder; qi[qO + 5] = border; qi[qO + 4] = bg; qO += 8;
            } else this.oQ = 1;
          }
        }
      }

      if (kind >= 3) {
        const len = ni[no + 6]!;
        if (len > 0) {
          const b = tB[i]!, tOff = ni[no + 5]!, tEnd = tOff + len, f = (sm >>> 4) & 255;
          const align = kind === 4 ? 1 : (sm & 3);
          let color = ovr && kind === 3 ? ovr : sI[so + 14]!;
          if (flags) { if (selected && sI[so + 15]!) color = sI[so + 15]!; if (disabled) color = dim(color); }
          if (al < 256) { if (!al) continue; color = fade(color, al); }
          const tx = x + (align
            ? (align === 1 ? (w - nf[no + 7]!) * .5 : w - nf[no + 7]! - sF[so + 2]!)
            : sF[so + 2]!);
          // Skip text wholly outside its clip rect (the GPU would clip every glyph); a line height of margin covers
          // overhangs. Sideways-scrolled code and off-screen rows cost no quads.
          const lf = lh[f]!, cp = clip << 2, cx = cl[cp]!, cy = cl[cp + 1]!, top = drawY + (h - lf) * .5;
          if (tx + nf[no + 7]! + lf < cx || tx - lf > cx + cl[cp + 2]! || top + lf * 2 < cy || top - lf > cy + cl[cp + 3]!) continue;
          // Glyph y is snapped to whole device pixels.
          const tag = QUAD_GLYPH | (clip << 1), ly = top * dpr, lyC = (ly >= 0 ? (ly + .5) | 0 : Math.round(ly) | 0) * inv;
          let pen = tx * dpr + .5;
          // Fast path for "fast" fonts (the canvas-less fallback: one box glyph for all printable ASCII) when the text is
          // all visible ASCII (33–127): every quad is the same template, so only x and y are written per glyph.
          if (fast[f] && pen >= .5) {
            let o2 = qO >> 1; const oEnd = o2 + (len << 2);
            if (oEnd <= q6.length) {
              let bad = 0;
              for (let j = tOff; j < tEnd; j++) { const c = b[j]!; bad |= (c - 33) | (127 - c); }
              if (bad >= 0) {
                const g0 = fo[f]! + 264, adv = ag[g0]!, gy = lyC + ag[g0 + 2]!;
                if (f !== lastFont || color !== lastColor || tag !== lastTag) {
                  lastFont = f; lastColor = color; lastTag = tag;
                  qf[qO + 2] = ag[g0 + 3]!; qf[qO + 3] = ag[g0 + 4]!;
                  qi[qO + 4] = color; qi[qO + 5] = qi[qO + 6] = 0; qi[qO + 7] = tag;
                  w1 = q6[o2 + 1]!; w2 = q6[o2 + 2]!; w3 = q6[o2 + 3]!;
                }
                for (; o2 < oEnd; o2 += 4, qO += 8, pen += adv) {
                  q6[o2 + 3] = w3; q6[o2 + 2] = w2; q6[o2 + 1] = w1;
                  qf[qO + 1] = gy; qf[qO] = (pen | 0) * inv;
                }
                continue;
              }
            }
          }
          hb[4] = pen - .5; hb[5] = lyC; hb[6] = color; qO = this.E(b, tOff, tEnd, f, tag, qO);
        }
        continue;
      }

      if (kind === 2 || !ni[no + 2]) continue;
      // A container: lay out the children along `kind`'s axis (see l() and the slot table at the top).
      const kids = ni[no + 12]!, align = sm & 3, justify = (sm >>> 2) & 3, growKids = ni[no + 13]!, crossGrow = ni[no + 15]!;
      const gap = sF[so + 4]!, clipBits = clip << 24, alignFactor = align * .5;
      const mainPos = 9 - kind, crossPos = 8 + kind, mainSize = mainPos + 2, crossSize = crossPos + 2; // size = position + 2
      const padMain = sF[so + 3 - kind]!, padCross = sF[so + 2 + kind]!, crossStart = nf[no + crossPos]! + padCross;
      let innerMain = nf[no + mainSize]! - padMain * 2, innerCross = nf[no + crossSize]! - padCross * 2;
      if (innerMain < 0) innerMain = 0; if (innerCross < 0) innerCross = 0;
      const fixedMain = nf[no + 14]! + (kids > 1 ? gap * (kids - 1) : 0);
      let free = innerMain - fixedMain; if (free < 0) free = 0;
      if (meta & 128) {
        // scrollSlot(slot): clamp the slot to the overflow, now that the container's size is known.
        const over = fixedMain - innerMain, max = over > 0 ? Math.ceil(over) : 0;
        for (let s = this.sc; s--; ) {
          if (this.sn[s] !== no) continue;
          const slot = this.ss[s]!; if (slot[0]! > max) slot[0] = max;
          this.sm[s] = max; nf[no + 7] = slot[0]!; break;
        }
      }
      // Free space goes to GROW children; without any, BETWEEN (3) spreads it into the gaps and CENTER/END shift the start.
      const growSize = growKids ? free / growKids : 0, step = !growKids && justify === 3 && kids > 1 ? gap + free / (kids - 1) : gap;
      const scrolled = nf[no + 7]!;
      let cur = nf[no + mainPos]! + padMain + (growKids || justify > 2 ? 0 : free * justify * .5) - scrolled;

      for (let co = ni[no + 2]!; co; co = ni[co + 4]!) {
        const childMeta = ni[co]!;
        if (clipBits) ni[co] = (childMeta & 0x00ffffff) | clipBits; // children inherit the clip
        if (childMeta & 64) {
          // place(): at its x/y from this box's corner, moved by the scroll; GROW fills this box.
          const csm = sI[((childMeta >>> 4) & 0xffff0) + 5]!;
          nf[co + 8] = nf[no + 8]! + nf[co + 5]! - (kind ? scrolled : 0); nf[co + 9] = nf[no + 9]! + nf[co + 6]! - (kind ? 0 : scrolled);
          if (csm & 0x2000) nf[co + 10] = nf[no + 10]!;
          if (csm & 0x4000) nf[co + 11] = nf[no + 11]!;
          continue;
        }
        let cm = nf[co + mainSize]!, cc = align === 3 ? innerCross : nf[co + crossSize]!;
        if (growKids || crossGrow) {
          const csm = sI[((childMeta >>> 4) & 0xffff0) + 5]!;
          if (growKids && (csm & (0x4000 >> kind))) nf[co + mainSize] = cm = growSize;
          if (crossGrow && (csm & (0x2000 << kind))) cc = innerCross;
        }
        nf[co + crossSize] = cc; nf[co + mainPos] = cur; nf[co + crossPos] = crossStart + (innerCross - cc) * alignFactor;
        cur += cm + step;
      }
    }
      // The next raised subtree: from its first node, with the opacity it had, clipped only by the viewport.
      if (++layer >= layers) break;
      const r = layer << 2;
      lo = raised[r]! >> 4; hi = raised[r + 1]! >> 4; al = raised[r + 2]!; mc = raised[r + 3]!; sp = 0; fadeEnd = 1e9;
      ni[raised[r]!]! &= 0xffffff; ev = raised[r]!;
    }

    this.Q = qO >>> 3; this.C = hitCount; this.K = clipCount; this.x = this.p2 = -1;
    if (hitCount) { hb[0] = xMin; hb[1] = yMin; hb[2] = xMax; hb[3] = yMax; }
  }
}

/**
 * Replaces the Ui's fonts at runtime, e.g. `setFonts(ui, base.map(f => ({ ...f, size: f.size * scale })))` to
 * scale text. Rebuilds the font atlas (milliseconds per font), so call it on a change, not every frame, then redraw.
 * Styles keep their font indexes. `extraChars` defaults to the characters the atlas has already.
 */
export function setFonts(ui: Ui, fonts: readonly FontSpec[], extraChars?: string): void {
  const n = ui[UI_INTERNAL], a = n.a;
  n.a = FontAtlas.create(fonts, a.d, extraChars ?? a.xs + a.mx); n.V++;
}

/**
 * Word-wraps `text` (optionally `length` bytes from `offset`) in font `font` to `width` CSS pixels. Writes each
 * line's end offset to `out`: line i is the bytes from out[i - 1] (or `offset`) to out[i], ready for
 * `ui.text(text, style, start, end - start)`. Lines break after spaces and "\n", which stay at the end of their
 * line and draw nothing; a word wider than `width` breaks between characters. Returns the line count, which may
 * exceed out.length (only that many are written), so a first call can size the array.
 */
export function breakLines(ui: Ui, font: number, text: Bytes, width: number, out: Uint32Array, offset = 0, length?: number): number {
  const a = ui[UI_INTERNAL].a, raw = text instanceof Uint8Array, b = raw ? text : text.data, base = raw ? 0 : text.offset ?? 0;
  const adv = a.advances, ab = font * a.stride, kb = a.kernBase[font]!, kern = a.kern, max = width * a.d, cap = out.length;
  const end = base + offset + (length ?? text.length - offset);
  // ls: line start, brk: just after the line's last space; w: line width, word: width since that space (device px).
  let n = 0, ls = base + offset, brk = ls, w = 0, word = 0, prev = -1;
  for (let i = ls; i < end; ) {
    const s = i; let c = b[i]!;
    if (c < 128) i++; else { const d = a.dc(b, i, end); c = d >>> 3; i += d & 7; }
    let cw = adv[ab + c]!;
    if (kb >= 0 && prev > 31 && prev < 128 && c > 31 && c < 128) cw += kern[kb + (prev - 32) * 96 + c - 32]!;
    prev = c;
    if (c === 10) { if (n < cap) out[n] = i - base; n++; ls = brk = i; w = word = prev = 0; continue; }
    if (c === 32) { w += cw; word = 0; brk = i; continue; }
    if (w + cw > max && s > ls) {
      if (brk > ls) { if (n < cap) out[n] = brk - base; n++; ls = brk; w = word; }
      else { if (n < cap) out[n] = s - base; n++; ls = brk = s; w = word = 0; }
    }
    w += cw; word += cw;
  }
  if (ls < end || !n) { if (n < cap) out[n] = end - base; n++; }
  return n;
}