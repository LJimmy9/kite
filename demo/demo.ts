// kite demo: five small UIs on one canvas, drawn with one draw call (by WebGPU, or by WebGL2: the fourth switch
// changes between them). Nothing here keeps animation state: draw() describes where things are now, and spring()
// and glide() carry them there.
import { Arena, defineTable, f32, f64, fmt, labels, text, u16, u8 } from "@kite/mem";
import { BETWEEN, CENTER, END, GROW, SELECTED, STRETCH, breakLines, mount, style, styles, type MountedApp, Ui } from "@kite/gpu";

// Colours are top-level constants, not fields of an object: half of them are too large for V8's small integers,
// and a field holding such a number hands out a fresh copy on every read until the function is fully compiled.
const BG = 0x0c0e14ff, CARD = 0x161a24ff, INSET = 0x0f121aff, LINE = 0x2a3142ff, LIFT = 0x364057ff, DIM = 0x8a93a8ff;
const BLUE = 0x5b8cffff, VIOLET = 0x7c5cffff, PINK = 0xf472b6ff, GREEN = 0x34d399ff, WHITE = 0xffffffff;
const sans = "system-ui, sans-serif";
export const FONTS = [
  { family: sans, size: 14 }, { family: sans, size: 12 }, { family: sans, size: 24, weight: 700 },
  { family: sans, size: 15, weight: 600 }, { family: sans, size: 36, weight: 700 }, { family: sans, size: 16 },
];
// Sizes suit a finger as well as a mouse: nothing to press is under 40 px tall.
const SEG_W = 64, ROW_H = 50, SHEET_W = 440, MAX_SEATS = 20;
const song = { w: GROW, h: ROW_H - 4, padX: 8, gap: 12, align: CENTER, radius: 12 } as const;
const card = { w: GROW, pad: 20, gap: 12, align: STRETCH, bg: CARD, radius: 18, border: LINE, borderWidth: 1, shadow: 28 } as const;
const toasts = { w: GROW, h: GROW, pad: 20, gap: 8, justify: END } as const;
const input = { w: GROW, h: 40, padX: 12, gap: 8, align: CENTER, radius: 10, bg: INSET, border: LINE, borderWidth: 1, hoverBorder: DIM, selectedBorder: BLUE } as const;
const primary = { h: 40, padX: 20, radius: 12, bg: BLUE, bg2: VIOLET, hoverBg: 0x82a8ffff, activeBg: 0x4f78e6ff } as const;
const S = styles({
  window: { w: GROW, h: GROW, clip: true },
  page: { w: GROW, pad: 24, gap: 20, align: STRETCH }, pageNarrow: { w: GROW, pad: 12, gap: 12, align: STRETCH },
  grid: { w: GROW, h: GROW, gap: 20, align: STRETCH }, gridTop: { w: GROW, gap: 20, align: STRETCH },
  card: { ...card, h: GROW }, cardFit: card,             // filling a grid cell, or as tall as what is in it
  cardSlim: { ...card, pad: 16 },                        // on a phone: seven checkboxes stay 40 px wide on a 360 px screen
  between: { w: GROW, gap: 12, align: CENTER, justify: BETWEEN },
  line: { gap: 10, align: CENTER }, stack: { w: GROW, gap: 2 }, list: { w: GROW, gap: 4, align: STRETCH }, rows: { w: GROW, gap: 12 }, fill: { w: GROW, h: GROW }, center: { w: GROW, justify: CENTER },
  h1: { font: 2, heading: 1 }, h2: { font: 3, heading: 2 }, small: { font: 1, color: DIM }, big: { font: 4 }, body: { color: DIM },
  setting: { w: GROW, h: 44, gap: 12, align: CENTER, justify: BETWEEN },
  track: { w: 48, h: 28, padX: 3, radius: 14, align: CENTER }, flip: { h: 44, align: CENTER, radius: 22 }, check: { w: 32, h: 40, align: CENTER, justify: CENTER, radius: 8 },   // what is pressed is larger than what shows, for a finger
  thumb: { radius: 11, bg: WHITE, shadow: 6 },
  days: { w: GROW, gap: 6 }, daysSlim: { w: GROW, gap: 4 }, day: { w: GROW, h: 40, radius: 10, align: CENTER, justify: CENTER, border: LINE, borderWidth: 1, hoverBorder: DIM },
  button: { h: 40, padX: 16, radius: 12, bg: LINE, hoverBg: LIFT, activeBg: 0x424e6bff },
  primary, submit: { ...primary, w: GROW },
  field: { w: GROW, h: 44, gap: 12, align: CENTER }, label: { w: 52, font: 1, color: DIM }, count: { w: 20, font: 3 },
  input, select: { ...input, justify: BETWEEN }, typed: { font: 5 }, caret: { font: 1, color: DIM, select: false },   // `select: false`: decoration, neither selected nor read out
  menu: { pad: 4, align: STRETCH, bg: 0x1b2030ff, radius: 12, border: LIFT, borderWidth: 1, shadow: 30 },
  option: { w: GROW, h: 40, padX: 12, align: CENTER, justify: BETWEEN, radius: 8, hoverBg: LIFT, activeBg: 0x424e6bff }, tick: { color: BLUE, font: 3, select: false },
  slide: { w: GROW, h: 40 }, rail: { radius: 3, bg: LINE }, railOn: { radius: 3, bg: BLUE },
  radio: { h: 40, gap: 8, align: CENTER }, ring: { w: 20, h: 20, radius: 10, border: DIM, borderWidth: 2, align: CENTER, justify: CENTER }, dot: { radius: 5, bg: BLUE },
  checkRow: { w: GROW, h: 40, align: CENTER }, box: { w: 20, h: 20, radius: 6, border: DIM, borderWidth: 1, align: CENTER, justify: CENTER }, boxTick: { font: 1, color: WHITE, select: false },
  handle: { w: 40, h: GROW, gap: 3, align: CENTER, justify: CENTER },
  song: { ...song, hoverBg: 0x1e2433ff }, songHeld: { ...song, bg: 0x232a3bff, border: BLUE, borderWidth: 1, shadow: 24 },
  segs: { h: 46, pad: 3, radius: 13, bg: INSET }, seg: { w: GROW, h: GROW, align: CENTER, justify: CENTER },
  pill: { h: 40, radius: 10, bg: LINE, shadow: 6 },
  bars: { w: GROW, h: 150, align: STRETCH }, slot: { w: GROW, h: GROW, padX: 3, justify: END, align: STRETCH }, bar: { w: GROW, radius: 5, bg: BLUE, bg2: VIOLET },
  months: { w: GROW }, month: { w: GROW, align: CENTER, font: 1, color: DIM }, monthHot: { w: GROW, align: CENTER, font: 1 },
  stage: { w: GROW, h: GROW, radius: 12, bg: INSET, gap: 4, align: CENTER, justify: CENTER, clip: true },
  scrim: { w: GROW, h: GROW, bg: 0x000000ff },
  sheet: { bg: 0x1b2030ff, radius: 22, border: LIFT, borderWidth: 1, shadow: 40 },
  sheetBody: { w: GROW, pad: 24, gap: 12, align: STRETCH },
  grip: { radius: 2, bg: 0x4a546dff },
  toasts: { ...toasts, align: END }, toastsNarrow: { ...toasts, align: CENTER },
  toast: { h: 40, padX: 14, gap: 10, align: CENTER, radius: 12, bg: 0x232a3bff, border: LIFT, borderWidth: 1, shadow: 20 },
});
/** A finger rather than a mouse: the wording changes and copying takes a button; every gesture works with both. */
const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
const L = labels({
  title: "kite", tagline: "springs, glides and fades with no animation state", about: "About", done: "Done", ms: " ms · ", quads: " quads", gpu: " · WebGPU", gl: " · WebGL2",
  controls: "Controls", controlsHint: "toggle() + spring()", slow: "Slow motion", toasts: "Toasts", pink: "Pink accent", gl2: "Draw with WebGL2", nowGl: "Now drawing with WebGL2", nowGpu: "Now drawing with WebGPU", noGpu: "No WebGPU in this browser", noGl: "No WebGL2 in this browser", notify: "Show a toast", hello: "Hello from a toast",
  days: "MTWTFSS", dayNames: "MonTueWedThuFriSatSun", move: "Reorder", sweep: coarse ? "Swipe across several to set them together" : "Press one and drag across the rest",
  form: "Form", formHint: "pin() + raise() + drag()", name: "Name", plan: "Plan", seats: "Seats", billing: "Billing", monthly: "Monthly", yearly: "Yearly −20%",
  terms: "I agree to the terms", start: "Start for $", perMonth: " a month", free: "Free", pro: "Pro · $10 a seat", team: "Team · $25 a seat", caret: "▾", check: "✓", welcome: "You're in",
  queue: "Up next", queueHint: "drag() + glide() + raise()", moved: "Queue reordered",
  sales: "Sales", salesHint: "spring() per bar", months: "JanFebMarAprMayJunJulAugSepOctNovDec", allYear: "Whole year", y0: "2023", y1: "2024", y2: "2025",
  confetti: "Confetti", confettiHint: "sprite() + alpha()", click: coarse ? "Tap anywhere" : "Click anywhere", bits: " particles",
  sheetTitle: "One draw call", none: "", copy: "Copy", copied: "Copied",
  sheetText: "Every box, shadow, gradient and glyph on this page is one instanced quad. Idle, it draws nothing; moving, a frame allocates nothing, so there is no garbage to collect.",
});
// Ids name what can be pressed; keys name what moves, from frame to frame.
export const ID = {
  toggle: 1, notify: 10, about: 11, done: 12, stage: 20, scrim: 21, sheet: 22, day: 30,
  name: 40, plan: 41, seats: 42, bill: 43, terms: 45, submit: 46, away: 47, copy: 48, option: 50, song: 100, grip: 110, bar: 200, seg: 300,
};
const K = { card: 0, track: 10, thumb: 20, squash: 26, accent: 30, total: 31, pill: 32, sheet: 33, scrim: 34, bar: 40, song: 60, toast: 100, day: 170, pop: 180, menu: 190, seats: 191, bill: 192, terms: 194, price: 195, shake: 196 };

// ── State: rows in typed arrays, carved out of one buffer ────────────────────────────────────────────────────────
const arena = new Arena(16);
const songs = defineTable({ id: u8(), secs: u16(), title: text(), artist: text() }).list(arena, 8);
const bits = defineTable({ x: f32(), y: f32(), vx: f32(), vy: f32(), life: f32(), kind: u8() }).pool(arena, 1500);
const notes = defineTable({ born: f64(), key: u8(), on: u8(), label: text() }).list(arena, 16);
arena.seal();
const SONGS = [["Midnight City", "M83", 243], ["Nightcall", "Kavinsky", 258], ["Genesis", "Justice", 234], ["Innerbloom", "RÜFÜS DU SOL", 578], ["Opus", "Eric Prydz", 543]] as const;
for (const [title, artist, secs] of SONGS) { const r = songs.push(); songs.id[r] = r; songs.secs[r] = secs; songs.title.set(r, title); songs.artist.set(r, artist); }
const ART = [0xf472b6ff, 0x5b8cffff, 0xfbbf24ff, 0x34d399ff, 0xa78bfaff].map((bg) => style({ radius: 9, bg, bg2: VIOLET }));
const CONFETTI = [0xf472b6ff, 0x5b8cffff, 0xfbbf24ff, 0x34d399ff, 0xffffffff].map((bg) => style({ radius: 2, bg }));
const DOT = [DIM, GREEN].map((bg) => style({ radius: 4, bg }));
const SALES = [[38, 52, 44, 70, 61, 85, 96, 88, 73, 64, 90, 118], [55, 48, 67, 81, 76, 104, 92, 110, 97, 84, 112, 126], [72, 86, 64, 98, 120, 93, 131, 115, 140, 108, 127, 150]].map((y) => new Uint8Array(y));
const YEARS = [L.y0, L.y1, L.y2], sw = new Uint8Array([0, 1, 0, 0]), days = new Uint8Array([1, 1, 1, 1, 1, 0, 0]);
const scroll = new Uint32Array(1), stage = new Float32Array(4), box = new Float32Array(4), lines = new Uint32Array(8);
const PLANS = [L.free, L.pro, L.team], PRICE = [0, 10, 25], typed = new Uint8Array(96);
let year = 2, pinned = -1, sheetOpen = false, grabbed = -1, top = -1, frameUs = 0, quadCount = 0, seed = 7, noteCount = 0;
let plan = 1, seats = 4, yearly = false, agreed = false, menuOpen = false, focused = false, covered = true, typedLength = 0, shakeUntil = 0.5;
/** What is set now, for the console and for the checks. */
export const peek = () => ({
  switches: [...sw.subarray(0, 3)], webgl2: sw[3]! > 0, days: [...days], year, pinned, sheetOpen, queue: [...songs.id.subarray(0, songs.length)], scroll: scroll[0], particles: bits.count[0],
  form: { name: new TextDecoder().decode(typed.subarray(0, typedLength)), plan, seats, yearly, agreed, menuOpen, focused },
});
/** The name field's text changed (the native input says so; so does a test). */
export function rename(value: string): void { typedLength = new TextEncoder().encodeInto(value, typed).written; }

// ── Toasts: slide in, wait, fade out; the others glide into the gap ──────────────────────────────────────────────
let slim = false;                                        // one column, on a phone: tighter margins
let webgl = false;                                       // drawn with WebGL2: the fourth switch asks for it, and a browser without WebGPU has nothing else
function toast(label: Uint8Array, on = 1): void {
  const n = sw[1] ? notes.push() : -1;
  if (n >= 0) { notes.born[n] = -1; notes.key[n] = noteCount++ & 63; notes.on[n] = on; notes.label.setBytes(n, label); }
}
function drawToasts(ui: Ui, wide: boolean): void {
  ui.col(wide ? S.toasts : S.toastsNarrow); ui.place(0, 0); ui.raise();   // above everything, the sheet included
  for (let n = 0; n < notes.length; n++) {
    if (notes.born[n]! < 0) { notes.born[n] = ui.now; ui.say(notes.label.data, notes.label.offset(n), notes.label.length(n)); }
    const key = K.toast + notes.key[n]!, left = notes.born[n]! + 2400 - ui.now, a = ui.spring(key, left > 0 ? 255 : 0, 260, 0, 0);
    if (left > 0) ui.animate((left | 0) + 1);            // come back when it is due, drawing nothing until then
    else if (!a) { notes.removeAt(n--); continue; }
    ui.row(S.toast); ui.alpha(a); ui.shift(wide ? (255 - a) >> 2 : 0, wide ? 0 : (255 - a) >> 3); ui.glide(key);
    ui.bar(8, 8, DOT[notes.on[n]!]!); ui.cell(notes.label, n);
    ui.end();
  }
  ui.end();
}

// ── Controls: a switch is a track whose colour is a spring and a thumb whose offset is another. toggle() flips
// one on a tap, and sets every one a press sweeps across ──────────────────────────────────────────────────────────
function toggle(ui: Ui, n: number, label: Uint8Array): void {
  const id = ID.toggle + n, was = sw[n]! > 0;
  ui.row(S.setting); ui.text(label);                     // the label is text, to read and select: only the track is the switch,
  ui.row(S.flip, id); ui.label(label);                   // which a screen reader is told the name of
  const on = ui.toggle(id, was), squash = ui.spring(K.squash + n, ui.pressedId === id ? 6 : 0, 140);   // wider while held
  if (on !== was) { sw[n] = +on; if (n < 3) toast(label, +on); }   // the renderer switch says what happened once it has
  ui.row(S.track); ui.color(ui.hoveredId === id ? LIFT : LINE, GREEN, ui.spring(K.track + n, on ? 255 : 0, 200));
  ui.bar(22 + squash, 22, S.thumb); ui.shift(ui.spring(K.thumb + n, on ? 20 : 0, 320, 0.45) - (on ? squash : 0), 0);
  ui.end(); ui.end();
  ui.end();
}
function controls(ui: Ui): void {
  ui.col(S.stack); toggle(ui, 0, L.slow); toggle(ui, 1, L.toasts); toggle(ui, 2, L.pink); toggle(ui, 3, L.gl2); ui.end();
  ui.speed = sw[0] ? 0.2 : 1;
  ui.row(slim ? S.daysSlim : S.days);                    // checkboxes are toggles too: one sweep sets a run of days
  for (let d = 0; d < 7; d++) {
    ui.row(S.day, ID.day + d); ui.label(L.dayNames, d * 3, 3);   // what a screen reader calls it: "Mon", not "M"
    const on = ui.toggle(ID.day + d, days[d]! > 0);
    days[d] = +on;
    // Two springs to one target, one of them bouncy: their difference is a hop that ends where it began.
    const fill = ui.spring(K.day + d, on ? 255 : 0, 200);
    ui.color(INSET, BLUE, fill); ui.shift(0, (fill - ui.spring(K.pop + d, on ? 255 : 0, 340, 0.7)) >> 4);
    ui.text(L.days, on ? S.h2 : S.small, d, 1);
    ui.end();
  }
  ui.end();
  ui.text(L.sweep, S.small);
  ui.bar(0, 0, S.fill);
  ui.row(S.line);
  if (ui.button(ID.notify, L.notify, S.button)) toast(L.hello);
  if (ui.button(ID.about, L.about, S.primary)) sheetOpen = true;
  ui.end();
}

// ── Form: a native input pinned over its box, a select whose menu is raised over the page, a slider, radios, a
// checkbox, and a button that shakes whatever is still missing ───────────────────────────────────────────────────
function field(ui: Ui, label: Uint8Array): void { ui.row(S.field); ui.text(label, S.label); }
function form(ui: Ui, shown: boolean): void {
  // A spring that starts 10 px off and bounces home is a shake. Its key rests between shakes, so each one starts anew.
  const shake = ui.now < shakeUntil ? ui.spring(K.shake, 0, 350, 0.85, 10) : 0;
  // The name is typed into a native <input> that mount keeps over this box (see the bottom of the file): caret,
  // selection, paste, IME and the phone's keyboard are the browser's. An element is always above the canvas, so
  // while the card fades in, or a sheet or a menu is over the page, the canvas draws the text instead.
  covered = !shown || sheetOpen || menuOpen;
  ui.col(S.list);
  field(ui, L.name);
  if (ui.row(S.input, ID.name, focused && SELECTED)) focused = true;
  ui.shift(typedLength ? 0 : shake, 0);
  if (covered) ui.text(typed, S.typed, 0, typedLength);
  ui.end();
  ui.end();

  field(ui, L.plan);
  if (ui.row(S.select, ID.plan, menuOpen && SELECTED)) menuOpen = !menuOpen;
  ui.text(PLANS[plan]!); ui.text(L.caret, S.caret);
  ui.end();
  ui.end();

  // A slider: a click sets it, a drag scrubs it, the arrow keys step it once Tab is on it (onKeyDown); the thumb springs along.
  field(ui, L.seats);
  const tapped = ui.row(S.slide, ID.seats), scrubbed = ui.drag(ID.seats, 250) === 1; ui.label(L.seats); ui.range(seats, 1, MAX_SEATS);
  if (ui.hitRect(ID.seats, box)) {
    const span = (box[2]! | 0) - 22;
    if (tapped || scrubbed) seats = Math.max(1, Math.min(MAX_SEATS, 1 + Math.round(((ui.pointerX - box[0]! - 11) * (MAX_SEATS - 1)) / span)));
    const x = ui.spring(K.seats, (((seats - 1) * span) / (MAX_SEATS - 1)) | 0, 90);
    ui.sprite(0, 17, span + 22, 6, S.rail); ui.sprite(0, 17, x + 11, 6, S.railOn); ui.sprite(x, 9, 22, 22, S.thumb);
  }
  ui.end();
  ui.text(fmt.begin().u32(seats).end(), S.count);
  ui.end();

  field(ui, L.billing);
  for (let i = 0; i < 2; i++) {
    if (ui.row(S.radio, ID.bill + i, yearly === i > 0 && SELECTED)) yearly = i > 0;
    ui.row(S.ring); const d = Math.max(0, ui.spring(K.bill + i, yearly === i > 0 ? 10 : 0, 220, 0.5)); ui.bar(d, d, S.dot); ui.end();
    ui.text(i ? L.yearly : L.monthly);
    ui.end();
  }
  ui.end();

  ui.row(S.checkRow); ui.shift(agreed ? 0 : shake, 0);
  ui.row(S.check, ID.terms); ui.shift(-6, 0); ui.label(L.terms); agreed = ui.toggle(ID.terms, agreed);   // the box (and 6 px around it) is the checkbox, its label is text
  const ticked = ui.spring(K.terms, agreed ? 255 : 0, 160);
  ui.row(S.box); ui.color(INSET, BLUE, ticked); ui.text(L.check, S.boxTick); ui.alpha(ticked); ui.end();
  ui.end(); ui.text(L.terms);
  ui.end();
  ui.end();

  ui.bar(0, 0, S.fill);
  const price = ui.spring(K.price, (seats * PRICE[plan]! * (yearly ? 4 : 5)) / 5, 300);   // counts to the new total
  if (ui.button(ID.submit, fmt.begin().bytes(L.start).u32Comma(price).bytes(L.perMonth).end(), S.submit)) {
    if (typedLength && agreed) { toast(L.welcome); burst(160, 90); } else shakeUntil = ui.now + 600;
  }
}
/** The select's menu: over everything, under the field or above it, whichever has the room. A click elsewhere closes it. */
function menu(ui: Ui): void {
  const a = ui.spring(K.menu, menuOpen ? 255 : 0, 140, 0, 0), h = PLANS.length * 40 + 8;
  if (!a || !ui.hitRect(ID.plan, box)) return;
  const below = (box[1]! + box[3]! + 6) | 0, y = below + h > ui.height - 8 ? (box[1]! - h - 6) | 0 : below;
  if (menuOpen) { if (ui.col(S.fill, ID.away)) menuOpen = false; ui.label(L.none); ui.place(0, 0); ui.raise(); ui.end(); }
  ui.col(S.menu); ui.size(box[2]! | 0, h); ui.place(box[0]! | 0, y); ui.raise(); ui.alpha(a); ui.shift(0, (a - 255) >> 5);
  for (let i = 0; i < PLANS.length; i++) {
    if (ui.row(S.option, ID.option + i)) { plan = i; menuOpen = false; }
    ui.text(PLANS[i]!); if (i === plan) ui.text(L.check, S.tick);
    ui.end();
  }
  ui.end();
}

// ── Queue: drag a row; the rows it passes move over by one and glide there ───────────────────────────────────────
function queue(ui: Ui): void {
  let held = -1;
  for (let slot = 0; slot < songs.length; slot++) {
    // The grip drags at once. The rest of the row lets a finger scroll the page: it lifts when the finger rests
    // 220 ms on it, or moves sideways.
    const id = songs.id[slot]!, state = Math.max(ui.drag(ID.grip + id), ui.drag(ID.song + id, 220));
    if (state === 1) held = slot; else if (state === 2) toast(L.moved);
  }
  if (held < 0) grabbed = -1;
  else {
    if (grabbed < 0) grabbed = held;                     // the slot it was picked up from
    const to = Math.max(0, Math.min(songs.length - 1, grabbed + Math.round(ui.dragY / ROW_H)));
    if (to !== held) { songs.move(held, to); held = to; }
    top = songs.id[held]!;
  }
  ui.col(S.list);
  for (let slot = 0; slot < songs.length; slot++) {
    const id = songs.id[slot]!, secs = songs.secs[slot]!, lifted = slot === held;
    ui.row(lifted ? S.songHeld : S.song, ID.song + id);
    if (lifted) ui.shift(0, (ui.dragY | 0) - (slot - grabbed) * ROW_H);   // under the pointer, whatever slot it is in
    if (id === top) ui.raise();                          // the row last dragged stays above the others
    ui.glide(K.song + id, lifted ? 0 : 300, 0.3);        // exact while dragged, eased once dropped
    ui.bar(34, 34, ART[id]!);
    ui.col(S.stack); ui.cell(songs.title, slot, S.h2); ui.cell(songs.artist, slot, S.small); ui.end();
    ui.text(fmt.begin().u32((secs / 60) | 0).byte(58).byte(48 + (((secs % 60) / 10) | 0)).byte(48 + (secs % 10)).end(), S.small);
    ui.col(S.handle, ID.grip + id); ui.label(L.move); ui.bar(16, 2, S.grip); ui.bar(16, 2, S.grip); ui.bar(16, 2, S.grip); ui.end();
    ui.end();
  }
  ui.end();
}

// ── Sales: every bar is a spring toward its value; the total counts up to the year, or to the month under the
// pointer, or to the one a click or tap pinned ───────────────────────────────────────────────────────────────────
function sales(ui: Ui, wide: boolean, inner: number): void {
  const data = SALES[year]!, over = ui.hoveredId - ID.bar, hot = over >= 0 && over < 12 ? over : pinned;
  const segW = wide ? SEG_W : ((inner - 6) / 3) | 0;     // a narrow window gets the years in a row of their own
  let total = 0;
  for (let m = 0; m < 12; m++) total += data[m]!;
  if (wide) ui.row(S.between); else ui.col(S.rows);
  ui.col(S.stack);
  ui.text(fmt.begin().byte(36).u32Comma(ui.spring(K.total, (hot < 0 ? total : data[hot]!) * 137, 450)).end(), S.big);
  if (hot < 0) ui.text(L.allYear, S.small); else ui.text(L.months, S.small, hot * 3, 3);
  ui.end();
  ui.row(S.segs); ui.size(3 * segW + 6, -1);
  ui.row(S.pill); ui.size(segW, -1); ui.place(3 + year * segW, 3); ui.glide(K.pill, 320, 0.3); ui.end();
  for (let y = 0; y < 3; y++) {
    if (ui.row(S.seg, ID.seg + y, y === year && SELECTED)) year = y;
    ui.text(YEARS[y]!, y === year ? S.h2 : S.small);
    ui.end();
  }
  ui.end();
  ui.end();
  ui.bar(0, 0, S.fill);
  ui.row(S.bars);
  for (let m = 0; m < 12; m++) {
    if (ui.col(S.slot, ID.bar + m, m === pinned && SELECTED)) pinned = pinned === m ? -1 : m;   // the whole column takes the tap, however short its bar is
    ui.label(L.months, m * 3, 3); ui.bar(-1, ui.spring(K.bar + m, data[m]!, 380 + m * 30, 0.4), S.bar);
    if (m === hot || m === pinned) ui.color(WHITE); else ui.color(BLUE, PINK, ui.spring(K.accent, sw[2] ? 255 : 0, 500));
    ui.end();
  }
  ui.end();
  ui.row(S.months);
  for (let m = 0; m < 12; m++) ui.text(L.months, m === hot ? S.monthHot : S.month, m * 3, 1);
  ui.end();
}

// ── Confetti: a pool of particles advanced by ui.dt, each one a sprite ───────────────────────────────────────────
/** A whole number below `n`: whole numbers cross a call without being boxed, fractions don't. */
const random = (n: number): number => ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) >>> 8) % n;
function burst(x: number, y: number): void {
  for (let n = 0; n < 140; n++) {
    const p = bits.add(), angle = random(6283) / 1000, speed = 80 + random(420);
    if (p < 0) return;
    bits.x[p] = x; bits.y[p] = y; bits.vx[p] = Math.cos(angle) * speed; bits.vy[p] = Math.sin(angle) * speed - 240;
    bits.life[p] = 0.7 + random(1000) / 1000; bits.kind[p] = n % 5;
  }
}
function confetti(ui: Ui): void {
  if (ui.col(S.stage, ID.stage) && ui.hitRect(ID.stage, stage)) burst(ui.pointerX - stage[0]!, ui.pointerY - stage[1]!);
  ui.size(-1, 220);                                      // at least: the stage grows with its card
  const dt = ui.dt / 1000;                               // 0 when draw runs twice in a frame, so nothing moves twice
  for (let p = bits.first(), next = 0; p >= 0; p = next) {
    next = bits.next(p);
    const life = bits.life[p]! - dt;
    if (life <= 0) { bits.remove(p); continue; }
    bits.life[p] = life; bits.vy[p] = bits.vy[p]! + 900 * dt;
    bits.x[p] = bits.x[p]! + bits.vx[p]! * dt; bits.y[p] = bits.y[p]! + bits.vy[p]! * dt;
    ui.sprite(bits.x[p]! | 0, bits.y[p]! | 0, 7, 7, CONFETTI[bits.kind[p]!]!); ui.alpha(life > 0.5 ? 255 : (life * 510) | 0);
  }
  if (bits.count[0]) ui.animate();                       // keep the frames coming while anything is in the air
  ui.text(L.click, S.h2);
  ui.text(fmt.begin().u32(bits.count[0]).bytes(L.bits).end(), S.small);
  ui.end();
}

// ── The sheet: its height and the scrim's darkness are springs; at 0 they are not drawn and take no clicks. It is
// as wide as a phone allows, its text wrapped to fit, and it can be pulled down and let go to close ───────────────
function sheet(ui: Ui): void {
  const w = Math.min(SHEET_W, (ui.width | 0) - 16), count = Math.min(8, breakLines(ui, 0, L.sheetText, w - 48, lines)), h = 176 + count * 18;
  const held = ui.drag(ID.sheet), dy = ui.dragY | 0, pull = held !== 1 ? 0 : dy > 0 ? dy : Math.max(-40, dy >> 2);
  if (held === 2 && dy > 70) sheetOpen = false;
  // The keyboard goes where the sheet is: onto its button while it is open, back to the one that opened it after.
  if (ui.focusedId && sheetOpen !== (ui.focusedId === ID.done)) ui.focusedId = sheetOpen ? ID.done : ID.about;
  // While it is held the spring follows the finger exactly; let go, it carries on from there, up or down.
  const rise = ui.spring(K.sheet, sheetOpen ? h - pull : 0, held === 1 ? 1 : 420, 0.3), dark = ui.spring(K.scrim, sheetOpen ? 150 : 0, 300);
  if (rise <= 0 && !dark) return;
  if (ui.col(S.scrim, ID.scrim)) sheetOpen = false;
  ui.place(0, 0); ui.raise(); ui.alpha(dark);            // raised: over the page and whatever the page raised
  ui.label(L.none); ui.end();                            // pressed in passing, like the sheet: no control to a screen reader
  ui.col(S.sheet, ID.sheet); ui.label(L.none); ui.size(w, h + 60); ui.place(((ui.width | 0) - w) >> 1, (ui.height | 0) - rise); ui.raise();
  ui.col(S.sheetBody); ui.size(-1, h);
  ui.row(S.center); ui.bar(40, 4, S.grip); ui.end();
  ui.text(L.sheetTitle, S.h1);
  ui.col(S.stack);
  for (let i = 0, from = 0; i < count; from = lines[i++]!) ui.text(L.sheetText, S.body, from, lines[i]! - from);
  ui.end();
  ui.bar(0, 0, S.fill);
  ui.row(S.between);
  stats(ui);
  if (ui.button(ID.done, L.done, S.primary)) sheetOpen = false;
  ui.end();
  ui.end();
  ui.end();
}
function stats(ui: Ui): void {
  const line = fmt.begin().u32((frameUs / 1000) | 0).byte(46).byte(48 + (((frameUs % 1000) / 100) | 0)).byte(48 + (((frameUs % 100) / 10) | 0)).bytes(L.ms).u32Comma(quadCount).bytes(L.quads);
  ui.text(line.bytes(webgl ? L.gl : L.gpu).end(), S.small);
}

/**
 * Opens a card that fades and rises in when the page loads, each a beat after the one before; true once it is in.
 * Close it with ui.end().
 */
function openCard(ui: Ui, fill: boolean, n: number, title: Uint8Array, hint: Uint8Array): boolean {
  const a = Math.max(0, ui.spring(K.card + n, 255, 450, 0, -1 - 160 * n));   // starting further below 0 delays it
  ui.col(fill ? S.card : slim ? S.cardSlim : S.cardFit); ui.alpha(a); ui.shift(0, (255 - a) >> 3);
  ui.row(S.between); ui.text(title, S.h2); ui.text(hint, S.small); ui.end();
  return a === 255;
}

export function draw(ui: Ui): void {
  // Three cards over two in a wide window; one column on a phone; in between (a tablet, a phone on its side), pairs.
  const wide = ui.width >= 1040, two = !wide && ui.width >= 700;
  slim = !wide && !two;
  ui.col(S.window);
  if (sheetOpen || menuOpen) ui.scroll(scroll[0]!); else ui.scrollSlot(scroll);   // the page stays put under a sheet or a menu
  // Wide, the page fills the window: the top row is as tall as its tallest card and the bottom row takes the rest.
  // Narrower, each card is as tall as its content and the page scrolls: wheel, touch drag and fling all come with
  // scrollSlot().
  if (wide) { ui.col(S.page); ui.size(-1, Math.max(ui.height | 0, 820)); } else ui.col(two ? S.page : S.pageNarrow);
  if (!wide) ui.col(S.stack);
  ui.row(S.between);
  if (wide) ui.row(S.line);
  ui.text(L.title, S.h1);
  if (wide) { ui.text(L.tagline, S.small); ui.end(); }
  stats(ui);
  ui.end();
  if (!wide) { ui.text(L.tagline, S.small); ui.end(); }
  if (wide || two) ui.row(S.gridTop);
  openCard(ui, false, 0, L.controls, L.controlsHint); controls(ui); ui.end();
  form(ui, openCard(ui, false, 1, L.form, L.formHint)); ui.end();
  if (two) { ui.end(); ui.row(S.gridTop); }
  openCard(ui, false, 2, L.queue, L.queueHint); queue(ui); ui.end();
  if (wide) { ui.end(); ui.row(S.grid); }
  openCard(ui, wide, 3, L.sales, L.salesHint); sales(ui, wide, two ? (((ui.width | 0) - 68) >> 1) - 40 : (ui.width | 0) - 56); ui.end();
  if (two) ui.end();
  openCard(ui, wide, 4, L.confetti, L.confettiHint); confetti(ui); ui.end();
  if (wide) ui.end();
  ui.end();
  ui.end();
  menu(ui);
  sheet(ui);
  drawToasts(ui, wide);
  // A finger has no Ctrl+C: while text is selected, there is a button for it.
  if (coarse && ui.hasSelection) { ui.row(S.center); ui.place(0, (ui.height | 0) - 64); ui.raise(); if (ui.button(ID.copy, L.copy, S.primary)) { void navigator.clipboard.writeText(ui.selectedText()); ui.deselect(); toast(L.copied); } ui.end(); }
}

if (typeof document !== "undefined") {
  // The name field's native input. Until it has the focus it lets every touch through to the canvas (so a swipe
  // that starts on it scrolls the page, and a tap, seen by draw, focuses it); focused, it is all the browser's.
  const name = Object.assign(document.createElement("input"), { placeholder: "Your name", ariaLabel: "Name", maxLength: 24, autocomplete: "name", enterKeyHint: "done" });
  name.style.cssText = "position:absolute;box-sizing:border-box;margin:0;padding:0 12px;border:0;outline:0;background:none;color:#e6edf3;caret-color:#5b8cff;font:16px system-ui,sans-serif";
  let showing = true;
  const tend = (): void => {
    if (focused !== (document.activeElement === name)) focused ? name.focus() : name.blur();
    if (showing === covered) name.style.visibility = (showing = !covered) ? "" : "hidden";
    name.style.pointerEvents = focused ? "" : "none";
    swap();
  };
  // The Ui is made here, not by mount, so that it outlives a canvas: the fourth switch changes renderer, and a
  // canvas keeps the kind of context it first gave out. The other renderer gets a new canvas, put after this one
  // (so out of sight) until it has drawn a frame, and every spring carries on from where it was.
  const ui = new Ui({ fonts: FONTS, extraChars: "Ü", maxNodes: 2048, maxQuads: 8192 });
  let canvas = document.querySelector("canvas")!, app: MountedApp | undefined, noGpu = false;
  const start = (on: HTMLCanvasElement, gl: boolean): Promise<void> => mount(on, {
    ui, clearColor: BG, draw, ...(gl ? { api: "webgl2" } : {}),
    onFrame(ms, quads) { frameUs += (((ms * 1000) | 0) - frameUs) >> 2; quadCount = quads; tend(); },
    onPointer(e) { if (e.type === "pointerdown") name.blur(); return false; },   // a press on the canvas ends the typing, and still presses
    onKeyDown(e, ui) {
      const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0, song = songs.id.indexOf(ui.focusedId - ID.song);
      if (e.key === "Escape" && (menuOpen || sheetOpen)) menuOpen = sheetOpen = false;
      else if (menuOpen && step) plan = Math.max(0, Math.min(PLANS.length - 1, plan + step));
      else if (menuOpen && e.key === "Enter") menuOpen = false;
      // What a pointer drags, the keyboard moves with the arrows once Tab has put it there: the slider, a song.
      else if (ui.focusedId === ID.seats) seats = Math.max(1, Math.min(MAX_SEATS, seats - step + +(e.key === "ArrowRight") - +(e.key === "ArrowLeft")));
      else if (song >= 0 && step) songs.move(song, Math.max(0, Math.min(songs.length - 1, song + step)));
      else return false;
      return true;
    },
  }).then((made) => {
    const changed = on !== canvas;
    // The canvas left behind gives its WebGL2 context back at once (a browser keeps only so many alive).
    if (changed) { if (webgl) canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext(); canvas.remove(); canvas = on; }
    app = made; app.pin(name, ID.name);
    webgl = app.api === "webgl2";
    if (webgl && !gl) { noGpu = true; sw[3] = 1; if (changed) toast(L.noGpu, 0); }   // asked for WebGPU, and there is none
    else if (changed) toast(webgl ? L.nowGl : L.nowGpu);
    Object.assign(globalThis, { app, peek });            // to poke at from the console: app.ui, app.invalidate(), peek()
    app.invalidate();
  });
  // Changes renderer once nothing is held and the switch has come to rest (or half a second has gone by, when
  // something else keeps moving), so the change itself is hardly seen.
  let asked = 0;
  const swap = (): void => {
    if (!app || !sw[3] === !webgl) { asked = 0; return; }
    asked ||= performance.now();
    if (ui.pressedId || (ui.animating && performance.now() - asked < 500)) return;
    asked = 0;
    if (webgl && noGpu) { sw[3] = 1; toast(L.noGpu, 0); return app.invalidate(); }
    const next = canvas.cloneNode() as HTMLCanvasElement, gl = !webgl;
    app.destroy(); app = undefined; canvas.after(next);
    start(next, gl).catch(() => { next.remove(); sw[3] = +webgl; toast(gl ? L.noGl : L.noGpu, 0); return start(canvas, webgl); });
  };
  name.oninput = () => { rename(name.value); app?.invalidate(); };
  name.onblur = name.onfocus = () => { focused = document.activeElement === name; app?.invalidate(); };
  name.onkeydown = (e) => { if (e.key === "Enter" || e.key === "Escape") name.blur(); };
  start(canvas, false).catch((e: Error) => { document.body.textContent = `This demo needs WebGPU or WebGL2. ${e.message}`; });
}
