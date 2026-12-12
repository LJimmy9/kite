// Runtime correctness & V8 zero-allocation verification for standalone @kite/gpu.
// Run with: node --expose-gc scripts/test-alloc.ts

import * as assert from "node:assert/strict";
import { PerformanceObserver } from "node:perf_hooks";
import * as v8 from "node:v8";

import {
  AUTO, BETWEEN, CENTER, DISABLED, END, GROW, SELECTED, START, STRETCH, Ui, breakLines, setFonts, style, styles,
} from "../src/index.ts";
import { FontAtlas, KERN_PAIR_COUNT } from "../src/font.ts";
import { QUAD_FLOATS, QUAD_GLYPH, QUAD_RECT } from "../src/quad.ts";
import { UI_INTERNAL } from "../src/ui.ts";

type GcFn = () => void;
const gcFn = (globalThis as { gc?: GcFn }).gc;
if (typeof gcFn !== "function") {
  console.error("ERROR: run with --expose-gc");
  process.exit(1);
}
const gc: GcFn = gcFn;

const enc = new TextEncoder();
const dec = new TextDecoder();
const utf8 = (s: string): Uint8Array => enc.encode(s);

const FONT_BODY = 0;
const FONT_HERO = 1;
const FONT_MONO = 2;

const S_CARD = style({ w: 380, pad: 24, gap: 16, bg: 0x161b22ff, border: 0x30363dff, borderWidth: 1, radius: 14, align: STRETCH });
const S_ROW = style({ gap: 10, align: CENTER, justify: BETWEEN });
const S_CONTROLS = style({ gap: 10 });
const S_BTN = style({
  w: GROW, h: 42, bg: 0x21262dff, hoverBg: 0x30363dff, border: 0x30363dff,
  hoverBorder: 0x58a6ffff, borderWidth: 1, radius: 8, font: FONT_BODY, color: 0xe6edf3ff,
});
const S_HERO = style({ align: CENTER, font: FONT_HERO, color: 0xe6edf3ff });
const S_STATUS = style({ padX: 12, padY: 10, bg: 0x0d1117ff, border: 0x21262dff, borderWidth: 1, radius: 8, font: FONT_MONO, color: 0x8b949eff, clip: true });

const T_DEC = utf8("−");
const T_RST = utf8("Reset");
const T_INC = utf8("+");
const T_TITLE = utf8("Counter");
const T_SLICE_SRC = utf8("prefix:badge:suffix");

const ID_CARD = 100;
const ID_DEC = 1, ID_RST = 2, ID_INC = 3, ID_DIS = 4;

const ui = new Ui({
  fonts: [
    { family: "sans-serif", size: 14 },
    { family: "monospace", size: 56, weight: 700, lineHeight: 64 },
    { family: "monospace", size: 12 },
  ],
  maxNodes: 64,
  maxQuads: 1024,
});

// Minimal structural Bytes buffer (made here, not with @kite/mem: any object of that shape is text)
const valBuf = { data: new Uint8Array(16), length: 0 };
const statusPrefix = utf8("value=");
const statusBuf = { data: new Uint8Array(32), length: 0 };

function writeInt(dst: { data: Uint8Array; length: number }, prefix: Uint8Array | null, n: number): void {
  let pos = 0;
  if (prefix) {
    for (let i = 0; i < prefix.length; i++) dst.data[pos++] = prefix[i]!;
  }
  let v = n | 0;
  if (v < 0) { dst.data[pos++] = 45; v = -v; }
  if (v === 0) { dst.data[pos++] = 48; dst.length = pos; return; }
  let start = pos;
  while (v > 0) {
    const q = (v / 10) | 0;
    dst.data[pos++] = 48 + (v - q * 10);
    v = q;
  }
  for (let l = start, r = pos - 1; l < r; l++, r--) {
    const t = dst.data[l]!; dst.data[l] = dst.data[r]!; dst.data[r] = t;
  }
  dst.length = pos;
}

let count = 0;
let cardClicks = 0;

const drawDemo = (u: Ui): void => {
  writeInt(valBuf, null, count);
  writeInt(statusBuf, statusPrefix, count);

  if (u.col(S_CARD, ID_CARD)) cardClicks++;
    u.row(S_ROW);
      u.text(T_TITLE);
      u.text(T_SLICE_SRC, undefined, 7, 5); // "badge"
    u.end();
    u.text(valBuf, S_HERO);
    u.row(S_CONTROLS);
      if (u.button(ID_DEC, T_DEC, S_BTN)) count--;
      if (u.button(ID_RST, T_RST, S_BTN, SELECTED)) count = 0;
      if (u.button(ID_INC, T_INC, S_BTN)) count++;
    u.end();
    u.button(ID_DIS, T_RST, S_BTN, DISABLED);
    u.text(statusBuf, S_STATUS);
  u.end();
};

// 1. Functional layout, quad emission, hitRect, clickable containers, pointer state machine
const qCount = ui.frame(800, 600, 1.25, drawDemo);
assert.ok(qCount > 20, `Expected >20 quads, got ${qCount}`);
assert.equal(ui.hitCount, 4, "Expected card + 3 enabled buttons (disabled excluded)");
assert.ok(ui.measure(FONT_BODY, T_TITLE) > 0);
assert.equal(ui.lineHeight(FONT_HERO), 64);

const rect = new Float32Array(4);
assert.equal(ui.hitRect(ID_CARD, rect), true);
assert.equal(rect[2], 380);
assert.equal(rect[0], (800 - 380) / 2);
assert.equal(ui.hitRect(ID_DIS, rect), false, "Disabled button should not register a hit rect");

// Verify all 3 GROW buttons share equal width: (380 - 48 - 20) / 3 = 104
for (const id of [ID_DEC, ID_RST, ID_INC]) {
  assert.equal(ui.hitRect(id, rect), true);
  assert.ok(Math.abs(rect[2]! - 104) < 0.01, `Button ${id} width expected ~104, got ${rect[2]}`);
}
const incX = rect[0]! + rect[2]! * 0.5;
const incY = rect[1]! + rect[3]! * 0.5;

// White-box check: both RECT and GLYPH 32B quads emitted, pixel-aligned glyph origins
const internal = ui[UI_INTERNAL];
const qf = internal.f.subarray(0, qCount * QUAD_FLOATS);
const qu = new Uint32Array(internal.f.buffer, internal.f.byteOffset, qCount * QUAD_FLOATS);
let rects = 0, glyphs = 0;
for (let i = 0; i < qCount; i++) {
  const o = i * QUAD_FLOATS;
  const kind = qu[o + 7]! & 1;
  if (kind === QUAD_RECT) rects++;
  else if (kind === QUAD_GLYPH) {
    glyphs++;
    const xPx = qf[o]! * 1.25;
    const yPx = qf[o + 1]! * 1.25;
    assert.ok(Math.abs(xPx - Math.round(xPx)) < 1e-4, `Glyph X not pixel-aligned: ${xPx}`);
    assert.ok(Math.abs(yPx - Math.round(yPx)) < 1e-4, `Glyph Y not pixel-aligned: ${yPx}`);
  }
}
assert.equal(rects, 6); // card + 3 buttons + 1 disabled button + status box
assert.ok(glyphs > 20);

// Unified pointer(x, y, down): hover -> press -> release -> same-frame click update
assert.equal(ui.pointer(incX, incY, false), true);
assert.equal(ui.hoveredId, ID_INC);
assert.equal(ui.pointer(incX, incY, false), false, "No change on identical hover");
assert.equal(ui.pointer(incX, incY, true), true);
assert.equal(ui.pressedId, ID_INC);
assert.equal(ui.pointer(incX, incY, false), true);
assert.equal(ui.clickedId, ID_INC);

ui.frame(800, 600, 1.25, drawDemo);
assert.equal(count, 1);
assert.equal(dec.decode(valBuf.data.subarray(0, valBuf.length)), "1");
assert.equal(dec.decode(statusBuf.data.subarray(0, statusBuf.length)), "value=1");
assert.equal(ui.clickedId, 0);

// Drag-in while already holding down must NOT trigger a click on release
assert.equal(ui.pointer(0, 0, true), true);
assert.equal(ui.pressedId, 0);
assert.equal(ui.pointer(incX, incY, true), true);
assert.equal(ui.pressedId, 0);
assert.equal(ui.pointer(incX, incY, false), false);
assert.equal(ui.clickedId, 0);

// Leave resets hover
assert.equal(ui.pointer(-1, -1, false), true);
assert.equal(ui.hoveredId, 0);
assert.equal(ui.pointer(-1, -1, false), false);

// Interactive container (card) click check
ui.hitRect(ID_CARD, rect);
ui.pointer(rect[0]! + 4, rect[1]! + 4, true);
ui.pointer(rect[0]! + 4, rect[1]! + 4, false);
assert.equal(ui.clickedId, ID_CARD);
ui.frame(800, 600, 1.25, drawDemo);
assert.equal(cardClicks, 1);

console.log(`PASS @kite/gpu standalone layout, quads (${rects} rects + ${glyphs} glyphs), hitRect, interactive containers, and pointer checks`);

// 1b. New ergonomic primitives: ui.button(offset, len), ui.bar, ui.vlist, hitTest caching (flat + nested), FontAtlas kerning
{
  const S_BAR_FALLBACK = style({ w: 50, h: 20, bg: 0x58a6ffff, radius: 4 });
  const S_FLAT_ROW = style({ gap: 8, pad: 8 });
  const S_SLICE_BTN = style({ h: 32, padX: 8, bg: 0x21262dff, color: 0xe6edf3ff, font: 0 });
  const sliceBytes = utf8("prefix:Apply:suffix");
  const sliceStruct = { data: sliceBytes, length: sliceBytes.length };

  const uiPrim = new Ui({
    fonts: [{ family: "sans-serif", size: 14 }],
    maxNodes: 64,
    maxQuads: 512,
  });

  let barClicks = 0, sliceBtnClicks = 0;
  const drawPrim = (u: Ui): void => {
    u.row(S_FLAT_ROW);
      if (u.bar(123, 10, S_BAR_FALLBACK, 10)) barClicks++;
      u.bar(0, 8, S_BAR_FALLBACK, 11);
      u.bar(-1, -1, S_BAR_FALLBACK, 12);
      u.bar(40, 10, S_BAR_FALLBACK, 13, DISABLED);
      if (u.button(14, sliceStruct, S_SLICE_BTN, 0, 7, 5)) sliceBtnClicks++; // "Apply"
    u.end();
  };

  const primQuads = uiPrim.frame(800, 200, 1, drawPrim);
  // 4 bar rects + 1 button rect + 5 glyphs ("Apply") = 10 quads
  assert.equal(primQuads, 10, `Expected 10 quads (5 rects + 5 glyphs), got ${primQuads}`);
  assert.equal(uiPrim.hitCount, 4, "Disabled bar must not register a hit box");

  const r = new Float32Array(4);
  assert.equal(uiPrim.hitRect(10, r), true);
  assert.equal(r[2], 123, "bar(123, 10) must use explicit width");
  assert.equal(r[3], 10, "bar(123, 10) must use explicit height");
  const b10x = r[0]! + 5, b10y = r[1]! + 5;

  assert.equal(uiPrim.hitRect(11, r), true);
  assert.equal(r[2], 0, "bar(0, 8) must preserve 0 width instead of falling back to style");
  assert.equal(r[3], 8);

  assert.equal(uiPrim.hitRect(12, r), true);
  assert.equal(r[2], 50, "bar(-1, -1) must fall back to style width");
  assert.equal(r[3], 20, "bar(-1, -1) must fall back to style height");
  const b12x = r[0]! + 10, b12y = r[1]! + 10;

  assert.equal(uiPrim.hitRect(13, r), false, "Disabled bar must have no hitRect");
  assert.equal(uiPrim.hitRect(14, r), true);
  const b14x = r[0]! + r[2]! * 0.5, b14y = r[1]! + r[3]! * 0.5;

  // Flat hitTest caching: hit bar 10 -> move inside bar 10 -> hit bar 12 -> miss outside -> click bar 10 & button 14
  assert.equal(uiPrim.hitTest(b10x, b10y), 10);
  assert.equal(uiPrim.hitTest(b10x + 2, b10y), 10);
  assert.equal(uiPrim.hitTest(b12x, b12y), 12);
  assert.equal(uiPrim.hitTest(b12x + 2, b12y), 12);
  assert.equal(uiPrim.hitTest(0, 0), 0);
  assert.equal(uiPrim.hitTest(b14x, b14y), 14);

  uiPrim.pointer(b10x, b10y, true);
  uiPrim.pointer(b10x, b10y, false);
  uiPrim.frame(800, 200, 1, drawPrim);
  assert.equal(barClicks, 1);

  uiPrim.pointer(b14x, b14y, true);
  uiPrim.pointer(b14x, b14y, false);
  uiPrim.frame(800, 200, 1, drawPrim);
  assert.equal(sliceBtnClicks, 1);

  // Nested hitTest caching check (drawDemo has ID_CARD containing ID_DEC, ID_RST, ID_INC)
  ui.frame(800, 600, 1.25, drawDemo);
  const cr = new Float32Array(4), dr = new Float32Array(4);
  ui.hitRect(ID_CARD, cr);
  ui.hitRect(ID_DEC, dr);
  // Hover card corner (inside card, outside buttons) -> must hit ID_CARD
  assert.equal(ui.hitTest(cr[0]! + 4, cr[1]! + 4), ID_CARD);
  // Move onto ID_DEC (still inside ID_CARD's cached rect!) -> must return ID_DEC, NOT stale ID_CARD
  assert.equal(ui.hitTest(dr[0]! + 4, dr[1]! + 4), ID_DEC);
  // Move back to card corner -> must return ID_CARD again
  assert.equal(ui.hitTest(cr[0]! + 4, cr[1]! + 4), ID_CARD);
  // Move outside card -> must return 0
  assert.equal(ui.hitTest(1, 1), 0);

  // ui.vlist clamping & indexing checks
  const seen: Array<[number, number]> = [];
  const rec = (vi: number, di: number): void => { seen.push([vi, di]); };
  uiPrim.vlist(100, 10, 4, rec);
  assert.deepEqual(seen, [[0, 10], [1, 11], [2, 12], [3, 13]]);
  seen.length = 0;
  uiPrim.vlist(100, -5, 3, rec);
  assert.deepEqual(seen, [[0, 0], [1, 1], [2, 2]]);
  seen.length = 0;
  uiPrim.vlist(100, 98, 5, rec);
  assert.deepEqual(seen, [[0, 98], [1, 99]]);
  seen.length = 0;
  uiPrim.vlist(100, 150, 5, rec);
  uiPrim.vlist(0, 0, 5, rec);
  uiPrim.vlist(10, 0, 0, rec);
  assert.equal(seen.length, 0);

  // Bytes with an offset (e.g. a FrameTextWriter segment) and cell() draw the same quads as explicit offsets
  const spanBytes = utf8("xxHelloyy");
  const span = { data: spanBytes, offset: 2, length: 5 };
  const column = { data: spanBytes, offset: (_row: number) => 2, length: (_row: number) => 5 };
  const quadsOf = (draw: (u: Ui) => void): number[] => {
    const n = uiPrim.frame(800, 200, 1, draw);
    return Array.from(new Uint32Array(uiPrim[UI_INTERNAL].f.buffer, uiPrim[UI_INTERNAL].f.byteOffset, n * QUAD_FLOATS));
  };
  const expectedHello = quadsOf((u) => u.text(spanBytes, S_SLICE_BTN, 2, 5));
  assert.equal(expectedHello.length, (1 + 5) * QUAD_FLOATS, "background rect + 5 glyphs");
  assert.deepEqual(quadsOf((u) => u.text(span, S_SLICE_BTN)), expectedHello, "text(span) must draw span.offset .. +length");
  assert.deepEqual(quadsOf((u) => u.cell(column, 0, S_SLICE_BTN)), expectedHello, "cell(column, row) must draw that row");
  assert.equal(uiPrim.measure(0, span), uiPrim.measure(0, spanBytes, 2, 5));

  // Unbalanced layouts throw with a message saying what is wrong; the next balanced frame works
  assert.throws(() => uiPrim.frame(800, 200, 1, (u) => { u.row(); }), /left 1 row\(\)\/col\(\) open/);
  assert.throws(() => uiPrim.frame(800, 200, 1, (u) => { u.end(); }), /end\(\) called with no open/);
  assert.throws(() => uiPrim.frame(800, 200, 1, (u) => {
    for (let i = 0; i < 40; i++) u.row();
    for (let i = 0; i < 40; i++) u.end();
  }), /nested deeper/);
  assert.equal(uiPrim.frame(800, 200, 1, drawPrim), 10);

  // FontAtlas headless rebuild + curated kerning pair count check
  assert.ok(KERN_PAIR_COUNT >= 350 && KERN_PAIR_COUNT <= 450, `Expected 350..450 kerning pairs, got ${KERN_PAIR_COUNT}`);
  const tAtlas0 = performance.now();
  const atlas = FontAtlas.create([
    { family: "Segoe UI", size: 14 },
    { family: "Segoe UI", size: 12 },
    { family: "Segoe UI", size: 18, weight: 600 },
    { family: "Segoe UI", size: 24, weight: 600 },
    { family: "Consolas", size: 13 },
  ], 1.25);
  const atlasMs = performance.now() - tAtlas0;
  assert.equal(atlas.advances.length, 5 * atlas.stride);
  const measured = new Float32Array(2);
  atlas.mi(0, T_TITLE, 0, T_TITLE.length, measured, 0); atlas.mi(0, T_DEC, 0, T_DEC.length, measured, 1);
  assert.ok(Math.abs(measured[0]! - 7 * 14 * 0.6) < 1e-3 && Math.abs(measured[1]! - 14 * 0.6) < 1e-3);

  // Mock Canvas2D kerning check: verify (style, weight, family) deduplication + linear scaling + monospace skip
  let mockMeasureCalls = 0;
  const mockFonts = new Set<string>();
  const mockCtx = {
    f: "",
    get font(): string { return this.f; },
    set font(v: string) { mockFonts.add(v); this.f = v; },
    fillStyle: "",
    textBaseline: "",
    fillRect(): void {},
    fillText(): void {},
    save(): void {}, restore(): void {}, beginPath(): void {}, rect(): void {}, clip(): void {},
    measureText(s: string) {
      mockMeasureCalls++;
      const m = /(\d+(?:\.\d+)?)px/.exec(this.font);
      const px = m ? Number(m[1]) : 14;
      const isMono = this.font.includes("Consolas");
      if (s.length === 1) {
        const w = isMono ? px * 0.6 : (s === "i" ? px * 0.25 : s === "W" ? px * 0.95 : px * 0.55);
        return { width: w, actualBoundingBoxLeft: 1, actualBoundingBoxRight: w, actualBoundingBoxAscent: px * 0.75, actualBoundingBoxDescent: px * 0.2 };
      }
      const w0 = isMono ? px * 0.6 : px * 0.55;
      const kern = !isMono && (s === "AV" || s === "To" || s === "We") ? -px * 0.08 : 0;
      return { width: w0 * 2 + kern, actualBoundingBoxLeft: 1, actualBoundingBoxRight: w0 * 2, actualBoundingBoxAscent: px * 0.75, actualBoundingBoxDescent: px * 0.2 };
    },
  };
  const gThis = globalThis as { document?: unknown };
  const prevDoc = gThis.document;
  gThis.document = {
    createElement(): unknown {
      return { width: 0, height: 0, getContext(): unknown { return mockCtx; } };
    },
  };
  let mockMs = 0;
  try {
    const tMock0 = performance.now();
    const mockAtlas = FontAtlas.create([
      { family: "Segoe UI", size: 14 },
      { family: "Segoe UI", size: 12 },
      { family: "Segoe UI", size: 18, weight: 600 },
      { family: "Segoe UI", size: 24, weight: 600 },
      { family: "Consolas", size: 13 },
      { family: "Segoe UI", size: 14, style: "italic" },
    ], 1.25);
    mockMs = performance.now() - tMock0;
    assert.ok(mockFonts.has("normal 400 17.5px Segoe UI") && mockFonts.has("italic 400 17.5px Segoe UI"), [...mockFonts].join(" | "));
    const avIdx = (65 - 32) * 96 + (86 - 32);
    assert.ok(Math.abs(mockAtlas.kern[mockAtlas.kernBase[0]! + avIdx]! - (-14 * 1.25 * 0.08)) < 1e-3);
    assert.ok(Math.abs(mockAtlas.kern[mockAtlas.kernBase[1]! + avIdx]! - (-12 * 1.25 * 0.08)) < 1e-3);
    assert.ok(Math.abs(mockAtlas.kern[mockAtlas.kernBase[2]! + avIdx]! - (-18 * 1.25 * 0.08)) < 1e-3);
    assert.ok(Math.abs(mockAtlas.kern[mockAtlas.kernBase[3]! + avIdx]! - (-24 * 1.25 * 0.08)) < 1e-3);
    assert.equal(mockAtlas.kernBase[4], -1, "Monospace face must skip kerning table");
    assert.ok(mockMeasureCalls < 2200, `Expected <2200 measureText calls (3 reference faces) with deduplication, got ${mockMeasureCalls}`);
    // A full atlas loses extra characters, never a later font's ASCII.
    const warn = console.warn; console.warn = () => {};
    const big = Array.from({ length: 6 }, () => ({ family: "Segoe UI", size: 60 }));
    const full = FontAtlas.create(big, 1, Array.from({ length: 100 }, (_, i) => String.fromCodePoint(0x400 + i)).join(""));
    console.warn = warn;
    const glyphH = (f: number, cp: number): number => full.g[full.fo[f]! + (cp << (3 + full.sh[f]!)) + 4]!;
    assert.ok(full.lo > 0 && glyphH(5, 65) > 0 && glyphH(5, 128 + 99) === 0, `lost ${full.lo}; the last font keeps "A"`);
  } finally {
    if (prevDoc === undefined) delete gThis.document;
    else gThis.document = prevDoc;
  }

  console.log(`PASS @kite/gpu primitives (bar, vlist, button slice, flat+nested hitTest, FontAtlas ${KERN_PAIR_COUNT} kern pairs, headless ${atlasMs.toFixed(2)} ms, mock Canvas2D ${mockMs.toFixed(2)} ms / ${mockMeasureCalls} calls)`);
}

// 2. Steady-state zero-allocation verification
function readHeapUsedBytes(): number {
  let total = 0;
  const spaces = v8.getHeapSpaceStatistics();
  for (let i = 0; i < spaces.length; i++) {
    const s = spaces[i];
    if (s !== undefined && (s.space_name === "new_space" || s.space_name === "old_space")) {
      total += s.space_used_size;
    }
  }
  return total;
}

async function measure(
  runLoop: (iters: number) => void,
  baseline: number,
  iters = 100_000,
  warmup = 20_000,
): Promise<{ gcEvents: number; netBytes: number; nsPerIter: number }> {
  for (let c = 0; c < 1_000; c++) runLoop(10);
  runLoop(warmup);
  gc();
  gc();

  let gcEvents = 0;
  const obs = new PerformanceObserver((list) => { gcEvents += list.getEntries().length; });
  obs.observe({ entryTypes: ["gc"] });

  const b0 = readHeapUsedBytes();
  const t0 = performance.now();
  runLoop(iters);
  const t1 = performance.now();
  const b1 = readHeapUsedBytes();

  await new Promise<void>((r) => setImmediate(r));
  gcEvents += obs.takeRecords().length;
  obs.disconnect();

  return {
    gcEvents,
    netBytes: Math.max(0, b1 - b0 - baseline),
    nsPerIter: ((t1 - t0) * 1_000_000) / iters,
  };
}

// 3. Realistic 1,600-quad table-scale UI (toolbar + header + 18 virtualized rows x 7 ASCII columns + progress bar)
const S_TBL_ROOT = style({ w: 1120, pad: 12, gap: 4, align: STRETCH });
const S_TBL_BAR = style({ h: 32, gap: 8, align: CENTER, justify: BETWEEN });
const S_TBL_BTN = style({ h: 28, padX: 10, bg: 0x21262dff, hoverBg: 0x30363dff, border: 0x30363dff, borderWidth: 1, radius: 6, font: 0, color: 0xe6edf3ff });
const S_TBL_HDR = style({ h: 28, padX: 8, gap: 4, align: CENTER, bg: 0x161b22ff });
const S_TBL_ROW = style({ h: 26, padX: 8, gap: 4, align: CENTER, bg: 0x0d1117ff, hoverBg: 0x161b22ff });
const S_TBL_ROW_ALT = style({ h: 26, padX: 8, gap: 4, align: CENTER, bg: 0x11161eff, hoverBg: 0x161b22ff });
const S_TBL_CELL = style({ w: 140, align: START, font: 0, color: 0xe6edf3ff });
const S_TBL_NUM = style({ w: 96, align: END, font: 1, color: 0x8b949eff });
const S_TBL_PROG = style({ bg: 0x58a6ffff, radius: 2 });

const TBL_TOOLBAR = utf8("Filter|Export|Refresh");
const TBL_HEADERS = [
  utf8("Symbol"), utf8("Exchange"), utf8("Sector"), utf8("Status"),
  utf8("Price"), utf8("Volume"), utf8("Change"),
];
// Pre-allocated ASCII table cell data (~12-13 visible chars/cell -> ~1,600 quads across 18 rows x 7 cols + header/toolbar)
const TBL_ROWS = 1024;
const tblCol0 = Array.from({ length: TBL_ROWS }, (_, r) => utf8(`TICKER_${String(r).padStart(4, "0")}`));
const tblCol1 = utf8("NASDAQ_GLOBAL");
const tblCol2 = utf8("Semiconductors");
const tblCol3 = utf8("Status:Active");
const tblCol4 = utf8("$1,842.50000");
const tblCol5 = utf8("14,209,800sh");
const tblCol6 = utf8("+2.4567%");

const uiTable = new Ui({
  fonts: [
    { family: "sans-serif", size: 13 },
    { family: "monospace", size: 12 },
  ],
  maxNodes: 256,
  maxQuads: 4096,
});

let tblScroll = 0;
const drawTableRow = (vi: number, di: number): void => {
  uiTable.row((di & 1) === 0 ? S_TBL_ROW : S_TBL_ROW_ALT, 100 + vi);
    uiTable.text(tblCol0[di & 1023]!, S_TBL_CELL);
    uiTable.text(tblCol1, S_TBL_CELL);
    uiTable.text(tblCol2, S_TBL_CELL);
    uiTable.text(tblCol3, S_TBL_CELL);
    uiTable.text(tblCol4, S_TBL_CELL);
    uiTable.text(tblCol5, S_TBL_CELL);
    uiTable.text(tblCol6, S_TBL_NUM);
    uiTable.bar(24 + ((di * 7) & 63), 6, S_TBL_PROG);
  uiTable.end();
};

const drawTable = (u: Ui): void => {
  u.col(S_TBL_ROOT);
    u.row(S_TBL_BAR);
      u.button(1, TBL_TOOLBAR, S_TBL_BTN, 0, 0, 6);
      u.button(2, TBL_TOOLBAR, S_TBL_BTN, 0, 7, 6);
      u.button(3, TBL_TOOLBAR, S_TBL_BTN, 0, 14, 7);
    u.end();
    u.row(S_TBL_HDR);
      for (let c = 0; c < 6; c++) u.text(TBL_HEADERS[c]!, S_TBL_CELL);
      u.text(TBL_HEADERS[6]!, S_TBL_NUM);
    u.end();
    u.vlist(10_000, tblScroll, 18, drawTableRow);
  u.end();
};

const tableQuads = uiTable.frame(1200, 720, 1.25, drawTable);
assert.ok(tableQuads >= 1300 && tableQuads <= 1800, `Expected ~1,600 table quads, got ${tableQuads}`);

const empty = await measure((n) => {
  for (let i = 0; i < n; i++) {
    // noop
  }
}, 0);

const resFrame = await measure((n) => {
  for (let i = 0; i < n; i++) {
    count = i & 1023;
    ui.frame(800, 600, 1.25, drawDemo);
  }
}, empty.netBytes);

const resHit = await measure((n) => {
  for (let i = 0; i < n; i++) {
    ui.pointer(incX + (i & 1), incY, false);
  }
}, empty.netBytes);

const resTable = await measure((n) => {
  for (let i = 0; i < n; i++) {
    tblScroll = i & 511;
    uiTable.frame(1200, 720, 1.25, drawTable);
  }
}, empty.netBytes, 20_000, 5_000);

console.log(`GPU UI full frame (layout + ${qCount} quads): GC=${resFrame.gcEvents}, netBytes=${resFrame.netBytes} B, ${resFrame.nsPerIter.toFixed(1)} ns/iter`);
console.log(`GPU UI pointer move hit-test:          GC=${resHit.gcEvents}, netBytes=${resHit.netBytes} B, ${resHit.nsPerIter.toFixed(1)} ns/iter`);
console.log(`GPU UI table frame (${tableQuads} quads):       GC=${resTable.gcEvents}, netBytes=${resTable.netBytes} B, ${(resTable.nsPerIter / 1000).toFixed(2)} us/iter (${(resTable.nsPerIter / tableQuads).toFixed(2)} ns/quad)`);
assert.equal(resFrame.gcEvents, 0, "Expected 0 GC events during UI frame");
assert.equal(resFrame.netBytes, 0, "Expected 0 net bytes allocated during UI frame");
assert.equal(resHit.gcEvents, 0, "Expected 0 GC events during hit-test");
assert.equal(resHit.netBytes, 0, "Expected 0 net bytes allocated during hit-test");
assert.equal(resTable.gcEvents, 0, "Expected 0 GC events during table frame");
assert.equal(resTable.netBytes, 0, "Expected 0 net bytes allocated during table frame");
console.log("PASS @kite/gpu steady-state zero-allocation checks");

// 4. Optional forms: AUTO ids, `false` flags, a vlist that scrolls itself. They run after the measurements above,
// so mixing old and new call forms in this process can't affect those.
const S_LIST = style({ h: 200, align: STRETCH, clip: true });
const S_ITEM = style({ h: 20, hoverBg: 0x30363dff, selectedBg: 0x1f6febff });
const T_A = utf8("A"), T_B = utf8("B");
const ITEMS = Array.from({ length: 100 }, (_, i) => utf8(`item ${i}`));
const autoState = { clicks: "", explicit: 0, selected: -1, disableB: false, itemCount: 100 };
const listScroll = new Uint32Array(1);
let wheelX = 0, wheelY = 0;
const uiAuto = new Ui({ fonts: [{ family: "sans-serif", size: 14 }], maxNodes: 128 });
const drawItem = (_slot: number, i: number): void => {
  if (uiAuto.row(S_ITEM, AUTO, i === autoState.selected && SELECTED)) autoState.selected = i;
  uiAuto.text(ITEMS[i]!);
  uiAuto.end();
};
const drawAuto = (u: Ui): void => {
  u.col(S_CARD);
  u.row(S_CONTROLS);
  if (u.button(T_A, S_BTN)) autoState.clicks += "A";
  if (u.button(ID_INC, T_INC, S_BTN)) autoState.explicit++;
  if (u.button(T_B, S_BTN, autoState.disableB && DISABLED)) autoState.clicks += "B";
  u.end();
  u.col(S_LIST);
  u.vlist(autoState.itemCount, listScroll, 10, drawItem);
  u.end();
  u.end();
};
{
  // AUTO ids are numbered in draw order from 2^29: A, B, then the visible rows.
  const ID_A = 1 << 29, ID_B = ID_A + 1, ID_FIRST_ROW = ID_A + 2, r = new Float32Array(4);
  const clickAt = (id: number): void => {
    assert.ok(uiAuto.hitRect(id, r), `id ${id} drawn`);
    const x = r[0]! + r[2]! / 2, y = r[1]! + r[3]! / 2;
    uiAuto.pointer(x, y, true); uiAuto.pointer(x, y, false); uiAuto.frame(800, 600, 1, drawAuto); uiAuto.pointer(-1, -1, false);
  };
  uiAuto.frame(800, 600, 1, drawAuto);
  clickAt(ID_A); clickAt(ID_B); clickAt(ID_INC);
  assert.equal(autoState.clicks, "AB", "AUTO buttons click");
  assert.equal(autoState.explicit, 1, "an explicit id next to AUTO ones still clicks");
  autoState.disableB = true; uiAuto.frame(800, 600, 1, drawAuto);
  assert.equal(uiAuto.hitRect(ID_B, r), false, "`cond && DISABLED` disables");
  autoState.disableB = false; uiAuto.frame(800, 600, 1, drawAuto);
  assert.ok(uiAuto.hitRect(ID_B, r), "`false` flags leave the button enabled");

  clickAt(ID_FIRST_ROW + 4);
  assert.equal(autoState.selected, 4, "AUTO row selects");

  assert.ok(uiAuto.hitRect(ID_FIRST_ROW, r));
  const lx = r[0]! + 5, ly = r[1]! + 5;
  wheelX = lx; wheelY = ly;
  assert.equal(uiAuto.wheel(lx, ly, 96), true); assert.equal(listScroll[0], 4, "96 px = 4 rows of 20 px");
  assert.equal(uiAuto.wheel(lx, ly, 2), true); assert.equal(listScroll[0], 4, "partial rows accumulate");
  assert.equal(uiAuto.wheel(lx, ly, 2), true); assert.equal(listScroll[0], 5, "…until a whole row");
  uiAuto.frame(800, 600, 1, drawAuto);
  clickAt(ID_FIRST_ROW);
  assert.equal(autoState.selected, 5, "the first visible row is now item 5");
  assert.equal(uiAuto.wheel(lx, ly, -10_000), true); assert.equal(listScroll[0], 0, "clamped at the top");
  assert.equal(uiAuto.wheel(lx, ly, -32), false, "at the top, upward movement falls through");
  assert.equal(uiAuto.wheel(lx, ly, 1e6), true); assert.equal(listScroll[0], 90, "clamped at the last full page");
  assert.equal(uiAuto.wheel(lx, ly, 32), false, "at the end, downward movement falls through");
  assert.equal(uiAuto.wheel(5, 5, 32), false, "outside the list");
  autoState.itemCount = 50; uiAuto.frame(800, 600, 1, drawAuto);
  assert.equal(listScroll[0], 40, "a shorter list clamps its scroll slot");
  autoState.itemCount = 100;
  console.log("PASS @kite/gpu optional forms (AUTO ids, false flags, self-scrolling vlist)");
}

const autoLoop = (n: number): void => {
  for (let i = 0; i < n; i++) {
    uiAuto.wheel(wheelX, wheelY, i & 1 ? 40 : -40);
    uiAuto.frame(800, 600, 1, drawAuto);
  }
};
// The first window after new call forms can hold a few bytes of one-time V8 bookkeeping (the same amount at any
// iteration count); settle once, then measure.
await measure(autoLoop, empty.netBytes);
const resAuto = await measure(autoLoop, empty.netBytes);
console.log(`GPU UI AUTO ids + wheel + list frame:  GC=${resAuto.gcEvents}, netBytes=${resAuto.netBytes} B, ${resAuto.nsPerIter.toFixed(1)} ns/iter`);
assert.equal(resAuto.gcEvents, 0, "Expected 0 GC events with AUTO ids and a self-scrolling list");
assert.equal(resAuto.netBytes, 0, "Expected 0 net bytes allocated with AUTO ids and a self-scrolling list");
console.log("PASS @kite/gpu optional forms steady-state zero-allocation check");
// 5. scroll(): children of a clipped row move back by the offset; hit boxes only cover what is visible.
{
  const S_VIEW = style({ w: 300, h: 40, gap: 10, clip: true }), S_TILE = style({ w: 100, h: 40, bg: 0x30363dff });
  const ID_VIEW = 1, ID_TILE = 10, r = new Float32Array(4);
  let offset = 0;
  const uiScroll = new Ui({ fonts: [{ family: "sans-serif", size: 14 }] });
  const drawScroll = (u: Ui): void => {
    u.row(S_VIEW, ID_VIEW);
    u.scroll(offset);
    for (let i = 0; i < 5; i++) u.bar(-1, -1, S_TILE, ID_TILE + i);
    u.end();
  };
  const tile = (i: number): boolean => uiScroll.hitRect(ID_TILE + i, r);
  uiScroll.frame(800, 600, 1, drawScroll);
  assert.ok(uiScroll.hitRect(ID_VIEW, r)); const viewX = r[0]!, viewY = r[1]!;
  assert.ok(tile(2)); assert.deepEqual([r[0]! - viewX, r[2]], [220, 80], "a tile crossing the edge is clipped");
  assert.equal(tile(3), false, "a tile outside the clip takes no clicks");

  offset = 150; uiScroll.frame(800, 600, 1, drawScroll);
  assert.equal(tile(0), false, "scrolled out on the left");
  assert.ok(tile(1)); assert.deepEqual([r[0]! - viewX, r[2]], [0, 60], "partly scrolled out");
  assert.ok(tile(3)); assert.equal(r[0]! - viewX, 180, "children move back by the offset");
  assert.equal(uiScroll.hitTest(viewX - 20, viewY + 20), 0, "nothing is hit outside the clipped row");

  offset = -20; uiScroll.frame(800, 600, 1, drawScroll);
  assert.ok(tile(0)); assert.equal(r[0]! - viewX, 20, "a negative offset moves children forward");
  console.log("PASS @kite/gpu scroll() offsets and clipped hit boxes");

  const scrollLoop = (n: number): void => { for (let i = 0; i < n; i++) { offset = (i * 7) % 400; uiScroll.frame(800, 600, 1, drawScroll); } };
  await measure(scrollLoop, empty.netBytes);
  const resScroll = await measure(scrollLoop, empty.netBytes);
  console.log(`GPU UI scrolled row frame:             GC=${resScroll.gcEvents}, netBytes=${resScroll.netBytes} B, ${resScroll.nsPerIter.toFixed(1)} ns/iter`);
  assert.equal(resScroll.gcEvents, 0, "Expected 0 GC events with scroll()");
  assert.equal(resScroll.netBytes, 0, "Expected 0 net bytes allocated with scroll()");
}
// 6. Hit boxes grow with the nodes instead of silently dropping clicks; vlist passes the Ui to drawRow.
{
  const S_CELL = style({ w: 20, h: 20 }), ID_CELL = 100, r = new Float32Array(4);
  const uiHits = new Ui({ fonts: [{ family: "sans-serif", size: 14 }], maxNodes: 4 });
  const drawCell = (_slot: number, index: number, u: Ui): void => { u.bar(-1, -1, S_CELL, ID_CELL + index); };
  uiHits.frame(800, 600, 1, u => { u.row(); u.vlist(40, 0, 40, drawCell); u.end(); });
  assert.equal(uiHits.hitCount, 40, "all 40 cells are clickable with maxNodes: 4");
  assert.ok(uiHits.hitRect(ID_CELL + 39, r)); assert.equal(uiHits.hitTest(r[0]! + 5, r[1]! + 5), ID_CELL + 39);
  console.log("PASS @kite/gpu hit boxes grow with the nodes; vlist passes the Ui");
}
// 6b. All a Ui holds is in one Arena. A frame with no room in it is built again in a larger one, and comes out as
// in a Ui that had the room from the start: the same quads, one click, springs that moved once.
{
  const S_ROW = style({ w: 60, h: 14, bg: 0x223344ff, hoverBg: 0x334455ff }), S_DOT = style({ w: 6, h: 6, bg: 0xffcc00ff, radius: 3 }), word = utf8("row é");
  const make = (small: boolean): Ui => new Ui({ fonts: [{ family: "sans-serif", size: 10 }], maxNodes: small ? 4 : 4096, maxQuads: small ? 8 : 16384 });
  const small = make(true), large = make(false), is = small[UI_INTERNAL], il = large[UI_INTERNAL];
  let rows = 3, draws = 0, clicks = 0, lift = 0;
  const draw = (u: Ui): void => {
    draws++;
    u.col(style({ w: 800, h: 600, clip: true }));
    for (let i = 0; i < rows; i++) {
      if (u.row(S_ROW, 100 + i)) clicks++;
      u.glide(100 + i, 200); u.alpha(u.spring(i, 255, 300, 0, 0)); u.shift(i === 1 ? lift : 0, 0);
      u.text(word); u.bar(-1, -1, S_DOT); u.drag(100 + i);
      u.end();
    }
    u.end();
  };
  assert.ok(is.ar.sealed && is.f.buffer === is.ar.buffer && is.B.buffer === is.ar.buffer && is.un.buffer === is.ar.buffer, "one Arena, sealed");
  assert.equal(is.un.byteOffset, is.f.byteOffset + is.f.byteLength, "the uniforms lie right after the quads");
  const first = is.ar, at: number[] = [];
  let now = 0, grew = 0;
  const both = (what: string): void => {
    now += 16; clicks = 0; const v = is.V, d0 = draws, ns = small.frame(800, 600, 1, draw, now), ds = draws - d0, c = clicks; clicks = 0;
    const nl = large.frame(800, 600, 1, draw, now); grew += +(is.V !== v); at.push(ds);
    assert.deepEqual([ns, small.hitCount, small.hoveredId, c, small.animating], [nl, large.hitCount, large.hoveredId, clicks, large.animating], what);
    assert.deepEqual(Array.from(is.f.subarray(0, ns * QUAD_FLOATS)), Array.from(il.f.subarray(0, nl * QUAD_FLOATS)), what + ": the same quads");
  };
  const press = (x: number, y: number, down: boolean): void => { small.pointer(x, y, down); large.pointer(x, y, down); };
  both("3 rows in room for 4 nodes and 8 quads");
  assert.ok(is.ar !== first && is.ar.byteLength > first.byteLength && grew === 1 && at[0]! > 1, "a larger Arena, and draw ran again in it");
  for (let i = 0; i < 6; i++) both("springs on their way");
  // Row 2 is pressed, and released in the frame that has 150 rows: more nodes, modifiers, motion keys and quads than there is room for.
  press(30, 35, true); both("pressed"); press(30, 35, false); rows = 150;
  const before = is.ar; both("150 rows, and a click");
  assert.ok(is.ar !== before && at.at(-1)! > 1); assert.equal(clicks, 1, "clicked once, though draw ran more than once");
  for (let i = 0; i < 8; i++) { lift = i * 3; both("on, with what was moving still moving"); }
  assert.deepEqual(at.slice(-8), [1, 1, 1, 1, 1, 1, 1, 1], "with room for it, draw runs once a frame");
  const settled = is.ar; rows = 40; for (let i = 0; i < 40; i++) both("fewer rows"); rows = 150; both("and all of them again");
  assert.equal(is.ar, settled, "no Arena after the one that had room");
  // More nodes held (drag(), toggle()) than nodes drawn: room for those is carved too. A draw that throws while it
  // has no room leaves nothing behind: the next frame fits, and is drawn once.
  const few = make(true), held = few[UI_INTERNAL] as unknown as { dn: number; ar: { byteLength: number } };
  let calls = 0, fail = false;
  const drawHeld = (u: Ui): void => { calls++; u.bar(-1, -1, S_DOT, 7); for (let k = 0; k < 21; k++) u.drag(7 + k); if (fail) { for (let k = 0; k < 99; k++) u.bar(-1, -1, S_DOT); throw Error("draw failed"); } };
  few.frame(800, 600, 1, drawHeld); assert.deepEqual([held.dn, calls], [21, 2]);
  fail = true; assert.throws(() => few.frame(800, 600, 1, drawHeld), /draw failed/); fail = false;
  const size = held.ar.byteLength; calls = 0; few.frame(800, 600, 1, drawHeld); assert.deepEqual([held.dn, calls, held.ar.byteLength], [21, 1, size]);
  console.log(`PASS @kite/gpu one Arena holds a Ui: outgrown, the frame is built again in a larger one (${first.byteLength} → ${settled.byteLength} bytes), with the same quads and one click`);
}
// 7. A frame whose draw throws still consumes the click; a JS string as text fails inside draw, with a clear message.
{
  const S_BTN = style({ w: 80, h: 30 }), ID_BTN = 7, r = new Float32Array(4);
  const uiErr = new Ui({ fonts: [{ family: "sans-serif", size: 14 }] });
  let clicks = 0, fail = false;
  const drawBtn = (u: Ui): void => { u.row(); if (u.bar(-1, -1, S_BTN, ID_BTN)) clicks++; u.end(); if (fail) throw Error("plugin bug"); };
  uiErr.frame(800, 600, 1, drawBtn);
  assert.ok(uiErr.hitRect(ID_BTN, r));
  uiErr.pointer(r[0]! + 5, r[1]! + 5, true); uiErr.pointer(r[0]! + 5, r[1]! + 5, false);
  fail = true; assert.throws(() => uiErr.frame(800, 600, 1, drawBtn), /plugin bug/);
  fail = false; uiErr.frame(800, 600, 1, drawBtn);
  assert.equal(uiErr.clickedId, 0, "the click is not replayed after a frame that threw");
  assert.equal(clicks, 1);
  assert.throws(() => uiErr.frame(800, 600, 1, u => u.text("hi" as never)), /text must be Bytes .*not a string/);
  console.log("PASS @kite/gpu frames that throw consume the click; strings as text fail inside draw");
}
// 8. draw can read the frame size.
{
  const uiSize = new Ui({ fonts: [{ family: "sans-serif", size: 14 }] });
  let seen = "";
  uiSize.frame(640, 360.8, 1.25, u => { seen = u.width + "x" + u.height; });
  assert.equal(seen, "640x360.8");
  console.log("PASS @kite/gpu ui.width/height during draw");
}
// 9. Text wholly outside its clip rect emits no glyphs (headless glyphs are 0.6 em: "abcdefghij" is 60 px at 10 px).
{
  const S_CLIPPED = style({ w: 100, h: 20, clip: true }), S_OPEN = style({ w: 100, h: 20 }), word = new TextEncoder().encode("abcdefghij");
  const uiCull = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], maxQuads: 512 });
  let rowStyle = S_CLIPPED;
  const drawWords = (u: Ui): void => { u.row(rowStyle); for (let i = 0; i < 20; i++) u.text(word); u.end(); };
  assert.equal(uiCull.frame(800, 600, 1, drawWords), 20, "only the 2 words inside the 100 px clip are encoded");
  rowStyle = S_OPEN;
  assert.equal(uiCull.frame(4000, 600, 1, drawWords), 200, "without a clip, every word inside the viewport is");
  console.log("PASS @kite/gpu text outside its clip rect is culled");
}
// 10. Styles rewritten in place, place(), scrollSlot(slot), characters added on first use, setFonts and breakLines.
{
  const r = new Float32Array(4), u = new Ui({ fonts: [{ family: "sans-serif", size: 10 }] });
  const box = (id: number): [number, number, number, number] => (assert.ok(u.hitRect(id, r), `id ${id} drawn`), [r[0]!, r[1]!, r[2]!, r[3]!]);

  // style(input, id) and styles(inputs, into) rewrite in place.
  const S = styles({ cell: { w: 50, h: 10 } }), S_HOST = style({ w: 200, h: 100 }), S_FILL = style({ w: GROW, h: GROW });
  const drawCell = (ui: Ui): void => { ui.row(); ui.bar(-1, -1, S.cell, 1); ui.end(); };
  u.frame(800, 600, 1, drawCell); assert.equal(box(1)[2], 50);
  style({ w: 80, h: 10 }, S.cell); u.frame(800, 600, 1, drawCell); assert.equal(box(1)[2], 80, "style(input, id) rewrites");
  assert.equal(styles({ cell: { w: 30, h: 10 } }, S).cell, S.cell); u.frame(800, 600, 1, drawCell);
  assert.equal(box(1)[2], 30, "styles(inputs, into) rewrites");
  const cellInput = { w: 30, h: 10 };

  // Nodes sharing an id press together, and the click is reported once per draw.
  let sharedClicks = 0;
  const drawShared = (ui: Ui): void => { ui.row(); for (let i = 0; i < 3; i++) if (ui.bar(20, 10, S.cell, 5)) sharedClicks++; ui.end(); };
  u.frame(800, 600, 1, drawShared); const [sx, sy] = box(5);
  u.pointer(sx + 1, sy + 1, true); u.pointer(sx + 1, sy + 1, false); u.frame(800, 600, 1, drawShared);
  assert.equal(sharedClicks, 1, "one click for three pieces");

  // place(): out of the flow, at x/y from the parent's corner, moved by its scroll; GROW fills; on top for clicks.
  let hostScroll = 0;
  const drawPlaced = (ui: Ui): void => {
    ui.col(S_HOST, 10); ui.scroll(hostScroll);
    ui.bar(50, 20, S.cell, 11);
    ui.row(undefined, 12); ui.place(30, 40); ui.bar(10, 10, S.cell); ui.end();
    ui.col(S_FILL, 13); ui.place(0, 0); ui.end();
    ui.end();
    ui.row(undefined, 14); ui.bar(50, 20, S.cell); ui.row(); ui.place(500, 500); ui.bar(10, 10, S.cell); ui.end(); ui.end();
  };
  u.frame(800, 600, 1, drawPlaced);
  const [hx, hy] = box(10);
  assert.deepEqual(box(12), [hx + 30, hy + 40, 10, 10], "placed at (30, 40) from the parent");
  assert.deepEqual(box(13), [hx, hy, 200, 100], "a GROW placed node fills its parent");
  assert.deepEqual(box(11).slice(0, 2), [hx, hy], "placed nodes take no space in the flow");
  assert.deepEqual(box(14).slice(2), [50, 20], "nor count towards the parent's size");
  assert.equal(u.hitTest(hx + 32, hy + 42), 13, "the node drawn last takes the click");
  hostScroll = 15; u.frame(800, 600, 1, drawPlaced);
  assert.equal(box(12)[1], hy + 25, "placed nodes move with the parent's scroll");

  // scrollSlot(slot): pixel scrolling, clamped to the overflow during layout.
  const S_VIEWPORT = style({ w: 100, h: 100, clip: true }), slot = new Uint32Array(1);
  let rows = 10;
  const drawScroller = (ui: Ui): void => {
    ui.col(S_VIEWPORT); ui.scrollSlot(slot);
    for (let i = 0; i < rows; i++) ui.bar(100, 30, S.cell, 20 + i);
    ui.end();
  };
  u.frame(800, 600, 1, drawScroller);
  const [vx, vy] = box(20);
  assert.equal(u.wheel(vx + 10, vy + 10, 45.5), true); assert.equal(slot[0], 45, "moves by the pixel");
  u.frame(800, 600, 1, drawScroller); assert.equal(box(22)[1], vy + 60 - 45);
  assert.equal(u.wheel(vx + 10, vy + 10, 1e6), true); assert.equal(slot[0], 200, "stops at the overflow (300 - 100)");
  assert.equal(u.wheel(vx + 10, vy + 10, 30), false, "at the end, movement falls through");
  rows = 5; u.frame(800, 600, 1, drawScroller); assert.equal(slot[0], 50, "less content clamps the slot");
  // What was scrolled shows where it is for a second: a thumb along the far edge, as long as the view is of the
  // whole (100 px of 300, less 2 px at each end), fading at the end; with `scrollbar: 0`, none.
  const last = (n: number): number[] => { const f = u[UI_INTERNAL].f.subarray(0, n * QUAD_FLOATS), i = new Uint32Array(f.buffer, f.byteOffset, f.length); return [...f.subarray(-8, -4), i.at(-4)! & 255]; };
  rows = 10; slot[0] = 0; const bare = u.frame(800, 600, 1, drawScroller, 5000);
  u.wheel(vx + 10, vy + 10, 100); assert.equal(u.frame(800, 600, 1, drawScroller, 6000), bare + 1, "one quad more"); assert.deepEqual(last(bare + 1), [vx + 95, vy + 34, 3, 32, 0x99]);
  assert.equal(u.animating, false, "nothing moves until it fades"); assert.equal(u.frame(800, 600, 1, drawScroller, 6850), bare + 1); assert.deepEqual(last(bare + 1), [vx + 95, vy + 34, 3, 32, 0x4c]);
  assert.equal(u.animating, true); assert.equal(u.frame(800, 600, 1, drawScroller, 7000), bare, "gone after a second"); assert.equal(u.animating, false);
  const uBare = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], scrollbar: 0 }), drawn = uBare.frame(800, 600, 1, drawScroller, 1);
  uBare.wheel(vx + 10, vy + 10, 50); assert.equal(uBare.frame(800, 600, 1, drawScroller, 2), drawn);
  // While it shows, the thumb can be held and dragged: a press on it that moves on takes it along, and the slot goes
  // as far along its 200 px as the thumb along its track (64 px). A mouse presses nothing under it, and its thumb
  // fades a second after the release.
  const tin = u[UI_INTERNAL];
  u.wheel(vx + 10, vy + 10, 1); slot[0] = 100; u.frame(800, 600, 1, drawScroller, 8000);
  u.pointer(vx + 90, vy + 40, true); assert.deepEqual([tin.dg, tin.dm, u.pressedId, slot[0]], [-3, 0, 0, 100], "pressed, within 14 px of the edge");
  u.pointer(vx + 30, vy + 56, true); assert.deepEqual([tin.dm, slot[0], u.cursor], [1, 150, "default"], "16 px down the track: 50 px on"); u.pointer(vx + 30, vy + 900, true); assert.equal(slot[0], 200, "and no further than the end");
  u.pointer(vx + 30, vy - 50, true); assert.equal(slot[0], 0); u.pointer(vx + 30, vy + 40, true); assert.equal(slot[0], 100);
  assert.equal(u.frame(800, 600, 1, drawScroller, 12000), bare + 1, "it is up for as long as it is held"); assert.equal(u.animating, false);
  u.pointer(vx + 30, vy + 40, false); u.frame(800, 600, 1, drawScroller, 12100); assert.deepEqual([tin.dg, u.clickedId], [0, 0], "let go: no click");
  assert.equal(u.frame(800, 600, 1, drawScroller, 12900), bare + 1); assert.equal(u.frame(800, 600, 1, drawScroller, 13200), bare, "and gone a second after");
  // A press beside it presses what is there; a mouse resting on it keeps it up.
  u.wheel(vx + 10, vy + 10, 1); slot[0] = 100; u.frame(800, 600, 1, drawScroller, 14000);
  u.pointer(vx + 80, vy + 40, true); assert.equal(tin.dg, 0); assert.notEqual(u.pressedId, 0); u.pointer(-1, -1, false);
  u.pointer(vx + 96, vy + 40, false); u.frame(800, 600, 1, drawScroller, 14900);
  assert.equal(u.frame(800, 600, 1, drawScroller, 15800), bare + 1, "kept up"); u.pointer(-1, -1, false); assert.equal(u.frame(800, 600, 1, drawScroller, 16900), bare, "until the mouse leaves it");
  // Under a finger, what is no more than four times as long as its part in view has the thumb a wheel's has: no wider,
  // gone after a second and not to be held, so that a swipe that begins on it scrolls as any other.
  tin.th = 1; u.wheel(vx + 10, vy + 10, 1); slot[0] = 100; u.frame(800, 600, 1, drawScroller, 17000); assert.deepEqual(last(bare + 1), [vx + 95, vy + 34, 3, 32, 0x99]);
  u.pointer(vx + 90, vy + 40, true); assert.notEqual(tin.dg, -3, "a press there is on what is under it"); assert.notEqual(u.pressedId, 0); u.pointer(-1, -1, false); assert.equal(u.frame(800, 600, 1, drawScroller, 18100), bare, "gone");
  // On what is longer it is the finger's: wider (6 px), no shorter than 44 px, and it stays, to be held within 32 px of the edge.
  rows = 50; slot[0] = 700; const tall = u.frame(800, 600, 1, drawScroller, 19000);
  u.wheel(vx + 10, vy + 10, 1); slot[0] = 700; u.frame(800, 600, 1, drawScroller, 20000);
  assert.equal(u.frame(800, 600, 1, drawScroller, 30000), tall + 1, "ten seconds on"); assert.deepEqual(last(tall + 1), [vx + 92, vy + 28, 6, 44, 0x99]); assert.equal(u.animating, false);
  u.pointer(vx + 72, vy + 50, true); assert.equal(tin.dg, -3); assert.notEqual(u.pressedId, 0, "what is under it is pressed until the finger moves on");
  u.pointer(vx + 72, vy + 63, true); assert.deepEqual([u.pressedId, slot[0]], [0, 1050], "13 px of its 52: a quarter of the way on");
  u.pointer(vx + 72, vy + 63, false); u.pointer(-1, -1, false); assert.equal(u.clickedId, 0); assert.equal(u.frame(800, 600, 1, drawScroller, 40000), tall + 1, "it stays after the finger is lifted");
  // A tap lets it go, and does what a tap does: also one on the thumb, which is a tap on what is under it.
  u.pointer(vx + 72, vy + 63, true); u.pointer(vx + 72, vy + 63, false); assert.notEqual(u.clickedId, 0, "the tap is a tap"); assert.equal(slot[0], 1050);
  assert.equal(u.frame(800, 600, 1, drawScroller, 50000), tall + 1); assert.equal(u.animating, true, "and the thumb fades"); assert.equal(last(tall + 1)[4], 0x99);
  u.pointer(-1, -1, false); assert.equal(u.frame(800, 600, 1, drawScroller, 50150), tall + 1); assert.equal(last(tall + 1)[4], 0x4c); assert.equal(u.frame(800, 600, 1, drawScroller, 50300), tall, "gone");
  // So does a tap on nothing, which asks for the frame that shows it.
  u.wheel(vx + 10, vy + 10, 1); u.frame(800, 600, 1, drawScroller, 60000); u.pointer(700, 500, true); assert.equal(u.pointer(700, 500, false), true, "a frame to fade in");
  u.pointer(-1, -1, false); assert.equal(u.frame(800, 600, 1, drawScroller, 70000), tall + 1); assert.equal(u.frame(800, 600, 1, drawScroller, 70300), tall, "gone");
  rows = 10;
  tin.th = 0; slot[0] = 0;
  // What a frame scrolls under a still pointer is hovered in that frame, which draws once more for it: not in the next.
  let ran = 0; const counted = (ui: Ui): void => { ran++; drawScroller(ui); };
  u.pointer(vx + 10, vy + 10, false); u.frame(800, 600, 1, counted, 80000); assert.equal(u.hoveredId, 20);
  ran = 0; u.wheel(vx + 10, vy + 10, 45); u.frame(800, 600, 1, counted, 80100); assert.deepEqual([u.hoveredId, ran, u.animating], [21, 2, false], "in the frame that scrolled");
  ran = 0; u.frame(800, 600, 1, counted, 80200); assert.deepEqual([u.hoveredId, ran], [21, 1], "and that was all"); u.pointer(-1, -1, false); slot[0] = 0; u.frame(800, 600, 1, drawScroller, 90000);

  // Characters without a glyph are added on first use; draw runs again so its measure() calls see them.
  const T_ACCENT = utf8("café ★"), uChars = new Ui({ fonts: [{ family: "sans-serif", size: 10 }] });
  let draws = 0;
  const drawAccent = (ui: Ui): void => { draws++; ui.measure(0, T_ACCENT); ui.text(T_ACCENT); };
  uChars.frame(800, 600, 1, drawAccent);
  const atlas = uChars[UI_INTERNAL].a;
  assert.ok(atlas.xs.includes("é") && atlas.xs.includes("★") && !atlas.mx, `added: ${atlas.xs}`);
  assert.notEqual(atlas.dc(T_ACCENT, 3, T_ACCENT.length) >>> 3, 63, "é has its own glyph");
  assert.equal(draws, 2, "draw runs again after the atlas gains characters");
  uChars.frame(800, 600, 1, drawAccent); assert.equal(draws, 3, "once added, one draw per frame");

  // setFonts swaps the atlas (text scaling) and keeps the characters it has.
  const v0 = uChars[UI_INTERNAL].V;
  setFonts(uChars, [{ family: "sans-serif", size: 20 }]);
  assert.equal(uChars.lineHeight(0), 25); assert.equal(uChars[UI_INTERNAL].V, v0 + 1);
  assert.ok(uChars[UI_INTERNAL].a.xs.includes("★"));

  // breakLines (headless glyphs are 6 px at 10 px).
  const lines = new Uint32Array(8), ends = (t: string, w: number, n = 8, off = 0): number[] => {
    const count = breakLines(u, 0, utf8(t), w, lines.subarray(0, n), off);
    return [count, ...lines.subarray(0, Math.min(count, n))];
  };
  assert.deepEqual(ends("aaa bbb ccc", 45), [2, 8, 11], "breaks after the last space that fits");
  assert.deepEqual(ends("abcdefghij", 30), [2, 5, 10], "a long word breaks between characters");
  assert.deepEqual(ends("ab\ncd", 100), [2, 3, 5], "\\n breaks");
  assert.deepEqual(ends("", 100), [1, 0], "empty text is one empty line");
  assert.deepEqual(ends("aa aa aa aa", 15, 2), [4, 3, 6], "returns the full count when out is short");
  assert.deepEqual(ends("xx aaa bbb", 30, 8, 3), [2, 7, 10], "offsets are into the text");
  const sliced = { data: utf8("##aaa bbb"), offset: 2, length: 7 };
  assert.equal(breakLines(u, 0, sliced, 30, lines), 2); assert.deepEqual([...lines.subarray(0, 2)], [4, 7], "Bytes offsets are relative");
  console.log("PASS @kite/gpu style rewrite, place(), scrollSlot(slot) and its thumb, held and dragged, characters on first use, setFonts, breakLines");

  const T_PARA = utf8("The quick brown fox jumps over the lazy dog. ".repeat(8));
  const newLoop = (n: number): void => {
    for (let i = 0; i < n; i++) {
      hostScroll = i & 7; cellInput.w = 30 + (i & 7); style(cellInput, S.cell); u.frame(800, 600, 1, drawPlaced);
      u.frame(800, 600, 1, drawScroller); u.wheel(vx + 10, vy + 10, i & 1 ? 7 : -7);
      breakLines(u, 0, T_PARA, 200 + (i & 31), lines);
    }
  };
  await measure(newLoop, empty.netBytes, 20_000, 5_000);
  const resNew = await measure(newLoop, empty.netBytes, 20_000, 5_000);
  console.log(`GPU UI style rewrite + place + scrollSlot + breakLines: GC=${resNew.gcEvents}, netBytes=${resNew.netBytes} B, ${(resNew.nsPerIter / 1000).toFixed(2)} us/iter`);
  assert.equal(resNew.gcEvents, 0, "Expected 0 GC events with style rewrites, place, scrollSlot and breakLines");
  assert.equal(resNew.netBytes, 0, "Expected 0 net bytes with style rewrites, place, scrollSlot and breakLines");
}
// 11. Motion: the frame clock, spring(), alpha(), shift(), color(), size(), glide(), drag(), toggle(), shadows and gradients.
{
  const r = new Float32Array(4), u = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], maxQuads: 256 });
  const box = (id: number): number[] => (assert.ok(u.hitRect(id, r), `id ${id} drawn`), [r[0]!, r[1]!, r[2]!, r[3]!]);
  const quads = (): { f: Float32Array; i: Uint32Array } => ({ f: u[UI_INTERNAL].f.subarray(0, u.quadCount * QUAD_FLOATS), i: new Uint32Array(u[UI_INTERNAL].f.buffer, u[UI_INTERNAL].f.byteOffset, u.quadCount * QUAD_FLOATS) });
  const S = styles({
    box: { w: 40, h: 20, bg: 0x336699ff }, plain: { w: 40, h: 20 }, list: { w: 100, gap: 4 }, item: { w: 100, h: 20, bg: 0x222222ff },
    card: { w: 60, h: 30, bg: 0x111111ff, radius: 6, shadow: 12, shadowColor: 0x00000080, shadowY: 4, clip: true },
    grad: { w: 60, h: 30, bg: 0xff0000ff, bg2: 0x0000ffff }, view: { w: 100, h: 50, clip: true },
  });

  // The clock: 16.67 ms per frame when no time is given; given times are used; dt is 0 on a second draw.
  let dts: number[] = [], clicked = 0;
  const drawClock = (ui: Ui): void => { dts.push(Math.round(ui.dt)); ui.row(); if (ui.bar(-1, -1, S.box, 1)) clicked++; ui.end(); };
  u.frame(800, 600, 1, drawClock); u.frame(800, 600, 1, drawClock);
  const t0 = u.now; u.frame(800, 600, 1, drawClock, t0 + 8); u.frame(800, 600, 1, drawClock, t0 + 5000);
  assert.deepEqual(dts, [17, 17, 8, 17], "dt: nominal, nominal, given, nominal after a pause");
  assert.equal(u.now, t0 + 5000);
  const [bx, by] = box(1); dts = [];
  u.pointer(bx! + 2, by! + 2, true); u.pointer(bx! + 2, by! + 2, false); u.frame(800, 600, 1, drawClock);
  assert.deepEqual([clicked, ...dts], [1, 17, 0], "a click frame draws twice, the second time with dt 0");
  u.pointer(-1, -1, false);

  // spring(): starts at the target (or `from`), travels when the target changes, rests exactly on it, in whole numbers.
  let target = 0, bounce = 0, from: number | undefined, seen: number[] = [], useSpring = true;
  const drawSpring = (ui: Ui): void => { if (useSpring) seen.push(ui.spring(7, target, 200, bounce, from)); };
  const run = (frames: number, stepMs?: number): number[] => {
    seen = [];
    for (let i = 0; i < frames; i++) u.frame(800, 600, 1, drawSpring, stepMs === undefined ? undefined : u.now + stepMs);
    return seen;
  };
  target = 100; assert.deepEqual(run(2), [100, 100], "a new spring starts at its target");
  assert.equal(u.animating, false, "and asks for no frames");
  target = 0; const down = run(40);
  assert.equal(down[0]! < 100 && down[0]! > 60, true, `the first frame already moves (${down[0]})`);
  assert.ok(down.every((v, i) => Number.isInteger(v) && (i === 0 || v <= down[i - 1]!)), "whole numbers, never overshooting without bounce");
  assert.equal(down.at(-1), 0); assert.equal(u.animating, false, "at rest it stops asking for frames");
  const restAt = down.indexOf(0); assert.ok(restAt > 8 && restAt < 24, `a 200 ms spring rests after ${restAt} frames`);
  // The same motion at 120 Hz and at 30 Hz: every other / every second sample matches within a unit.
  target = 100; run(60); target = 0; const hz60 = run(20, 1000 / 60);
  target = 100; run(60); target = 0; const hz120 = run(40, 1000 / 120);
  target = 100; run(60); target = 0; const hz30 = run(10, 1000 / 30);
  for (let i = 0; i < 10; i++) {
    assert.ok(Math.abs(hz120[i * 2 + 1]! - hz60[i]!) <= 1, `120 Hz matches 60 Hz at ${i}`);
    assert.ok(Math.abs(hz30[i]! - hz60[i * 2 + 1]!) <= 1, `30 Hz matches 60 Hz at ${i}`);
  }
  target = 100; bounce = 0.5; run(60); target = 0; const bouncy = run(60);
  assert.ok(Math.min(...bouncy) < -3, `bounce overshoots (${Math.min(...bouncy)})`); assert.equal(bouncy.at(-1), 0);
  // `from`, and starting over after a frame that didn't use the key.
  bounce = 0; target = 255; useSpring = false; run(1); useSpring = true; from = 0;
  const enter = run(30); assert.equal(enter[0], 0, "a key not used last frame starts at `from`"); assert.equal(enter.at(-1), 255);
  from = undefined; useSpring = false; run(1); useSpring = true; assert.equal(run(1)[0], 255, "without `from`, at the target");
  // The same key in the same frame (a click's second draw) advances once.
  target = 0; let twice: number[] = [];
  u.frame(800, 600, 1, (ui) => { twice = [ui.spring(7, 0, 200), ui.spring(7, 0, 200)]; });
  assert.equal(twice[0], twice[1], "one advance per frame"); assert.ok(twice[0]! < 255);
  // Many keys: the table grows, and keys that are no longer used are forgotten.
  let many = 600;
  const drawMany = (ui: Ui): void => { for (let k = 0; k < many; k++) ui.spring(1000 + k, k, 200, 0, 0); };
  for (let i = 0; i < 40; i++) u.frame(800, 600, 1, drawMany);
  let sum = 0; u.frame(800, 600, 1, (ui) => { for (let k = 0; k < many; k++) sum += ui.spring(1000 + k, k); });
  assert.equal(sum, (many * (many - 1)) / 2, "600 springs each rest on their own target");
  console.log(`PASS @kite/gpu clock and spring(): rests in ${restAt} frames, frame-rate independent, bounce, from, 600 keys`);

  // alpha(): scales the colours' alpha for the node and what is inside it; nests; 0 draws and hits nothing.
  let a1 = 255, a2 = 255;
  const drawAlpha = (ui: Ui): void => {
    ui.col(S.list, 20); ui.alpha(a1);
    ui.bar(-1, -1, S.box, 21); ui.bar(-1, -1, S.box, 22); ui.alpha(a2);
    ui.end();
    ui.bar(-1, -1, S.box, 23);
  };
  const alphas = (): number[] => { u.frame(800, 600, 1, drawAlpha); const q = quads(); return Array.from({ length: u.quadCount }, (_, k) => q.i[k * 8 + 4]! & 255); };
  assert.deepEqual(alphas(), [255, 255, 255], "opaque by default");
  a1 = 128; assert.deepEqual(alphas(), [128, 128, 255], "a container's alpha covers its children, not what follows it");
  a2 = 128; assert.deepEqual(alphas(), [128, 64, 255], "alphas nest by multiplying");
  a1 = 0; assert.deepEqual(alphas(), [255], "at 0 nothing inside is drawn");
  assert.equal(u.hitRect(21, r), false, "or takes clicks"); assert.ok(u.hitRect(23, r));

  // shift(): moves the node and its children, not its siblings; color(): replaces a background or a text's colour.
  let dx = 0, tint = 0, mixT = 0;
  const T_X = utf8("x");
  const drawShift = (ui: Ui): void => {
    ui.col(S.list, 30); ui.shift(dx, dx * 2);
    ui.bar(-1, -1, S.box, 31);
    ui.end();
    ui.bar(-1, -1, S.plain, 32); if (tint) ui.color(tint, 0x00ff00ff, mixT);
    ui.text(T_X); if (tint) ui.color(tint);
  };
  u.frame(800, 600, 1, drawShift); const at0 = [box(30), box(31), box(32)];
  dx = 10; u.frame(800, 600, 1, drawShift);
  assert.deepEqual(box(30).slice(0, 2), [at0[0]![0]! + 10, at0[0]![1]! + 20]); assert.deepEqual(box(31).slice(0, 2), [at0[1]![0]! + 10, at0[1]![1]! + 20], "children follow");
  assert.deepEqual(box(32), at0[2], "siblings stay");
  assert.equal(u.quadCount, 2, "a style without a background paints nothing");
  tint = 0xff0000ff; u.frame(800, 600, 1, drawShift);
  let q = quads(); assert.equal(u.quadCount, 3); assert.equal(q.i[8 + 4], 0xff0000ff, "color() paints a box its style doesn't"); assert.equal(q.i[16 + 4], 0xff0000ff, "and a text's glyphs");
  mixT = 255; u.frame(800, 600, 1, drawShift); assert.equal(quads().i[8 + 4], 0x00ff00ff, "t = 255 is the `to` colour");
  mixT = 128; u.frame(800, 600, 1, drawShift); assert.equal(quads().i[8 + 4], 0x7f8000ff, "t = 128 is halfway");

  // size(): replaces the style's size; negative keeps it.
  let sw = -1, sh = -1;
  const drawSize = (ui: Ui): void => { ui.col(S.view, 40); ui.size(sw, sh); ui.bar(-1, -1, S.box); ui.end(); ui.bar(-1, -1, S.box, 41); };
  u.frame(800, 600, 1, drawSize); assert.deepEqual(box(40).slice(2), [100, 50]); const below = box(41)[1]!;
  sh = 10; u.frame(800, 600, 1, drawSize); assert.deepEqual(box(40).slice(2), [100, 10], "height replaced, width kept");
  assert.equal(box(41)[1], below - 20, "what follows moves up (the pair is centred)");
  console.log("PASS @kite/gpu alpha(), shift(), color(), size()");

  // glide(): a node whose place in its parent changed travels there; scrolling the parent is not a change.
  const order = [0, 1, 2]; let listScroll = 0, glideMs = 200;
  const drawList = (ui: Ui): void => {
    ui.col(S.view); ui.scroll(listScroll);
    for (let i = 0; i < 3; i++) { ui.bar(-1, -1, S.item, 50 + order[i]!); ui.glide(order[i]!, glideMs); }
    ui.end();
  };
  u.frame(800, 600, 1, drawList); assert.equal(u.animating, false, "nothing glides on the first frame");
  const y0 = box(50)[1]!, y2 = y0 + 40;
  order.reverse(); u.frame(800, 600, 1, drawList);
  const firstY = box(50)[1]!; assert.ok(firstY > y0 && firstY < y0 + 20, `moved to the end, item 0 starts near where it was (${firstY - y0})`);
  assert.equal(box(51)[1], y0 + 20, "the middle item doesn't move"); assert.ok(u.animating);
  let frames = 1; while (u.animating && frames < 100) { u.frame(800, 600, 1, drawList); frames++; }
  assert.equal(box(50)[1], y2, "and rests on its new place"); assert.ok(frames > 8 && frames < 40, `in ${frames} frames`);
  listScroll = 10; u.frame(800, 600, 1, drawList);
  assert.equal(box(52)[1], y0 - 10 + 10, "scrolled items are clipped at the view's edge"); assert.equal(box(50)[1], y2 - 10, "scrolling moves items at once");
  assert.equal(u.animating, false, "without starting a glide");
  listScroll = 0; glideMs = 0; order.reverse(); u.frame(800, 600, 1, drawList);
  assert.equal(box(50)[1], y0, "0 ms jumps"); assert.equal(u.animating, false);
  console.log(`PASS @kite/gpu glide(): a reorder settles in ${frames} frames; scrolling doesn't glide`);

  // drag(): a draggable node reports dragging past 4 px and a drop instead of a click; others click as before.
  let dragState: number[] = [], clicks = 0, moved: number[] = [];
  const drawDrag = (ui: Ui): void => {
    ui.row();
    if (ui.bar(-1, -1, S.box, 60)) clicks += 1;
    const d = ui.drag(60); dragState.push(d); if (d) moved = [ui.dragX, ui.dragY];
    if (ui.bar(-1, -1, S.box, 61)) clicks += 10;
    ui.end();
  };
  const frame = (): number => { dragState = []; u.frame(800, 600, 1, drawDrag); return dragState[0]!; };
  frame(); const [gx, gy] = box(60), [hx2] = box(61);
  u.pointer(gx! + 5, gy! + 5, false); frame(); assert.equal(u.cursor, "grab", "the cursor over what can be dragged is an open hand");
  u.pointer(gx! + 5, gy! + 5, true); assert.equal(frame(), 0, "pressed, not yet dragged"); assert.equal(u.cursor, "grab");
  assert.equal(u.pointer(gx! + 7, gy! + 5, true), false, "inside the slop nothing changes");
  assert.equal(u.pointer(gx! + 25, gy! + 9, true), true, "past it every move redraws"); assert.equal(frame(), 1); assert.deepEqual(moved, [20, 4]);
  assert.equal(u.pointer(hx2! + 5, gy! + 5, true), true); frame(); assert.equal(u.hoveredId, 60, "the dragged node stays hovered over others"); assert.equal(u.cursor, "grabbing", "and a closed one while it is");
  assert.equal(u.pointer(hx2! + 5, gy! + 5, false), true); frame(); assert.equal(u.cursor, "pointer", "let go over a node that is pressed, not dragged: a pointing one");
  assert.deepEqual(dragState, [2, 0], "the drop is reported once, and draw runs again"); assert.equal(clicks, 0, "a drag never clicks");
  assert.deepEqual(moved, [hx2! - gx!, 0], "dragX/dragY still say where on the drop frame"); frame(); assert.equal(u.dragX, 0, "and not after");
  // Draw can say otherwise, for the frame it says it in.
  u.frame(800, 600, 1, (ui) => { drawDrag(ui); if (ui.hoveredId === 61) ui.cursor = "not-allowed"; }); assert.equal(u.cursor, "not-allowed"); frame(); assert.equal(u.cursor, "pointer");
  u.pointer(gx! + 5, gy! + 5, true); u.pointer(gx! + 5, gy! + 5, false); frame(); assert.equal(clicks, 1, "a press without movement clicks");
  u.pointer(hx2! + 5, gy! + 5, true); u.pointer(hx2! + 30, gy! + 5, true); u.pointer(hx2! + 30, gy! + 5, false); frame();
  assert.equal(clicks, 11, "a node that isn't draggable clicks even if the pointer moved inside it");
  // pointerX/pointerY: a draw that reads them is redrawn when the pointer moves.
  u.pointer(-1, -1, false); let px = 0;
  u.frame(800, 600, 1, drawDrag); assert.equal(u.pointer(300, 300, false), false, "a move over nothing redraws nothing");
  u.frame(800, 600, 1, (ui) => { px = ui.pointerX; }); assert.equal(px, 300);
  assert.equal(u.pointer(301, 300, false), true, "unless draw read the pointer");
  u.pointer(-1, -1, false);
  console.log("PASS @kite/gpu drag() and pointer position");

  // A lifted finger's pointer leaves before the drop's frame is drawn: the drop still says how far it was dragged.
  frame(); u.pointer(gx! + 5, gy! + 5, true); u.pointer(gx! + 5, gy! + 45, true); u.pointer(gx! + 5, gy! + 45, false); u.pointer(-1, -1, false);
  moved = []; frame(); assert.deepEqual(dragState, [2, 0]); assert.deepEqual(moved, [0, 40], "the drop keeps its distance after the pointer left");
  // A hold: drag(id, ms) tells the host how long a finger rests before the drag begins, and the host begins it.
  const inner = u[UI_INTERNAL], drawHold = (ui: Ui): void => { ui.row(); ui.bar(-1, -1, S.box, 60); dragState.push(ui.drag(60, 250)); ui.end(); };
  const holdFrame = (): number => { dragState = []; u.frame(800, 600, 1, drawHold); return dragState[0]!; };
  holdFrame(); const [kx, ky] = box(60) as [number, number];
  u.pointer(kx + 5, ky + 5, true); assert.equal(inner.dh & 0xffff, 250, "the pressed node's hold time is there for the host");
  assert.equal(holdFrame(), 0, "pressed and resting: not dragged yet");
  assert.equal(inner.lf(), true, "the host says the finger has rested long enough"); assert.equal(inner.lf(), false, "once");
  assert.equal(holdFrame(), 1, "lifted without moving"); assert.equal(u.dragY, 0);
  u.pointer(kx + 5, ky + 5, false); assert.equal(holdFrame(), 2, "and dropped, not clicked"); u.pointer(-1, -1, false);
  u.pointer(kx + 5, ky + 5, true); u.pointer(kx + 5, ky + 30, true); assert.equal(holdFrame(), 1, "a mouse just moves: no waiting"); u.pointer(-1, -1, false); holdFrame();
  // Whether a swipe from the press point could scroll: only where a self-scrolling container has more than fits.
  const slot = new Uint32Array(1), drawScroll = (tall: number) => (ui: Ui): void => {
    ui.col(S.view); ui.scrollSlot(slot); ui.bar(-1, -1, S.box, 60); ui.drag(60, 250); ui.bar(40, tall, S.plain); ui.end();
    ui.bar(-1, -1, S.box, 61); ui.drag(61, 250);
  };
  u.frame(800, 600, 1, drawScroll(200)); u.frame(800, 600, 1, drawScroll(200));
  u.pointer(box(60)[0]! + 5, box(60)[1]! + 5, true); assert.equal(inner.cs(), true, "inside a list with more than fits, a swipe may be a scroll");
  u.pointer(-1, -1, false); u.pointer(box(61)[0]! + 5, box(61)[1]! + 5, true); assert.equal(inner.cs(), false, "outside it, it can't be");
  u.pointer(-1, -1, false); u.frame(800, 600, 1, drawScroll(10)); u.frame(800, 600, 1, drawScroll(10));
  u.pointer(box(60)[0]! + 5, box(60)[1]! + 5, true); assert.equal(inner.cs(), false, "nor in a list that fits"); u.pointer(-1, -1, false);
  console.log("PASS @kite/gpu drag(): the drop distance survives the pointer leaving; hold-to-drag; what could scroll");

  // toggle(): a click flips one; a press swept across others sets each of them to what the first became.
  const on = [false, true, false, false], flipped: number[] = [];
  let backwards = false, pressed = 0;
  const drawToggles = (ui: Ui): void => {
    ui.col();
    for (let n = 0; n < 4; n++) {
      const i = backwards ? 3 - n : n;
      if (ui.bar(-1, -1, S.box, 70 + i)) pressed++;
      const now = ui.toggle(70 + i, on[i]!);
      if (now !== on[i]) { on[i] = now; flipped.push(i); }
    }
    ui.bar(-1, -1, S.box, 79);                            // not a toggle: a sweep passes over it
    ui.end();
  };
  const toggles = (): string => { u.frame(800, 600, 1, drawToggles); return on.map(Number).join(""); };
  const at = (i: number): number => box(70 + i)[1]! + 10;
  assert.equal(toggles(), "0100"); const tx = box(70)[0]! - 5;
  u.pointer(tx + 10, at(0), true); assert.equal(toggles(), "0100", "pressed: nothing yet"); u.pointer(tx + 10, at(0), false);
  assert.equal(toggles(), "1100", "a click flips it"); assert.equal(pressed, 1, "the node still reports its click");
  assert.equal(toggles(), "1100", "once");
  u.pointer(tx + 10, at(2), true); u.pointer(tx + 16, at(2), true); assert.equal(toggles(), "1110", "a sweep begins past the slop: the pressed one flips");
  u.pointer(tx + 16, at(3), true); assert.equal(toggles(), "1111", "and each one it reaches is set to match");
  u.pointer(tx + 16, at(1), true); assert.equal(toggles(), "1111", "those already there stay");
  u.pointer(tx + 16, at(1), false); assert.equal(toggles(), "1111", "letting go flips nothing"); assert.equal(pressed, 1, "and clicks nothing");
  u.pointer(tx + 10, at(3), true); u.pointer(tx + 16, at(3), true); u.pointer(tx + 16, at(0), true);
  assert.equal(toggles(), "0000", "a fast sweep sets every one on its path, not only where the pointer was seen");
  u.pointer(tx + 16, box(79)[1]! + 10, true); u.pointer(tx + 16, at(1), true); backwards = true;
  assert.equal(toggles(), "0000", "back over them, drawn in another order: still what the first became"); u.pointer(tx + 16, at(1), false);
  u.pointer(tx + 10, at(1), true); u.pointer(tx + 16, at(1), true); u.pointer(tx + 16, at(2), true); u.pointer(-1, -1, false);
  assert.equal(toggles(), "0110", "a sweep that is cancelled keeps what it set"); backwards = false;
  toggles(); u.pointer(tx + 10, at(0), true); assert.equal(inner.dh & 0xffff, 250, "a finger rests 250 ms to begin a sweep, unless told otherwise");
  assert.equal(inner.lf(), true); assert.equal(toggles(), "1110", "the hold flips the pressed one");
  u.pointer(tx + 10, at(3), true); u.pointer(tx + 10, at(3), false); assert.equal(toggles(), "1111", "and the sweep goes on from there");
  assert.deepEqual(flipped, [0, 2, 3, 0, 1, 2, 3, 2, 1, 0, 3], "each change is reported once, in draw order"); u.pointer(-1, -1, false);
  console.log("PASS @kite/gpu toggle(): click, sweep, fast sweep, hold");

  // Shadows and gradients: a shadow is one quad under the box, larger by the blur and outside the box's own clip.
  u.frame(800, 600, 1, (ui) => { ui.row(S.card, 70); ui.end(); ui.bar(-1, -1, S.grad); });
  q = quads(); const [cx, cy] = box(70);
  assert.equal(u.quadCount, 3);
  assert.deepEqual([q.f[0], q.f[1], q.f[2], q.f[3]], [cx! - 12, cy! - 12 + 4, 60 + 24, 30 + 24], "the shadow quad");
  assert.deepEqual([q.i[4], q.i[6], q.i[7]], [0x00000080, (12 * 4) << 16 | 6 * 4, 0x200], "its colour, radius | blur, and the outer clip with the shadow bit");
  assert.equal(q.i[8 + 7]! >> 1 & 255, 1, "the box itself is inside its own clip");
  assert.deepEqual([q.i[16 + 4], q.i[16 + 5], q.i[16 + 7]], [0xff0000ff, 0x0000ffff, 0x400], "a gradient carries its end colour and bit");
  console.log("PASS @kite/gpu shadows and gradients");

  // raise(): the subtree is encoded last (on top, hit first) and outside the clips around it; layout is unchanged.
  let lift = false;
  const drawRaise = (ui: Ui): void => {
    ui.col(S.view);
    ui.bar(-1, -1, S.item, 100); if (lift) { ui.shift(0, -30); ui.raise(); }
    ui.bar(-1, -1, S.item, 101);
    ui.end();
    ui.bar(-1, -1, S.box, 102);
  };
  u.frame(800, 600, 1, drawRaise); const flat = [box(100), box(101), box(102)], order0 = Array.from(quads().f.filter((_, k) => k % 8 === 1));
  lift = true; u.frame(800, 600, 1, drawRaise); q = quads();
  assert.deepEqual([box(101), box(102)], [flat[1], flat[2]], "the others stay where they were");
  assert.deepEqual(box(100), [flat[0]![0], flat[0]![1]! - 30, 100, 20], "the raised node is whole outside its parent's clip");
  assert.deepEqual(Array.from(q.f.filter((_, k) => k % 8 === 1)), [order0[1], order0[2], order0[0]! - 30], "and its quad comes last");
  assert.equal(q.i[16 + 7]! >> 1 & 255, 0, "clipped by the viewport only");
  assert.equal(u.hitTest(flat[0]![0]! + 5, flat[0]![1]! - 25), 100, "it takes clicks where it is drawn");
  // sprite(): a box at x/y from its container's corner, taking no space.
  u.frame(800, 600, 1, (ui) => { ui.col(S.view, 110); ui.sprite(30, 12, 6, 4, S.box); ui.bar(-1, -1, S.item, 111); ui.end(); });
  q = quads(); const [vx0, vy0] = box(110);
  assert.deepEqual([q.f[0]! - vx0!, q.f[1]! - vy0!, q.f[2], q.f[3]], [30, 12, 6, 4]); assert.deepEqual(box(111).slice(0, 2), [vx0, vy0], "what follows starts at the top");
  // animate(ms): asks to be woken; animate() asks for the next frame.
  const wakeAt = (): number => u[UI_INTERNAL].B[16]! && Math.round(u[UI_INTERNAL].B[16]! - u.now);
  u.frame(800, 600, 1, (ui) => { ui.animate(500); ui.animate(2000); }); assert.deepEqual([u.animating, wakeAt()], [false, 500], "the earliest wake-up wins");
  u.frame(800, 600, 1, (ui) => { ui.animate(); }); assert.deepEqual([u.animating, wakeAt()], [true, 0]);
  u.frame(800, 600, 1, () => {}); assert.deepEqual([u.animating, wakeAt()], [false, 0], "requests last one frame");
  // speed: time for dt and the springs runs that much slower; now() stays real.
  let slowDt = 0;
  u.frame(800, 600, 1, () => {}, 5000); u.speed = 0.25; u.frame(800, 600, 1, (ui) => { slowDt = ui.dt; }, 5016);
  assert.deepEqual([slowDt, u.now, u.speed], [4, 5016, 0.25]); u.speed = 1;
  console.log("PASS @kite/gpu raise(), sprite(), animate(ms), speed");

  // Steady state: springs retargeting, a list reordering under glide, fades, shifts, colours, sizes and a drag.
  let tick = 0;
  const drawBusy = (ui: Ui): void => {
    const flip = (tick >> 5) & 1;
    ui.col(S.view); ui.size(-1, ui.spring(1, flip ? 50 : 30, 150));
    for (let i = 0; i < 3; i++) {
      const id = flip ? 2 - i : i;
      ui.bar(-1, -1, S.item, 80 + id); ui.glide(10 + id, 180, 0.2);
      ui.color(0x222222ff, 0x2266ccff, ui.spring(20 + id, (tick >> 4) % 3 === id ? 255 : 0, 120));
    }
    ui.end();
    ui.row(S.card, 90); ui.alpha(ui.spring(2, flip ? 255 : 40)); ui.shift(ui.spring(3, flip ? 0 : 24, 200, 0.4), 0); ui.raise();
    ui.text(T_X); ui.sprite(tick & 31, 4, 3, 3, S.box);
    ui.end();
    ui.drag(80); ui.toggle(81, flip > 0); ui.animate(300);
  };
  const busyLoop = (n: number): void => { for (let i = 0; i < n; i++) { tick++; u.frame(800, 600, 1, drawBusy); } };
  await measure(busyLoop, empty.netBytes, 20_000, 5_000);
  const resBusy = await measure(busyLoop, empty.netBytes, 20_000, 5_000);
  console.log(`GPU UI springs + glide + alpha + shift + color + size: GC=${resBusy.gcEvents}, netBytes=${resBusy.netBytes} B, ${resBusy.nsPerIter.toFixed(1)} ns/iter`);
  assert.equal(resBusy.gcEvents, 0, "Expected 0 GC events with motion");
  assert.equal(resBusy.netBytes, 0, "Expected 0 net bytes with motion");
  // A list scrolling through keys forever (new springs every frame, old ones forgotten) stays allocation-free too.
  let firstKey = 0;
  const drawChurn = (ui: Ui): void => { ui.col(S.view); for (let i = 0; i < 12; i++) { ui.bar(-1, -1, S.item); ui.alpha(ui.spring(5000 + firstKey + i, 255, 150, 0, 0)); ui.glide(5000 + firstKey + i); } ui.end(); };
  const churnLoop = (n: number): void => { for (let i = 0; i < n; i++) { firstKey = (firstKey + 1) % 100_000; u.frame(800, 600, 1, drawChurn); } };
  await measure(churnLoop, empty.netBytes, 20_000, 5_000);
  const resChurn = await measure(churnLoop, empty.netBytes, 20_000, 5_000);
  console.log(`GPU UI 12 springs + glides, a new key every frame:      GC=${resChurn.gcEvents}, netBytes=${resChurn.netBytes} B, ${resChurn.nsPerIter.toFixed(1)} ns/iter`);
  assert.equal(resChurn.gcEvents, 0, "Expected 0 GC events with churning keys");
  assert.equal(resChurn.netBytes, 0, "Expected 0 net bytes with churning keys");
  console.log("PASS @kite/gpu motion steady-state zero-allocation checks");
}
// 12. Selectable text. Headless glyphs are 6 px wide at 10 px and lines 13 px tall, and with a plain root style the
// page starts at (0, 0): "hello brave world " is at x 10…118, y 10…23, character i from 10 + 6 i.
{
  const u = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], rootStyle: style() }), inner = u[UI_INTERNAL];
  const S = styles({ page: { w: 400, pad: 10, gap: 4 }, row: { gap: 10 }, cell: { w: 80 }, icon: { select: false }, link: { w: 200, h: 20 }, btn: { w: 80, h: 20 }, scrim: { w: 400, h: 40 } });
  const T_ONE = utf8("hello brave world "), T_TWO = utf8("second line"), T_ADA = utf8("Ada"), T_CITY = utf8("London"), T_ICON = utf8("*");
  let clicks = 0, inDraw: string | null = null, nudge = 0, scrim = false;
  const drawText = (ui: Ui): void => {
    ui.col(S.page); ui.shift(nudge, 0); if (inDraw === "") inDraw = ui.selectedText();    // as a Copy button drawn first would read it
    ui.text(T_ONE); ui.text(T_TWO);                                                       // y 10 and 27
    ui.row(S.row); ui.text(T_ADA, S.cell); ui.text(T_CITY, S.cell); ui.text(T_ICON, S.icon); ui.end();   // y 44; x 10, 100, 190
    if (ui.row(S.link, 5)) clicks++; ui.text(T_TWO); ui.end();                            // y 61, 20 tall
    ui.button(6, T_ADA, S.btn);                                                           // y 85
    if (scrim) { ui.row(S.scrim, 7); ui.place(0, 0); ui.end(); }                          // over the first two lines
    ui.end();
  };
  const frame = (): number => u.frame(800, 600, 1, drawText);
  const drag = (x0: number, y0: number, x1: number, y1: number): void => { u.pointer(x0, y0, true); u.pointer(x1, y1, true); u.pointer(x1, y1, false); frame(); };
  const plain = frame();
  assert.equal(u.hasSelection, false); assert.equal(u.selectedText(), "");
  // A press on text, dragged: from the caret nearest the press to the one nearest the pointer.
  u.pointer(47, 15, true); assert.equal(u.hasSelection, false, "a press selects nothing yet");
  assert.equal(u.pointer(75, 15, true), true, "dragging it redraws"); assert.equal(u.selectedText(), "brave");
  const n = frame(), q = inner.f.subarray(0, n * QUAD_FLOATS), qi = new Uint32Array(inner.f.buffer, inner.f.byteOffset, n * QUAD_FLOATS);
  assert.deepEqual([q[0], q[1], q[2], q[3], qi[4]], [46, 10, 30, 13, 0x3b82f670], "the selection is one box behind the glyphs");
  assert.equal(n, plain + 1, "and nothing else");
  u.pointer(75, 15, false); frame(); assert.equal(u.selectedText(), "brave", "letting go keeps it");
  // Across texts: a line that ends in a space runs on (a wrapped paragraph), others break; cells are tab-separated.
  drag(47, 15, 47, 33); assert.equal(u.selectedText(), "brave world second");
  drag(53, 33, 119, 50); assert.equal(u.selectedText(), "line\nAda\tLon"); inDraw = ""; frame(); assert.equal(inDraw, "line\nAda\tLon", "inside draw too");
  drag(119, 50, 47, 15); assert.equal(u.selectedText(), "brave world second line\nAda\tLon", "backwards is the same selection");
  // Words and whole texts (a double and a triple click, a finger's rest), then Shift to extend.
  const click = (x: number, y: number): number => { u.pointer(x, y, true); u.pointer(x, y, false); return u.hitTest(x, y); };
  click(47, 15); assert.equal(inner.su(1), true); assert.equal(u.selectedText(), "brave");
  click(47, 15); inner.su(2); assert.equal(u.selectedText(), "hello brave world ");
  click(300, 15); assert.equal(inner.su(1), false, "a double click beside the text selects nothing");
  // A double click's press selects the word at once; its release keeps it; held and dragged it grows by words on
  // either side of that one, a triple click's by whole texts, and so does what a finger rested on.
  const press = (unit: number): string => { click(47, 15); u.pointer(47, 15, true); u.hitTest(47, 15); inner.su(unit); return u.selectedText(); };
  const to = (x: number, y: number): string => { u.pointer(x, y, true); return u.selectedText(); };
  assert.equal(press(1), "brave"); u.pointer(47, 15, false); assert.equal(u.selectedText(), "brave", "the release keeps the word");
  assert.deepEqual([press(1), to(90, 15), to(20, 15), to(30, 33)], ["brave", "brave world", "hello brave", "brave world second"]);
  u.pointer(30, 33, false); assert.equal(u.selectedText(), "brave world second");
  assert.deepEqual([press(2), to(30, 33)], ["hello brave world ", "hello brave world second line"]); u.pointer(30, 33, false);
  click(300, 80); u.pointer(47, 15, true); inner.lf(true); assert.deepEqual([u.selectedText(), to(20, 15), to(90, 15)], ["brave", "hello brave", "brave world"]); u.pointer(90, 15, false);
  click(47, 15); inner.su(1); u.pointer(53, 33, true, true); u.pointer(53, 33, false);
  assert.equal(u.selectedText(), "brave world second ", "Shift and a press extend the selection to there");
  // What lets go of it: a click on nothing or on text, at the release. A press that is taken away (a finger's, to
  // scroll) doesn't, nor does a button (so one can copy), and a button's label is never selected.
  u.pointer(40, 95, true); u.pointer(40, 95, false); frame(); assert.equal(u.selectedText(), "brave world second ");
  u.pointer(300, 300, true); u.pointer(-1, -1, false); u.pointer(47, 33, true); u.pointer(-1, -1, false);
  assert.equal(u.selectedText(), "brave world second ", "a press taken away, on nothing or on text, keeps it");
  u.pointer(300, 300, true); assert.equal(u.hasSelection, true); assert.equal(u.pointer(300, 300, false), true); assert.equal(u.hasSelection, false, "a click on nothing deselects");
  drag(47, 15, 75, 15); u.pointer(53, 33, true); assert.equal(u.selectedText(), "brave"); u.pointer(53, 33, false); assert.equal(u.hasSelection, false, "and so does one on text");
  // Text in something clickable: a tap clicks, a drag selects and doesn't click.
  frame(); u.pointer(20, 70, true); u.pointer(20, 70, false); frame(); assert.deepEqual([clicks, u.hasSelection], [1, false]);
  drag(20, 70, 52, 70); assert.deepEqual([clicks, u.selectedText()], [1, "cond "]);
  // Everything: all text in draw order, without what is styled `select: false` and without button labels.
  u.selectAll(); frame(); assert.equal(u.selectedText(), "hello brave world second line\nAda\tLondon\nsecond line");
  u.deselect(); assert.equal(u.selectedText(), "");
  // A finger: the press asks its host for a rest of 450 ms (so a swipe can scroll), which selects the word under it.
  u.pointer(47, 15, true); assert.deepEqual([inner.dh & 0xffff, inner.dh & 0x40000], [450, 0x40000]); frame();   // frames go by while it rests
  assert.equal(inner.lf(true), true); assert.equal(u.selectedText(), "brave"); frame(); assert.equal(u.selectedText(), "brave", "the finger still, the word stays");
  u.pointer(111, 15, true); u.pointer(-1, -1, false);
  assert.equal(u.selectedText(), "brave world", "and moving on extends it");
  u.pointer(47, 15, false); assert.equal(u.cursor, "text", "the pointer is over text"); u.pointer(300, 300, false); assert.equal(u.cursor, "default");
  // The cursor stays an I-beam for as long as a drag selects, also off the text; over a row that takes clicks it is a hand.
  const before = u.selectedText(); u.pointer(47, 15, true); u.pointer(75, 15, true); u.pointer(300, 300, true); assert.equal(u.cursor, "text"); u.pointer(75, 15, true); u.pointer(75, 15, false); frame();
  // Up to 3 px above or below a text is on it, so the gap between two lines is: the I-beam stays there, and a drag from there selects.
  u.pointer(47, 8, false); assert.equal(u.cursor, "text"); u.pointer(47, 5, false); assert.equal(u.cursor, "default"); u.pointer(47, 25, false); assert.equal(u.cursor, "text", "between two lines 4 px apart");
  u.pointer(47, 24, true); u.pointer(77, 24, true); u.pointer(77, 24, false); frame(); assert.equal(u.selectedText(), "brave", "from the nearer of the two");
  u.pointer(20, 70, false); frame(); assert.deepEqual([u.hoveredId, u.cursor], [5, "pointer"]); click(47, 15); u.pointer(47, 15, true); u.pointer(111, 15, true); u.pointer(-1, -1, false); frame(); assert.equal(u.selectedText(), before);
  // Under a finger (th) the selection has a handle at each end: a stem and a knob, above "b" and below "d".
  const B = inner.B, bare = frame(); inner.th = 1; const withHandles = frame(), hq = inner.f.subarray(0, withHandles * QUAD_FLOATS);
  assert.equal(withHandles, bare + 4, "two quads each, drawn last"); assert.deepEqual([...B.subarray(22, 28)], [46, 10, 13, 112, 10, 13]);
  assert.deepEqual([...hq.subarray(-32, -28), ...hq.subarray(-24, -20), ...hq.subarray(-8, -4)], [45, 10, 2, 13, 40, -1, 12, 12, 106, 22, 12, 12]);
  // The knob of the last one, dragged down a line: that end follows, as far from the finger as it was, and the first stays.
  assert.equal(u.pointer(114, 30, true), true); u.pointer(78, 47, true); assert.equal(u.selectedText(), "brave world second line", "to the end of the next line");
  u.pointer(78, 47, false); frame(); assert.deepEqual([...B.subarray(25, 28)], [76, 27, 13]);
  // The first one, dragged past the last: the ends change places.
  u.pointer(46, 5, true); u.pointer(100, 39, true); u.pointer(100, 39, false); frame(); assert.equal(u.selectedText(), "Ada", "from the end of the second line to the cell under the finger");
  u.selectAll(); frame(); assert.deepEqual([B[22], B[23], B[24], B[27]], [10, 10, 13, 13], "all selected, they are at the first and the last text");
  scrim = true; frame(); assert.deepEqual([B[24], B[27]], [-1, 13], "under something drawn later that takes presses, a handle is neither drawn nor there to press");
  scrim = false; inner.th = 0; assert.equal(frame(), bare + 4, "a mouse's selection has none (here: four more texts selected)"); assert.equal(B[24], 0);
  // While a drag is held, the far end is whatever is under the pointer: also after a frame scrolled other text there.
  u.pointer(47, 15, true); u.pointer(75, 15, true); assert.equal(u.selectedText(), "brave"); nudge = -12; frame();
  assert.equal(u.selectedText(), "brave w", "the frame looks again"); assert.equal(u.animating, true, "and asks for the one that shows it"); frame(); assert.equal(u.animating, false, "once");
  u.pointer(75, 15, false); nudge = 0; frame();
  // Text under something drawn later that takes presses (a sheet's scrim) is not selected through it: not by a drag
  // that begins on it, nor by one that reaches it from the text below, and the pointer is not over text there.
  u.deselect(); scrim = true; frame(); drag(47, 15, 111, 15); assert.equal(u.hasSelection, false, "a drag on what covers text selects none of it");
  u.pointer(47, 15, false); assert.notEqual(u.cursor, "text"); drag(119, 50, 47, 15); assert.equal(u.selectedText(), "Lon", "nor does one that comes from below");
  scrim = false; frame(); drag(47, 15, 111, 15);
  // Fixed-width text half scrolled out of a clip is still drawn (its width used to be left unset, and it was culled).
  const S_VIEW = style({ w: 100, h: 20, clip: true }), S_WORD = style({ w: 60 }), T_WORD = utf8("abcdefghij");
  assert.equal(u.frame(800, 600, 1, (ui) => { ui.row(S_VIEW); ui.scroll(30); ui.text(T_WORD, S_WORD); ui.text(T_WORD, S_WORD); ui.end(); }), 20);
  assert.equal(u.hasSelection, false, "and a frame that draws other text where the selection was lets it go");
  // A word is what a browser takes for one: a number with its separators, a word with its apostrophe, no quotes.
  const T_NUM = utf8("paid $178,648.50 at 4:18, it's 'so'"), wordAt = (i: number): string => { click(i * 6 + 3, 6); inner.su(1); return u.selectedText(); };
  u.frame(800, 600, 1, (ui) => { ui.text(T_NUM); });
  assert.deepEqual([7, 13, 20, 22, 27, 32].map(wordAt), ["178,648.50", "178,648.50", "4", "18", "it's", "so"]);
  const T_SYM = utf8("−20% “so” it’s a—b · café 東京、大阪 ok😀");
  u.frame(800, 600, 1, (ui) => { ui.text(T_SYM); });
  assert.deepEqual([1, 6, 11, 15, 17, 23, 26, 30, 33].map(wordAt), ["20", "so", "it’s", "a", "b", "café", "東京", "大阪", "ok"]);
  console.log("PASS @kite/gpu selectable text: drag, words, Shift, select all, what deselects, clickable rows, select: false, a finger's handles");
  // find(): the next place the text says a word becomes the selection and is scrolled to. Lines are 13 px tall in
  // a box of 100: two at the top, 40 that say nothing, a row of two texts at y 546, 40 more, and a last line at 1079.
  {
  const u = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], rootStyle: style() }), inner = u[UI_INTERNAL], slot = new Uint32Array(1);
  const S = styles({ view: { w: 300, h: 100, clip: true }, btn: { w: 80, h: 20 } });
  const T = ["hello brave world ", "second Line", "Größe: 12 €, ", "größer", "the end of the line", "· · ·"].map(utf8);
  const drawFind = (ui: Ui): void => {
    ui.col(S.view); ui.scrollSlot(slot);
    ui.text(T[0]!); ui.text(T[1]!);
    for (let i = 0; i < 40; i++) ui.text(T[5]!);
    ui.row(); ui.text(T[2]!); ui.text(T[3]!); ui.end();
    for (let i = 0; i < 40; i++) ui.text(T[5]!);
    ui.text(T[4]!); ui.button(6, T[1]!, S.btn);
    ui.end();
  };
  const frames = (): void => { for (let i = 0; i < 3; i++) u.frame(800, 600, 1, drawFind); };
  const found = (text: string, step?: number): [number, number, string, number] => { const n = u.find(text, step); frames(); return [n, n && inner.B[31]!, u.selectedText(), slot[0]!]; };
  frames();
  assert.deepEqual(found("LINE"), [3, 1, "Line", 0], "in either case, the first place from the top; it shows, so nothing scrolls");
  assert.deepEqual(found("line", 1), [3, 2, "line", 1012], "on to the next: the last line, as near the middle as the end allows");
  assert.deepEqual(found("line", 1), [3, 3, "Line", 1012], "then a button's label, which is the selection for as long as find() made it");
  assert.deepEqual(found("line", 1), [3, 1, "Line", 0], "and round to the first");
  assert.deepEqual(found("line", -1), [3, 3, "Line", 1012], "back from the first is the last");
  assert.deepEqual(found("größe"), [2, 1, "Größe", 502], "from the top again once nothing later says it; brought to the middle of the box");
  assert.deepEqual(found("größe", 1).slice(0, 3), [2, 2, "größe"], "a text beside it on the line");
  assert.deepEqual(found("12 €").slice(0, 3), [1, 1, "12 €"], "bytes are counted, not characters");
  assert.deepEqual(found("€, GRÖ").slice(0, 3), [1, 1, "€, grö"], "across two texts that read as one");
  assert.deepEqual(found("world SECOND").slice(0, 3), [1, 1, "world second"], "and across a line that ends in a space");
  u.deselect(); frames(); found("line", -1);
  assert.deepEqual(["lin", "line", "l"].map((typed) => found(typed).slice(1, 3)), [[3, "Lin"], [3, "Line"], [6, "L"]], "as the word is typed, it stays where it is while that place still says it");
  assert.deepEqual([found("second", 1).slice(0, 3), found("second", 1).slice(0, 3)], [[2, 1, "second"], [2, 2, "second"]]);
  assert.deepEqual([u.find("xyz"), u.find(""), u.selectedText()], [0, 0, "second"], "nothing says it: the selection stays");
  found("the end"); u.pointer(9, 47, true, true); u.pointer(9, 47, false); frames(); assert.ok(u.hasSelection && u.selectedText().includes("·"), "Shift and a click two lines up extend what it selected, as they do any selection");
  u.selectAll(); frames(); assert.ok(!u.selectedText().endsWith("Line"), "what is selected otherwise leaves a button's label out, as before");
  // A list that draws only the rows in its window, each from its own bytes: scrolled to, a place is in other nodes.
  const ROWS = Array.from({ length: 60 }, (_, i) => utf8("row " + i)), win = new Uint32Array(1), BAR = style({ w: 10 });
  const drawRows = (ui: Ui): void => {
    const first = (win[0]! / 13) | 0;
    ui.col(S.view); ui.scrollSlot(win); ui.bar(0, first * 13, BAR);
    for (let i = first; i < first + 9; i++) ui.text(ROWS[i]!);
    ui.bar(0, (60 - first - 9) * 13, BAR); ui.end();
  };
  const rows = (): void => { for (let i = 0; i < 4; i++) u.frame(800, 600, 1, drawRows); };
  u.deselect(); rows();
  assert.equal(u.find("ROW 8"), 1); rows(); assert.deepEqual([u.selectedText(), win[0]], ["row 8", 60], "the ninth row, below the box, comes to its middle and is still what is selected");
  assert.equal(u.find("row 1", 1), 3); rows(); assert.deepEqual([u.selectedText(), win[0]], ["row 1", 60], "on to row 10, of the rows 4 to 12 it now draws: that one shows, so nothing moves");
  assert.equal(u.find("OW 12", 1), 1); rows(); assert.deepEqual([u.selectedText(), win[0]], ["ow 12", 112], "and so on down the list");
  // What it selected is let go when a frame draws something else there: the next search starts from the top.
  frames(); assert.equal(u.hasSelection, false, "another page in its place"); assert.deepEqual(found("e").slice(1, 3), [1, "e"]);
  console.log("PASS @kite/gpu find: either case, next, previous, round the ends, across texts and lines, as typed, scrolled to the middle, in a windowed list");
  }

  frame(); u.selectAll();
  let step = 0;
  const selectLoop = (count: number): void => { for (let i = 0; i < count; i++) { step = (step + 1) % 60; u.pointer(47, 15, true); u.pointer(50 + step, 15 + (step & 31), true); u.pointer(-1, -1, false); frame(); } };
  await measure(selectLoop, empty.netBytes, 20_000, 5_000);
  const resSelect = await measure(selectLoop, empty.netBytes, 20_000, 5_000);
  console.log(`GPU UI selecting text + frame:         GC=${resSelect.gcEvents}, netBytes=${resSelect.netBytes} B, ${resSelect.nsPerIter.toFixed(1)} ns/iter`);
  assert.equal(resSelect.gcEvents, 0, "Expected 0 GC events while selecting"); assert.equal(resSelect.netBytes, 0, "Expected 0 net bytes while selecting");
}
// 13. What a mirror of the frame holds (the Tab key, a screen reader): controls and the text outside them, their
// names and states; the focus ring; click(); label(); reduced motion.
{
  const u = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], rootStyle: style() }), inner = u[UI_INTERNAL];
  const S = styles({ page: { w: 400, pad: 10, gap: 4 }, row: { w: 200, h: 20, gap: 6 }, btn: { w: 80, h: 20, radius: 4 }, icon: { select: false }, scrim: { w: GROW, h: GROW }, view: { w: 100, h: 30, clip: true } });
  const T_HEAD = utf8("Settings"), T_WIFI = utf8("Wi-Fi"), T_ON = utf8("on"), T_SAVE = utf8("Save"), T_DEL = utf8("Delete"), T_X = utf8("x"), T_CLOSE = utf8("Close"), T_FAR = utf8("Far");
  let wifi = false, saved = 0, modal = false, x = 0;
  const drawPage = (ui: Ui): void => {
    ui.col(S.page);
    ui.text(T_HEAD);                                                                  // y 10
    ui.row(S.row, 1); wifi = ui.toggle(1, wifi); ui.text(T_WIFI); if (wifi) ui.text(T_ON); ui.end();   // y 27
    if (ui.button(2, T_SAVE, S.btn, SELECTED)) saved++;                               // y 51
    ui.button(3, T_DEL, S.btn, DISABLED);                                             // y 75
    ui.row(S.row, 4); ui.label(T_CLOSE); ui.text(T_X, S.icon); ui.end();              // y 99: an icon, named by label()
    ui.row(S.view); ui.scroll(200); ui.button(5, T_FAR, S.btn); ui.end();             // scrolled out of its clip
    ui.bar(20, 20, S.btn); ui.shift(u.spring(9, x, 300), 0);
    if (modal) { ui.col(S.scrim, 6); ui.label(T_X, 0, 0); ui.place(0, 0); ui.text(T_HEAD); ui.button(7, T_CLOSE, S.btn); ui.end(); }
    ui.end();
  };
  const seen: string[] = [];
  const see = (no: number, id: number, st: number, hash: number): void => { seen.push(`${id}:${st}:${inner.nm(no).replace(/\s/g, " ")}:${st & 32 ? "" : [inner.B[0], inner.B[1], inner.B[2], inner.B[3]].join(",")}`); void hash; };
  const frame = (): string[] => { u.frame(800, 600, 1, drawPage); seen.length = 0; inner.sem(see); return seen; };
  assert.deepEqual(frame(), [
    "0:4:Settings:10,10,58,23",          // a text
    "1:8:Wi-Fi:10,27,210,47",            // a toggle, off, named by the text inside it
    "0:2052:Wi-Fi:10,27,40,40",          // that text: there for a browser's find, not to be read out once more (2048)
    "2:2:Save:10,51,90,71",              // selected
    "3:1:Delete:10,75,90,95",            // disabled: listed, though it takes no clicks
    "4:0:Close:10,99,210,119",           // named by its label; the icon is `select: false`
    "5:32:Far:",                         // nothing of it shows
  ]);
  // click(): what a press and release on the node do, toggles included.
  u.click(1); assert.equal(frame()[1], "1:24:Wi-Fi on:10,27,210,47"); assert.equal(wifi, true);
  u.click(2); frame(); assert.equal(saved, 1); frame(); assert.equal(saved, 1, "once");
  // The name's hash changes with the name, and with nothing else.
  const hashes: number[] = [], hashOf = (no: number, id: number, st: number, hash: number): void => { hashes.push(hash); void no; void id; void st; };
  inner.sem(hashOf); u.click(1); u.frame(800, 600, 1, drawPage); inner.sem(hashOf); u.frame(800, 600, 1, drawPage); inner.sem(hashOf);
  assert.notEqual(hashes[1], hashes[9]); assert.deepEqual(hashes.slice(8, 15), hashes.slice(15, 22)); assert.equal(hashes[0], hashes[8]);
  // The focus ring: one more quad, 2 px around the node, on top of everything.
  const plain = u.frame(800, 600, 1, drawPage);
  u.focusedId = 2; assert.equal(u.focusedId, 2);
  const n = u.frame(800, 600, 1, drawPage), q = inner.f.subarray(0, n * QUAD_FLOATS), qi = new Uint32Array(inner.f.buffer, inner.f.byteOffset, n * QUAD_FLOATS), o = (n - 1) * QUAD_FLOATS;
  assert.equal(n, plain + 1); assert.deepEqual([q[o], q[o + 1], q[o + 2], q[o + 3], qi[o + 4], qi[o + 5], qi[o + 6]], [8, 49, 84, 24, 0, 0x93c5fdff, (6 * 4) | (8 << 16)]);
  u.focusedId = 0; assert.equal(u.frame(800, 600, 1, drawPage), plain);
  // Under a scrim, everything else is covered (64): its own text and button are not. The scrim has an empty label:
  // it takes the clicks, and is no control itself.
  modal = true;
  assert.deepEqual(frame().map((line) => line.split(":").slice(0, 3).join(":")), ["0:68:Settings", "1:72:Wi-Fi", "0:2116:Wi-Fi", "2:66:Save", "3:65:Delete", "4:64:Close", "5:32:Far", "0:4:Settings", "7:0:Close"]);
  assert.equal(u.hitTest(20, 60), 6);
  modal = false;
  // Reduced motion: springs arrive at once.
  frame(); x = 100; u.frame(800, 600, 1, drawPage); assert.equal(u.animating, true, "a spring takes its time");
  x = 0; u.still = true; u.frame(800, 600, 1, drawPage); u.frame(800, 600, 1, drawPage); assert.equal(u.animating, false, "unless motion is reduced");
  u.still = false;
  // What scrolls itself keeps what it scrolled away: there for a screen reader, with the container's box, and brought
  // into sight when the keyboard lands on it. A heading says so, and a range() says what it is at.
  const S2 = styles({ list: { w: 200, h: 100, clip: true, gap: 4 }, item: { w: 180, h: 30 }, head: { heading: 2 } }), slot = new Uint32Array(1);
  let cover = false;
  const drawList = (ui: Ui): void => {
    ui.col(S2.list); ui.scrollSlot(slot);
    ui.text(T_HEAD, S2.head);                                                         // y 0; the items are 34 apart, from y 17
    for (let i = 0; i < 8; i++) { ui.row(S2.item, 10 + i); if (i === 1) { ui.label(T_WIFI); ui.range(5, 0, 10); } else ui.text(T_SAVE); ui.end(); }
    ui.end();
    if (cover) { ui.col(S.scrim, 30); ui.label(T_X, 0, 0); ui.place(0, 0); ui.end(); }
  };
  const list = (): string[] => { u.frame(800, 600, 1, drawList); seen.length = 0; inner.sem(see); return seen; };
  assert.deepEqual(list().slice(0, 7), ["0:516:Settings:0,0,48,13", "10:0:Save:0,17,180,47", "0:2052:Save:0,17,24,30", "11:128:Wi-Fi:0,51,180,81", "12:0:Save:0,85,180,100", "0:2052:Save:0,85,24,98", "13:0:Save:0,0,200,100"]);
  // A text also says where it is itself, clipped or not, in which font (from bit 12) and in which container that
  // scrolls: what the mirror needs to lay the same text over it, for a browser's find. sl() is that container.
  const own: number[][] = [];
  inner.sem((no, id, st) => { if (st & 4) own.push([inner.B[4]!, inner.B[5]!, inner.B[6]!, st >> 12, inner.sa(no, inner.sc)]); void id; });
  assert.deepEqual([own[0], own[1], own[7]], [[0, 0, 13, 0, 0], [0, 17, 13, 0, 0], [0, 255, 13, 0, 0]], "the last item's text, 155 px below its container");
  assert.deepEqual([inner.sc, inner.sl(0), ...inner.B.slice(0, 6), inner.ss[0]], [1, -1, 0, 0, 200, 100, 1, 185, slot], "its box, that it scrolls down, by up to 185 px, and that nothing around it scrolls");
  inner.sem((no, id) => { if (id === 11) assert.deepEqual([inner.B[4], inner.B[5], inner.B[6]], [5, 0, 10]); void no; });
  u.focusedId = 17; u.frame(800, 600, 1, drawList);
  assert.deepEqual([slot[0], u.animating], [185, true], "the last item, 185 px down, is scrolled to, and another frame asked for");
  assert.equal(list()[14], "17:0:Save:0,70,180,100"); assert.equal(u.animating, false);
  u.focusedId = 10; list(); assert.equal(list()[1], "10:0:Save:0,8,180,38", "and back up, with 8 px to spare");
  // Rows that fill the container's corner and middle don't cover the ones scrolled away above them: a scrim does.
  u.focusedId = 0; slot[0] = 152; assert.equal(list()[1], "10:0:Save:0,0,200,100");
  cover = true; assert.ok(list().every((line) => +line.split(":")[1]! & 64), "under a scrim, all of it is covered");
  cover = false; slot[0] = 0;
  u.say(T_HEAD, 3, 4); assert.equal(inner.sy, "ting");
  console.log("PASS @kite/gpu mirror: names, states, covered and clipped nodes, click(), label(), focus ring, reduced motion");
  console.log("PASS @kite/gpu mirror: scrolled-away nodes and scrolling to the focused one, headings, range(), say(), each text's own place and container");

  const noop = (no: number, id: number, st: number, hash: number): void => { void no; void id; void st; void hash; };
  const semLoop = (count: number): void => { for (let i = 0; i < count; i++) { u.focusedId = 1 + (i & 3); u.frame(800, 600, 1, drawPage); inner.sem(noop); } };
  await measure(semLoop, empty.netBytes, 20_000, 5_000);
  const resSem = await measure(semLoop, empty.netBytes, 20_000, 5_000);
  console.log(`GPU UI frame + focus ring + sem():     GC=${resSem.gcEvents}, netBytes=${resSem.netBytes} B, ${resSem.nsPerIter.toFixed(1)} ns/iter`);
  assert.equal(resSem.gcEvents, 0, "Expected 0 GC events in sem()"); assert.equal(resSem.netBytes, 0, "Expected 0 net bytes in sem()");
}
