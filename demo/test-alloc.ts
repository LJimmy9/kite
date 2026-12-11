// The demo without a browser: its draw function driven through a headless Ui, to check that it behaves and that a
// frame allocates nothing once warm. Run with: node --expose-gc demo/test-alloc.ts
//
// Node cannot see everything: its V8 keeps 32-bit small integers where Chrome's keeps 31, so a colour boxed in
// Chrome passes here. `npm run demo:check` measures the same thing in Chrome.
import * as assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PerformanceObserver } from "node:perf_hooks";
import * as v8 from "node:v8";
import { Ui } from "@kite/gpu";
import { FONTS, ID, draw, load, peek, rename, search } from "./demo.ts";

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) { console.error("ERROR: run with --expose-gc"); process.exit(1); }

const W = 1280, H = 820, ui = new Ui({ fonts: FONTS, maxNodes: 8192, maxQuads: 8192 }), box = new Float32Array(4);
let now = 1000;
const frame = (): number => ui.frame(W, H, 2, draw, (now += 16));
const frames = (n: number): void => { for (let i = 0; i < n; i++) frame(); };
/** Draws until nothing moves; returns the number of frames it took. */
const settle = (): number => { let n = 1; for (frame(); ui.animating && n < 2000; n++) frame(); return n; };
const rect = (id: number): number[] | null => (ui.hitRect(id, box) ? Array.from(box) : null);
/** Presses and releases over node `id`, `dx` pixels from its middle, with a frame after each as a browser would draw. */
function tap(id: number, dx = 0): void {
  if (!ui.hitRect(id, box)) return;
  const x = (box[0]! + box[2]! / 2 + dx) | 0, y = (box[1]! + box[3]! / 2) | 0;   // whole numbers: fractions passed to a call are boxed
  ui.pointer(x, y, false); frame(); ui.pointer(x, y, true); ui.pointer(x, y, false); frame();
}
const songY = (): number[] => [0, 1, 2, 3, 4].map((i) => rect(ID.song + i)![1]!);
const middle = (id: number): [number, number] => { const r = rect(id)!; return [(r[0]! + r[2]! / 2) | 0, (r[1]! + r[3]! / 2) | 0]; };
/** Presses on node `from`, moves to node `to` in steps with a frame after each, and lets go. */
function sweep(from: number, to: number): void {
  const [x0, y0] = middle(from), [x1, y1] = middle(to);
  ui.pointer(x0, y0, true); frame();
  for (let i = 1; i <= 8; i++) { ui.pointer((x0 + ((x1 - x0) * i) / 8) | 0, (y0 + ((y1 - y0) * i) / 8) | 0, true); frame(); }
  ui.pointer(x1, y1, false); frame(); ui.pointer(-1, -1, false); frame();
}

// 0. The page opens on the API: API.md, wrapped to the window, of which a frame draws what is in view.
const md = readFileSync(join(import.meta.dirname, "../API.md"), "utf8"), byteOf = (text: string): number => Buffer.byteLength(md.slice(0, md.indexOf(text)));
load(md); frame(); settle();
const whole = peek().api, wideQuads = ui.quadCount;
assert.equal(peek().tab, 0); assert.ok(whole.entries > 150 && whole.found === whole.entries, `${whole.entries} entries, all shown`);
assert.ok(whole.blocks > 400 && whole.lines > whole.blocks, `${whole.blocks} blocks in ${whole.lines} lines`);
assert.ok(wideQuads > 400 && wideQuads < 3000 && ui.hitCount < 20, `what is in the window is all that reaches the GPU: ${wideQuads} quads`);
// What is selected comes out as it was written: the pieces of a line (text, `code`, a link) with nothing between them,
// a wrapped paragraph as one line, the lines of a fence as lines. All of it is selected, to the last line, not a windowful.
ui.selectAll(); frame();
const copied = ui.selectedText(); ui.deselect(); frame();
assert.ok(copied.length > md.length * 0.8 && copied.endsWith(md.trimEnd().split("\n").at(-2)!), `Select all takes the whole reference: ${copied.length} characters`);
assert.ok(copied.includes("Everything @kite/gpu and @kite/mem export, written from the doc comments in the source by npm run api. The README has the tour"), "a paragraph is copied as one line, without its markdown");
assert.ok(copied.includes("\nfunction mount(canvas: HTMLCanvasElement, opts: MountOptions): Promise<MountedApp>\n"), "and a line of code as a line");
// A link is pressed as one node however it is wrapped; the wheel scrolls by the pixel and stops at the end.
tap(ID.link + byteOf("](README.md)")); assert.equal(peek().api.followed, "README.md", "the link is followed");
ui.pointer(-1, -1, false); ui.wheel(640, 500, 3000); frame(); assert.equal(peek().api.scroll, 3000);
assert.ok(Math.abs(ui.quadCount - wideQuads) < 1500, "further down, a windowful again");
ui.wheel(640, 500, 1e7); frame(); frame();
const end = peek().api.scroll;
assert.ok(end > 15_000 && end < 1e6 && ui.quadCount > 100, `the end is ${end} px down`);
// Find (Ctrl/Cmd+F in a browser) goes through all of it: a place becomes the selection and is scrolled to, also one
// that is in several pieces of a line of code.
ui.deselect(); frame();
const places = ui.find("SCROLLSLOT"); frame(); frame();
assert.ok(places > 3 && ui.selectedText() === "scrollSlot" && peek().api.scroll > 0 && peek().api.scroll < end, `scrollSlot is said in ${places} places; the first is ${peek().api.scroll} px down`);
assert.ok(ui.find("spring(key: number", 1) > 0 && ui.selectedText() === "spring(key: number", "a place in several pieces"); ui.deselect(); frame();
// A narrower window wraps it again, into more lines; a search shows the entries that say the word, under their headings.
ui.frame(390, H, 2, draw, (now += 16)); assert.ok(peek().api.lines > whole.lines * 1.3, `390 px wide: ${peek().api.lines} lines`);
search("SPRING"); frame();
const hits = peek().api;
assert.ok(hits.found > 3 && hits.found < 30 && hits.blocks < 100 && hits.scroll === 0, `"spring" is in ${hits.found} entries`);
assert.ok(rect(ID.clear), "and there is a button to clear it");
ui.selectAll(); frame(); assert.ok(/kite API\n@kite\/gpu\n[\s\S]*\nUi\n[\s\S]*\nspring\nspring\(key: number/.test(ui.selectedText()), "the entry named spring, under the headings it belongs to"); ui.deselect();
search("no such thing"); frame(); assert.deepEqual([peek().api.found, peek().api.blocks], [0, 0]); assert.ok(ui.quadCount < 200, "nothing says that");
tap(ID.find); assert.equal(peek().api.searching, true, "a press on the field asks for the keyboard");
search(""); frame(); assert.equal(peek().api.blocks, whole.blocks);
console.log(`PASS demo API: ${whole.entries} entries in ${whole.blocks} blocks and ${whole.lines} lines (${peek().api.lines} at 390 px), ${wideQuads} quads a frame, copy, link, scroll to ${end} px, find (${places} places), search`);

// 0b. The table: 100,000 rows, of which a frame draws a windowful; a heading sorts by its column, and again the other way.
tap(ID.tab + 1); settle();
const rows = ui.quadCount;
assert.equal(peek().tab, 1); assert.ok(rect(ID.row) && rect(ID.row + 10) && rows < 1500, `${rows} quads for 100,000 rows`);
assert.deepEqual([peek().table.by, peek().table.first], [0, 0], "in the order they came");
tap(ID.head + 4); assert.deepEqual([peek().table.by, peek().table.rising], [4, true]); assert.ok(peek().table.cents < 520, `the cheapest first: ${peek().table.cents} cents`);
tap(ID.head + 4); assert.equal(peek().table.rising, false); assert.ok(peek().table.cents > 240_000, `then the dearest: ${peek().table.cents} cents`);
tap(ID.head + 1); assert.deepEqual([peek().table.by, peek().table.rising], [1, true], "another column starts from its least");
tap(ID.row + 3); assert.ok(peek().table.chosen >= 0, "a row is chosen by a click");
ui.pointer(-1, -1, false); ui.wheel(640, 500, 1e7); frame(); frame();
assert.ok(peek().table.scroll > 4_300_000 && rect(ID.row + 5) && Math.abs(ui.quadCount - rows) < 300, `the last rows are ${peek().table.scroll} px down`);
ui.wheel(640, 500, -1e7); frame();
console.log(`PASS demo table: ${rows} quads a frame, sorted by total both ways and by name, a row chosen, scrolled to the end`);

// 1. The widgets: the cards fade in, one after the other, and then the page is at rest.
tap(ID.tab + 2);
const entrance = settle(), restQuads = ui.quadCount;
assert.ok(entrance > 20 && entrance < 120, `the entrance takes ${entrance} frames`);
assert.equal(ui.animating, false);

// 2. A switch: its thumb springs across (and a toast reports it, then leaves by itself).
const thumbAt = (): number => { frame(); return ui.quadCount; };
tap(ID.toggle + 2); assert.equal(ui.animating, true, "the switch is moving");
assert.deepEqual(peek().switches, [0, 1, 1]); assert.ok(thumbAt() > restQuads, "a toast is up");
settle(); frames(200); settle();                       // 2.4 s later the toast fades
assert.equal(ui.quadCount, restQuads, "the toast timed out");
// A press swept across the switches sets them all to what the first became; the same goes for the days.
sweep(ID.toggle, ID.toggle + 2); assert.deepEqual(peek().switches, [1, 1, 1], "swept on");
sweep(ID.toggle + 2, ID.toggle); assert.deepEqual(peek().switches, [0, 0, 0], "and off, from the other end");
sweep(ID.day + 6, ID.day + 3); assert.deepEqual(peek().days, [1, 1, 1, 1, 1, 1, 1], "the weekend joins the week");
sweep(ID.day, ID.day + 6); assert.deepEqual(peek().days, [0, 0, 0, 0, 0, 0, 0]);
sweep(ID.day, ID.day + 4); tap(ID.toggle + 1); assert.deepEqual([peek().days, peek().switches], [[1, 1, 1, 1, 1, 0, 0], [0, 1, 0]], "back as they were");
settle(); frames(200); settle();

// 3. Dragging the first song two rows down: it follows the pointer, the others make room, and the drop is no click.
const before = songY(), [sx, sy] = [rect(ID.song)![0]! + 40, before[0]! + 20];
ui.pointer(sx, sy, false); frame(); ui.pointer(sx, sy, true); frame();
for (let i = 1; i <= 10; i++) { ui.pointer(sx, sy + i * 10, true); frame(); }
assert.equal(songY()[0], before[0]! + 100, "the dragged row is under the pointer");
ui.pointer(sx, sy + 100, false); settle();
const after = songY();
assert.deepEqual([after[1], after[2], after[0], after[3], after[4]], before, "rows 2 and 3 moved up, the dragged row took the third place");
frames(200); settle();

// 4. The year: twelve bars and the total spring to new values; the highlight glides. A click pins a month.
tap(ID.seg); assert.equal(ui.animating, true);
assert.ok(settle() > 20); assert.equal(peek().year, 0);
tap(ID.bar + 4); assert.equal(peek().pinned, 4, "May is pinned"); assert.equal(ui.animating, true, "and the total counts down to it");
settle(); tap(ID.bar + 4); assert.equal(peek().pinned, -1, "and let go again");
ui.pointer(-1, -1, false); settle();                    // off the bar, the total counts back up to the year

// 5. Confetti: 140 sprites a click, gone in under two seconds.
tap(ID.stage); frame();
assert.equal(ui.quadCount, restQuads + 140 + 2, "140 particles (and the counter has three digits now)");
const life = settle();
assert.ok(life > 40 && life < 125, `the burst lives ${life} frames`); assert.equal(ui.quadCount, restQuads);

// 6. The sheet: opens over a scrim that takes every click; the scrim closes it; both then draw nothing.
tap(ID.about); settle();
const up = rect(ID.sheet)![3]!;
assert.ok(up > 200 && up < 300, `the sheet is ${up} px up`); assert.equal(ui.hitTest(100, 100), ID.scrim);
tap(ID.scrim); settle();
assert.equal(rect(ID.sheet), null); assert.equal(rect(ID.scrim), null); assert.equal(ui.quadCount, restQuads);
// Pulled down a little it springs back; pulled further and let go (the pointer leaving, as a finger does) it closes.
const pull = (dy: number): void => {
  const [x, y] = [rect(ID.sheet)![0]! + 40, rect(ID.sheet)![1]! + 40];
  ui.pointer(x, y, true); frame();
  for (let i = 1; i <= 6; i++) { ui.pointer(x, y + ((dy * i) / 6 | 0), true); frame(); }
  assert.equal(rect(ID.sheet)![3], up - dy, "the sheet follows the pointer");
  ui.pointer(x, y + dy, false); ui.pointer(-1, -1, false); settle();
};
tap(ID.about); settle(); pull(40); assert.equal(peek().sheetOpen, true); assert.equal(rect(ID.sheet)![3], up, "back up");
pull(120); assert.equal(peek().sheetOpen, false); assert.equal(rect(ID.sheet), null, "pulled away"); assert.equal(ui.quadCount, restQuads);
console.log(`PASS demo: entrance (${entrance} frames), switch, sweeps, toast, drag to reorder, year, pinned month, confetti (${life} frames), sheet`);

// 6b. The form. Sent empty, it shakes the name field and the checkbox, and sends nothing.
const termsX = rect(ID.terms)![0]!;
tap(ID.submit); frames(3);
assert.notEqual(rect(ID.terms)![0], termsX, "the checkbox row shakes"); assert.equal(peek().particles, 0);
settle(); assert.equal(rect(ID.terms)![0], termsX, "and comes to rest where it was");
// The select: its menu is raised over the page, takes the click, and a click anywhere else closes it.
tap(ID.plan); settle();
assert.equal(peek().form.menuOpen, true); assert.ok(rect(ID.option + 2), "the menu is drawn");
tap(ID.option + 2); settle();
assert.deepEqual([peek().form.plan, peek().form.menuOpen, rect(ID.option)], [2, false, null], "an option is picked and the menu is gone");
tap(ID.plan); settle(); tap(ID.toggle); settle();
assert.deepEqual([peek().form.menuOpen, peek().switches], [false, [0, 1, 0]], "a click elsewhere closes the menu and presses nothing");
// The slider: a click sets it, a drag scrubs it; then the radios, the checkbox, and a name.
const rail = rect(ID.seats)!, railY = (rail[1]! + 20) | 0, at = (part: number): number => (rail[0]! + rail[2]! * part) | 0;
ui.pointer(at(0.75), railY, true); ui.pointer(at(0.75), railY, false); frame();
const clicked = peek().form.seats;
assert.ok(clicked >= 14 && clicked <= 16, `a click three quarters along gives ${clicked} of 20 seats`);
ui.pointer(at(0.75), railY, true); frame();
for (let i = 1; i <= 10; i++) { ui.pointer(at(0.75 - i * 0.05), railY, true); frame(); }
ui.pointer(at(0.25), railY, false); ui.pointer(-1, -1, false); settle();
assert.ok(peek().form.seats >= 5 && peek().form.seats <= 6, `dragged back to a quarter: ${peek().form.seats} seats`);
tap(ID.bill + 1); tap(ID.terms); rename("Ada"); settle();
assert.deepEqual([peek().form.yearly, peek().form.agreed, peek().form.name], [true, true, "Ada"]);
tap(ID.submit); frame(); assert.equal(peek().particles, 140, "a complete form goes through");
ui.pointer(-1, -1, false); settle(); frames(200); settle();
console.log("PASS demo form: empty submit shakes, select menu, slider click and drag, radios, checkbox, submit");

// 7. Steady state: bursts, year changes, switches and toasts going all at once; a narrow window too.
let tick = 0, width = W, scrolling = false;
const busy = (n: number): void => {
  for (let i = 0; i < n; i++) {
    tick++;
    if (scrolling) { ui.wheel(200, 500, tick % 600 < 300 ? 47 : -47); ui.frame(width, H, 2, draw, (now += 16)); continue; }   // the API or the table, wheeled down and back up
    if (tick % 40 === 0) tap(ID.stage, (tick % 7) * 9 - 30);
    if (tick % 90 === 0) tap(ID.seg + ((tick / 90) % 3));
    if (tick % 130 === 0) tap(ID.toggle + 2);
    if (tick % 170 === 0) tap(ID.day + ((tick / 170) % 7));
    if (tick % 210 === 0) tap(ID.seats, ((tick / 210) % 5) * 20 - 40);
    if (tick % 250 === 0) tap(ID.bill + ((tick / 250) % 2));
    ui.frame(width, H, 2, draw, (now += 16));
  }
};
const heapUsed = (): number => v8.getHeapSpaceStatistics().reduce((sum, s) => sum + (s.space_name === "new_space" || s.space_name === "old_space" ? s.space_used_size : 0), 0);
async function measure(name: string, iters: number): Promise<void> {
  for (let i = 0; i < 300; i++) busy(100);
  gc!(); gc!();
  let gcEvents = 0;
  const observer = new PerformanceObserver((list) => { gcEvents += list.getEntries().length; });
  observer.observe({ entryTypes: ["gc"] });
  const b0 = heapUsed(), t0 = performance.now();
  busy(iters);
  const us = ((performance.now() - t0) * 1000) / iters, bytes = Math.max(0, heapUsed() - b0);
  await new Promise<void>((resolve) => setImmediate(resolve));
  gcEvents += observer.takeRecords().length; observer.disconnect();
  console.log(`${name}: GC=${gcEvents}, ${(bytes / iters).toFixed(2)} B/frame, ${us.toFixed(1)} us/frame, ${ui.quadCount} quads`);
  // Not exactly 0 as in the packages' tests. The frames are free; what is left comes with the taps, whose code (here
  // and in the demo) runs a few hundred times in all: too little for V8 to compile it fully, and until then every
  // fraction it computes is a heap number. An allocation in every frame would show as 16 B/frame or more.
  assert.equal(gcEvents, 0, `${name}: garbage collections`); assert.ok(bytes / iters < 4, `${name}: ${bytes / iters} B/frame`);
}
// `node scripts/heap-profile.ts demo/test-alloc.ts` runs the same loop under the inspector and names what allocates.
(globalThis as { bench?: { run(n: number): void } }).bench = { run: busy };
if (!process.execArgv.some((arg) => arg.startsWith("--inspect"))) {
  await measure("demo, everything moving (1280 wide)", 20_000);
  width = 390;
  await measure("demo, everything moving (390 wide) ", 20_000);
  width = 820;
  await measure("demo, everything moving (820 wide) ", 20_000);
  scrolling = true; width = W; ui.pointer(-1, -1, false); tap(ID.tab + 1);
  await measure("demo, the table scrolling (1280 wide)", 20_000);
  // Fewer frames of the API, which draws every line of it: 8 s after a collection V8 starts to mark on its own,
  // whatever was allocated, and that counts as one.
  tap(ID.tab);
  await measure("demo, the API scrolling (1280 wide)  ", 8_000);
  width = 390; ui.frame(width, H, 2, draw, (now += 16)); tap(ID.tab);
  await measure("demo, the API scrolling (390 wide)   ", 8_000);
  console.log("PASS demo steady state: no garbage collections, no allocation per frame");
} else setInterval(() => {}, 1000);   // stay alive for the inspector
