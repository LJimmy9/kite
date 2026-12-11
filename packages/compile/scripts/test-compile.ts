// Correctness and allocation checks for @kite/compile: the CSS subset, compile errors, and a compiled app drawn
// headlessly with a real Ui (click handlers, lists, styles), whose frames must not allocate.
// Run with: node --expose-gc scripts/test-compile.ts

import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { PerformanceObserver } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as v8 from "node:v8";
import ts from "@typescript/typescript6";
import { Ui } from "@kite/gpu";

import { parseColor } from "../src/colors.ts";
import { BODY_EL, Cascade, UA_CSS, nodeStyle, parseCss, type Diagnostic, type El } from "../src/css.ts";
import { KiteCompileError, KiteCompiler } from "../src/compiler.ts";
import * as runtime from "../src/runtime.ts";
import { kite } from "../src/vite.ts";

type GcFn = () => void;
const gcFn = (globalThis as { gc?: GcFn }).gc;
if (typeof gcFn !== "function") {
  console.error("ERROR: run with --expose-gc");
  process.exit(1);
}
const gc: GcFn = gcFn;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(HERE, "..", ".tmp-test");
fs.rmSync(TMP, { recursive: true, force: true });

// ---------------------------------------------------------------------------------------------------------------
// 1. CSS
// ---------------------------------------------------------------------------------------------------------------

function cssChecks(): void {
  assert.equal(parseColor("#fff"), 0xffffffff);
  assert.equal(parseColor("#0d1117"), 0x0d1117ff);
  assert.equal(parseColor("#0d111780"), 0x0d111780);
  assert.equal(parseColor("rgb(255 0 0 / 50%)"), 0xff000080);
  assert.equal(parseColor("rgba(0, 128, 255, 0.25)"), 0x0080ff40);
  assert.equal(parseColor("hsl(120 100% 50%)"), 0x00ff00ff);
  assert.equal(parseColor("RebeccaPurple"), 0x663399ff);
  assert.equal(parseColor("transparent"), 0);
  assert.equal(parseColor("nope"), null);

  const diags: Diagnostic[] = [];
  const ua = parseCss(UA_CSS, "<ua>", diags, 0);
  const sheet = parseCss(`
    :root { --accent: #1f6feb; --gap: 6px; }
    body { color: #111; font-size: 15px; }
    .card { display: flex; flex-direction: column; gap: var(--gap); padding: 8px 12px; border: 2px solid var(--accent); border-radius: 0.5em; width: 100%; }
    .card .title { font-size: 1.2em; font-weight: bold; text-align: center; }
    div.card > .title { color: red; }
    .title { color: blue !important; }
    .toolbar { display: flex; justify-content: space-between; align-items: center; overflow: auto; height: 200px; }
    .pop { position: absolute; left: 10px; top: 20px; display: flex; }
    .hidden { display: none; }
    .btn { background: white; border: 1px solid #ccc; }
    .btn:hover { background: #eee; border-color: #999; }
    .btn:active { background: #ddd; }
    [aria-selected="true"] { background: var(--accent); color: white; }
    .missing { color: var(--nope, green); }
  `, "t.css", diags);
  assert.deepEqual(diags, []);
  const c = new Cascade([ua, sheet]);
  const el = (tag: string, cls: string, parent: El = BODY_EL): El => ({ tag, classes: cls.split(" ").filter(Boolean), id: null, parent });
  const card = el("div", "card");
  const s = nodeStyle(c, card, "container", null);
  assert.equal(s.dir, 0);
  assert.deepEqual({ ...s.fields }, { w: -1, padX: 12, padY: 8, border: 0x1f6febff, borderWidth: 2, radius: 7.5, align: 3, gap: 6 });
  const title = nodeStyle(c, el("span", "title", card), "text", 0);
  assert.deepEqual(title.fields.font, { family: "system-ui, sans-serif", size: 18, weight: 700 }, "em sizes from the parent's font size; bold");
  assert.equal(title.fields.color, 0x0000ffff, "!important beats a more specific rule");
  assert.equal(title.fields.align, 1);
  const tb = nodeStyle(c, el("div", "toolbar"), "container", null);
  assert.equal(tb.dir, 1); assert.equal(tb.scroll, true); assert.equal(tb.fields.clip, true);
  assert.equal(tb.fields.justify, 3); assert.equal(tb.fields.align, 1); assert.equal(tb.fields.h, 200);
  assert.deepEqual(nodeStyle(c, el("div", "pop"), "container", null).place, [10, 20]);
  assert.equal(nodeStyle(c, el("div", "hidden"), "container", null).hidden, true);
  const btn = nodeStyle(c, el("button", "btn"), "button", null);
  assert.equal(btn.fields.hoverBg, 0xeeeeeeff); assert.equal(btn.fields.hoverBorder, 0x999999ff); assert.equal(btn.fields.activeBg, 0xddddddff);
  assert.equal(btn.stateful, true);
  assert.equal(btn.fields.selectedBg, undefined, "selected styles only apply to selectable elements");
  const sel = nodeStyle(c, el("button", "btn"), "button", null, true);
  assert.equal(sel.fields.selectedBg, 0x1f6febff); assert.equal(sel.fields.selectedColor, 0xffffffff);
  assert.equal(nodeStyle(c, el("p", "missing"), "text", null).fields.color, 0x008000ff, "var() fallback");
  assert.equal(nodeStyle(c, el("h1", ""), "text", null).fields.color, 0x111111ff, "colour inherits from body");
  assert.deepEqual(c.diags, []);

  // currentColor on color is the inherited colour; unit line heights resolve where they are declared.
  const lhSheet = parseCss(`body { color: #123456; font-size: 16px; line-height: 150%; } a { color: currentColor; } h1 { font-size: 32px; } p { line-height: 1.5; }`, "lh.css", diags);
  const lc = new Cascade([ua, lhSheet]);
  assert.equal(nodeStyle(lc, el("a", ""), "text", null).fields.color, 0x123456ff);
  assert.equal((nodeStyle(lc, el("h1", ""), "text", null).fields.font as { lineHeight?: number }).lineHeight, 24, "150% of the body's 16px, inherited as pixels");
  assert.equal((nodeStyle(lc, el("p", ""), "text", null).fields.font as { lineHeight?: number }).lineHeight, 24, "unitless: a factor of the element's own size");

  // Everything without a GPU equivalent is a diagnostic, with its position.
  const bad: Diagnostic[] = [];
  const badSheet = parseCss(`.a { box-shadow: 0 0 2px red; }\n@media (min-width: 1px) { .b { color: red } }\n.c + .d { color: red }\n.row:hover .cell { color: red }\n.e { padding: 1px 2px 3px 4px; margin: 4px; }\n.f { transform: scale(2) }`, "bad.css", bad);
  const bc = new Cascade([ua, badSheet]);
  nodeStyle(bc, el("div", "e"), "container", null);
  const messages = [...bad, ...bc.diags].map((d) => `${d.line}:${d.col} ${d.message}`);
  for (const want of ["1:6 `box-shadow` isn't supported yet", "2:1 `@media` isn't supported yet", "3:1 sibling combinators", "4:1 `:hover` must be on the last part", "padding must be symmetric", "margins aren't supported yet", "6:6 `transform` isn't supported yet"]) {
    assert.ok(messages.some((m) => m.includes(want)), `expected a diagnostic "${want}" in:\n${messages.join("\n")}`);
  }
  console.log("PASS CSS: colours, cascade (specificity, !important, var(), inheritance, em), mapping, diagnostics");
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Compiling
// ---------------------------------------------------------------------------------------------------------------

let projectCount = 0;
function project(files: Readonly<Record<string, string>>): string {
  const dir = path.join(TMP, `p${projectCount++}`);
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, "src", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return dir;
}

function compileErrors(files: Readonly<Record<string, string>>, entry = "App.tsx"): string[] {
  const dir = project(files);
  try {
    new KiteCompiler({ root: dir }).transform(path.join(dir, "src", entry));
  } catch (e) {
    if (e instanceof KiteCompileError) return e.diagnostics.map((d) => d.message);
    throw e;
  }
  return [];
}

function errorChecks(): void {
  const cases: [string, Record<string, string>, string][] = [
    ["native elements", { "App.tsx": `export function App() { return <div><input /></div>; }` }, "native DOM element"],
    ["hooks", { "App.tsx": `declare function useState<T>(v: T): [T, (v: T) => void];\nexport function App() { const [n] = useState(0); return <div>{n}</div>; }` }, "React hooks"],
    ["array literal in a component", { "App.tsx": `export function App() { const xs = [1, 2]; return <div>{xs.length}</div>; }` }, "An array literal allocates on every frame"],
    ["string concatenation in a component", { "App.tsx": `let n = 1; export function App() { const s = "n=" + n; return <div>{s}</div>; }` }, "Joining strings with `+`"],
    ["closures in a component", { "App.tsx": `export function App() { const f = () => 1; return <div>{f()}</div>; }` }, "A function created here allocates"],
    ["uncapped module arrays", { "App.tsx": `const xs: number[] = [];\nexport function add() { xs.push(1); }\nexport function App() { return <div>{xs.length}</div>; }` }, "/** @cap 1000 */"],
    ["dynamic class names", { "App.tsx": `let c = "a"; export function App() { return <div class={c}>x</div>; }` }, "class must be built from string literals"],
    ["event objects", { "App.tsx": `export function App() { return <button onClick={(e) => console.log(e)}>x</button>; }` }, "don't receive an event object"],
    ["unsupported CSS", { "App.tsx": `import "./a.css";\nexport function App() { return <div class="a">x</div>; }`, "a.css": `.a { box-shadow: 0 0 1px red; }` }, "`box-shadow` isn't supported yet"],
    ["list .map outside JSX", { "App.tsx": `interface T { n: number }\n/** @cap 4 */\nconst ts: T[] = [];\nexport function App() { const ns = ts.map((t) => t.n); return <div>{ns.length}</div>; }` }, "builds a new array on every frame"],
    ["rows as values", { "App.tsx": `interface T { n: number }\n/** @cap 4 */\nconst ts: T[] = [];\nfunction use(t: T) { return t.n; }\nexport function App() { return <div>{ts.map((t) => <p>{use(t)}</p>)}</div>; }` }, "is a row of `ts`"],
    ["reassigning lists", { "App.tsx": `interface T { n: number }\n/** @cap 4 */\nlet ts: T[] = [];\nexport function f() { ts = ts.map((t) => t); }\nexport function App() { return <div>{ts.length}</div>; }` }, "change it in place"],
    ["nested list fields", { "App.tsx": `interface T { tags: string[] }\n/** @cap 4 */\nconst ts: T[] = [];\nexport function App() { return <div>{ts.length}</div>; }` }, "compiled lists hold number, boolean and string fields"],
    ["sort without comparator", { "App.tsx": `/** @cap 4 */\nconst xs: number[] = [];\nexport function f() { xs.sort(); }\nexport function App() { return <div>{xs.length}</div>; }` }, "pass a comparator to sort()"],
    ["children props", { "App.tsx": `function Box({ n }: { n: number }) { return <div>{n}</div>; }\nexport function App() { return <Box n={1}><p>x</p></Box>; }` }, "passing children to a component"],
  ];
  for (const [name, files, want] of cases) {
    const errs = compileErrors(files);
    assert.ok(errs.some((m) => m.includes(want)), `${name}: expected "${want}", got:\n${errs.join("\n") || "(no errors)"}`);
  }
  // Compiling a module again (a reload in dev) reports its CSS problems again.
  const again = project({ "App.tsx": `export function App() { return <div style={{ opacity: 0.5 }}>x</div>; }` });
  const compiler = new KiteCompiler({ root: again });
  for (let k = 0; k < 2; k++) assert.throws(() => compiler.transform(path.join(again, "src", "App.tsx")), /`opacity` isn't supported yet/);
  console.log(`PASS compile errors (${cases.length} cases): unsupported elements, hooks, per-frame allocations, uncapped arrays, CSS`);
}

// ---------------------------------------------------------------------------------------------------------------
// 3. A compiled app, drawn headlessly
// ---------------------------------------------------------------------------------------------------------------

const APP_FILES: Record<string, string> = {
  "app.css": `
:root { --accent: #1f6feb; --muted: #8b949e; }
:root.light { --muted: #57606a; }
body { background: #0d1117; color: #e6edf3; font-family: system-ui, sans-serif; font-size: 14px; }
:root.light body { background: #ffffff; color: #1f2328; }
.app { display: flex; flex-direction: column; gap: 8px; padding: 16px; width: 100%; height: 100%; }
.header { display: flex; justify-content: space-between; align-items: center; }
h1 { font-size: 20px; }
.muted { color: var(--muted); }
.toolbar { display: flex; gap: 8px; }
button { padding: 4px 10px; background: #21262d; border: 1px solid #30363d; border-radius: 6px; }
button:hover { background: #30363d; }
button[aria-pressed="true"] { background: var(--accent); }
.list { display: flex; flex-direction: column; gap: 2px; overflow: auto; height: 100%; }
.row { display: flex; gap: 8px; align-items: center; padding: 4px 8px; border-radius: 6px; }
.row:hover { background: #161b22; }
.row[aria-selected="true"] { background: #1c3452; }
.done .title { color: var(--muted); }
.title { width: 100%; }
.prio { color: var(--muted); }
.prio.high { color: #f85149; }
.footer { display: flex; gap: 6px; }
.tag { color: var(--accent); }
`,
  "store.ts": `
export interface Todo {
  title: string;
  done: boolean;
  /** @store u16 */
  priority: number;
}
/** @cap 64 */
export let todos: Todo[] = [{ title: "Write the compiler", done: false, priority: 3 }, { title: "Test it", done: true, priority: 1 }];
/** @cap 16 */
export const history: number[] = [];
/** @cap 8 */
export const tags: string[] = ["work", "home"];
export const state = { query: "", showDone: true };
let next = 3;
export function addTodo(title: string): void {
  todos.push({ title: title + " " + next, done: false, priority: next++ % 5 });
  history.push(todos.length);
  if (history.length > 8) history.shift();
}
export function clearDone(): void { todos = todos.filter((t) => !t.done); }
export function sortByPriority(): void { todos.sort((a, b) => a.priority - b.priority); }
export function remaining(): number { return todos.filter((t) => !t.done).length; }
export function snapshot(): string { return JSON.stringify(todos.map((t) => ({ title: t.title, done: t.done }))); }
`,
  "Row.tsx": `
import { todos, type Todo } from "./store.ts";
export function TodoRow({ todo, selected }: { todo: Todo; selected: boolean }) {
  return (
    <div class={todo.done ? "row done" : "row"} aria-selected={selected} onClick={() => { todo.done = !todo.done; }}>
      <span class="title">{todo.title}</span>
      <span class={todo.priority > 2 ? "prio high" : "prio"}>P{todo.priority}</span>
      <button onClick={() => { todos.splice(todos.indexOf(todo), 1); }}>&times;</button>
    </div>
  );
}
`,
  "App.tsx": `
import "./app.css";
import { todos, tags, history, state, addTodo, clearDone, sortByPriority, remaining } from "./store.ts";
import { TodoRow } from "./Row.tsx";

let selected = 0;
function Header({ title }: { title: string }) {
  return (
    <header class="header">
      <h1>{title}</h1>
      <span class="muted">{remaining()} of {todos.length} left</span>
    </header>
  );
}
export function App() {
  const visible = todos.filter((t) => (state.showDone || !t.done) && t.title.toLowerCase().includes(state.query.toLowerCase()));
  return (
    <div class="app">
      <Header title="Todos" />
      <div class="toolbar">
        <button id="add" onClick={() => addTodo("Task")}>Add</button>
        <button id="sort" onClick={sortByPriority}>Sort</button>
        <button id="clear" disabled={todos.every((t) => !t.done)} onClick={clearDone}>Clear done</button>
        <button id="toggle-done" aria-pressed={state.showDone} onClick={() => { state.showDone = !state.showDone; }}>
          {state.showDone ? "Hide done" : "Show done"}
        </button>
      </div>
      <div class="list">
        {visible.map((t, i) => <TodoRow todo={t} selected={i === selected} />)}
        {visible.length === 0 && <p class="muted">Nothing here</p>}
      </div>
      <footer class="footer" style={{ padding: "4px 8px" }}>
        {tags.map((tag) => <span class="tag">#{tag}</span>)}
        <span>History: {history.length} steps, last {history.length ? history[history.length - 1] : 0}</span>
      </footer>
    </div>
  );
}
`,
};

/** Compiles every module of a project into plain JS files under out/ (imports rewritten to .js). */
function build(dir: string): Map<string, string> {
  const compiler = new KiteCompiler({ root: dir });
  const out = new Map<string, string>();
  for (const name of fs.readdirSync(path.join(dir, "src"))) {
    if (!/\.tsx?$/.test(name)) continue;
    const file = path.join(dir, "src", name);
    const res = compiler.transform(file);
    let code = res ? res.code : ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: true } }).outputText;
    code = code.replace(/((?:from|import)\s*["'])(\.{1,2}\/[^"']+)\.tsx?(["'])/g, "$1$2.js$3");
    out.set(name, code);
    const dest = path.join(dir, "out", name.replace(/\.tsx?$/, ".js"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, code);
  }
  return out;
}

function readHeapUsedBytes(): number {
  let total = 0;
  for (const s of v8.getHeapSpaceStatistics()) if (s.space_name === "new_space" || s.space_name === "old_space") total += s.space_used_size;
  return total;
}

async function measure(run: (iters: number) => void, iters = 20_000): Promise<{ gcEvents: number; netBytes: number; nsPerIter: number }> {
  for (let c = 0; c < 200; c++) run(10);
  run(5_000);
  await new Promise<void>((r) => setTimeout(r, 50));
  run(2_000);
  gc(); gc();
  run(50);
  let gcEvents = 0;
  const obs = new PerformanceObserver((list) => { gcEvents += list.getEntries().length; });
  obs.observe({ entryTypes: ["gc"] });
  const b0 = readHeapUsedBytes(), t0 = performance.now();
  run(iters);
  const t1 = performance.now(), b1 = readHeapUsedBytes();
  await new Promise<void>((r) => setImmediate(r));
  gcEvents += obs.takeRecords().length;
  obs.disconnect();
  return { gcEvents, netBytes: Math.max(0, b1 - b0), nsPerIter: ((t1 - t0) * 1e6) / iters };
}

interface Store {
  todos: { length: number; title: { decode(r: number): string }; done: Uint8Array; priority: Uint16Array };
  history: { length: number };
  state: { query: string; showDone: boolean };
  snapshot(): string;
}

async function appChecks(): Promise<void> {
  const dir = project(APP_FILES);
  const t0 = performance.now();
  const out = build(dir);
  const compileMs = performance.now() - t0;
  const app = out.get("App.tsx")!;
  assert.ok(!/<[A-Za-z]/.test(app.replace(/<kite|"<|'</g, "")), "no JSX left");
  assert.match(app, /__ui\.col\(/);
  assert.match(app, /__rt\.view\(64\)/, "the filtered list is a per-frame view");
  assert.match(out.get("store.ts")!, /__rt\.tableList\("todos", \{ title: "text", done: "bool", priority: "u16" \}, 64/);
  assert.match(out.get("store.ts")!, /todos\.retain\(/, "todos = todos.filter(…) filters in place");

  const store = await import(pathToFileURL(path.join(dir, "out", "store.js")).href) as Store;
  const { App } = await import(pathToFileURL(path.join(dir, "out", "App.js")).href) as { App: (ui: Ui) => void };
  assert.ok(runtime.fonts.length >= 2, "fonts registered by the compiled styles");
  assert.equal(runtime.background, 0x0d1117ff, "page background from body");

  const ui = new Ui({ fonts: runtime.fonts, maxNodes: 512, maxQuads: 8192, maxHits: 256 });
  const W = 800, H = 600, box = new Float32Array(4);
  const frame = (): number => ui.frame(W, H, 1, App);
  const click = (name: string): void => {
    assert.ok(ui.hitRect(runtime.id(name), box), `#${name} is drawn`);
    const x = box[0]! + box[2]! / 2, y = box[1]! + box[3]! / 2;
    ui.pointer(x, y, true); ui.pointer(x, y, false);
    frame();
    ui.pointer(-1, -1, false);
  };
  const titles = (): string[] => Array.from({ length: store.todos.length }, (_, r) => store.todos.title.decode(r));

  assert.ok(frame() > 0, "the app draws quads");
  const hits0 = ui.hitCount;
  click("add");
  assert.equal(store.todos.length, 3);
  assert.deepEqual(titles(), ["Write the compiler", "Test it", "Task 3"]);
  assert.equal(store.history.length, 1);
  frame();
  assert.equal(ui.hitCount, hits0 + 2, "a new row (and its delete button) is drawn");
  click("sort");
  assert.deepEqual(Array.from(store.todos.priority.subarray(0, 3)), [1, 3, 3], "sorted by priority (stable)");
  assert.deepEqual(titles(), ["Test it", "Write the compiler", "Task 3"]);
  click("toggle-done");
  assert.equal(store.state.showDone, false);
  frame();
  assert.equal(ui.hitCount, hits0, "done rows are hidden");
  click("toggle-done");
  store.state.query = "WRITE";
  frame();
  assert.equal(ui.hitCount, hits0 - 2, "the search ignores case");
  store.state.query = "";
  click("clear");
  assert.deepEqual(titles(), ["Write the compiler", "Task 3"], "clear done");
  assert.equal(store.snapshot(), '[{"title":"Write the compiler","done":false},{"title":"Task 3","done":false}]');

  // Themes: a root class used by the stylesheets switches every compiled style in place.
  assert.deepEqual(runtime.rootClasses(), ["light"]);
  assert.match(app, /__rt\.themed\(__S, \["light"\]/);
  const quads = frame();
  runtime.setRootClass("light", true);
  assert.equal(runtime.background, 0xffffffff, "light page background");
  assert.equal(frame(), quads, "same nodes, restyled");
  runtime.setRootClass("light", false);
  assert.equal(runtime.background, 0x0d1117ff);

  // Steady state: frames with the pointer moving over the toolbar and rows allocate nothing. The measuring itself
  // costs a few KB whatever the iteration count, so check for growth: 0 GCs, and no more bytes over 4× the frames.
  frame();
  assert.ok(ui.hitRect(runtime.id("add"), box));
  const hx = box[0]! + 2, hy = box[1]! + 2;
  const frames = (iters: number): void => {
    for (let i = 0; i < iters; i++) {
      ui.pointer(hx + (i & 7) * 30, hy + (i & 1) * 60, false);
      frame();
    }
  };
  const short = await measure(frames, 20_000), long = await measure(frames, 80_000);
  const growth = long.netBytes - short.netBytes;
  const ok = short.gcEvents === 0 && long.gcEvents === 0 && growth < 2048;
  console.log(`${ok ? "PASS" : "FAIL"} compiled app: ${out.size} modules in ${compileMs.toFixed(0)} ms; frame ${(long.nsPerIter / 1000).toFixed(1)} µs, ${long.gcEvents} GCs over 80,000 frames, ${Math.max(0, growth)} B more than over 20,000`);
  if (!ok) process.exitCode = 1;

  // Canary: the same measurement catches a draw that allocates.
  let sink: unknown = null;
  const leaky = (u: Ui): void => { App(u); sink = { n: u.hitCount, tags: [1, 2, 3] }; };
  const canary = await measure((iters) => { for (let i = 0; i < iters; i++) ui.frame(W, H, 1, leaky); });
  assert.ok(canary.gcEvents > 0 || canary.netBytes > 100_000, "the allocation check catches an allocating draw");
  void sink;
  console.log(`CAUGHT canary: allocating draw, ${canary.gcEvents} GCs`);
}

// ---------------------------------------------------------------------------------------------------------------
// 4. List semantics outside components
// ---------------------------------------------------------------------------------------------------------------

async function listChecks(): Promise<void> {
  const dir = project({
    "lib.ts": `
interface Item { n: number; name: string }
/** @cap 8 */
export const items: Item[] = [{ n: 1, name: "a" }, { n: 2, name: "b" }, { n: 3, name: "c" }];
/** @cap 8 */
export const flags: boolean[] = [true, false, true];
/** @cap 8 */
export let bits: boolean[] = [true, false, true];
export function weighted(): number { return items.reduce((acc, it, i) => acc + it.n * i, 0); }
export function listen(input: { value: string; on(f: () => void): void }): void {
  input.on(() => { if (!items.some((t) => t.name === input.value)) items.push({ n: 9, name: input.value }); });
}
export function flagInfo(): unknown[] { return [flags.indexOf(true), flags.includes(false), flags.at(1), flags.some((f) => f === true), flags.filter((f) => f).length]; }
export function keepTrue(): number { bits = bits.filter((f) => f === true); return bits.length; }
export function dropLast(): number { items.splice(-1); return items.length; }
export function names(): string { return items.map((t) => t.name).join(","); }
`,
  });
  build(dir);
  const lib = await import(pathToFileURL(path.join(dir, "out", "lib.js")).href) as {
    weighted(): number; listen(i: { value: string; on(f: () => void): void }): void; flagInfo(): unknown[];
    keepTrue(): number; dropLast(): number; names(): string;
  };
  assert.equal(lib.weighted(), 8, "reduce passes (acc, item, index)");
  let handler = (): void => {};
  const input = { value: "zz", on: (f: () => void) => { handler = f; } };
  lib.listen(input);
  handler(); handler();
  assert.equal(lib.names(), "a,b,c,zz", "a callback reads variables of every enclosing function");
  assert.deepEqual(lib.flagInfo(), [0, true, false, true, 2], "boolean lists take and give booleans");
  assert.equal(lib.keepTrue(), 2);
  assert.equal(lib.dropLast(), 3, "splice(-1) removes the last item");
  assert.equal(lib.names(), "a,b,c");
  console.log("PASS list semantics: reduce index, outer captures, boolean lists, negative splice");
}

// ---------------------------------------------------------------------------------------------------------------
// 5. Vite plugin
// ---------------------------------------------------------------------------------------------------------------

function viteChecks(): void {
  const dir = project({
    "main.tsx": `import "./s.css";\nexport function App() { return <p class="x">Hi</p>; }`,
    "plain.ts": `export const n = 1;`,
    "s.css": `.x { color: red; }`,
  });
  const plugin = kite();
  plugin.configResolved({ root: dir });
  const watched: string[] = [];
  const ctx = { warn: (m: string) => { throw new Error("unexpected warning " + m); }, error: (m: string): never => { throw new Error(m); }, addWatchFile: (f: string) => { watched.push(f); } };
  const file = path.join(dir, "src", "main.tsx").replace(/\\/g, "/");
  const res = plugin.transform.call(ctx, fs.readFileSync(file, "utf8"), file);
  assert.ok(res && res.code.includes("__ui.text(__L.l0, __S.s0)") && res.map, "a component compiles, with a source map");
  assert.ok(watched.some((w) => w.endsWith("/s.css")), "stylesheets are watched");
  const plain = path.join(dir, "src", "plain.ts").replace(/\\/g, "/");
  assert.equal(plugin.transform.call(ctx, fs.readFileSync(plain, "utf8"), plain), null, "modules without kite features pass through");
  assert.throws(() => plugin.transform.call(ctx, `export function App() { return <video />; }`, file), /native DOM element/);
  console.log("PASS Vite plugin: transform, source maps, watched stylesheets, pass-through, errors");
}

cssChecks();
errorChecks();
viteChecks();
await listChecks();
await appChecks();
fs.rmSync(TMP, { recursive: true, force: true });
if (process.exitCode) { console.error("COMPILE TESTS FAILED"); process.exit(1); }
console.log("ALL COMPILE CHECKS PASSED");
