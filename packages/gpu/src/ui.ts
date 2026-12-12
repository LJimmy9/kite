import { Arena, KeyMap, alias, decodeUtf8, encodeUtf8Into, staticBytes, type ByteColumn, type Bytes } from "@kite/mem";
import { FontAtlas, type FontSpec } from "./font.ts";
import { MAX_CLIPS, QUAD_GLYPH, packRadiusBorder } from "./quad.ts";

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
  /** Padding in pixels on every side; `padX` (left and right) and `padY` (top and bottom) each override it. */
  readonly pad?: number; readonly padX?: number; readonly padY?: number;
  /** Space between children (may be negative, to overlap them). */ readonly gap?: number;
  /** Cross-axis alignment of children (START, CENTER, END, STRETCH); for text, its horizontal alignment. */ readonly align?: number;
  /** Main-axis distribution of children (START, CENTER, END, BETWEEN). */ readonly justify?: number;
  /** Index into the `fonts` given to Ui/mount. */ readonly font?: number;
  /** Clip children to this node's box. */ readonly clip?: boolean;
  /** `false`: text in this style can't be selected (an icon, a decoration). Text is selectable otherwise; a button's label never is. */
  readonly select?: boolean;
  /** 1 … 6: text in this style is a heading of that level to a screen reader. */ readonly heading?: number;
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
   * Starting capacities: nodes (each row/col/text/button/bar is one; default 256) and quads (each glyph and painted
   * box is one; default 2048). All a Ui holds is carved out of one `@kite/mem` Arena. A frame that has no room in it
   * is built again in a larger one (allocating once), so size them for your largest frame to keep steady state
   * allocation-free. Clip containers are capped at 256 per frame; further `clip` styles are ignored.
   */
  readonly maxNodes?: number; readonly maxQuads?: number;
  readonly rootStyle?: Style;
  /**
   * The colour behind selected text (default 0x3b82f670; opaque, of a finger's handles on it), of the ring around
   * the node the keyboard is on (0x93c5fdff), and of the thumb that shows, along the far edge of what scrolls
   * itself, where it has been scrolled to, and can be dragged there (0x80808099; 0 for none).
   */
  readonly selection?: number; readonly focusRing?: number; readonly scrollbar?: number;
}
export interface UiInternal {
  /**
   * `ar`: the Arena all of the Ui is in, until it is outgrown (V says when). `f`: the quads in it. `un`: what a
   * renderer keeps of the uniforms it last sent (the frame's width, height and device pixel ratio), with the clip
   * rects next after it in the Arena, as the shader has them.
   */
  a: FontAtlas; readonly ar: Arena; readonly f: Float32Array; readonly un: Float32Array;
  readonly K: number; V: number; z(dpr: number): void; readonly B: Float64Array;
  /**
   * Set by mount: draws a frame soon (invalidate()). The draggable id under a press (-2: text, a selection's
   * handle; -3: the thumb of what scrolls). `d`: the pointer is down.
   */
  Z: (() => void) | null; readonly dg: number; readonly dh: number; readonly d: number; lf(rest?: boolean): boolean; cs(): boolean;
  /**
   * Selects the word (1) or the whole text (2) at the point last hit-tested.
   * `th`: the pointer is a finger, so a selection has a handle at each end, to drag it by. Where they are is in
   * B[22…27]: x, the top of its line and the line's height of the first, then of the last (0: out of sight, -1:
   * under something drawn later that takes presses, a sheet's scrim). `dm`: the pressed node's hold has begun.
   */
  su(unit: number): boolean; th: number; readonly dm: number;
  /**
   * What the last frame showed, for the page's mirror of it (the Tab key, a screen reader, a browser's find): calls
   * `see` for each node that can be pressed and each text, in draw order, with the part of its box that shows in
   * B[0…3] (x1, y1, x2, y2). `state`: 1 disabled, 2 selected, 4 a text, 8 a toggle, 16 one that is on, 32 nothing of
   * it shows, 64 covered by something drawn later (a dialog's scrim), 128 a range() (value, min, max in B[4…6]),
   * from bit 8 a heading's level, 2048 a text inside something pressed (that thing's name already: there to be
   * found, not read out), and from bit 12 a text's font; a text's own place, clipped or not, is in B[4…6]: where
   * its glyphs start, its top and its height. `hash` is of its name, which nm(node) reads. `sy`: what say() was
   * last given.
   */
  sem(see: (node: number, id: number, state: number, hash: number) => void): void; nm(node: number): string; sy: string;
  /**
   * The containers that scroll themselves, as the last frame had them: how many, the slot of each, the one around
   * node `no` among the first `i` (-1: none), and sl(i), which leaves the box of container `i` in B[0…3] (x, y,
   * width, height), whether it scrolls down, not across, in B[4] and how far it can in B[5], and returns the one it
   * is in itself (-1: none; -2: `i` is a list(), which scrolls by the row and is none of these).
   */
  readonly sc: number; readonly ss: Uint32Array[]; sa(no: number, i: number): number; sl(i: number): number;
}
export const UI_INTERNAL: unique symbol = Symbol("UiInternal");

const F32 = Float32Array, F64 = Float64Array, I32 = Int32Array, U32 = Uint32Array, EMPTY = staticBytes("");
const MAX_DEPTH = 32, LAYOUT_UNDERFLOW = 1, LAYOUT_TOO_DEEP = 2;
/** AUTO ids start here, above any id an app picks, and stay small integers for V8 (below 2^30). */
const AUTO_BASE = 1 << 29;
/** What is pressed while a press on text may become a selection: no node's id. */
const TEXT = -2, THUMB = -3;
// A word, as browsers have it: letters, digits, "_" and what lies beyond ASCII other than punctuation and symbols
// (the Latin-1 ones, U+2000…2BFF, U+3000…303F and past U+FFFF: “ ” — − · … → 、 and emoji), with the apostrophe
// (' or ’) between two of those (it's) and the "," or "." between two digits (178,648.50). Whether byte `i` of
// `t`, a text from `lo` to `hi`, is in one; `first` is where its character begins.
const dig = (c: number) => c > 47 && c < 58, first = (t: Uint8Array, i: number) => { while ((t[i]! & 0xc0) === 0x80) i--; return i; };
const aln = (t: Uint8Array, i: number) => { const c = t[i]!, d = t[i + 1]!; return c > 127 ? !(c === 0xc2 || c > 0xef || (c === 0xe2 && d < 0xb0) || (c === 0xe3 && d === 0x80)) : dig(c) || ((c | 32) > 96 && (c | 32) < 123) || c === 95; };
const inWord = (t: Uint8Array, i: number, lo: number, hi: number) => {
  const c = t[i = first(t, i)]!, curly = c === 0xe2 && t[i + 1] === 0x80 && t[i + 2] === 0x99, r = i + (curly ? 3 : 1);
  return aln(t, i) || (i > lo && r < hi && (c === 39 || curly ? aln(t, first(t, i - 1)) && aln(t, r) : (c === 44 || c === 46) && dig(t[i - 1]!) && dig(t[r]!)));
};
/** A 30-bit hash of `n` bytes of `t` from `o`, continuing from `h`. */
const hash = (h: number, t: Uint8Array, o: number, n: number) => { for (const e = o + n; o < e; o++) h = Math.imul(h ^ t[o]!, 0x1000193); return (h ^ n) & 0x3fffffff; };
/** Scrolling lists tracked per frame (more are drawn but don't scroll themselves); wheel pixels per row. */
const MAX_LISTS = 16, WHEEL_PX_PER_ROW = 32;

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
//   12–15 (text, set by R()): where its glyphs start (x), minus the frame's number if it can be selected, scratch.
// Style records: 16 slots each in sf (Float32) / si (Int32), at offset id × 16.
//    0  w   1  h   2  padX   3  padY   4  gap
//    5  bits: align | justify << 2 | font << 4 | 0x1000 clip | 0x2000 grow w | 0x4000 grow h | 0x8000 paints a rect
//    6  radius | border width << 16 (packRadiusBorder)
//    7  bg   8  hoverBg   9  activeBg   10  selectedBg   11  border   12  hoverBorder   13  selectedBorder
//   14  color   15  selectedColor
//    5  also: 0x40000 `select: false`, heading << 19, 0x10000 has a shadow, 0x20000 has a gradient. Those two live in sx (Int32), 4 slots per style at
//       offset id × 4: gradient end colour, shadow colour, shadow blur | offset y << 8.
// With axis k (0 col, 1 row), a container's main-axis slots are node 11 - k (size) and 9 - k (position), cross-axis
// 10 + k and 8 + k; style main size 1 - k, cross size k, main padding 3 - k, cross padding 2 + k; main grow bit
// 0x4000 >> k, cross grow bit 0x2000 << k.
// Quads: 8 slots each in f/u: x, y, w, h, colour, border colour (glyphs: atlas x | y << 16), radius | border, tag.
//   The tag is clip index << 1 | QUAD_GLYPH, | 0x200 for a shadow (the border slot is its blur) and | 0x400 for a
//   gradient (the border colour slot is its end colour).
// Hit boxes: x1, y1, x2, y2 in H, with the id at the same index in D.
// B (Float64 scratch): 0–3 the box vb() found (x1, y1, x2, y2; 0 alone: the distance ca() found); 4–6 the pen x, line y and colour E() continues from;
//   7 the frame's time, 8 dt as draw sees it (0 on a second draw), 9–10 the pointer (-1: away), 11–12 where the
//   press began, 13 the frame's real dt, 14–15 the duration and bounce st() uses (fractions passed as arguments
//   would be boxed), 16 the time draw asked to be woken at (0: none), 17–18 the point being hit-tested,
//   19 `speed` (as a field, its first fraction would change the field's type and de-optimise every method),
//   20–21 how far the node dropped this frame was dragged, 22–27 the selection's handles (UiInternal.th), 28–29 how far
//   from the selection's end the pointer dragging it was pressed (28: how far into the thumb it holds), 30 when
//   the last scroll's thumb came up (0: it stays; -1: with the frame to come; -2: then, and fading), 31 which
//   of the places it counted find() selected (from 1), 32–35 where the two ends of that went when it was scrolled to.
// Modifiers (mo, Float64): 6 slots each, in node order: node offset, type, then up to four values. Types: 0 alpha
//   (0–255), 1 shift (dx, dy), 2 colour (high and low 16 bits), 3 glide (key, parent offset, ms, bounce), 4 size
//   (w, h), 5 raise, 6 label (start and length of its bytes, which are in ml[modifier index]), 7 range (value, min, max).
// Motion (mt, a KeyMap of key << 1 | 1 for a glide): 7 Float64 per key. spring(): value, velocity. glide(): offset
//   x, velocity x, offset y, velocity y, then the node's last position inside its parent (x, y). The seventh is the
//   frame that last used the key (0: none yet): one not used during a frame starts over.
// Glyph records (FontAtlas): advance, x offset, y offset, w, h, atlas position; 8 slots per (code point, subpixel
// phase).

let stCnt = 0, sf: Float32Array, si: Int32Array, sx: Int32Array;
/** Room for `n` styles: an Arena of their own, with the ones there were copied in. */
const stRoom = (n: number) => {
  const [f, x] = Arena.fit((a) => [a.view(F32, n << 4), a.view(I32, n << 2)] as const);
  if (stCnt) { f.set(sf); x.set(sx); }
  sf = f; si = alias(I32, f); sx = x;
};
stRoom(64);
/**
 * Registers a style and returns its id. Styles are global and permanent: create them once, at startup.
 * Pass an existing `id` to rewrite that style in place (a theme switch, a resized column), then redraw: every node
 * using it changes. For values that differ between nodes drawn at once (fade steps), register one style per value.
 */
export function style(s: StyleInput = {}, id: number = stCnt++): Style {
  const o = id << 4;
  if (o >= sf.length) stRoom(sf.length >> 3);
  // Slot by slot (no temporary arrays), so rewriting a style per frame allocates nothing.
  const { w = 0, h = 0, pad: p = 0, padX = p, padY = p, gap = 0, borderWidth: bw = 0 } = s, f = sf, n = si;
  f[o] = w; f[o + 1] = h; f[o + 2] = padX; f[o + 3] = padY; f[o + 4] = gap;
  n[o + 5] = (s.align! & 3) | ((s.justify! & 3) << 2) | ((s.font! & 255) << 4) | (s.clip ? 0x1000 : 0) | (w === -1 ? 0x2000 : 0) | (h === -1 ? 0x4000 : 0) | (s.select === false ? 0x40000 : 0) | ((s.heading! & 7) << 19);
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
/** The bytes a Bytes holds, and where its text starts in them. */
const bytesOf = (t: Bytes) => t instanceof Uint8Array ? t : t.data, startOf = (t: Bytes) => t instanceof Uint8Array ? 0 : t.offset ?? 0;

/**
 * An immediate-mode UI: each frame, draw() describes the whole tree (row/col/end, text, button, bar); Ui lays it out
 * and encodes it into one quad buffer. Interactive nodes have numeric ids; a click is reported as true on its frame.
 */
export class Ui {
  // Private names are one or two letters because property names survive minification. Legend:
  //   a  font atlas            r  root style             ar  the Arena every view here is carved out of (mk())
  //   f/u  quads as Float32/Int32    un  the uniforms (UiInternal)    c  clip rects (x, y, w, h), next after them
  //   F/I  node records (layout above)                    T  text bytes per node
  //   H  hit boxes (x1, y1, x2, y2)   D  hit ids          B  scratch (layout above)
  //   S  stack of open container offsets                  e  stack depth     P  innermost open container
  //   N  node count    Q  quad count    C  hit count      K  clip count
  //   V  bumped when the Arena or the font atlas is replaced, so the renderer rebuilds its GPU resources
  //   v/p/k  hovered/pressed/clicked id   d  pointer down
  //   y  a click was handled this frame, so draw again
  //   oQ  the quads had no room while encoding, xn/xm/xk nor had so many nodes and modifiers, nor a motion key: gr()
  //   lb  row()/col()/end() balance errors (LAYOUT_*)
  //   ai  next AUTO id (draw order)    sc  scroll lists this frame: container sn, slot ss, largest value sm,
  //       first row node sr (0 for scrollSlot(slot), which moves by the pixel)
  //   wa  wheel movement not yet turned into whole rows      W/G  frame width/height
  //   A  something asked for another frame   fc  frame number   Z  mount's "draw soon"   pd  draw read the pointer
  //   mo/mn  modifiers and their slot count   as  stack of alpha scopes (alpha, end offset)
  //   rl  raised subtrees found while encoding: first node, end, alpha in force, next modifier
  //   mt  motion (layout above)   lv  whether a key of it is one the frame keeps   vs  the views mk() carved, in its order
  //   o1  where measure() has its answer put
  //   dl/dn  held nodes drawn (draggables, toggles): pairs of id and info (hold ms | 0x10000 toggle | 0x20000 on)
  //   dg/dh  the one pressed and its info   dm  its hold began (it is dragged; a sweep is on)   dk  dropped this frame
  //   tm/sp  toggles a sweep reached since the last draw   pv  what it sets them to
  //   se  the selection: its anchor and far end (node, byte), then the same two in reading order (a node of 0: none),
  //       then the text position last found under the pointer that drags its far end, the unit it grows by (1 words,
  //       2 whole texts) with the bytes of the one it began on, wd()'s answer, and whether find() made it (it may
  //       then be in a button's label)
  //   cb  the byte ca() found                 co  colours: the selection's, the focus ring's, the handles', the thumb's
  //   sw  the slot that was scrolled last, while its thumb shows (since B[30])
  //   th  the selection has handles (UiInternal)
  //   ra/rf  the bytes its two ends were made on: when a frame draws other text in their place, it is let go (what
  //       find() selected: when the two texts it ends in say anything else)
  //   ax/an  what the frame showed that a mirror of it holds (sem()): pairs of a node and the hit count before it
  //   ml  the bytes of label()s, by modifier   fo  the focused id   rv  the keyboard has just arrived on it (1), or find() on a text (2; 3: it was scrolled to)   sy  say()'s text
  //   fh  hs() of what find() selected   cu  the cursor draw asked for in this frame, or ""
  // Methods: w build, l measure, R lay out + encode, E encode glyphs, n/o add node/container, j "was id clicked",
  // g pointer update, mk carve the Arena, gr carve a larger one, z set device pixel ratio, am add modifier, q where a
  // key's motion is, st spring step, h hover what is under the pointer, ca the text position nearest a
  // point, sx move the selection's end, su select a unit, ot pointer over text, vb the visible part of a node's box,
  // le the last node of a subtree (down its last children), tx the text of a range of nodes, fm a node's modifier
  // of one type (6 label(), 7 range()) or -1, sa the scrollSlot() list before list i whose container a node is in, or -1,
  // hs a hash of the two texts the selection ends in.
  declare private a: FontAtlas; declare private r: Style; declare private ar: Arena; declare private mt: KeyMap;
  declare private vs: readonly (Float64Array | Float32Array | Int32Array | Uint32Array)[];
  declare private B: Float64Array; declare private mo: Float64Array; declare private as: Float64Array;
  declare private F: Float32Array; declare private H: Float32Array; declare private D: Uint32Array; declare private ax: Int32Array; declare private dl: Int32Array; declare private tm: Int32Array;
  declare private S: Int32Array; declare private rl: Int32Array; declare private se: Int32Array; declare private sn: Int32Array; declare private sr: Int32Array; declare private sm: Uint32Array;
  declare private co: Int32Array; declare private o1: Float32Array; declare private f: Float32Array; declare private un: Float32Array; declare private c: Float32Array;
  declare private I: Int32Array; declare private u: Int32Array;
  private T: Uint8Array[] = []; private ss: Uint32Array[] = []; private Z: (() => void) | null = null; private lv = (at: number) => this.mt.values[at + 6]! >= this.fc - 1;
  private v = 0; private p = 0; private k = 0; private d = 0; private N = 0; private Q = 0; private C = 0; private K = 1; private e = 0; private P = 0; private y = 0;
  private V = 0; private oQ = 0; private lb = 0; private ai = 0; private sc = 0; private wa = 0; private W = 0; private G = 0; private A = 0; private fc = 1; private pd = 0;
  private mn = 0; private xn = 0; private xm = 0; private xk = 0; private dn = 0; private dg = 0; private dm = 0; private dk = 0; private dh = 0; private pv = 0; private sp = 0; private cb = 0; private an = 0;
  private fo = 0; private rv = 0; private fh = 0; private th = 0; private sw: Uint32Array | null = null; private sy = ""; private cu = ""; private ra: Uint8Array | undefined = undefined; private rf: Uint8Array | undefined = undefined; private ml: Uint8Array[] = [];
  /** Springs and glides arrive at once: set from the system's "reduce motion" setting by mount(). */
  still = false;
  readonly [UI_INTERNAL] = this as unknown as UiInternal;
  /** A Ui of its own, for when mount() should be handed one (`{ ui }`) or frames are driven by hand, as in a test. */
  constructor(o: UiOptions) {
    this.a = FontAtlas.create(o.fonts, (globalThis as { devicePixelRatio?: number }).devicePixelRatio || 1, o.extraChars); this.r = o.rootStyle ?? S_ROOT;
    this.mk(o.maxNodes ?? 256, o.maxQuads ?? 2048, 32, 64);
    const sel = o.selection ?? 0x3b82f670; this.co.set([sel, o.focusRing ?? 0x93c5fdff, sel | 255, o.scrollbar ?? 0x80808099]); this.B[19] = 1; this.B[9] = this.B[10] = -1;
  }

  /**
   * Carves all the Ui holds out of one Arena, with room for so many nodes, quads, modifiers and motion keys, and
   * copies in what it held before. Nothing else here allocates: what has no room is left out and counted (xn, xm,
   * xk, oQ), and the frame is built again once gr() has carved an Arena that has. Per node: its record (and one
   * more record past the last, for those left out to be written to), a hit box and its id, an entry of ax, and one
   * each of dl and tm (nodes held beyond that count as nodes; a sweep reaches no more toggles than are held). Per
   * modifier: an entry of rl (one for each raise()). The quads, the uniforms and the clip rects come last and lie
   * end to end, as the renderers send them.
   */
  private mk(nodes: number, quads: number, mods: number, keys: number) {
    const old = this.vs, mt = this.mt, had = this.T.length;
    const vs = this.vs = Arena.fit((a) => (this.ar = a, this.mt = new KeyMap(a, keys, 7), [
      a.view(F64, 36), a.view(F64, mods * 6), a.view(F64, 72),
      a.view(F32, (nodes + 1) << 4), a.view(F32, nodes << 2), a.view(U32, nodes), a.view(I32, nodes << 1), a.view(I32, nodes << 1), a.view(I32, nodes),
      a.view(I32, MAX_DEPTH), a.view(I32, mods << 2), a.view(I32, 16), a.view(I32, MAX_LISTS), a.view(I32, MAX_LISTS), a.view(U32, MAX_LISTS),
      a.view(I32, 4), a.view(F32, 1), a.view(F32, quads << 3), a.view(F32, 4), a.view(F32, MAX_CLIPS << 2),
    ] as const));
    [this.B, this.mo, this.as, this.F, this.H, this.D, this.ax, this.dl, this.tm, this.S, this.rl, this.se, this.sn, this.sr, this.sm, this.co, this.o1, this.f, this.un, this.c] = vs;
    this.I = alias(I32, this.F); this.u = alias(I32, this.f);
    if (old) { for (let i = old.length; i--; ) (vs[i] as Float32Array).set(old[i] as Float32Array); mt.copyTo(this.mt); }
    this.T.length = nodes + 1; this.T.fill(EMPTY, had); this.V++;
  }
  /** Carves a larger Arena: one with room for what the frame counted as left out. */
  private gr() {
    let nodes = this.D.length, mods = this.mo.length / 6;
    while (nodes < (this.N > this.dn ? this.N : this.dn) + this.xn) nodes <<= 1;
    while (mods < this.mn / 6 + this.xm) mods <<= 1;
    this.mk(nodes, this.f.length >> 3 << this.oQ, mods, this.mt.capacity << this.xk);
    this.xn = this.xm = this.xk = this.oQ = 0;
  }

  /** The ids of the interactive node under the pointer, of the one held down and of the one clicked in this frame; 0 for none. */
  get hoveredId() { return this.v; }
  get pressedId() { return this.p; }
  get clickedId() { return this.k; }
  /**
   * What a press where the pointer is would do, as a CSS cursor (mount() gives it to the canvas): "grab" over a
   * node made draggable and "grabbing" while one is dragged, "pointer" over anything else that can be pressed,
   * "text" over text that can be selected and for as long as a drag is selecting it, else "default". To say
   * otherwise, set it in draw, which holds for that frame: `if (ui.hoveredId === id) ui.cursor = "ew-resize"`.
   */
  set cursor(css: string) { this.cu = css; }
  get cursor(): string {
    const { dg, dl, v } = this;
    if (this.cu) return this.cu;
    if (dg && this.dm) return dg === TEXT ? "text" : dg < 0 ? "default" : this.dh & 0x10000 ? "pointer" : "grabbing";
    for (let i = this.dn << 1; (i -= 2) >= 0; ) if (dl[i] === v) return dl[i + 1]! & 0x10000 ? "pointer" : "grab";
    return v ? "pointer" : this.ot() ? "text" : "default";
  }
  /** How many quads, and how many boxes that take the pointer, the last frame came to. */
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

  /**
   * The node the keyboard is on (0: none), drawn with a ring around it. mount() moves it with Tab, and Enter and
   * Space click it. Set it to move there yourself (into a dialog as it opens); read it to give that node keys of
   * its own (the arrows on a slider).
   */
  get focusedId() { return this.fo; }
  set focusedId(id: number) { if (id !== this.fo) { this.fo = id; this.rv = 1; this.Z?.(); } }
  /** Clicks node `id` as a press and release on it would, on the next frame: what Enter does, and a screen reader. */
  click(id: number) { this.k = this.dg = id; this.sb(); this.dg = 0; this.Z?.(); }

  /** The id of the topmost interactive node at (x, y) in the last frame, or 0. */
  hitTest(x: number, y: number): number { const b = this.B; b[17] = x; b[18] = y; return this.ht(); }
  private ht(): number { const i = this.hx(); return i < 0 ? 0 : this.D[i]!; }
  // The index of the topmost hit box at the point in B[17..18], or -1. The point is not passed as arguments: a
  // pointer between two pixels is a fractional number, and those are boxed on their way into a call that isn't inlined.
  private hx(): number {
    const hf = this.H, b = this.B, x = b[17]!, y = b[18]!;
    for (let i = this.C; i--; ) {
      const p = i << 2;
      if (x >= hf[p]! && x <= hf[p + 2]! && y >= hf[p + 1]! && y <= hf[p + 3]!) return i;
    }
    return -1;
  }

  /** Writes the visible part (inside any clip containers) of interactive node `id`'s box in the last frame into `out` as [x, y, width, height]; false if not drawn or clipped away. */
  hitRect(id: number, out: Float32Array): boolean {
    const i = this.C ? this.D.lastIndexOf(id, this.C - 1) : -1, hf = this.H, p = i << 2;
    if (i >= 0) { out[0] = hf[p]!; out[1] = hf[p + 1]!; out[2] = hf[p + 2]! - hf[p]!; out[3] = hf[p + 3]! - hf[p + 1]!; }
    return i >= 0;
  }

  /**
   * Feeds pointer input (x, y < 0 means the pointer left). Returns true when hover, press or click changed.
   * `pointer(-1, -1, false)` also cancels a press without a click, e.g. when a long-press or pinch takes over.
   * A press on text that is then dragged selects it; with `extend` (the Shift key) the press itself extends the
   * selection to where it lands. What was selected is let go by a click on text or on nothing, not by the press: one
   * that is taken away (a finger's, to scroll) leaves it.
   */
  pointer(x: number, y: number, down: boolean, extend = false): boolean {
    // A move redraws when draw read the pointer's position.
    const b = this.B, moved = this.pd > 0 && (x !== b[9] || y !== b[10]);
    b[17] = x; b[18] = y;
    return this.g(down, extend) || moved;
  }

  /** Hovers whatever is under the pointer now, after a frame moved things under it (frame()); true when that changed. */
  private h(): boolean { const b = this.B; b[17] = b[9]!; b[18] = b[10]!; return b[9]! >= 0 && this.g(this.d > 0, false); }

  /** The pointer is at B[17..18] with the button `down`: updates hover, press, click and drag. */
  private g(down: boolean, extend: boolean): boolean {
    const b = this.B, s = this.se, wasHovered = this.v, wasPressed = this.p, x = b[17]!, y = b[18]!;
    let hit = x < 0 || y < 0 ? 0 : this.ht(), dragged = 0, on = -99, to = -1;
    // The thumb of what scrolled last, while it shows, can be held: a press on it (a finger's, where it is one's to
    // hold (tb()), within 32 px of that edge; a mouse's within 14) that moves on takes it along, to where the
    // pointer goes (`to`), until the release; one that does not is a finger's tap on what is under it. A mouse over
    // it keeps it up (its second runs from the last frame the mouse was on it), and presses nothing.
    for (let i = this.sw && x >= 0 ? this.sc : 0; i--; ) if (this.ss[i] === this.sw && this.sm[i]! > 0) {
      const k = this.tb(i), e = this.sn[i]! + 17 - k, m = k > 8 ? y : x, c = this.F[e]! + this.F[e + 2]! - (k > 8 ? x : y), max = this.sm[i]!, t = (m - b[28]! - b[2]!) / b[3]! * max + .5;
      if (this.dg === THUMB) to = t < 0 ? 0 : t > max ? max : t;
      else if (c >= 0 && c < (b[4] ? 32 : this.th ? 0 : 14) && m > b[0]! - 12 && m < b[0]! + b[1]! + 12) { on = m - b[0]!; if (!this.th && b[30]! > 0) b[30] = b[7]!; }
    }
    if (down && !this.d) {
      this.p = hit; b[11] = x; b[12] = y; b[28] = b[29] = s[10] = this.dm = this.dg = this.dh = 0;
      if (on > -99) { this.dg = THUMB; b[28] = on; if (!this.th) this.p = 0; }
      // On a handle of the selection (within a finger of its knob, the nearer of the two): that end follows the
      // pointer from here, as far from it as it was pressed, and the other end stays.
      let k = -1, near = this.dg ? 0 : 576;
      for (let i = 2; i--; ) { const o = 22 + i * 3, lf = b[o + 2]!, dx = x - b[o]!, dy = y - b[o + 1]! - (i ? lf + 5 : -5), e = dx * dx + dy * dy; if (lf > 0 && e < near) { near = e; k = i; } }
      if (k >= 0) {
        const o = 22 + k * 3, i = 4 + k * 2, no = s[i]!, byte = s[i + 1]!;
        b[28] = x - b[o]!; b[29] = y - b[o + 1]! - b[o + 2]! * .5;
        this.sx(s[10 - i]!, s[11 - i]!, true); this.sx(s[8] = no, s[9] = byte, false); this.dg = TEXT; this.dm = dragged = 1; this.p = 0;
      } else if (!this.dg) {
        for (let l = this.dl, i = this.dn << 1; hit && (i -= 2) >= 0; ) if (l[i] === hit) { this.dg = hit; this.dh = l[i + 1]!; }
        const no = this.dg ? 0 : this.ca();
        if (no && !b[0]) {
          // On text: dragged from here, it is selected (a finger rests on it first, so that its swipes still scroll).
          // With Shift the press puts the selection's far end here. Otherwise what is selected stays until then.
          this.dg = TEXT; this.dh = 450 | 0x40000;
          if (extend && s[0]! > 0) { this.dm = dragged = 1; this.p = 0; this.sx(no, this.cb, false); }
        }
      }
    } else if (!down && this.d) {
      // A drag ends as a drop, never a click. A toggle that was only tapped is swept alone.
      // The drop's distance is kept apart: a lifted finger's pointer leaves before the drop's frame is drawn.
      // (And one that is cancelled is gone at the release: its drop is where it was last seen.)
      // (A thumb that a mouse held fades a second on; one that stayed, a finger's, goes with a tap anywhere.)
      if (this.dm) { this.dk = this.dg; b[20] = (x < 0 ? b[9]! : x) - b[11]!; b[21] = (y < 0 ? b[10]! : y) - b[12]!; if (this.dg === THUMB && !this.th) b[30] = -1; }
      else {
        if (this.p && hit === this.p) { this.k = hit; this.sb(); }
        if (x >= 0 && this.sw && !b[30]) { b[30] = -2; dragged = 1; }
        // A click on text or on nothing lets the selection go, and one on text leaves its anchor there (for Shift).
        // Not the second or third of a double or triple click, which has just selected.
        if (x >= 0 && !s[10] && (this.dg === TEXT || !this.p)) { dragged |= +this.hasSelection; this.sx(this.dg === TEXT ? this.ca() : 0, this.cb, true); }
      }
      this.p = this.dg = this.dm = 0;
    } else if (this.dg) {
      const dx = x - b[11]!, dy = y - b[12]!, px = b[9]!, py = b[10]!;
      if (dx * dx + dy * dy > 16 && this.lf()) dragged = 1;
      const moved = this.dm > 0 && (x !== px || y !== py);
      if (moved) dragged = 1;
      if (this.dm && this.dg === THUMB && to >= 0) this.sw![0] = to;
      if (this.dm && this.dg === TEXT) {
        // The selection's far end goes where the pointer does, also when a frame has scrolled other text under it.
        // After a double or triple click or a finger's rest it grows by words or whole texts: from the one it began
        // on to the one under the pointer, on either side.
        b[17] = x - b[28]!; b[18] = y - b[29]!; const no = this.ca(), byte = this.cb, a = s[0]!;
        if (no && (no !== s[8] || byte !== s[9])) {
          if (s[10]) { this.wd(no, byte, s[10]!); const back = no < a || (no === a && s[13]! < s[11]!); this.sx(a, s[back ? 12 : 11]!, true); this.sx(no, s[back ? 13 : 14]!, false); }
          else this.sx(no, byte, false);
          s[8] = no; s[9] = byte; dragged = 1;
        }
      } else if (moved && this.dh & 0x10000) {
        // A sweep reaches every toggle between the last position and this one, in steps of 8 px or less, so a
        // fast one skips none.
        const n = ((Math.sqrt((x - px) * (x - px) + (y - py) * (y - py)) / 8) | 0) + 1;
        for (let i = 1, last = 0; i <= n; i++) {
          b[17] = px + (x - px) * i / n; b[18] = py + (y - py) * i / n;
          const over = this.ht(); if (over && over !== last) this.pt(last = over);
        }
      }
    }
    // While something is dragged it stays the hovered node, whatever the pointer passes over; while text is
    // selected, nothing is hovered.
    if (this.dg > 0) hit = this.dg; else if (this.dm) hit = 0;
    b[9] = x; b[10] = y;
    this.d = down ? 1 : 0; this.v = hit;
    return hit !== wasHovered || this.p !== wasPressed || (this.k | this.dk | dragged) !== 0;
  }

  /**
   * The hold on the pressed node begins, by movement or because its host says the finger has rested long enough
   * (`rest`): from here on it is dragged or, a toggle, flipped, with a sweep under way. Text is selected from where
   * it was pressed (what was selected is let go), or from the word or whole text a double or triple click or a
   * finger's rest has just selected there, by words or whole texts. The thumb of what scrolls is held. False if
   * there is nothing to begin.
   */
  private lf(rest = false): boolean {
    const b = this.B;
    if (!this.dg || this.dm) return false;
    this.dm = 1;
    if (this.dg > 0) this.sb(); else if (this.dg === THUMB) this.p = b[30] = 0;   // held: it stays for as long
    else { const s = this.se; this.p = 0; b[17] = b[11]!; b[18] = b[12]!; if (!s[10]) this.sx(s[8] = this.ca(), s[9] = this.cb, true); if (rest) this.su(1); }
    return true;
  }
  /**
   * The text position nearest the point in B[17…18]: returns the node of the selectable text drawn in the last frame
   * and not covered that is closest (above and below count before left and right; 0: there is none), and leaves the
   * byte in `cb` and the distance in B[0] (0: the point is on the text's box, or up to 3 px above or below it, so
   * that between the lines of a paragraph is on it, as on a page).
   */
  private ca(): number {
    const { F: nf, I: ni, B: b, a: at, ax } = this, x = b[17]!, y = b[18]!;
    let best = 0, d = 1e18;
    for (let k = this.an; (k -= 2) >= 0; ) {
      // Only the part inside its clip can be pointed at, and not through what was drawn later and takes presses
      // there (a sheet's scrim): the topmost hit box at its point nearest the pointer is one from before it.
      const no = ax[k]!;
      if ((ni[no]! & 7) !== 3 || !this.vb(no)) continue;
      const dy = y < b[1]! ? b[1]! - y : y > b[3]! ? y - b[3]! : 0, e = (dy > 3 ? dy - 3 : 0) * 4096 + (x < b[0]! ? b[0]! - x : x > b[2]! ? x - b[2]! : 0) + dy / 1024;
      if (e >= d) continue;
      b[17] = x < b[0]! + 1 ? b[0]! + 1 : x > b[2]! - 1 ? b[2]! - 1 : x; b[18] = y < b[1]! + 1 ? b[1]! + 1 : y > b[3]! - 1 ? b[3]! - 1 : y;
      if (this.hx() < ax[k + 1]!) { d = e; best = no; }
    }
    b[0] = d < .01 ? 0 : d; b[17] = x; b[18] = y;
    if (best) {
      const o = ni[best + 5]!, f = (si[((ni[best]! >>> 4) & 0xffff0) + 5]! >>> 4) & 255;
      this.cb = at.mi(f, this.T[best >> 4]!, o, ni[best + 6]!, nf, best + 14, (x - nf[best + 12]!) * at.d) - o;
    }
    return best;
  }
  /** Writes the part of node `no`'s box inside its clip to B[0…3] (x1, y1, x2, y2); false if none of it is. */
  private vb(no: number): boolean {
    const nf = this.F, cl = this.c, b = this.B, p = (this.I[no]! >>> 24) << 2, l = nf[no + 8]!, t = nf[no + 9]!, r = l + nf[no + 10]!, u = t + nf[no + 11]!;
    b[0] = l > cl[p]! ? l : cl[p]!; b[1] = t > cl[p + 1]! ? t : cl[p + 1]!;
    b[2] = r < cl[p]! + cl[p + 2]! ? r : cl[p]! + cl[p + 2]!; b[3] = u < cl[p + 1]! + cl[p + 3]! ? u : cl[p + 1]! + cl[p + 3]!;
    return b[2]! >= b[0]! && b[3]! >= b[1]!;
  }
  private le(no: number): number { const ni = this.I; while ((ni[no]! & 7) < 2 && ni[no + 3]) no = ni[no + 3]!; return no; }
  /** Moves the selection's far end to `byte` of text node `no`, and with `anchor` its near end too; keeps se[4…7] in reading order. */
  private sx(no: number, byte: number, anchor: boolean) {
    const s = this.se;
    s[15] = 0; if (anchor) { s[0] = no; s[1] = byte; this.ra = this.T[no >> 4]; }
    const a = s[0]!, ab = s[1]!, fwd = a < no || (a === no && ab <= byte);
    s[2] = no; s[3] = byte; this.rf = this.T[no >> 4]; s[4] = fwd ? a : no; s[5] = fwd ? ab : byte; s[6] = fwd ? no : a; s[7] = fwd ? byte : ab;
  }
  /**
   * Selects the word (`unit` 1) or the whole text (2) at the point in B[17…18], if that is the text the last press
   * landed on: a double or triple click, a finger's rest. A press that is held then drags on by that unit. False
   * if it is not.
   */
  private su(unit: number): boolean {
    const no = this.ca(), s = this.se;
    if (!no || this.B[0]! > 0 || no !== s[0]) return false;
    this.wd(s[8] = no, s[9] = this.cb, s[10] = unit);
    this.sx(no, s[11] = s[13]!, true); this.sx(no, s[12] = s[14]!, false);
    return true;
  }
  /** Leaves in se[13…14] where the word (`unit` 1) or the whole text (2) around `byte` of text node `no` begins and ends. */
  private wd(no: number, byte: number, unit: number) {
    const s = this.se, t = this.T[no >> 4]!, o = this.I[no + 5]!, n = o + this.I[no + 6]!;
    let from = unit > 1 ? o : o + byte, to = unit > 1 ? n : from;
    if (unit < 2) { while (from > o && inWord(t, from - 1, o, n)) from--; while (to < n && inWord(t, to, o, n)) to++; }
    s[13] = from - o; s[14] = to - o;
  }
  private ot(): boolean { const b = this.B; b[17] = b[9]!; b[18] = b[10]!; return b[9]! >= 0 && this.ca() > 0 && !b[0]; }
  /** Whether any text is selected. */
  get hasSelection() { const s = this.se; return s[4] !== s[6] || s[5] !== s[7]; }
  /** Selects all the text that can be selected (mount does on Ctrl/Cmd+A). */
  selectAll() { this.sx(16, 0, true); this.sx(0x3fffffff, 0x3fffffff, false); this.Z?.(); }
  /** Lets the selection go. */
  deselect() { this.se.fill(0); this.Z?.(); }
  /**
   * The selected text as a string ("" when there is none), for the clipboard: mount copies it on Ctrl/Cmd+C, and a
   * Copy button of your own can pass it to `navigator.clipboard.writeText()` (pressing a button doesn't deselect).
   * Texts on one line are joined by a tab where there is space between them, and lines by "\n" unless the line
   * before ends in a space, as lines wrapped by breakLines() do: a paragraph comes out as one line.
   */
  selectedText(): string { const s = this.se; return this.tx(s[4]!, s[5]!, s[6]!, s[7]!, s[15] ? 4 : 3); }
  /**
   * Selects the next place where the text that can be selected, or a button's label, says `text`, in either case,
   * and scrolls it into view: what a find bar does (mount() opens one on Ctrl/Cmd+F). `step` 1 looks on from the
   * end of the selection and -1 back from its start, round to the other end after the last; 0, for a text still
   * being typed, starts where the selection does. Returns how many places say it (0: the selection is left alone).
   * It reads the text as selectedText() gives it, of what the last frame drew: not the rows a list has yet to draw.
   */
  find(text: string, step = 0): number {
    const s = this.se, map: number[] = [], hits: number[] = [], raw = this.tx(16, 0, 1 << 30, 1 << 30, 4, map), low = raw.toLowerCase(), fold = low.length === raw.length;
    const all = fold ? low : raw, want = fold ? text.toLowerCase() : text, n = want.length, from = this.tx(16, 0, s[step > 0 ? 6 : 4]!, s[step > 0 ? 7 : 5]!, 4).length;
    let before = 0;
    for (let i = n ? all.indexOf(want) : -1; i >= 0; i = all.indexOf(want, i + n)) { hits.push(i); if (step < 0 ? i + n <= from : i < from) before++; }
    const count = hits.length, which = count && (step < 0 ? before + count - 1 : before) % count;
    // Each end of it is in the last text that starts before it: so many bytes in, as its characters come to.
    for (let end = 0; end < 2 && count; end++) {
      const at = hits[which]! + end * n; let j = map.length - 2;
      while (j && map[j]! > at - end) j -= 2;
      this.sx(map[j + 1]!, encodeUtf8Into(raw.slice(map[j], at), null, 0, 0), !end);
    }
    if (count) { s[15] = 1; this.rv = 2; this.fh = this.hs(); this.B[31] = which + 1; this.Z?.(); }
    return count;
  }
  /** A hash of the two texts the selection ends in; 0 when one of them is no text the last frame drew. */
  private hs(): number {
    const s = this.se, ni = this.I, a = s[4]!, z = s[6]!;
    return a && z < this.N << 4 && (ni[a]! & 7) > 2 && (ni[z]! & 7) > 2 ? hash(hash(0, this.T[a >> 4]!, ni[a + 5]!, ni[a + 6]!), this.T[z >> 4]!, ni[z + 5]!, ni[z + 6]!) : 0;
  }
  /**
   * The text of nodes `s0` (from byte `b0`) to `s1` (up to byte `b1`): what can be selected, and with `kinds` 4 button
   * labels too. `map` is given where in it each node's text begins: pairs of that and the node.
   */
  private tx(s0: number, b0: number, s1: number, b1: number, kinds: number, map?: number[]): string {
    // Inside draw (a Copy button's click), what was drawn is still the frame before: the one the selection was made on.
    const { F: nf, I: ni } = this, mark = (this.e ? 1 : 0) - this.fc, end = (this.e ? this.D.length : this.N) << 4;
    let out = "", last = 0, c = 0;
    for (let no = s0; no <= s1 && no < end; no += 16) {
      const kind = ni[no]! & 7;
      if (kind < 3 || kind > kinds || (kind < 4 && ni[no + 13] !== mark)) continue;
      const o = ni[no + 5]!, n = ni[no + 6]!, from = no === s0 && b0 < n ? b0 : no === s0 ? n : 0, to = no === s1 && b1 < n ? b1 : n;
      if (to <= from) continue;
      const t = this.T[no >> 4]!, sameLine = last > 0 && nf[no + 9]! < nf[last + 9]! + nf[last + 11]! && nf[last + 9]! < nf[no + 9]! + nf[no + 11]!;
      if (last) out += sameLine ? (nf[no + 12]! - nf[last + 12]! - nf[last + 7]! > 2 ? "\t" : "") : c === 32 || c === 10 ? "" : "\n";
      map?.push(out.length, no); out += decodeUtf8(t, o + from, to - from); last = no; c = t[o + to - 1]!;
    }
    return out;
  }
  private sem(see: (node: number, id: number, state: number, hash: number) => void) {
    const { ax, I: ni, F: nf, T, mo, B: b } = this, mark = -this.fc;
    for (let k = 0, ctl = 0, until = 0, box = -1, past = 0; k < this.an; k += 2) {
      const no = ax[k]!, kind = ni[no]! & 7, last = this.le(no), id = kind === 3 ? 0 : ni[no + 1]! >>> 0, lab = this.fm(no, 6), rg = this.fm(no, 7), info = this.ti(id);
      // Text inside something that can be pressed is that thing's name (2048). One with an empty label() is left out.
      if (kind !== 3 && lab >= 0 && !mo[lab + 3]) continue;
      const sb = si[((ni[no]! >>> 4) & 0xffff0) + 5]!;
      let st = kind === 3 ? 4 | ((sb >> 11) & 0x700) | (no > ctl && no < until ? 2048 : 0) | ((sb & 0xff0) << 8) : ((ni[no]! >>> 3) & 3) | (info ? ((info >> 13) & 16) | 8 : 0), h = 0;
      if (kind !== 3) { ctl = no; until = last + 16; } else { b[4] = nf[no + 12]!; b[5] = nf[no + 9]!; b[6] = nf[no + 11]!; }
      let own = ax[k + 1]! - (st & 5 ? 1 : 0); if (rg >= 0) { st |= 128; b[4] = mo[rg + 2]!; b[5] = mo[rg + 3]!; b[6] = mo[rg + 4]!; }
      if (lab >= 0) h = hash(h, this.ml[lab / 6]!, mo[lab + 2]!, mo[lab + 3]!);
      else for (let n = no; n <= last; n += 16) { const c = ni[n]! & 7; if (c === 4 || (c === 3 && ni[n + 13] === mark)) h = hash(h, T[n >> 4]!, ni[n + 5]!, ni[n + 6]!); }
      if (!this.vb(no)) {
        // None of it shows. Inside what scrolls itself it is there all the same, for a screen reader to read and the keyboard
        // to land on (R() then scrolls to it), with that container's box: what covers it is drawn after all that is in there.
        const i = this.sa(no, this.sc), p = this.sn[i]!;
        if (i < 0 || !this.vb(p)) st |= 32;
        else if (box !== (box = p)) { const end = this.le(p); for (past = k; past < this.an && ax[past]! > p && ax[past]! <= end; ) past += 2; }
        own = (past < this.an ? ax[past + 1]! : this.C) - 1;
      }
      if (!(st & 32)) {
        // Covered: at its middle and at its corner, the topmost hit box is one drawn after its own.
        b[17] = (b[0]! + b[2]!) / 2; b[18] = (b[1]! + b[3]!) / 2;
        if (this.hx() > own) { b[17] = b[0]! + 1; b[18] = b[1]! + 1; if (this.hx() > own) st |= 64; }
      }
      see(no, id, st, h);
    }
  }
  /** Where node `no` has a mark of `type`, or -1: the marks are in the nodes' order, so by halving (a long text has one to a block). */
  private fm(no: number, type: number): number {
    const mo = this.mo;
    let i = 0, end = this.mn / 6;
    while (i < end) { const mid = (i + end) >> 1; if (mo[mid * 6]! < no) i = mid + 1; else end = mid; }
    for (i *= 6; i < this.mn && mo[i] === no; i += 6) if (mo[i + 1] === type) return i;
    return -1;
  }
  private sa(no: number, i: number): number { while (i-- && (this.sr[i] || this.sn[i]! >= no || this.le(this.sn[i]!) < no)); return i; }
  /**
   * The thumb of scroll container `i` as the last frame laid it out, along the container's axis: where it starts
   * in B[0], its length in B[1] (as much of the track as the part in view is of the whole; no less than 24 px, 44
   * for a finger), where it starts at offset 0 in B[2] and how far it goes from there in B[3]. B[4] is 1 where it
   * is a finger's to hold: under a finger, on what is more than four times as long as the part in view. There a
   * drag of the thumb goes further than a swipe; on less it would only be where a swipe begins, and take it.
   * Returns the node slot of that axis's coordinate: 9 down, 8 across.
   */
  private tb(i: number): number {
    const p = this.sn[i]!, nf = this.F, b = this.B, k = 9 - (this.I[p]! & 7), r = this.sr[i]!, max = this.sm[i]!, at = this.ss[i]![0]!;
    const L = nf[p + k + 2]! - 4, vis = r ? (L + 4) / (nf[r + k + 2]! || WHEEL_PX_PER_ROW) : L + 4, part = L * vis / (max + vis), min = (b[4] = +(this.th > 0 && max > 3 * vis)) ? 44 : 24;
    b[1] = part > min ? part : min < L ? min : L; b[2] = nf[p + k]! + 2; b[3] = L - b[1]!; b[0] = b[2]! + b[3]! * (at < max ? at / max : 1);
    return k;
  }
  private sl(i: number): number {
    const p = this.sn[i]!, nf = this.F, b = this.B;
    b[0] = nf[p + 8]!; b[1] = nf[p + 9]!; b[2] = nf[p + 10]!; b[3] = nf[p + 11]!; b[4] = +!(this.I[p]! & 7); b[5] = this.sm[i]!;
    return this.sr[i] ? -2 : this.sa(p, i);
  }
  private nm(no: number): string {
    const lab = this.fm(no, 6), mo = this.mo;
    return lab < 0 ? this.tx(no, 0, this.le(no), 1 << 30, 4) : decodeUtf8(this.ml[lab / 6]!, mo[lab + 2]!, mo[lab + 3]!);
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
    const m = this.tm, n = this.sp;
    if (!this.ti(id)) return;
    for (let i = n; i--; ) if (m[i] === id) return;
    m[n] = id; this.sp = n + 1;
  }
  /** Lists held node `id` for this frame. */
  private hn(id: number, info: number) {
    const l = this.dl, p = this.dn << 1;
    if (p === l.length) { this.xn++; return; }
    l[p] = id; l[p + 1] = info; this.dn++;
  }

  /** Appends a node of `kind` as the last child of the innermost open container; returns its offset. */
  private n(kind: number, s: Style, id: number, flags: number): number {
    const idx = this.N, p = idx << 4, ni = this.I, parent = this.P, last = ni[parent + 3]!;
    ni[p] = kind | (((id ? 4 : 0) | flags) << 3) | (s << 8);
    ni[p + 1] = id; ni[p + 4] = 0;
    // No room: it is written past the last node, where nothing reads it, and counted. w() then has more carved.
    if (idx >= this.D.length) return this.xn++, p;
    this.N = idx + 1;
    if (!last) ni[parent + 2] = p; else ni[last + 4] = p; ni[parent + 3] = p;
    return p;
  }

  /** Whether enabled node `id` was clicked; if so, flags the frame for a second draw. True once per draw, for the first node with the id. */
  private j(id: number, flags: number) { return !!(id && !(flags & 1) && this.k === id && !this.y && (this.y = 1)); }

  /** Appends a container node and makes it the innermost open one. */
  private o(kind: number, s: Style, id: number, flags: number): boolean {
    if (id === AUTO) id = AUTO_BASE + this.ai++;
    const p = this.n(kind, s, id, flags);
    this.I[p + 2] = this.I[p + 3] = 0; this.F[p + 7] = 0;
    if (this.e < MAX_DEPTH) { this.S[this.e++] = this.P; this.P = p; } else this.lb |= LAYOUT_TOO_DEEP;
    return this.j(id, flags);
  }

  /** Text bytes for node `p`: stores the buffer, start and length of `src` (after `offset`, at most `length`). */
  private setText(p: number, src: Bytes, offset: number, length: number | undefined) {
    const whole = src instanceof Uint8Array, n = length === undefined ? src.length - offset : length;
    if (typeof src === "string") throw TypeError("Ui: text must be Bytes (labels, staticBytes or fmt), not a string");
    this.T[p >> 4] = whole ? src : src.data; this.I[p + 5] = whole ? offset : offset + (src.offset ?? 0); this.I[p + 6] = n > 0 ? n : 0;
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
    this.I[p]! |= 64; nf[p + 5] = x; nf[p + 6] = y;
  }
  /** Closes the innermost open row() or col(). */
  end() {
    if (this.e > 1) this.P = this.S[--this.e]!; else this.lb |= LAYOUT_UNDERFLOW;
  }

  // Modifiers change the node added last: a row() or col() right after opening it, or the text(), bar() or
  // button() just drawn. Whole numbers never allocate, so springs return them and modifiers are meant to take them.

  /** Adds modifier `type` with values a…d for the node added last. */
  private am(type: number, a: number, b: number, c: number, d: number) {
    const m = this.mo, n = this.mn;
    if (n === m.length) { this.xm++; return; }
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
  shift(dx: number, dy: number) { this.am(1, dx, dy, 0, 0); }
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
  raise() { this.am(5, 0, 0, 0, 0); }
  /**
   * Names the node added last for a screen reader, when the text inside it doesn't: a switch beside its caption, a
   * slider, a button that is an icon. (Text styled `select: false` is no name either.) An empty label keeps the
   * node from the keyboard and the screen reader, which read the text inside it as text: for what is pressed only
   * in passing (a scrim, a sheet that can be dragged) and has its controls as nodes of their own.
   */
  label(text: Bytes, offset = 0, length?: number) {
    this.ml[this.mn / 6] = bytesOf(text);
    this.am(6, offset + startOf(text), length ?? text.length - offset, 0, 0);
  }
  /** Tells a screen reader that the node added last is a slider at `value` of `min` … `max`. Its keys are yours: see focusedId. */
  range(value: number, min: number, max: number) { this.am(7, value, min, max, 0); }
  /** Has a screen reader say `text` now (a toast, what a press led to): nothing is announced just for being drawn. */
  say(text: Bytes, offset = 0, length?: number) { this.sy = decodeUtf8(bytesOf(text), offset + startOf(text), length ?? text.length - offset); this.Z?.(); }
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
    this.am(3, key, (this.N - 1) << 4 === p ? this.S[this.e - 1]! : p, ms, bounce);
  }

  /**
   * Where in mt.values the motion of `key` is, for a spring (`type` 0) or a glide (1): added, all 0, if it is new. With
   * no room left, the keys that the last frame did not use go (they start over when used again); with none even so,
   * it is -1, and counted.
   */
  private q(key: number, type: number): number {
    const mt = this.mt, kk = (key << 1) | type;
    let o = mt.find(kk, true);
    if (o < 0) { mt.retain(this.lv); if ((o = mt.find(kk, true)) < 0) this.xk = 1; }
    return o;
  }
  /**
   * Advances the spring at mt.values[o] (value, velocity per ms) toward `target` by the frame's dt, exactly (so the result
   * doesn't depend on the frame rate), and settles it on the target once neither its distance nor the swing its
   * velocity could still cause reaches half a unit. The duration and bounce are in B[14] and B[15].
   */
  private st(o: number, target: number) {
    const v = this.mt.values, k = this.B, t = k[13]!, ms = k[14]!, bounce = k[15]!;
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
    const o = this.q(key, 0), f = this.fc, v = this.mt.values;
    if (o < 0) return target | 0;
    if (v[o + 6]! < f - 1) { v[o] = from; v[o + 1] = 0; }
    else if (v[o + 6] !== f) { this.B[14] = ms; this.B[15] = bounce; this.st(o, target); }
    v[o + 6] = f;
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
    const idx = this.N, p = idx << 4, ni = this.I, parent = this.P, last = ni[parent + 3]!;
    ni[p] = 3 | (style << 8); ni[p + 4] = 0;
    this.setText(p, text, offset, length);
    if (idx >= this.D.length) { this.xn++; return; }
    this.N = idx + 1;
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
    this.setText(this.n(4, style as Style, id, flags as number), label as Bytes, offset, length);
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
    this.F[p + 10] = width; this.F[p + 11] = height;
    return this.j(id, flags as number);
  }

  /**
   * Draws a box of `width` × `height` at (x, y) from the innermost open container's corner, outside its layout:
   * a one-call place() for a particle, a caret, a marker. It takes no space and moves with the container's scroll.
   */
  sprite(x: number, y: number, width: number, height: number, style: Style) {
    const p = this.n(2, style, 0, 8), nf = this.F;
    nf[p + 5] = x; nf[p + 6] = y; nf[p + 10] = width; nf[p + 11] = height;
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
      slot[0] = next < 0 ? 0 : next > max ? max : next; this.sw = slot; this.tb(i); this.B[30] = this.B[4] ? 0 : -1;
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
    return n > 0 ? (this.a.mi(font, bytesOf(text), offset + startOf(text), n, this.o1, 0), this.o1[0]!) : 0;
  }

  /** Line height of `font` in CSS pixels: FontSpec.lineHeight if set, else a whole number derived from the font's metrics. */
  lineHeight(font: number) { return this.a.lh[font] ?? 0; }

  /**
   * Builds, lays out and encodes one frame of `width` × `height` CSS pixels by calling `draw`. When the pointer
   * clicked something, `draw` runs twice so the click's effects show in the same frame, and once more when the frame
   * has moved something else under a pointer that is still (a scroll, a sheet that opens): it is hovered in this
   * frame, not in the next. Returns the quad count.
   * Throws if `draw` throws, leaves a row()/col() open, calls end() too often, or nests deeper than 32; the click is
   * still consumed and the previous frame's quads stay, so the next frame starts clean.
   * `now` is the frame's time in milliseconds, which springs and `dt` advance by; left out, each frame is 16.67 ms
   * after the one before (so headless frames animate the same way every run).
   */
  frame(width: number, height: number, dpr: number, draw: (ui: Ui) => void, now?: number): number {
    // `+now` keeps the time a float in both branches (a default parameter would box it, 16 bytes a frame).
    const mt = this.mt, half = mt.capacity >> 1; this.fc++;
    // Motion more than half full: without the keys the last frame did not use, or else with twice the room. (Here,
    // and wherever gr() may have run, the views are read again: they are another Arena's.)
    if (mt.length > half && (mt.retain(this.lv), mt.length > half)) { this.xk = 1; this.gr(); }
    const b = this.B, t = now === undefined ? b[7]! + 16.67 : +now, dt = t - b[7]!;
    b[7] = t; b[13] = b[8] = (dt > 100 || dt < 0 ? 16.67 : dt) * b[19]!; if (this.still) b[13] = 1e6; b[16] = this.A = 0;
    this.W = width; this.G = height; this.z(dpr);
    try { this.w(draw); } finally { this.k = this.dk = this.sp = 0; }
    // Draw again after a click or drop, or after the atlas gained characters (so draw's measure() calls see them).
    if (this.m() || this.y) { this.B[8] = 0; this.w(draw); }
    for (let pass = 0; ; pass++) {
      const s = this.se, T = this.T;
      if (s[0] && (T[s[0] >> 4] !== this.ra || T[s[2]! >> 4] !== this.rf || (s[15] && this.hs() !== this.fh))) s.fill(0);
      this.l(); if (this.m()) this.l();
      // (Each time with twice the room, or with new glyphs: sixteen times is more than any frame takes.)
      for (let tries = 0; tries < 16; tries++) {
        this.oQ = 0; this.R(width, height);
        if (this.m()) continue;
        if (!(this.oQ | this.xk)) break;
        this.gr();
      }
      // What all this has moved under a still pointer is hovered now, and drawn so: once. What else that changes (a
      // selection being dragged ends where the pointer is, in text that scrolls), and a second time, the next frame shows.
      const was = this.v;
      if (!this.h()) break;
      if (pass || this.v === was) { this.A = 1; break; }
      this.B[8] = 0; this.w(draw);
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
    for (;;) {
      // Reset the root (node 0): no children, the root style.
      this.cu = ""; this.B[16] = 0; this.N = this.e = 1; this.P = this.y = this.lb = this.ai = this.sc = this.mn = this.dn = this.pd = this.xn = this.xm = this.xk = this.I[2] = this.I[3] = this.I[4] = this.S[0] = this.F[7] = 0;
      this.I[0] = this.r << 8;
      draw(this);
      const open = this.e - 1, errors = this.lb;
      this.e = this.P = 0;
      if (open || errors) {
        throw Error(errors & LAYOUT_TOO_DEEP ? `Ui: row()/col() nested deeper than ${MAX_DEPTH - 1} levels`
          : errors & LAYOUT_UNDERFLOW ? "Ui: end() called with no open row()/col()"
          : `Ui: draw() left ${open} row()/col() open; close each with end()`);
      }
      if (!(this.xn | this.xm | this.xk)) return;
      // Not all of it had room. Once more with room for it, as a draw after a click is: nothing is clicked or moves twice.
      this.k = this.dk = this.sp = 0; this.B[8] = 0; this.gr();
    }
  }

  /** Measure pass, children before parents (reverse build order): sets each node's width and height (slots 10, 11). */
  private l() {
    const { a: at, F: nf, I: ni, T: tB, mo } = this, lh = at.lh, sF = sf, sI = si;
    // mc/nx: the last modifier not yet passed, and its node (modifiers are in node order; this loop runs backwards).
    let mc = this.mn - 6, nx = mc < 0 ? -1 : mo[mc]!;
    for (let i = this.N; i--; ) {
      const no = i << 4, m = ni[no]!, kind = m & 7, so = (m >>> 4) & ~15, sw = sF[so]!, sh = sF[so + 1]!;
      if (kind >= 3) {
        const sm = sI[so + 5]!, f = (sm >>> 4) & 255;
        // Fixed-width, start-aligned text never needs its own width: its box's stands in for it.
        if (sw > 0 && kind === 3 && !(sm & 3)) nf[no + 7] = (nf[no + 10] = sw) - sF[so + 2]! * 2;
        else { at.mi(f, tB[i]!, ni[no + 5]!, ni[no + 6]!, nf, no + 7); nf[no + 10] = sw > 0 ? sw : nf[no + 7]! + sF[so + 2]! * 2; }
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
   * Encodes the glyphs of bytes [j, end) of `b` in font `f`: UTF-8, kerning, subpixel positions. Continues from
   * the pen state in B and returns the next quad offset.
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
    const { a: at, F: nf, I: ni, f: qf, u: qi, c: cl, T: tB, v: hovered, p: pressed, N: count, B: hb } = this;
    const lh = at.lh, maxQ = qf.length, dpr = at.d, inv = at.id, sF = sf, sI = si, sX = sx;
    const { mo, mn, as: fades, fc: frameNo, se, ax, fo: focus } = this, s0 = se[4]!, b0 = se[5]!, s1 = se[6]!, b1 = se[7]!;
    // Raised subtrees are skipped where they stand and encoded afterwards, one layer each: [lo, hi) is the range of
    // nodes being encoded, layer -1 the tree itself.
    let layers = 0, layer = -1, lo = 0, hi = count;
    const hf = this.H, hId = this.D, raised = this.rl;
    let qO = 0, hitCount = 0, clipCount = 1, an = 0, ring = 0, h0 = 0, h1 = 0, c0 = 0, c1 = 0;
    // Modifiers: mc is the next one (they are in node order); al the opacity in force (0 … 256) until node fadeEnd,
    // with the scopes around it stacked in `fades`; ev the next node at which either changes.
    let mc = 0, sp = 0, al = 256, fadeEnd = 1e9, ev = mn ? mo[0]! : 1e9;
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
          if (!type || type === 5) {
            // alpha() and raise() cover this node's subtree.
            const last = this.le(no);
            if (!type) { if (sp < 70) { fades[sp] = al; fades[sp + 1] = fadeEnd; sp += 2; al = (al * a / 255 + .5) | 0; fadeEnd = last + 16; } }
            else if (layer < 0) {
              // raise(): remember the subtree and go on after it. Inside a layer, it is already on top.
              const r = layers++ << 2;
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
            const o = this.q(a, 1), v = this.mt.values, t = this.B;
            if (o < 0) continue;
            if (v[o + 6]! < frameNo - 1) v[o] = v[o + 1] = v[o + 2] = v[o + 3] = 0;
            else if (v[o + 6] !== frameNo) {
              // Where it was drawn last frame, seen from where it is laid out now.
              v[o] = v[o]! + v[o + 4]! - rx; v[o + 2] = v[o + 2]! + v[o + 5]! - ry;
              t[14] = mo[mc + 4]!; t[15] = mo[mc + 5]!; this.st(o, 0); this.st(o + 2, 0);
            }
            v[o + 6] = frameNo; v[o + 4] = rx; v[o + 5] = ry;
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
        if ((flags & 4) && al) { ax[an] = no; ax[an + 1] = hitCount; an += 2; }
        if (!disabled && (flags & 4) && al) {
          const id = ni[no + 1]! >>> 0;
          if (id === focus) ring = no;
          isHovered = hovered === id; if ((isPressed = pressed === id)) drawY = y + 1;
          // Only the part inside its clip takes clicks (content scrolled or overflowing out of a clip container
          // can't sit on top of what is drawn there). As vb(), inline: a call here costs a tenth of a scrolled frame.
          const cp = clip << 2, cx = cl[cp]!, cy = cl[cp + 1]!, cr = cx + cl[cp + 2]!, cb = cy + cl[cp + 3]!;
          const x1 = x > cx ? x : cx, y1 = y > cy ? y : cy, x2 = x + w < cr ? x + w : cr, y2 = y + h < cb ? y + h : cb;
          if (x2 >= x1 && y2 >= y1) { const ho = hitCount << 2; hId[hitCount++] = id; hf[ho + 3] = y2; hf[ho + 2] = x2; hf[ho + 1] = y1; hf[ho] = x1; }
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
          // Text that can be selected says so, and where its glyphs start, for ca() and selectedText().
          nf[no + 12] = tx;
          if (kind === 3) { ni[no + 13] = sm & 0x40000 ? 0 : -frameNo; if (!(sm & 0x40000)) { ax[an] = no; ax[an + 1] = hitCount; an += 2; } }
          if (no >= s0 && no <= s1 && (kind > 3 ? se[15] : ni[no + 13] === -frameNo)) {
            // The selected part of this text: one box behind its glyphs. The first and the last such text, in or out
            // of sight, are where the selection's handles go.
            const from = no > s0 ? 0 : b0 < len ? b0 : len, to = no === s1 && b1 < len ? b1 : len;
            at.mi(f, b, tOff, from, nf, no + 14); at.mi(f, b, tOff, to, nf, no + 15);
            if (to > from && qO < maxQ) {
              qf[qO + 3] = lf; qf[qO + 2] = nf[no + 15]! - nf[no + 14]!; qf[qO + 1] = top; qf[qO] = tx + nf[no + 14]!;
              qi[qO + 7] = clip << 1; qi[qO + 6] = 8; qi[qO + 5] = 0; qi[qO + 4] = fade(this.co[0]!, al); qO += 8;
            }
            if (!h0 || no < h0) { h0 = no; c0 = hitCount; } if (no > h1) { h1 = no; c1 = hitCount; }
          }
          if (tx + nf[no + 7]! + lf < cx || tx - lf > cx + cl[cp + 2]! || top + lf * 2 < cy || top - lf > cy + cl[cp + 3]!) continue;
          // Glyph y is snapped to whole device pixels.
          const tag = QUAD_GLYPH | (clip << 1), ly = top * dpr, lyC = (ly >= 0 ? (ly + .5) | 0 : Math.round(ly) | 0) * inv;
          hb[4] = tx * dpr; hb[5] = lyC; hb[6] = color; qO = this.E(b, tOff, tEnd, f, tag, qO);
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
        const over = fixedMain - innerMain, max = over > 0 ? Math.ceil(over) : 0, s = this.sn.lastIndexOf(no, this.sc - 1), slot = this.ss[s]!;
        if (slot[0]! > max) slot[0] = max;
        this.sm[s] = max; nf[no + 7] = slot[0]!;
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

    // The keyboard has just arrived on the focused node (rv 1): whatever scrolls itself around it scrolls until all of
    // it shows (or, of one too tall, its top) with 8 px to spare, and the next frame looks again. The text find()'s
    // selection ends in (rv 2) is brought to the middle instead when it doesn't show, as a browser's find does. A
    // list that draws its rows by where it has scrolled to then has other rows in those nodes: the frame after
    // (rv 3) the selection goes to the text now drawn where its two ends went.
    const rv = this.rv, show = rv > 1 ? se[2]! : ring;
    if (rv > 2) {
      if (this.hs() !== this.fh) {
        hb[17] = hb[32]!; hb[18] = hb[33]!; const a = this.ca(), ab = this.cb; hb[17] = hb[34]!; hb[18] = hb[35]!; const z = this.ca();
        if (a && z) { this.sx(a, ab, true); this.sx(z, this.cb, false); se[15] = 1; this.fh = this.hs(); }
      }
      this.rv = 2; this.A = 1;
    } else if (show && rv && !(this.rv = 0)) {
      hb[32] = nf[s0 + 12]! + nf[s0 + 14]!; hb[33] = nf[s0 + 9]! + nf[s0 + 11]! / 2; hb[34] = nf[s1 + 12]! + nf[s1 + 15]!; hb[35] = nf[s1 + 9]! + nf[s1 + 11]! / 2;
      for (let i = this.sc; (i = this.sa(show, i)) >= 0; ) {
        const p = this.sn[i]!, k = 9 - (ni[p]! & 7), slot = this.ss[i]!, at = slot[0]!, up = nf[show + k]! - nf[p + k]! - 8, down = up + 16 + nf[show + k + 2]! - nf[p + k + 2]!;
        slot[0] = Math.max(0, Math.min(this.sm[i]!, at + (up >= 0 && down <= 0 ? 0 : rv > 1 ? (up + down) / 2 : up < 0 ? up : Math.min(up, down))));
        if (slot[0] !== at) { this.rv = rv > 1 ? 3 : 1; this.A = 1; hb[24 + k]! -= slot[0] - at; hb[26 + k]! -= slot[0] - at; }
      }
    }
    if (ring && this.vb(ring) && qO < maxQ) {
      // The focus ring: around the part of the focused node that shows, over everything, 2 px wide.
      qf[qO + 3] = hb[3]! - hb[1]! + 4; qf[qO + 2] = hb[2]! - hb[0]! + 4; qf[qO + 1] = hb[1]! - 2; qf[qO] = hb[0]! - 2;
      qi[qO + 7] = 0; qi[qO + 6] = ((sI[((ni[ring]! >>> 4) & 0xffff0) + 6]! & 0xffff) + 8) | 0x80000; qi[qO + 5] = this.co[1]!; qi[qO + 4] = 0; qO += 8;
    }
    // The selection's handles (th): at each end that shows, a stem beside the text and a knob to drag it by, above the
    // first character and below the last, over everything. Not where a hit box drawn after the text covers that end.
    this.C = hitCount; hb[24] = hb[27] = 0;
    if (this.th && h1 && (s0 !== s1 || b0 !== b1)) for (let k = 0; k < 2; k++) {
      const no = k ? h1 : h0, o = 22 + k * 3, cp = (ni[no]! >>> 24) << 2, lf = lh[(sI[((ni[no]! >>> 4) & 0xffff0) + 5]! >>> 4) & 255]!;
      const x = hb[o] = hb[17] = nf[no + 12]! + nf[no + 14 + k]!, top = hb[o + 1] = nf[no + 9]! + (nf[no + 11]! - lf) * .5, mid = hb[18] = top + lf * .5;
      hb[o + 2] = this.hx() >= (k ? c1 : c0) ? -1 : x > cl[cp]! - 1 && x < cl[cp]! + cl[cp + 2]! + 1 && mid > cl[cp + 1]! && mid < cl[cp + 1]! + cl[cp + 3]! ? lf : 0;
      if (hb[o + 2]! > 0 && qO + 8 < maxQ) {
        qf[qO + 3] = lf; qf[qO + 2] = 2; qf[qO + 1] = top; qf[qO] = x - 1; qi[qO + 7] = qi[qO + 6] = qi[qO + 5] = 0; qi[qO + 4] = this.co[2]!;
        qf[qO + 11] = qf[qO + 10] = 12; qf[qO + 9] = k ? top + lf - 1 : top - 11; qf[qO + 8] = x - 6; qi[qO + 15] = qi[qO + 13] = 0; qi[qO + 14] = 24; qi[qO + 12] = this.co[2]!; qO += 16;
      }
    }
    // What was scrolled last shows where it is: a thumb along its far edge, as long as the part in view is of the
    // whole, over everything, like a page's own, and there to be dragged (g()). A wheel's is up for a second,
    // fading at the end. A finger's, on what is long (tb()), is wider and stays (B[30] 0) until a tap lets it go.
    const sw = this.sw, t = hb[30]!, age = sw ? t ? hb[7]! - (t < 0 ? hb[30] = hb[7]! + (t + 1) * 700 : t) : 0 : 1e3, tc = this.co[3]!;
    if (age >= 1e3 || !tc) this.sw = null;
    else if (age < 700) { if (t && (!hb[16] || hb[30]! + 700 < hb[16]!)) hb[16] = hb[30]! + 700; } else this.A = 1;
    for (let i = this.sc; this.sw && i--; ) if (this.ss[i] === sw && this.sm[i]! > 0 && qO < maxQ) {
      const k = this.tb(i), e = this.sn[i]! + 17 - k, w = hb[4] ? 6 : 3;
      qf[qO + k - 8] = hb[0]!; qf[qO + k - 6] = hb[1]!; qf[qO + 9 - k] = nf[e]! + nf[e + 2]! - 2 - w; qf[qO + 11 - k] = w;
      qi[qO + 7] = qi[qO + 5] = 0; qi[qO + 6] = w * 2; qi[qO + 4] = (tc & ~255) | ((tc & 255) * (age < 700 ? 1 : (1e3 - age) / 300)); qO += 8;
    }
    this.Q = qO >>> 3; this.K = clipCount; this.an = an;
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
  const a = ui[UI_INTERNAL].a, b = bytesOf(text), base = startOf(text);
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