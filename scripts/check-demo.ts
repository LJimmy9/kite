// Drives demo.html in headless Chrome over the DevTools Protocol and checks what a Node test can't see: that the
// shaders compile on a real GPU, that animations run and then stop, that an idle page draws nothing, that
// animating allocates nothing, that text can be selected and the keyboard and a screen reader reach every control,
// that on a phone-sized screen every gesture works under a finger, and that the API tab's search field, the find
// bar and the table do what they should with a mouse and with a finger.
//
//   npm run demo && npm run demo:check          (--shots <dir> keeps screenshots; --headed opens a window;
//                                                --webgl2 runs it all on the fallback, as a browser without WebGPU;
//                                                --port <n>: a browser of its own for a second run)
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ID } from "../demo/demo.ts";
import { captureConsole, click, evaluate, launchChrome, mouse, navigate, sampleHeap, screenshot, sleep, wheel, type AllocSite, type Cdp } from "./cdp.ts";

const args = process.argv.slice(2), flag = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] ?? ""; };
const file = join(import.meta.dirname, "../demo.html"), shots = flag("--shots"), fallback = flag("--webgl2") !== undefined;
const NO_WEBGPU = `Object.defineProperty(Navigator.prototype, "gpu", { get() { return undefined; } });`;
if (!existsSync(file)) { console.error("demo.html is missing: run `npm run demo` first"); process.exit(1); }

let failed = 0;
const check = (ok: boolean, what: string): void => { console.log(`${ok ? "PASS" : "FAIL"} ${what}`); if (!ok) failed++; };

const browser = await launchChrome({ port: Number(flag("--port") ?? 9333), profileDir: join(tmpdir(), `kite-demo-chrome-${flag("--port") ?? 9333}`), headless: flag("--headed") === undefined });
const page: Cdp = browser.page;
const js = <T>(expression: string): Promise<T> => evaluate<T>(page, expression);
const rect = (id: number): Promise<number[] | null> => js(`(() => { const r = new Float32Array(4); return app.ui.hitRect(${id}, r) ? Array.from(r) : null; })()`);
const middle = async (id: number): Promise<[number, number]> => {
  const r = await rect(id);
  if (!r) throw Error(`node ${id} is not on screen`);
  return [r[0]! + r[2]! / 2, r[1]! + r[3]! / 2];
};
// Loads the page afresh on one of its tabs (the address names it; a query of its own makes it a new page each time).
let loads = 0;
const open = (tab = "#widgets", more = ""): Promise<void> => navigate(page, `${pathToFileURL(file).href}?${++loads}${more}${tab}`);
const frames = (): Promise<number> => js("frames");
const shot = async (name: string): Promise<void> => { if (shots) await screenshot(page, join(shots, `${name}.png`)); };
/** Waits until no frame has been drawn for `quiet` ms; returns how many were drawn and for how long. */
async function settle(quiet = 400, limit = 15000): Promise<{ drawn: number; ms: number }> {
  const start = Date.now(), first = await frames();
  let last = first, since = start;
  while (Date.now() - since < quiet) {
    if (Date.now() - start > limit) throw Error("the page never stopped drawing");
    await sleep(50);
    const now = await frames();
    if (now !== last) { last = now; since = Date.now(); }
  }
  return { drawn: last - first, ms: since - start };
}
const setViewport = (width: number, height: number, mobile = false, deviceScaleFactor = 2): Promise<unknown> =>
  page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor, mobile });
type Form = { name: string; plan: number; seats: number; yearly: boolean; agreed: boolean; menuOpen: boolean; focused: boolean };
type Table = { by: number; rising: boolean; chosen: number; scroll: number; first: number; cents: number };
type Api = { query: string; found: number; entries: number; blocks: number; lines: number; scroll: number; followed: string; searching: boolean };
type Laid = { texts: number; seen: number; wide: number; off: number; top: number; range: number; page: string; mid: number; line: number[]; grown: boolean; loose: number; groups: number; most: number };
type State = { switches: number[]; webgl2: boolean; days: number[]; year: number; pinned: number; sheetOpen: boolean; queue: number[]; scroll: number; particles: number; form: Form; tab: number; table: Table; api: Api };
const key = (name: string, code: number, more: object = {}): Promise<unknown> => page.send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code: name, windowsVirtualKeyCode: code, ...more });
const state = (): Promise<State> => js<State>("peek()");
// The selection: its text, its two handles (x, top of the line, line height: 0 when there is none), where an item of its
// menu is (null while the menu is away), and Copy made to write into self.wrote.
const picked = (): Promise<string> => js("app.ui.selectedText()");
const ends = (): Promise<number[]> => js(`Array.from(app.ui[Object.getOwnPropertySymbols(app.ui)[0]].B.subarray(22, 28))`);
const menuAt = (item = "Copy"): Promise<[number, number] | null> => js(`(() => { const b = [...document.querySelectorAll("button")].find((e) => e.textContent === "${item}"), r = b.getBoundingClientRect(); return b.parentElement.hidden ? null : [r.x + r.width / 2, r.y + r.height / 2]; })()`);
const wired = (): Promise<unknown> => js(`(self.wrote = self.shared = "", navigator.clipboard.writeText = (t) => { self.wrote = t; return Promise.resolve(); }, navigator.share = (d) => { self.shared = d.text; return Promise.resolve(); }, 0)`);
/** The lens over a selection end under a finger: 0 while hidden, else how many colours it shows (1: nothing was drawn into it). */
const lens = (): Promise<number> => js(`(() => { const l = document.querySelectorAll("canvas")[1]; if (getComputedStyle(l).display === "none") return 0; const d = l.getContext("2d").getImageData(0, 0, l.width, l.height).data, seen = new Set(); for (let i = 0; i < d.length; i += 64) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]); return seen.size; })()`);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const started = async (): Promise<void> => {
  for (let i = 0; i < 50 && !(await js<boolean>("typeof app === 'object'")); i++) await sleep(100);
  if (!(await js<boolean>("typeof app === 'object'"))) throw Error(`the demo did not start: ${await js<string>("document.body.innerText")}`);
};
/** Presses the mouse at one point, moves it to another, and lets go. */
async function mouseSweep(from: [number, number], to: [number, number]): Promise<void> {
  await mouse(page, "mouseMoved", ...from); await mouse(page, "mousePressed", ...from);
  for (let i = 1; i <= 10; i++) { await mouse(page, "mouseMoved", from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10, 1); await sleep(16); }
  await mouse(page, "mouseReleased", ...to);
}

try {
  const consoleLines = captureConsole(page);
  if (fallback) { await page.send("Page.enable"); await page.send("Page.addScriptToEvaluateOnNewDocument", { source: NO_WEBGPU }); }
  await page.send("Log.enable");
  page.on("Log.entryAdded", (p) => { const e = p.entry as { level: string; text: string }; consoleLines.push(`[${e.level}] ${e.text}`); });
  // Count and time the page's frames from outside it. (Not by wrapping app.ui.frame: a property added to the Ui
  // changes its shape, V8 throws away the code it compiled for the old one, and the measurement is of that.)
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `self.frames = 0; self.timing = { n: 0, sum: 0, max: 0, late: 0, last: 0, slow: 25 }; {
    const raf = requestAnimationFrame.bind(self), t = self.timing; let callback = null;
    const run = (now) => { const t0 = performance.now(); callback(now); const ms = performance.now() - t0;
      t.n++; t.sum += ms; if (ms > t.max) t.max = ms; if (now - t.last > t.slow && now - t.last < 100) t.late++; t.last = now; };
    self.requestAnimationFrame = (f) => { self.frames++; callback = f; return raf(run); }; }` });
  await setViewport(1280, 820);
  await open();
  await started();
  console.log(`Chrome ${(await page.send<{ product: string }>("Browser.getVersion")).product.split("/")[1]}, GPU: ${await js<string>("navigator.gpu ? navigator.gpu.requestAdapter().then((a) => a.info.vendor + ' ' + a.info.architecture) : 'WebGPU hidden, drawing with WebGL2'")}`);

  // 1. Loads, plays its entrance, and goes quiet.
  const entrance = await settle();
  await shot("1-loaded");
  // How often this display is drawn: 60 times a second, or half that where the browser saves energy (a laptop on a
  // low battery), which is then what a frame for every refresh comes to.
  const hz = await js<number>("new Promise((done) => { let n = 0, t0 = 0; requestAnimationFrame(function tick(t) { t0 ||= t; if (t - t0 < 500) { n++; requestAnimationFrame(tick); } else done(1000 * n / (t - t0)); }); })");
  await js(`timing.slow = ${1500 / hz}`); await settle();
  check(entrance.drawn > hz / 3, `the cards animate in: ${entrance.drawn} frames over ${entrance.ms} ms`);
  const idle0 = await frames(); await sleep(1000);
  check((await frames()) === idle0, "idle: no frames drawn in 1 s");
  let baseQuads = await js<number>("app.ui.quadCount");

  // 2. A switch springs across and stops; moving the pointer over plain text draws nothing.
  await click(page, ...(await middle(ID.toggle + 2)));
  await sleep(80); await shot("2-toggle");
  const toggled = await settle();
  check(toggled.drawn > 10 && toggled.drawn < 400, `a switch animates for ${toggled.drawn} frames, then the page is idle again`);
  await mouse(page, "mouseMoved", 40, 30); await sleep(200);   // off the switch: one frame, to drop its hover
  const beforeMove = await frames();
  for (let x = 60; x < 300; x += 20) await mouse(page, "mouseMoved", x, 30);
  await sleep(200);
  check((await frames()) === beforeMove, "moving the pointer over text draws nothing");
  await sleep(2600); await settle();                           // the switch's own toast times out
  check((await js<number>("app.ui.quadCount")) === baseQuads, "its toast came and went");

  // 2b. Pressing one switch and dragging across the others sets them all to what the first became. Checkboxes too.
  await mouseSweep(await middle(ID.toggle), await middle(ID.toggle + 2)); await sleep(100); await shot("2-swept");
  check(same((await state()).switches, [1, 1, 1]), "a press dragged down the switches turns them all on");
  await mouseSweep(await middle(ID.toggle + 2), await middle(ID.toggle));
  check(same((await state()).switches, [0, 0, 0]), "and dragged back up, all off");
  await mouseSweep(await middle(ID.day + 6), await middle(ID.day + 2));
  check(same((await state()).days, [1, 1, 1, 1, 1, 1, 1]), "a press dragged across the days ticks the ones that were not");
  await mouseSweep(await middle(ID.day + 5), await middle(ID.day + 6));
  await click(page, ...(await middle(ID.toggle + 1))); await click(page, ...(await middle(ID.toggle + 2)));
  const restored = await state();
  check(same(restored.days, [1, 1, 1, 1, 1, 0, 0]) && same(restored.switches, [0, 1, 1]), "single clicks still flip one at a time");
  await mouse(page, "mouseMoved", 40, 30); await sleep(2700); await settle();

  // 2c. The form: a native input over its box, a select with a menu raised over the page, a slider, radios, a
  //     checkbox, and a button that shakes what is missing.
  const termsX = (await rect(ID.terms))![0]!;
  await click(page, ...(await middle(ID.submit))); await sleep(50);
  const shaken = (await rect(ID.terms))![0]!; await settle();
  check(shaken !== termsX && (await rect(ID.terms))![0] === termsX && (await state()).particles === 0, "sent empty, the form shakes what is missing and sends nothing");
  await click(page, ...(await middle(ID.name))); await sleep(150);
  await page.send("Input.insertText", { text: "Ada Lovelace" }); await sleep(150);
  const typing = (await state()).form;
  check(typing.focused && typing.name === "Ada Lovelace" && (await js<string>("document.activeElement.tagName")) === "INPUT", "a click focuses the native input, and typing goes into it");
  await click(page, ...(await middle(ID.plan))); await settle(); await shot("2-menu");
  const opened = (await state()).form;
  check(opened.menuOpen && !opened.focused && !!(await rect(ID.option + 2)), "clicking the select ends the typing and opens its menu over the page");
  await key("ArrowDown", 40); await sleep(100);
  const arrowed = (await state()).form.plan;
  await key("Escape", 27); await settle();
  check(arrowed === 2 && !(await state()).form.menuOpen && (await rect(ID.option)) === null, "the arrow keys move through it and Escape closes it");
  await click(page, ...(await middle(ID.plan))); await settle(); await click(page, ...(await middle(ID.option + 1))); await settle();
  check((await state()).form.plan === 1 && !(await state()).form.menuOpen, "clicking an option picks it");
  await click(page, ...(await middle(ID.plan))); await settle(); await click(page, ...(await middle(ID.toggle))); await settle();
  check(!(await state()).form.menuOpen && same((await state()).switches, [0, 1, 1]), "a click elsewhere closes the menu and presses nothing");
  const rail = (await rect(ID.seats))!, railY = rail[1]! + 20;
  await click(page, rail[0]! + rail[2]! * 0.75, railY); await settle();
  const clicked = (await state()).form.seats;
  await mouseSweep([rail[0]! + rail[2]! * 0.75, railY], [rail[0]! + rail[2]! * 0.25, railY]); await settle();
  const scrubbed = (await state()).form.seats;
  check(clicked > 13 && clicked < 17 && scrubbed > 4 && scrubbed < 7, `the slider takes a click (${clicked} of 20 seats) and a drag (${scrubbed})`);
  await click(page, ...(await middle(ID.bill + 1))); await click(page, ...(await middle(ID.terms))); await settle();
  await click(page, ...(await middle(ID.submit))); await sleep(200); await shot("2-form");
  const sent = await state();
  check(sent.form.yearly && sent.form.agreed && sent.particles === 140, "a radio, the checkbox, and the complete form goes through");
  await mouse(page, "mouseMoved", 40, 30); await sleep(2700); await settle();
  baseQuads = await js<number>("app.ui.quadCount");

  // 3. A toast shows, the page sleeps until it is due, and it leaves without being asked.
  await click(page, ...(await middle(ID.notify)));
  await sleep(700); await shot("3-toast");
  const shown = await frames(), withToast = await js<number>("app.ui.quadCount");
  await sleep(1200);
  check(withToast > baseQuads && (await frames()) === shown && (await js<string>("document.querySelector('[aria-live]').textContent")) === "Hello from a toast", "a toast is up and announced, and nothing is drawn while it waits");
  await sleep(1500); await settle();
  check((await js<number>("app.ui.quadCount")) === baseQuads, "the toast timed out by itself (animate(ms) woke the page)");

  // 4. Dragging a song two rows down reorders the queue; the others glide; dropping does not click.
  const ys = async (): Promise<number[]> => Promise.all([0, 1, 2, 3, 4].map(async (i) => (await rect(ID.song + i))![1]!));
  const before = await ys(), [sx, sy] = await middle(ID.song);
  await mouse(page, "mouseMoved", sx, sy); await mouse(page, "mousePressed", sx, sy);
  for (let i = 1; i <= 12; i++) { await mouse(page, "mouseMoved", sx, sy + i * 9, 1); await sleep(16); }
  await shot("4-dragging");
  const held = await ys();
  await mouse(page, "mouseReleased", sx, sy + 108); await settle();
  const after = await ys();
  await shot("4-dropped");
  check(Math.abs(held[0]! - before[0]! - 108) < 2, "the dragged row follows the pointer");
  check(after[1] === before[0] && after[2] === before[1] && after[0] === before[2], "dropped two rows down: the rows between moved up one");
  check(after[3] === before[3] && after[4] === before[4], "the rows below stayed put");

  // 5. Switching the year re-targets twelve bar springs and the total.
  await click(page, ...(await middle(ID.seg)));
  await sleep(120); await shot("5-year");
  const year = await settle();
  check((await state()).year === 0 && year.drawn > 20, `the bars spring to the new year (${year.drawn} frames)`);
  await click(page, ...(await middle(ID.bar + 4))); await settle(); await shot("5-pinned");
  check((await state()).pinned === 4, "clicking a month pins it");
  await click(page, ...(await middle(ID.bar + 4))); await mouse(page, "mouseMoved", 40, 30); await settle();
  check((await state()).pinned === -1, "and clicking it again lets it go");

  // 6. Confetti: 140 sprites per click, gone within two seconds, then idle.
  const [cx, cy] = await middle(ID.stage);
  await click(page, cx, cy); await click(page, cx - 120, cy + 30);
  await sleep(250); await shot("6-confetti");
  const busyQuads = await js<number>("app.ui.quadCount"), confetti = await settle();
  check(busyQuads >= baseQuads + 250, `two bursts draw ${busyQuads - baseQuads} more quads`);
  check((await js<number>("app.ui.quadCount")) === baseQuads, `and are gone ${confetti.ms} ms later`);

  // 7. The sheet rises over a scrim that takes the clicks; clicking the scrim closes it.
  await click(page, ...(await middle(ID.about))); await settle();
  await shot("7-sheet");
  const sheet = await rect(ID.sheet), [tx, ty] = await middle(ID.toggle);
  check(!!sheet && sheet[3]! >= 200, "the sheet is up");
  await mouse(page, "mouseMoved", 120, 36); await mouse(page, "mousePressed", 120, 36); await mouse(page, "mouseMoved", 300, 36, 1); await sleep(100);
  const through = await picked(); await mouse(page, "mouseMoved", 120, 36, 1); await mouse(page, "mouseMoved", -1, -1, 1); await mouse(page, "mouseReleased", -1, -1); await sleep(100);
  check((await js<number>(`app.ui.hitTest(${tx}, ${ty})`)) === ID.scrim && through === "" && !!(await rect(ID.sheet)), "the scrim covers the page, and the text under it is not selected through it");
  await click(page, tx, ty); await settle();
  check((await rect(ID.sheet)) === null && (await rect(ID.scrim)) === null, "clicking the scrim closes the sheet, and both are gone");

  // 8. Frame cost and allocations while everything moves. V8 compiles a function properly only once it has run
  //    for a while, and until then every fraction it computes is allocated: so first ten seconds of bursts and
  //    year changes, and then the measurement, with no input: slow motion stretches two bursts and a year
  //    change over several seconds, with the pointer resting on a button so hover colours are in play too.
  for (let i = 0; i < 24; i++) { await click(page, cx + (i % 5) * 30 - 60, cy + (i % 3) * 20); if (i % 4 === 0) await click(page, ...(await middle(ID.seg + (i >> 2) % 3))); await sleep(400); }
  await click(page, ...(await middle(ID.toggle))); await click(page, cx, cy); await click(page, cx + 80, cy - 20); await click(page, ...(await middle(ID.seg + 2)));
  await mouse(page, "mouseMoved", ...(await middle(ID.about)));
  await sleep(4000);
  await js("Object.assign(timing, { n: 0, sum: 0, max: 0, late: 0 })");
  await page.send("HeapProfiler.enable"); await page.send("HeapProfiler.collectGarbage");
  const heap0 = (await page.send<{ usedSize: number }>("Runtime.getHeapUsage")).usedSize;
  const sites = await sampleHeap(page, 128, () => sleep(3500));
  const timing = await js<{ n: number; sum: number; max: number; late: number }>("timing");
  await page.send("HeapProfiler.collectGarbage");
  const heap1 = (await page.send<{ usedSize: number }>("Runtime.getHeapUsage")).usedSize;
  // Where the bytes came from: the page's own code (the Ui and the demo) apart from what the browser allocates for
  // each frame (WebGPU's texture view, encoder, pass and command buffer; the clock's numbers).
  const own = (s: AllocSite): boolean => s.file === "demo.html" && s.fn !== "render", sum = (list: AllocSite[]): number => list.reduce((n, s) => n + s.bytes, 0);
  const sampled = sum(sites), ours = sum(sites.filter(own));
  console.log(`  ${timing.n} frames in 3.5 s with ${await js<number>("app.ui.quadCount")} quads: ${(timing.sum / timing.n).toFixed(3)} ms of CPU each for draw, layout and submit (max ${timing.max.toFixed(2)} ms), ${timing.late} late`);
  console.log(`  heap ${(heap0 / 1024).toFixed(0)} kB → ${(heap1 / 1024).toFixed(0)} kB; sampled allocations ${(sampled / timing.n).toFixed(1)} B/frame, of which the Ui and the demo ${(ours / timing.n).toFixed(1)} B/frame`);
  for (const s of sites.slice(0, 6)) console.log(`    ${(s.bytes / timing.n).toFixed(1).padStart(7)} B/frame  ${own(s) ? s.at : `${s.fn || "(anonymous)"} (browser, WebGPU)`}`);
  check(timing.n > 3 * hz && timing.n < 3.85 * hz && timing.late <= 4, `one frame per display refresh while animating (${timing.n} frames in 3.5 s, at ${hz.toFixed(0)} Hz)`);
  check(timing.sum / timing.n < 2, "a frame costs under 2 ms of CPU");
  // What is left: two clock readings a frame, and the odd number boxed by code V8 hasn't fully compiled yet.
  // (Not counted where the browser saves energy: V8 then leaves the code half compiled, and every fraction is allocated.)
  if (hz < 50) console.log(`SKIP allocations while animating: the browser draws at ${hz.toFixed(0)} Hz, saving energy`);
  // What is left is V8's: what runs once a frame (frame(), mount's own part) stays in its first compiler for minutes,
  // where each fraction read from a typed array is 12 bytes: 110 to 150 a frame in all, in this build and in those
  // before it. An object made once a frame would add its own size to that, and one to a node thousands.
  else { check(ours / timing.n < 192, `the Ui and the demo allocate next to nothing while animating (${(ours / timing.n).toFixed(0)} B a frame)`); check(sampled / timing.n < 512 && heap1 - heap0 < 65536, "and the heap does not grow"); }
  await click(page, ...(await middle(ID.toggle))); await settle();

  // 8b. What a canvas lacks by itself: a drag selects text and the page's copy command copies it; Tab walks the page's
  //     mirror of the controls, ringed, and Enter presses one; a sheet takes the focus; a screen reader is told it all.
  await js(`document.addEventListener("copy", (e) => { self.copied = e.clipboardData.getData("text/plain"); })`);
  await mouseSweep([120, 36], [300, 36]); await sleep(150); await shot("8-selected");
  const dragged = await picked();
  await key("c", 67, { modifiers: 4, commands: ["copy"] }); await sleep(100);
  await click(page, 900, 60); await sleep(100);
  check(dragged.length > 10 && "springs, glides and fades with no animation state".includes(dragged) && (await js<string>("self.copied")) === dragged && !(await js<boolean>("app.ui.hasSelection")), `dragging across text selects it ("${dragged}"), copying copies it, and a click on nothing lets it go`);
  // A second press selects its word at once and, held and dragged on, whole words on either side of it; a third, the text.
  const press = async (n: number): Promise<string> => { for (let i = 1; i <= n; i++) { if (i > 1) await mouse(page, "mouseReleased", 190, 36, 1, i - 1); await mouse(page, "mousePressed", 190, 36, 1, i); } await sleep(100); return picked(); };
  const one = await press(2); await mouse(page, "mouseMoved", 280, 36, 1); await sleep(60); const right = await picked(); await mouse(page, "mouseMoved", 130, 36, 1); await mouse(page, "mouseReleased", 130, 36, 1, 2); await sleep(100);
  const leftward = await picked(), line = "springs, glides and fades with no animation state", tripled = await press(3); await mouse(page, "mouseReleased", 190, 36, 1, 3); await click(page, 900, 60); await sleep(100);
  check(/^\w+$/.test(one) && right.startsWith(one + " ") && leftward.endsWith(" " + one) && ` ${line} `.includes(` ${right} `) && ` ${line} `.includes(` ${leftward} `) && tripled === line && !(await picked()),
    `a double click's press selects the word ("${one}"), dragged on it takes whole words on either side ("${right}", "${leftward}"), and a triple click's the text`);
  // A switch's label is text like any other, beside the switch and not part of it.
  const [lx, ly, lw] = await js<number[]>(`(() => { const r = [...document.querySelectorAll("span")].find((e) => e.textContent === "Slow motion").getBoundingClientRect(); return [r.x, r.y + r.height / 2, r.width]; })()`), sw0 = (await state()).switches;
  await mouseSweep([lx! + 1, ly!], [lx! + lw!, ly!]); await sleep(150); await shot("8-label-selected");
  const named = await picked(); await click(page, lx! + 10, ly!); await sleep(150);
  check(named.length > 5 && "Slow motion".startsWith(named) && same((await state()).switches, sw0), `a drag along a switch's label selects it ("${named}"), and neither that nor a click on it flips the switch`);
  // A right click on a selection brings the selection's menu there, in the browser's place.
  const rightClick = async (): Promise<void> => { for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, x: lx! + 20, y: ly!, button: "right", clickCount: 1 }); await sleep(150); };
  await wired(); await mouseSweep([lx! + 1, ly!], [lx! + lw!, ly!]); await sleep(100); await rightClick(); await shot("8-menu");
  const all = await menuAt("Select all"); if (all) await click(page, ...all); await sleep(150);
  const everything = await picked(), copyAt = await menuAt(); if (copyAt) await click(page, ...copyAt); await sleep(150);
  const wrote = await js<string>("self.wrote");   // the frame time in the header changes between two readings: the end is compared
  check(!!all && Math.abs(all[1]! - ly!) < 60 && everything.length > 200 && wrote.slice(-200) === everything.slice(-200) && !(await menuAt()) && (await picked()).slice(-200) === wrote.slice(-200),
    `a right click on a selection brings a menu there: Select all (${everything.length} characters), then Copy, which copies them, keeps them selected and puts the menu away`);
  // A page without navigator.clipboard (plain http, some in-app browsers): Copy goes through the copy event.
  await js(`(Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true }), self.copied = "", 0)`); await rightClick();
  const old = await menuAt(); if (old) await click(page, ...old); await sleep(150);
  check(!!old && (await js<string>("self.copied")).slice(-200) === everything.slice(-200), "and where the page has no navigator.clipboard, Copy copies the old way (also with the caret left in the name field)");
  await js("delete navigator.clipboard"); await click(page, 900, 60); await sleep(100);
  const focus = (): Promise<string> => js(`(() => { const a = document.activeElement; return [a.dataset.k, a.role, a.ariaChecked, a.ariaLabel].join("|"); })()`);
  const tree = async (): Promise<string[]> => (await page.send<{ nodes: { role?: { value: string }; name?: { value: string } }[] }>("Accessibility.getFullAXTree")).nodes.map((n) => `${n.role?.value} ${n.name?.value}`);
  for (let i = 0; i < 8; i++) await key("Tab", 9);   // the three tabs, four switches, and the first day
  await sleep(200); await shot("8-focus");
  const tabbed = await focus(), ringOn = await js<number>("app.ui.focusedId"), whole = await tree();
  await key("Enter", 13, { text: "\r" }); await sleep(300);
  check(tabbed === `${ID.day}|switch|true|Mon` && ringOn === ID.day && (await state()).days[0] === 0 && (await focus()) === `${ID.day}|switch|false|Mon`, `Tab reaches the eighth control (${tabbed}), and Enter flips it`);
  await key("Enter", 13, { text: "\r" }); await js(`app.ui.focusedId = ${ID.about}`); await sleep(300); await key("Enter", 13, { text: "\r" }); await settle(); await shot("8-sheet-by-keyboard");
  const inSheet = await focus(), under = await js<boolean>(`document.querySelector('[data-k="${ID.toggle}"]').inert`), read = await tree();
  await key("Escape", 27); await settle(); await sleep(200);
  check(inSheet === `${ID.done}|||Done` && under && (await focus()).startsWith(`${ID.about}|`) && !(await state()).sheetOpen, "a sheet opened from the keyboard takes the focus, makes what is under it inert, and gives the focus back");
  check(["heading Controls", "slider Seats", "switch Mon"].every((n) => whole.includes(n)) && read.includes("button Done") && read.includes("heading One draw call") && !read.includes("switch Mon"), `a screen reader is given headings, a slider and switches; under a sheet, the sheet's text and button and nothing else (${whole.length} nodes, then ${read.length})`);
  await js("document.activeElement.blur()"); await settle();

  // 9. A narrow window stacks the cards in one scrolling column.
  await setViewport(420, 760); await settle();
  const top0 = (await rect(ID.toggle))![1]!;
  await wheel(page, 200, 400, 300); await settle();
  await shot("9-narrow");
  // The last quad drawn, rounded: after a scroll, for a second, the thumb at the far edge that shows how far it went.
  const lastQuad = (): Promise<number[]> => js(`(() => { const u = app.ui, f = new Float32Array(u[Object.getOwnPropertySymbols(u)[0]].quadBuffer, 0, u.quadCount * 8); return [...f.subarray(-8, -4)].map(Math.round); })()`);
  const moved = await rect(ID.song + 1), thumb = await lastQuad(); await sleep(1100); const later = await lastQuad();
  check((!!moved && (await rect(ID.toggle)) === null || (await rect(ID.toggle))![1]! < top0) && thumb[0] === 415 && thumb[2] === 3 && thumb[3]! > 24 && thumb[3]! < 760 && (later[0] !== 415 || later[2] !== 3),
    `narrow: one column, and the wheel scrolls it, with a thumb at the edge for a second (${thumb[3]} px long at ${thumb[1]})`);
  // What is scrolled out of sight is still there for the keyboard: the page scrolls to where it lands, and Home back.
  await js(`document.querySelector('[data-k="${ID.seg}"]').focus()`); await settle(); await shot("9-focus-scrolls");
  const landed = await rect(ID.seg), ringed = await js<number>("app.ui.focusedId"); await key("Home", 36); await settle();
  check(!!landed && landed[1]! + landed[3]! <= 760 && ringed === ID.seg && (await state()).scroll === 0, "narrow: the keyboard lands on a control below the fold and the page scrolls to it; Home scrolls back to the top");

  // 10. A phone: 390 × 844 at 3×, touch only, loaded afresh as a phone would load it.
  const PW = 390, PH = 844;
  await setViewport(PW, PH, true, 3);
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await open();
  await started(); await settle();
  await shot("10-phone");
  const touch = (type: string, x: number, y: number): Promise<unknown> => page.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const tap = async (id: number): Promise<void> => { const [x, y] = await middle(id); await touch("touchStart", x, y); await sleep(40); await touch("touchEnd", x, y); };
  /** A finger lands, rests `hold` ms, moves to `to`, rests `pause` ms (50 or more: no fling) and, unless `keep`, lifts. */
  // Kept down for a screenshot, it rests first: while Chrome captures, a touch still on its way lands scaled (195, 548 at 130, 365).
  async function swipe(from: [number, number], to: [number, number], hold = 0, pause = 0, keep = false): Promise<void> {
    await touch("touchStart", ...from); await sleep(hold);
    for (let i = 1; i <= 10; i++) { await touch("touchMove", from[0] + ((to[0] - from[0]) * i) / 10, from[1] + ((to[1] - from[1]) * i) / 10); await sleep(16); }
    await sleep(pause); if (!keep) await touch("touchEnd", ...to);
  }
  /** Scrolls the page with slow swipes until the middle of node `id` is well inside the screen. */
  async function bring(id: number): Promise<void> {
    for (let i = 0; i < 12; i++) {
      const r = await rect(id), at = r ? r[1]! + r[3]! / 2 : PH;
      if (at > 90 && at < PH - 90) return;
      await swipe([PW - 8, 500], [PW - 8, at <= 90 ? 700 : 300], 0, 120); await settle(200);
    }
    throw Error(`node ${id} never scrolled into view`);
  }
  /** Scrolls back to the top of the page. */
  async function toTop(): Promise<void> { for (let i = 0; i < 12 && (await state()).scroll > 0; i++) { await swipe([PW - 8, 250], [PW - 8, 750]); await settle(200); } }
  const fits = async (ids: number[], minHeight: number, width = PW): Promise<boolean> => (await Promise.all(ids.map(rect))).every((r) => !!r && r[0]! >= 0 && r[0]! + r[2]! <= width && r[3]! >= minHeight);
  const few = (first: number, n: number): number[] => Array.from({ length: n }, (_, i) => first + i);

  check(await js<boolean>("matchMedia('(pointer: coarse)').matches") && (await rect(ID.name))![1]! > (await rect(ID.about))![1]!, "phone: one column, read as a touch screen");
  check(await fits([...few(ID.toggle, 3), ...few(ID.day, 7), ID.notify, ID.about, ID.name, ID.plan], 40), "everything to press is on screen and at least 40 px tall");

  // Text under a finger: a rest selects the word and gives it a handle at each end and a menu. A handle drags its
  // end, a swipe scrolls with the selection kept, Copy copies, and a tap on nothing lets it go.
  await wired();
  const [wx, wy] = await js<number[]>(`(() => { const r = [...document.querySelectorAll("span")].find((e) => e.textContent.startsWith("Swipe across")).getBoundingClientRect(); return [r.x + 60, r.y + r.height / 2]; })()`);
  await touch("touchStart", wx!, wy!); await sleep(600); await touch("touchEnd", wx!, wy!); await settle(200); await shot("10-word-selected");
  const word = await picked(), e0 = await ends(), m0 = await menuAt(), knob: [number, number] = [e0[3]!, e0[4]! + e0[5]! + 5], ofPage = await js<string>("getSelection().toString()");
  check(word === "across" && e0[2]! > 0 && e0[5]! > 0 && e0[3]! > e0[0]! && !!m0 && m0[1]! < e0[1]! && ofPage === "", `touch: a rest on a word selects it ("${word}"), with a handle at each end and a menu above, and nothing of the page's text under it`);
  await swipe(knob, [knob[0] + 80, knob[1]], 0, 120, true);
  const meanwhile = await menuAt(), lensed = await lens(); await shot("10-handle-dragged"); await touch("touchEnd", knob[0] + 80, knob[1]); await settle(200);
  const more = await picked(); await swipe([PW - 8, 600], [PW - 8, 500], 0, 120); await settle(200);
  const e1 = await ends(), went = (await state()).scroll;
  check(more.length > word.length && more.startsWith(word) && !meanwhile && lensed > 20 && !(await lens()) && (await picked()) === more && went > 50 && Math.abs(e0[1]! - e1[1]! - went) < 2 && !!(await menuAt()),
    `the last handle drags its end ("${more}") with the menu away and a lens over it meanwhile (${lensed} colours in it), and a swipe scrolls ${went} px with the selection, its handles and its menu kept`);
  const copy = (await menuAt())!; await touch("touchStart", ...copy); await sleep(40); await touch("touchEnd", ...copy); await settle(200);
  const copied = await js<string>("self.wrote"), still = await picked(), away = !(await menuAt());
  await touch("touchStart", PW - 8, 300); await sleep(40); await touch("touchEnd", PW - 8, 300); await settle(200);
  check(copied === more && still === more && away && !(await js<boolean>("app.ui.hasSelection")), "Copy in the menu copies it and puts the menu away, and a tap on nothing lets the selection go");
  await toTop();
  // A finger that rests and moves on without lifting takes whole words, and keeps the one it rested on. Two taps
  // select a word as well.
  const off = async (): Promise<void> => { await touch("touchStart", PW - 8, 300); await sleep(40); await touch("touchEnd", PW - 8, 300); await settle(200); };
  await swipe([wx!, wy!], [wx! - 40, wy!], 600, 120); await settle(200);
  const words = await picked(); await off();
  for (let i = 2; i--; ) { await touch("touchStart", wx!, wy!); await sleep(40); await touch("touchEnd", wx!, wy!); await sleep(80); }
  await settle(200); const twice = await picked(), e2 = await ends(), share = (await menuAt("Share"))!;
  await touch("touchStart", ...share); await sleep(40); await touch("touchEnd", ...share); await settle(200);
  const shared = await js<string>("self.shared"), put = !(await menuAt()); await off();
  check(words === "Swipe across" && twice === "across" && e2[2]! > 0 && shared === twice && put && !(await picked()),
    `a finger that rests on a word and moves on takes whole words with it ("${words}"), and two taps select one ("${twice}") with its handles, which Share in the menu hands to the system`);

  // Switches and checkboxes: a tap flips one. A sweep sets the rest to match: at once when it starts sideways
  // (that can't be a scroll), after a rest when it starts up or down. A plain swipe up or down scrolls the page.
  await tap(ID.toggle); await settle();
  check(same((await state()).switches, [1, 1, 0]), "touch: a tap flips a switch");
  await swipe(await middle(ID.toggle), await middle(ID.toggle + 2), 350, 120, true);
  await shot("10-sweeping");
  const midSweep = await state();
  await touch("touchEnd", 0, 0); await settle();
  check(same(midSweep.switches, [0, 0, 0]) && same((await state()).switches, [0, 0, 0]), "touch: resting on a switch, then sweeping down, sets all three");
  const [ax, ay] = await middle(ID.toggle), by = (await middle(ID.toggle + 2))[1];
  await touch("touchStart", ax, ay);
  for (let i = 1; i <= 5; i++) { await touch("touchMove", ax + i * 3, ay); await sleep(16); }
  for (let i = 1; i <= 8; i++) { await touch("touchMove", ax + 15, ay + ((by - ay) * i) / 8); await sleep(16); }
  await touch("touchEnd", 0, 0); await settle();
  check(same((await state()).switches, [1, 1, 1]), "touch: sliding a switch sideways and on down the others sets all three, with no wait");
  await swipe(await middle(ID.day + 6), await middle(ID.day + 3));
  check(same((await state()).days, [1, 1, 1, 1, 1, 1, 1]), "touch: a swipe across the checkboxes ticks them at once");
  await swipe(await middle(ID.day + 6), await middle(ID.day + 5)); await tap(ID.toggle); await tap(ID.toggle + 2); await settle();
  const y0 = (await state()).scroll;
  await swipe(await middle(ID.toggle + 2), await middle(ID.toggle), 0, 120); await settle();
  await swipe(await middle(ID.day + 1), [(await middle(ID.day + 1))[0], 100], 0, 120); await settle();
  const swiped = await state();
  check(same(swiped.switches, [0, 1, 0]) && same(swiped.days, [1, 1, 1, 1, 1, 0, 0]) && swiped.scroll > y0 + 100, `touch: a swipe that starts on a switch or a checkbox scrolls the page (${swiped.scroll} px) and flips nothing`);

  // The form.
  await toTop(); await bring(ID.plan);
  check(await fits([ID.name, ID.plan, ID.seats, ...few(ID.bill, 2), ID.terms], 40), "the form's fields are on screen and at least 40 px tall");
  await tap(ID.name); await sleep(200); await page.send("Input.insertText", { text: "Grace" }); await sleep(150);
  const typed = (await state()).form;
  await tap(ID.terms); await settle();
  const left = (await state()).form;
  check(typed.focused && typed.name === "Grace" && !left.focused && left.agreed, "touch: a tap gives the name field the keyboard; a tap elsewhere takes it away, and still counts");
  const s0 = (await state()).scroll, [nx, ny] = await middle(ID.name);
  await swipe([nx, ny], [nx, ny - 150], 0, 120); await settle();
  check((await state()).scroll > s0 + 100 && !(await state()).form.focused, "touch: a swipe that starts on the name field scrolls the page");
  await bring(ID.plan); await tap(ID.plan); await settle(); await shot("10-menu");
  const optionBox = await rect(ID.option + 2);
  await tap(ID.option + 2); await settle();
  check(!!optionBox && optionBox[3]! >= 40 && optionBox[0]! + optionBox[2]! <= PW && (await state()).form.plan === 2 && !(await state()).form.menuOpen, "touch: the select opens a menu of 40 px rows on screen, and a tap picks one");
  const track = (await rect(ID.seats))!, trackY = track[1]! + 20, s1 = (await state()).scroll;
  await swipe([track[0]! + track[2]! * 0.25, trackY], [track[0]! + track[2]! * 0.75, trackY]); await settle();
  const slid = (await state()).form.seats;
  await swipe([track[0]! + track[2]! * 0.5, trackY], [track[0]! + track[2]! * 0.5, trackY - 150], 0, 120); await settle();
  check(slid > 13 && slid < 17 && (await state()).form.seats === slid && (await state()).scroll > s1 + 100, `touch: the slider follows a sideways swipe at once (${slid} seats), and a swipe up from it scrolls`);
  await bring(ID.submit); await tap(ID.bill + 1); await tap(ID.submit); await sleep(200); await shot("10-form");
  check((await state()).form.yearly && (await state()).particles === 140, "touch: a radio, and the finished form goes through");
  await sleep(2700); await settle();

  // The queue: the grip drags a song at once. Anywhere else on it, rest to lift it, then drag; a swipe scrolls
  // instead, and a fast one flings.
  await bring(ID.song + 4);
  const [qx, qy] = await middle(ID.song), lifted0 = (await state()).scroll;
  await swipe([qx, qy], [qx, qy + 100], 300, 120, true);
  await shot("10-lifted");
  const liftedAt = (await rect(ID.song))![1]!;
  await touch("touchEnd", 0, 0); await settle();
  const dropped = await state();
  check(Math.abs(liftedAt - (qy - 23 + 100)) < 3, "touch: a song that is held lifts and follows the finger");
  check(same(dropped.queue, [1, 2, 0, 3, 4]) && dropped.scroll === lifted0, "dropped two rows down, with the page still");
  const [gx, gy] = await middle(ID.grip + 1);
  await swipe([gx, gy], [gx, gy + 50], 0, 120); await settle();
  check(same((await state()).queue, [2, 1, 0, 3, 4]) && (await state()).scroll === lifted0, "touch: a song's grip drags it at once, with no wait");
  await swipe(await middle(ID.song + 1), [qx, qy - 200], 0, 120); await settle();
  const slow = await state();
  check(same(slow.queue, [2, 1, 0, 3, 4]) && slow.scroll > lifted0 + 150, "touch: a swipe up the songs scrolls the page");
  await swipe([PW - 8, 300], [PW - 8, 600], 0, 120); await settle();
  const before1 = (await state()).scroll;
  await swipe([PW - 8, 600], [PW - 8, 450]);
  const atLift = (await state()).scroll;
  await settle();
  const flung = (await state()).scroll;
  check(atLift > before1 && flung > atLift + 40, `touch: a fast swipe flings (${atLift - before1} px under the finger, ${flung - atLift} px more after it)`);
  // A page of a few screens keeps no thumb for the finger: the one that showed where it is has gone, and a swipe that
  // begins at that edge, where it was, scrolls like any other.
  await sleep(700); const edgeQuad = await lastQuad(), noKnob = !(edgeQuad[0]! > PW - 12 && edgeQuad[2]! <= 6), fromEdge = (await state()).scroll;
  await swipe([PW - 4, 500], [PW - 4, 560], 0, 120); await settle();
  // (To the pixel or one less: the page is at a whole one, and the fling before left a fraction of one over.)
  check(noKnob && Math.abs(fromEdge - (await state()).scroll - 59.5) < 1, `touch: the page's thumb goes by itself, and a swipe along that edge moves the page by as much (${fromEdge - (await state()).scroll} px for 60)`);

  // Sales and confetti.
  await bring(ID.seg);
  check(await fits(few(ID.seg, 3), 40), "the year tabs are on screen and at least 40 px tall");
  await tap(ID.seg + 1); await settle();
  await bring(ID.bar + 2); await tap(ID.bar + 2); await settle(); await shot("10-month");
  const sales = await state();
  check(sales.year === 1 && sales.pinned === 2, "touch: a tap picks the year, another pins a month");
  await bring(ID.stage); await tap(ID.stage); await sleep(150); await shot("10-confetti");
  check((await state()).particles === 140, "touch: a tap on the stage bursts 140 particles");
  await settle();

  // The sheet: as wide as the phone allows, the page locked under it, closed by Done, by the scrim, or by pulling.
  await toTop(); await bring(ID.about); await tap(ID.about); await settle(); await shot("10-sheet");
  const sheetBox = (await rect(ID.sheet))!, locked = (await state()).scroll;
  check(sheetBox[0]! >= 0 && sheetBox[0]! + sheetBox[2]! <= PW && sheetBox[3]! > 200 && (await fits([ID.done], 40)), `touch: the sheet fits the phone (${sheetBox[2]} px wide)`);
  await swipe([PW / 2, 300], [PW / 2, 100], 0, 120); await settle();
  check((await state()).sheetOpen && (await state()).scroll === locked, "the page does not scroll under the sheet");
  const [hx, hy] = [sheetBox[0]! + 60, sheetBox[1]! + 50];
  await swipe([hx, hy], [hx, hy + 40], 0, 120, true);
  const pulled = (await rect(ID.sheet))![1]!;
  await touch("touchEnd", 0, 0); await settle();
  check(Math.abs(pulled - sheetBox[1]! - 40) < 2 && (await state()).sheetOpen && (await rect(ID.sheet))![1] === sheetBox[1], "touch: the sheet follows a pull, and springs back from a short one");
  await swipe([hx, hy], [hx, hy + 130], 0, 120); await settle();
  check(!(await state()).sheetOpen && (await rect(ID.sheet)) === null, "touch: pulled further and let go, it closes");
  await tap(ID.about); await settle(); await tap(ID.done); await settle();
  const viaDone = (await state()).sheetOpen;
  await tap(ID.about); await settle(); await touch("touchStart", PW / 2, 120); await sleep(40); await touch("touchEnd", PW / 2, 120); await settle();
  check(!viaDone && !(await state()).sheetOpen, "touch: Done closes it, and so does a tap on the scrim");
  const quiet = await frames(); await sleep(800);
  check((await frames()) === quiet, "phone: idle again, no frames drawn");

  // Turned on its side (the cards go two across, as on a tablet), and back.
  await setViewport(PH, PW, true, 3); await settle(); await shot("10-landscape");
  const beside = (await rect(ID.name))![0]! > (await rect(ID.toggle + 3))![0]! + 100 && (await rect(ID.name))![1]! < (await rect(ID.toggle + 3))![1]!;   // the days are below the fold here
  await toTop(); await bring(ID.toggle + 2); await tap(ID.toggle + 2); await settle();
  await setViewport(PW, PH, true, 3); await settle(); await toTop();
  check(beside && (await state()).switches[2] === 1 && (await fits(few(ID.toggle, 3), 40)), "phone: on its side the cards go two across; it still works there and turned back");
  // A tablet, upright: two across as well, with everything to press in the first two cards on screen at once.
  await setViewport(820, 1180, true, 2); await settle(); await toTop(); await shot("10-tablet");
  const pair = (await rect(ID.name))![0]! > 410 && (await rect(ID.about))![0]! < 410 && (await rect(ID.song))![1]! > (await rect(ID.submit))![1]!;
  await tap(ID.day + 5); await settle();
  check(pair && (await state()).days[5] === 1 && (await fits([...few(ID.toggle, 3), ...few(ID.day, 7), ID.name, ID.plan, ID.seats, ID.terms, ID.submit, ...few(ID.song, 5)], 40, 820)), "tablet: the form sits beside the controls, the queue below, and a tap lands");
  await tap(ID.day + 5); await settle();
  // The narrowest phones that have WebGPU are 360 px wide: seven checkboxes in a row must still be 40 px each.
  await setViewport(360, 780, true, 3); await settle(); await toTop(); await shot("10-small");
  const chip = (await rect(ID.day))!;
  check(chip[2]! >= 40 && chip[3]! >= 40 && (await fits([...few(ID.toggle, 3), ...few(ID.day, 7), ID.notify, ID.about], 40, 360)), `small phone (360 px): the day checkboxes are ${chip[2]} × ${chip[3]} px`);
  await setViewport(PW, PH, true, 3); await settle(); await toTop();

  const problems = consoleLines.filter((l) => /^\[(error|warning|exception)\]/.test(l));
  check(problems.length === 0, `no errors or warnings in the console${problems.length ? ":\n  " + problems.join("\n  ") : ""}`);

  if (fallback) check((await js<string>("app.api")) === "webgl2", "all of the above was drawn with WebGL2");
  else {
  // 11. Two things phones do that this machine's GPU doesn't. The Controls card is compared as a picture: it has
  //     text, shapes and gradients, and nothing on it that changes by itself.
  const clip = { x: 0, y: 70, width: PW, height: 340, scale: 1 };
  const grab = async (): Promise<string> => ((await page.send("Page.captureScreenshot", { format: "png", clip })) as { data: string }).data;
  const alike = (a: string, b: string): boolean => Math.abs(a.length - b.length) < a.length * 0.03;
  await page.send("Page.enable"); await open(); await settle();
  const usual = await grab(), seen = consoleLines.length;
  // A GPU without dual-source blending, as on many phones: the shader draws text its other way.
  const hidden = (await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const real = GPU.prototype.requestAdapter;
    GPU.prototype.requestAdapter = async function (...args) {
      const adapter = await real.apply(this, args);
      return adapter && { features: new Set([...adapter.features].filter((f) => f !== "dual-source-blending")), requestDevice: (d) => adapter.requestDevice(d) };
    };
  }` })) as { identifier: string };
  await open(); await settle(); await shot("11-plain-blending");
  const plain = await grab(), said = consoleLines.slice(seen).filter((l) => /^\[(error|warning|exception)\]/.test(l));
  await tap(ID.toggle); await settle();
  check(alike(usual, plain) && said.length === 0 && (await state()).switches[0] === 1, `phone GPUs without dual-source blending draw the same page${said.length ? ":\n  " + said.join("\n  ") : ""}`);
  await page.send("Page.removeScriptToEvaluateOnNewDocument", hidden);
  // The GPU device taken from a running page, as a phone does to one left in the background (here its process is
  // crashed): the page gets a new device and draws again by itself, glyphs and all, and still answers.
  await open(); await settle();
  await page.send("Browser.crashGpuProcess"); await sleep(3000); await settle();
  const back = await grab(); await shot("11-after-gpu-loss");
  await tap(ID.toggle); await settle();
  check(alike(usual, back) && (await state()).switches[0] === 1, `a lost GPU device is replaced and the page draws again (picture of ${back.length} bytes, ${usual.length} before)`);

  // 12. No WebGPU at all (older iPhones, browsers that have not shipped it): the same page, drawn with WebGL2. Then that context
  //     lost and given back, which is what a phone does to WebGL pages it has put aside.
  const none = (await page.send("Page.addScriptToEvaluateOnNewDocument", { source: NO_WEBGPU })) as { identifier: string };
  const heard = consoleLines.length;
  await open(); await settle(); await shot("12-webgl2");
  const drawn = await grab(), api = await js<string>("app.api"), noise = consoleLines.slice(heard).filter((l) => /^\[(error|warning|exception)\]/.test(l));
  await tap(ID.toggle); await settle(); await swipe(await middle(ID.day + 6), await middle(ID.day + 3)); await settle();
  const touched = await state();
  check(api === "webgl2" && alike(usual, drawn) && noise.length === 0 && touched.switches[0] === 1 && same(touched.days, [1, 1, 1, 1, 1, 1, 1]),
    `without WebGPU the page is drawn with WebGL2, looks the same and answers touch${noise.length ? ":\n  " + noise.join("\n  ") : ""}`);
  await tap(ID.toggle); await swipe(await middle(ID.day + 6), await middle(ID.day + 5)); await settle();
  await js("(() => { const x = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); x.loseContext(); setTimeout(() => x.restoreContext(), 300); })()");
  await sleep(1500); await settle();
  const regained = await grab(); await shot("12-webgl2-regained");
  await tap(ID.toggle); await settle();
  check(alike(usual, regained) && (await state()).switches[0] === 1, `a lost WebGL2 context is rebuilt and the page draws again (picture of ${regained.length} bytes, ${usual.length} with WebGPU)`);
  // Its switch is on there, and stays on: there is nothing else to draw with.
  await tap(ID.toggle + 3); await sleep(1200); await settle();
  check((await state()).webgl2 && (await js<string>("app.api")) === "webgl2", "without WebGPU the WebGL2 switch is on, and a tap leaves it on");
  await page.send("Page.removeScriptToEvaluateOnNewDocument", none);

  // 13. The renderer switch: WebGPU to WebGL2 and back on a running page. What is set stays set, the text field
  //     still takes typing, and one canvas is left each time.
  await open(); await settle();
  // Two canvases while one renderer is mounted: the page's, and the lens of its selection. More would be one left behind.
  const now = (): Promise<string> => js<string>("app.api + ' ' + document.querySelectorAll('canvas').length");
  const first = await now(), gpuPicture = await grab();
  await tap(ID.day + 6); await tap(ID.toggle + 3); await sleep(1200); await settle(); await shot("13-switched-to-webgl2");
  const second = await now(), glPicture = await grab();
  await tap(ID.name); await sleep(200); await page.send("Input.insertText", { text: "Lin" }); await sleep(150);
  await tap(ID.day + 5); await settle();
  const onGl = await state();
  check(first === "webgpu 2" && second === "webgl2 2" && alike(gpuPicture, glPicture) && onGl.webgl2 && onGl.form.name === "Lin" && same(onGl.days, [1, 1, 1, 1, 1, 1, 1]),
    `the WebGL2 switch changes renderer on a running page: same picture, and it still takes taps and typing (${first} → ${second}, name "${onGl.form.name}")`);
  await tap(ID.toggle + 3); await sleep(1200); await settle(); await shot("13-switched-back");
  const third = await now(), backOn = await state();
  check(third === "webgpu 2" && !backOn.webgl2 && backOn.form.name === "Lin" && same(backOn.days, [1, 1, 1, 1, 1, 1, 1]) && alike(gpuPicture, await grab()), `and back to WebGPU, with everything as it was (${third})`);
  }

  // 14. The other two tabs. The page opens on the API: API.md as the page holds it, drawn, with a search field of
  //     the page's own and mount()'s find bar on Ctrl/Cmd+F. Then the table. With a mouse first, then as a phone.
  {
    const heard = consoleLines.length, docs = async (): Promise<Api> => (await state()).api;
    const field = (label: string): Promise<{ on: boolean; value: string }> => js(`(() => { const i = document.querySelector('input[aria-label="${label}"]'); return { on: document.activeElement === i, value: i.value }; })()`);
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: false }); await setViewport(1280, 820); await open(""); await started(); await settle(); await shot("14-api");
    const whole = await docs(), apiQuads = await js<number>("app.ui.quadCount");
    check((await state()).tab === 0 && whole.entries > 150 && whole.found === whole.entries && whole.blocks > 400 && apiQuads > 400 && apiQuads < 4000,
      `the page opens on the API: ${whole.entries} entries in ${whole.blocks} blocks and ${whole.lines} lines, of which ${apiQuads} quads are on screen`);
    await js(`(self.opened = "", self.open = (url) => { self.opened = url; }, 0)`);
    const link = ID.link + (await js<number>(`(() => { const md = document.getElementById("api").textContent; return new TextEncoder().encode(md.slice(0, md.indexOf("](README.md)"))).length; })()`));
    await click(page, ...(await middle(link))); await sleep(200);
    const opened = await js<string>("self.opened"); await mouse(page, "mouseMoved", 640, 500); await wheel(page, 640, 500, 1200); await sleep(1500); await settle();
    const down = (await docs()).scroll, restApi = await frames(); await sleep(1000);
    check(opened === "README.md" && down === 1200 && (await frames()) === restApi, "API: a link in the text opens what it names, the wheel scrolls by the pixel, and then nothing is drawn");
    // The search field: an <input> of the page pinned over its box, as the form's name is.
    await click(page, ...(await middle(ID.find))); await sleep(150); await page.send("Input.insertText", { text: "spring" }); await settle(); await shot("14-api-search");
    const hits = await docs(), asked = await field("Search the API");
    await click(page, ...(await middle(ID.clear))); await settle();
    const cleared = await docs(), emptied = await field("Search the API");
    check(asked.on && asked.value === "spring" && hits.query === "spring" && hits.found > 3 && hits.found < 40 && hits.scroll === 0 && hits.searching, `API: what is typed into the search field leaves the ${hits.found} entries that say it, from the top`);
    check(cleared.query === "" && cleared.found === whole.entries && emptied.value === "" && emptied.on && (await rect(ID.clear)) === null, "API: its button clears it, and the caret stays in it");
    // Find. A key event made in the page tells whether mount() took Ctrl+F: it always does, so the browser's bar never opens.
    const bar = (): Promise<{ open: boolean; on: boolean; says: string }> => js(`(() => { const i = document.querySelector('input[aria-label="Find"]'), b = i.parentElement; return { open: !b.hidden, on: document.activeElement === i, says: b.querySelector("span").textContent }; })()`);
    const taken = (k = "f"): Promise<boolean> => js(`(() => { const e = new KeyboardEvent("keydown", { key: "${k}", ctrlKey: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); return e.defaultPrevented; })()`);
    const before = await bar(); await key("f", 70, { modifiers: 2 }); await sleep(150);
    const opening = await bar(); await page.send("Input.insertText", { text: "SCROLLSLOT" }); await settle(); await shot("14-find");
    const one = await bar(), place = await picked(), at = (await docs()).scroll;
    await key("Enter", 13); await settle(); const two = await bar(); await key("Enter", 13, { modifiers: 8 }); await settle(); const back = await bar();
    check(!before.open && opening.open && opening.on && /^1 of \d+$/.test(one.says) && place === "scrollSlot" && at > 1200 && two.says.startsWith("2 of ") && back.says === one.says,
      `Ctrl+F opens a find bar: "${one.says}" for scrollSlot in either case, the place selected and scrolled to (${at} px down); Enter goes on and Shift+Enter back`);
    const says: string[] = [];
    for (const [name, code, modifiers] of [["g", 71, 2], ["G", 71, 10], ["F3", 114, 0], ["F3", 114, 8], ["g", 71, 4]] as const) { await key(name, code, { modifiers }); await settle(); says.push((await bar()).says); }
    check(same(says, [two.says, one.says, two.says, one.says, two.says]) && (await bar()).on, "find: the browser's keys for the next place and the one before (Ctrl/Cmd+G, F3, with Shift) are the bar's too");
    await key("Enter", 13, { modifiers: 8 }); await settle();
    const held = (await taken()) && (await js<boolean>(`(() => { const i = document.activeElement; return i.ariaLabel === "Find" && i.selectionStart === 0 && i.selectionEnd === 10; })()`)) && (await bar()).open;
    await page.send("Input.insertText", { text: "zzz" }); await sleep(150); const none = await bar(), retyped = (await field("Find")).value; await key("Escape", 27); await sleep(150);
    const shut = await bar(), kept = await picked(), again = await taken(); await sleep(150); const reopened = await bar(); await key("Escape", 27); await settle();
    check(held && retyped === "zzz" && none.says === "Not found" && !shut.open && !shut.on && kept === "scrollSlot" && again && reopened.open && reopened.on,
      "find: the same keys pressed in the bar stay with it, never the browser's own, and select what was typed; Escape shuts it and leaves the place selected");
    // The table.
    await click(page, ...(await middle(ID.tab + 1))); await settle(); await shot("14-table");
    const rowQuads = await js<number>("app.ui.quadCount"), address = await js<string>("location.hash");
    await click(page, ...(await middle(ID.head + 4))); await settle(); const cheap = (await state()).table;
    await click(page, ...(await middle(ID.head + 4))); await settle(); const dear = (await state()).table;
    await wheel(page, 640, 500, 1000); await settle(); await click(page, ...(await middle(ID.row + 3))); await sleep(1500); await settle(); await shot("14-table-sorted");
    const chosen = (await state()).table, restTable = await frames(); await sleep(1000);
    check((await state()).tab === 1 && address === "#table" && rowQuads < 1500 && cheap.by === 4 && cheap.rising && cheap.cents < 520 && !dear.rising && dear.cents > 240_000 && chosen.scroll === 1000 && chosen.chosen >= 0 && (await frames()) === restTable,
      `the table: ${rowQuads} quads for 100,000 rows; a heading sorts by its column and then the other way (${cheap.cents}, then ${dear.cents} cents first), the wheel scrolls, a click chooses a row, and then nothing is drawn`);
    // What a scroll brings under a mouse that is still is hovered in the frame that scrolled: one frame, not two.
    // (Half a row on, with the mouse near the top of the fourth row drawn: the same row is then the third.)
    const row3 = (await rect(ID.row + 3))!, my = row3[1]! + 5; await mouse(page, "mouseMoved", 640, my); await sleep(1500); await settle(); const drawnAt = await frames(), overWas = await js<number>("app.ui.hoveredId");
    await wheel(page, 640, my, row3[3]! / 2); await sleep(400); const drawnFor = (await frames()) - drawnAt, overNow = await js<number[]>(`[app.ui.hoveredId, app.ui.hitTest(640, ${my})]`);
    check(drawnFor === 1 && overNow[0] === overNow[1] && overWas === ID.row + 3 && overNow[0] === ID.row + 2, `a wheel notch under a still mouse is one frame, in which what came under it is hovered (${drawnFor} drawn; row ${overWas - ID.row} of the window, then ${overNow[0]! - ID.row})`);
    // The thumb of what scrolls can be held: a mouse resting on it keeps it up, and a drag takes the rows along.
    await sleep(1500); await wheel(page, 640, 500, 100); await sleep(300); const thumbAt = await lastQuad(), bx = thumbAt[0]! + 1, by = thumbAt[1]! + thumbAt[3]! / 2;
    await mouse(page, "mouseMoved", bx, by); await sleep(1600); const rested = await lastQuad(); await mouse(page, "mousePressed", bx, by);
    for (let i = 1; i <= 8; i++) { await mouse(page, "mouseMoved", bx, by + 25 * i, 1); await sleep(16); }
    await sleep(150); await shot("14-table-thumb"); const pulled = (await state()).table, arrow = await js<string>("document.querySelector('canvas').style.cursor");
    await mouse(page, "mouseReleased", bx, by + 200); await mouse(page, "mouseMoved", 600, 400); await sleep(1500);
    const grip = { shown: thumbAt[2] === 3, rested: same(rested, thumbAt), pulled: pulled.scroll > 1_000_000, chose: pulled.chosen === chosen.chosen, arrow: arrow === "default", gone: (await lastQuad())[2] !== 3 };
    check(Object.values(grip).every(Boolean), `the table's thumb: a mouse resting on it keeps it up, a drag of 200 px takes the rows ${pulled.scroll} px on and chooses none, and it goes a second after the mouse has left${Object.entries(grip).filter((e) => !e[1]).map((e) => " [not: " + e[0] + "]").join("")}`);
    await open("#table"); await started(); await settle();
    check((await state()).tab === 1, "the address names the tab: a reload, or a link, opens the same one");
    // The cursor says what a press would do, which mount() has from ui.cursor: over the canvas, and over what it
    // puts on top of it. `over` is the cursor of the topmost element where the mouse was moved to.
    const over = async (x: number, y: number, held = 0): Promise<string> => { await mouse(page, "mouseMoved", x, y, held); await sleep(100); return js(`getComputedStyle(document.elementFromPoint(${x}, ${y})).cursor`); };
    await open(); await started(); await settle();
    const [sx, sy] = await middle(ID.song + 1), [nx, ny] = await middle(ID.name), atRest = [await over(900, 60), await over(200, 36), await over(...(await middle(ID.tab))), await over(...(await middle(ID.toggle))), await over(sx, sy), await over(nx, ny)];
    await mouse(page, "mouseMoved", sx, sy); await mouse(page, "mousePressed", sx, sy); const lifted = await over(sx, sy + 30, 1); await mouse(page, "mouseReleased", sx, sy + 30); await sleep(600); await settle();
    await mouse(page, "mouseMoved", 130, 36); await mouse(page, "mousePressed", 130, 36); await mouse(page, "mouseMoved", 260, 36, 1); const selecting = await over(900, 60, 1); await mouse(page, "mouseReleased", 900, 60); await click(page, 900, 60); await settle();
    await key("f", 70, { modifiers: 2 }); await sleep(150);
    const next = await js<[number, number]>(`(() => { const r = document.querySelector('button[aria-label="Next"]').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`), onBar = [await over(...next), await over(...(await middle(ID.tab)))]; await key("Escape", 27); await settle();
    // The demo says "default" for its sheet and the scrim behind it (ui.cursor, set in draw), until the sheet is dragged.
    await click(page, ...(await middle(ID.about))); await sleep(900); await settle();
    const [hx, hy] = await middle(ID.sheet), onSheet = [await over(hx - 100, hy - 20), await over(60, 200), await over(...(await middle(ID.done)))];
    await mouse(page, "mousePressed", hx - 100, hy - 20); onSheet.push(await over(hx - 100, hy, 1)); await mouse(page, "mouseReleased", hx - 100, hy); await sleep(600); await settle();
    check(same(atRest, ["default", "text", "pointer", "pointer", "grab", "text"]) && lifted === "grabbing" && selecting === "text" && same(onBar, ["pointer", "pointer"]) && same(onSheet, ["default", "default", "pointer", "grabbing"]),
      `the cursor: an arrow over nothing, an I-beam over text and a text field, a hand over a tab and a switch (and the find bar's buttons), an open hand over what can be dragged and a closed one while it is, and what draw says where it says so (${[...atRest, lifted, selecting, ...onBar, ...onSheet].join(" ")})`);
    // mount()'s `find: false` (the demo passes it for ?nofind) leaves the keys alone, for the browser and the page.
    await open("#api", "&nofind"); await started(); await settle(); await key("f", 70, { modifiers: 2 }); await key("g", 71, { modifiers: 2 }); await key("F3", 114); await sleep(150);
    const left = [await taken(), await taken("g"), await taken("F3"), (await bar()).open, (await picked()) !== ""];
    check(same(left, [false, false, false, false, false]), "find: with `find: false` Ctrl/Cmd+F, Ctrl/Cmd+G and F3 are left to the browser and the page, and no bar opens");
    // What the browser's own find then has to go by (its bar cannot be driven from here): the mirror holds each
    // text the canvas drew, as text of the page, where and as wide as the canvas has it, inside an element that
    // scrolls as its container does. What the browser scrolls into view there, as its find does a match, the
    // canvas scrolls to; and a press reaches none of it, so that only the canvas's own text is ever selected by one.
    const laid = (): Promise<Laid> => js(`(() => {
      const u = app.ui, inn = u[Object.getOwnPropertySymbols(u)[0]], B = inn.B, root = document.querySelector("canvas").nextElementSibling, at = root.getBoundingClientRect(), spans = root.querySelectorAll("span[data-k]"), lay = root.querySelector("div[tabindex]"), box = lay.getBoundingClientRect();
      let k = 0, seen = 0, wide = 0, off = 0, line = [0, 0];
      inn.sem((no, id, st) => {
        if (!(st & 4)) return;
        const r = spans[k++].getBoundingClientRect();
        if (st & 96 || B[2] - B[0] < 8 || B[1] < 0 || B[3] > innerHeight || B[4] !== B[0] || B[5] !== B[1]) return;
        seen++; wide = Math.max(wide, Math.abs(r.width - (B[2] - B[0]))); off = Math.max(off, Math.abs(r.x - at.x - B[4]), Math.abs(r.y - at.y - B[5]));
        if (r.width > 300 && r.y > box.y + 100) line = [r.x + 20, r.y + r.height / 2];
      });
      // What scrolls holds its texts in groups that the browser can leave out while they are out of sight.
      const groups = [...lay.children].filter((e) => e.style.contentVisibility === "auto"), loose = lay.querySelectorAll(":scope > span").length, most = Math.max(...groups.map((e) => e.children.length));
      return { texts: spans.length, seen, wide, off, top: lay.scrollTop, range: lay.scrollHeight - lay.clientHeight, page: getSelection().toString(), mid: box.y + box.height / 2, line, grown: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight, loose, groups: groups.length, most };
    })()`);
    const mem = `[...document.querySelectorAll("span[data-k]")].findLast((e) => e.textContent === "@kite/mem")`;   // that chapter's heading, far down
    const flat = await laid(); await js(`(${mem}.scrollIntoView({ block: "center" }), 0)`); await settle();
    const far = await js<number>(`(() => { const r = ${mem}.getBoundingClientRect(); return r.y + r.height / 2; })()`), moved = await laid(), there = (await docs()).scroll; await shot("14-page-scrolled");
    await js(`(document.querySelector("canvas").nextElementSibling.querySelector("div[tabindex]").scrollTop = 1e9, 0)`); await settle(); const ended = [(await docs()).scroll, (await laid()).top];
    await mouse(page, "mouseMoved", 640, flat.mid); await key("Home", 36); await settle(); const home = await laid(), [dx, dy] = home.line;
    await mouseSweep([dx!, dy!], [dx! + 200, dy!]); const pressed = [await picked() !== "", (await laid()).page]; await click(page, 900, 60); await settle();
    await js(`(() => { const r = document.createRange(); r.selectNodeContents([...document.querySelectorAll("span[data-k]")].find((e) => !e.hidden && e.textContent.length > 20)); getSelection().addRange(r); return 0; })()`); const had = (await laid()).page; await click(page, 900, 60); await settle();
    const parts = { texts: flat.texts > 3000 && flat.seen > 20 && moved.seen > 20, placed: flat.wide < 4 && flat.off < 1 && moved.wide < 4 && moved.off < 1 && !flat.grown, scrolled: flat.top === 0 && there > 5000 && moved.top === there && Math.abs(far - moved.mid) < 30,
      ends: flat.range > 30000 && moved.range === flat.range && same(ended, [flat.range, flat.range]) && same([home.top, (await docs()).scroll], [0, 0]), presses: same(pressed, [true, ""]) && had.length > 20 && (await laid()).page === "", grouped: flat.loose === 0 && flat.groups > 40 && flat.most <= 64 };
    check(Object.values(parts).every(Boolean), `the browser's own find: the mirror holds the ${flat.texts} texts the canvas drew, each where it is drawn and as wide (${flat.seen} in view, the widest ${flat.wide.toFixed(2)} px off at its end), in an element that scrolls as their container does, in ${flat.groups} groups for the browser to skip while out of sight; one of them scrolled into view by the page brings the canvas ${there} px down to it, the end of one is the end of the other (${flat.range} px) and Home takes both back; a drag selects the canvas's text and none of the page's, whose own selection a press lets go${Object.entries(parts).filter((e) => !e[1]).map((e) => " [not: " + e[0] + "]").join("")}`);
    // As a phone: fingers and the keyboard's text.
    await setViewport(PW, PH, true, 3); await page.send("Emulation.setTouchEmulationEnabled", { enabled: true }); await open(""); await started(); await settle(); await shot("14-phone-api");
    const narrow = await docs(); await tap(ID.find); await sleep(250);
    const caret = await field("Search the API"); await page.send("Input.insertText", { text: "arena" }); await settle(); await shot("14-phone-search");
    const some = await docs(), typed = await field("Search the API"); await tap(ID.clear); await settle();
    const wiped = await docs(), still = await field("Search the API");
    check(narrow.lines > whole.lines && caret.on && typed.value === "arena" && some.query === "arena" && some.found > 0 && some.found < whole.entries && wiped.found === whole.entries && still.on && still.value === "",
      `phone: the API is wrapped to the screen (${narrow.lines} lines); a tap puts the caret in the search field, what is typed there searches (${some.found} entries say arena), and its button clears it and keeps the keyboard`);
    await swipe([PW / 2, 600], [PW / 2, 300], 0, 120); await settle(); const swiped = (await docs()).scroll;
    // Its thumb stays, and a tap on the text, which presses nothing, lets it go.
    await sleep(1200); const knobUp = (await lastQuad())[2]; await touch("touchStart", PW / 2, 500); await sleep(40); await touch("touchEnd", PW / 2, 500); await sleep(700); const knobGone = (await lastQuad())[2];
    await tap(ID.tab + 1); await settle(); await shot("14-phone-table");
    const columns = (await Promise.all([0, 1, 2, 3, 4, 5].map((c) => rect(ID.head + c)))).map((r) => !!r); await tap(ID.head + 4); await settle(); const byTotal = (await state()).table;
    await swipe([PW / 2, 600], [PW / 2, 300], 0, 120); await settle();
    check(swiped > 100 && knobUp === 6 && knobGone !== 6 && same(columns, [false, true, false, false, true, true]) && byTotal.by === 4 && (await state()).table.scroll > 100 && (await fits([ID.tab, ID.tab + 1, ID.tab + 2], 40)),
      `phone: a finger scrolls the API (${swiped} px), whose thumb stays until a tap on the text, and the table, which keeps the three columns that fit; a tap on a heading sorts`);
    // What a finger scrolled keeps its thumb, wider, to be held and dragged: a long list is a short drag. A tap lets it go.
    await sleep(1500); const knob = await lastQuad(), kx = knob[0]! - 8, ky = knob[1]! + knob[3]! / 2, rowsAt = (await state()).table;
    await swipe([kx, ky], [kx, ky + 200], 60, 200, true); await shot("14-phone-thumb"); const through = (await state()).table.scroll; await touch("touchEnd", kx, ky + 200);
    await sleep(1500); const stayed = await lastQuad(); await tap(ID.row + 2); await settle(); await sleep(500);
    check(knob[2] === 6 && knob[3] === 44 && through > rowsAt.scroll + 1_000_000 && stayed[2] === 6 && stayed[1] === knob[1]! + 200 && (await state()).table.chosen !== rowsAt.chosen && (await lastQuad())[2] !== 6 && (await picked()) === "",
      `phone: the thumb of what a finger scrolled stays, 6 px wide; held and dragged 200 px it takes the table ${through - rowsAt.scroll} px on, and stays again; a tap on a row chooses the row and lets the thumb go`);
    const noise = consoleLines.slice(heard).filter((l) => /^\[(error|warning|exception)\]/.test(l));
    check(noise.length === 0, `the API and the table: no console errors or warnings${noise.length ? `: ${noise.join(" | ")}` : ""}`);
  }
} catch (e) {
  console.error(`FAIL ${(e as Error).message}`); failed++;
} finally {
  await browser.close();
}
if (shots) console.log(`screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
