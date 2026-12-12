# kite

**An immediate-mode UI toolkit for the web, drawn with WebGPU (with a WebGL2 fallback) and written in TypeScript,
that allocates nothing per frame.** You describe the whole UI in one `draw` function. kite lays it out in flexbox-style rows and columns,
draws text, shadows and gradients as GPU quads in a single draw call, and animates with springs that keep no state
of yours. In steady state the garbage collector has nothing to collect, so frames don't stutter.

- **`@kite/gpu`**: the UI. Layout, text, scrolling, hit-testing, springs and layout animation, drag to reorder, and
  touch (tap, swipe to scroll with momentum, hold, sweep) on one `<canvas>`, on desktop and on phones.
- **`@kite/mem`**: the memory. Typed views and struct-of-arrays tables carved once at startup out of a single
  sealed `ArrayBuffer` arena, with text, number formatting and undo history that don't allocate either. The UI is
  built on it: all a `Ui` holds is carved out of one arena.
- **WebGPU, with a WebGL2 fallback.** `mount` draws with WebGPU where the browser has it and with WebGL2 where it
  doesn't: the same quads, the same shader and the same picture, with nothing to configure.
- **No runtime dependencies.**
- **[`demo.html`](demo.html)**: the whole library, its API reference drawn with it, a table of 100,000 rows and
  five small UIs in one standalone file of about 165 kB (64 kB gzipped).
  **[Try it live](https://ljimmy9.github.io/kite/)** on a desktop or a phone; a switch in it changes between
  WebGPU and WebGL2 while it runs.
- **[`API.md`](API.md)**: everything the two packages export, each with its signature, written from the doc
  comments in the source by `npm run api`.

Zero Node/OS imports in `packages/mem/src/` — runs identically in Node 24+, browsers, and Web Workers.
`packages/gpu` is built on `packages/mem`, and on nothing else. Every buffer it has is carved out of an `Arena`: all
of a `Ui` out of one, and what a frame outgrows is carved anew, larger (`Arena.fit`). Its springs and glides are in a
`KeyMap`. Its text is mem's `Bytes` (`Uint8Array | { data, length, offset? }` — a `FixedString`, or a
`FrameTextWriter` after `end()`) and `ByteColumn` (`{ data, offset(row), length(row) }` — a `TextColumn`), read with
mem's codecs.
The Ui never takes JS strings: make text with `labels()`, `staticBytes()` or `fmt` from `@kite/mem`.

## Workspace Layout

- **`packages/mem`** (`@kite/mem`): Standalone allocation-free memory & data primitives (`Arena`, `History`, `defineStruct`, `defineTable` (with `.pool()` for rows added and removed at runtime, and `.list()` for rows used like an array of objects), `FixedString`, `FrameTextWriter`, `TextHeap`, `IndexList`, `NumList`, `KeyMap`, `ByteRing`, `sortU32`, `sortByKey`, `alias`, `staticBytes`, `labels`, `decodeUtf8`, `encodeUtf8Into`, `fmt`). Each package's `scripts/test-alloc.ts` verifies zero steady-state allocation with V8.
- **`packages/gpu`** (`@kite/gpu`): Allocation-free immediate-mode UI for WebGPU, with a WebGL2 fallback, built on `@kite/mem` (`Ui`, `style`, `styles`, `createRenderer`, `mount`, `FIT`/`GROW`/`START`/`CENTER`/`END`/`STRETCH`/`BETWEEN`/`DISABLED`/`SELECTED`/`AUTO`) — flat typed style bank, 2-pass flex layout, direct UTF-8 4-phase ClearType glyph emission, shadows and gradients, springs and layout animation without animation state ([Motion](#motion)), 1 instanced draw call when dirty, `0` frames/sec when idle. `Ui.frame()` throws if a draw leaves a `row()`/`col()` open or calls `end()` too often.
- **`demo/`** and **`demo.html`**: three tabs on one canvas, in about 710 lines, `demo/demo.ts`, laid out for a desktop window and for a phone. **API** is [`API.md`](API.md) as the page holds it, drawn as markdown (headings, paragraphs with `code` and links, fenced code in colours) with a search field that leaves the entries that say a word; all of it is selected, copied and found (Ctrl/Cmd+F) as one text. **Table** is 100,000 orders in typed-array columns, sorted by a click on a heading (`sortByKey()`), of which a frame draws the rows in view. **Widgets** is five small UIs (switches and checkboxes that set in one sweep, a form with a text field, a select, a slider and radios, a drag-to-reorder list, an animated chart, confetti, toasts and a bottom sheet). The address names the tab (`#api`, `#table`, `#widgets`). `npm run demo` packs it with the library into the one standalone file `demo.html`: open it in any current browser. Its fourth switch changes renderer, WebGPU or WebGL2, on the running page. Its source is the page's source.
- **`scripts/`**: `build-demo.ts`; `build-api.ts` writes `API.md` from the exported declarations and their doc comments, with the TypeScript compiler; `check-demo.ts` drives `demo.html` in headless Chrome over the DevTools Protocol (frames, idle, input, allocations); `heap-profile.ts` finds what allocates in a Node process through the inspector; `metrics.ts` counts lines and branches; `cdp.ts` is the dependency-free protocol client they share.

## Examples

### A counter with undo/redo

```ts
import { Arena, defineStruct, fmt, i32, labels } from "@kite/mem";
import { CENTER, DISABLED, GROW, mount, styles, type Ui } from "@kite/gpu";

// State lives in an Arena: one ArrayBuffer, allocated once.
const Counter = defineStruct({ value: i32() });
const arena = new Arena(1);                       // 1 page = 4 KiB
const counter = Counter.alloc(arena);             // counter.value reads and writes like a property
arena.markPersistent();                           // everything allocated so far is what undo/redo restores
const history = arena.history(64);                // keeps up to 64 steps
arena.seal();                                     // no allocations after this

const L = labels({ minus: "−", plus: "+", undo: "Undo", redo: "Redo" });   // UTF-8, encoded once
const S = styles({
  page: { w: GROW, h: GROW, align: CENTER, justify: CENTER, gap: 16 },
  buttons: { gap: 8 },
  value: { font: 1 },
  button: { padX: 14, padY: 6, radius: 6, bg: 0x21262dff, hoverBg: 0x30363dff, activeBg: 0x1f6febff },
});

function add(amount: number): void {
  counter.value += amount;
  history.commit();                               // one undo step
}

// Describes the whole UI. It runs only after input or invalidate(); an idle app draws nothing.
function draw(ui: Ui): void {
  ui.col(S.page);
  ui.text(fmt.i32(counter.value), S.value);       // formatted without creating a string
  ui.row(S.buttons);
  if (ui.button(L.minus, S.button)) add(-1);      // true on the frame it was clicked
  if (ui.button(L.plus, S.button)) add(1);
  if (ui.button(L.undo, S.button, !history.undoCount && DISABLED)) history.undo();
  if (ui.button(L.redo, S.button, !history.redoCount && DISABLED)) history.redo();
  ui.end();
  ui.end();
}

mount(document.querySelector("canvas")!, {
  fonts: [{ family: "system-ui", size: 16 }, { family: "monospace", size: 48 }],
  draw,
});
```

Buttons without an id get one from the Ui, numbered in draw order. Pass your own (below 2^29) when something
outside `draw` needs to refer to a button, for example in tests. `fmt` results are reused buffers: pass them
straight to `ui.text()`.

### Rows from a database

The browser fetches rows as JSON (for example from `SELECT id, name, city, balance FROM accounts` on your server),
copies them into a table once, and from then on draws straight from the table's arrays.

```ts
import { Arena, defineStruct, defineTable, f64, fmt, i32, labels, text, u32 } from "@kite/mem";
import { AUTO, CENTER, END, GROW, SELECTED, STRETCH, mount, styles, type Ui } from "@kite/gpu";

interface AccountRow { id: number; name: string; city: string; balance: number }   // one JSON row

const MAX_ROWS = 10_000, PAGE_ROWS = 20;

// One typed array per numeric column; text columns store UTF-8 bytes in a shared heap.
const Accounts = defineTable({ id: u32(), name: text(), city: text(), balance: f64() });
const View = defineStruct({ count: u32(), scroll: u32(), selected: i32(-1) });

const arena = new Arena(512);                     // 2 MiB
const accounts = Accounts.alloc(arena, MAX_ROWS, { textByteCapacity: 1 << 20 });
const view = View.alloc(arena);
arena.seal();

const L = labels({ accounts: " accounts", id: "ID", name: "Name", city: "City", balance: "Balance" });
const cell = { h: 26, padX: 8, clip: true } as const;   // text is centred vertically; `align` would be horizontal
const S = styles({
  page: { w: GROW, h: GROW, padX: 16, padY: 16, gap: 8, align: STRETCH },
  title: { font: 0 },
  header: { w: GROW, gap: 8, align: CENTER, bg: 0x21262dff },
  rowEven: { w: GROW, gap: 8, align: CENTER, bg: 0x161b22ff, hoverBg: 0x1f2937ff, selectedBg: 0x1c3452ff },
  rowOdd: { w: GROW, gap: 8, align: CENTER, bg: 0x0d1117ff, hoverBg: 0x1f2937ff, selectedBg: 0x1c3452ff },
  idCell: { ...cell, w: 70, font: 1 },
  nameCell: { ...cell, w: GROW },
  cityCell: { ...cell, w: 140 },
  balanceCell: { ...cell, w: 110, font: 1, align: END },
});

/** Copies fetched rows into the table. Strings are encoded to UTF-8 here, once, never while drawing. */
function load(rows: readonly AccountRow[]): void {
  const count = Math.min(rows.length, MAX_ROWS);
  for (let r = 0; r < count; r++) {
    const row = rows[r]!;
    accounts.id[r] = row.id;
    accounts.name.set(r, row.name);
    accounts.city.set(r, row.city);
    accounts.balance[r] = row.balance;
  }
  view.count = count; view.scroll = 0; view.selected = -1;
}

// Defined once, not inside draw: vlist passes the Ui, so no closure is created per frame.
function drawRow(_slot: number, r: number, ui: Ui): void {
  // AUTO makes the row clickable without picking an id; `cond && SELECTED` highlights it.
  if (ui.row(r & 1 ? S.rowOdd : S.rowEven, AUTO, r === view.selected && SELECTED)) view.selected = r;
  ui.text(fmt.u32(accounts.id[r]!), S.idCell);
  ui.cell(accounts.name, r, S.nameCell);          // drawn from the column's bytes, no copy
  ui.cell(accounts.city, r, S.cityCell);
  ui.text(fmt.usdCompact(accounts.balance[r]!), S.balanceCell);   // "$1.25M"
  ui.end();
}

function draw(ui: Ui): void {
  ui.col(S.page);
  ui.text(fmt.begin().u32(view.count).bytes(L.accounts).end(), S.title);
  ui.row(S.header);
  ui.text(L.id, S.idCell); ui.text(L.name, S.nameCell); ui.text(L.city, S.cityCell); ui.text(L.balance, S.balanceCell);
  ui.end();
  // Given the scroll slot, the list scrolls itself with the wheel or touch drags, clamped to its rows.
  ui.vlist(view.count, view.slots.scroll, PAGE_ROWS, drawRow);
  ui.end();
}

const app = await mount(document.querySelector("canvas")!, {
  fonts: [{ family: "system-ui", size: 14 }, { family: "monospace", size: 13 }],
  draw,
});

const response = await fetch("/api/accounts");
load((await response.json()) as AccountRow[]);
app.invalidate();                                 // state changed outside draw(): redraw once
```

## Motion

Draw describes where things are *now*; the Ui carries them there. Nothing below keeps state of yours, allocates, or
draws a frame once everything has come to rest.

```ts
function draw(ui: Ui): void {
  // A switch: the track's colour is one spring, the thumb's offset another (bouncy). toggle() flips it on a
  // click or tap, and sets it when a press that began on another switch is swept across it.
  ui.row(S.track, ID.wifi); wifi = ui.toggle(ID.wifi, wifi);
  ui.color(GREY, GREEN, ui.spring(KEY.track, wifi ? 255 : 0, 200));
  ui.bar(22, 22, S.thumb); ui.shift(ui.spring(KEY.thumb, wifi ? 20 : 0, 320, 0.45), 0);
  ui.end();

  // A list: sort it, insert into it or remove from it, and every row glides to its new place.
  for (let row = 0; row < items.length; row++) {
    ui.row(S.item, ID.item + items.id[row]!); ui.glide(KEY.item + items.id[row]!);
    ui.cell(items.name, row);
    ui.end();
  }

  // A sheet: at height 0 it isn't drawn, and its scrim takes no clicks at alpha 0.
  const rise = ui.spring(KEY.sheet, open ? 300 : 0, 420, 0.3);
  if (rise > 0) { ui.col(S.sheet); ui.place(0, ui.height - rise); drawSheet(ui); ui.end(); }
}
```

| Call | What it does |
| --- | --- |
| `ui.spring(key, target, ms = 250, bounce = 0, from = target)` | The value under `key`, moving to `target` as a spring that settles in about `ms`; `bounce` 0 … 1 overshoots. Returns a whole number (animate 0 … 255 for colours and opacity, pixels for sizes). A key not used in the last frame starts at `from`. |
| `ui.glide(key, ms, bounce)` | The node added last moves from where it was drawn last frame to where layout puts it now: reorders, inserts and removals around it animate. Scrolling doesn't. |
| `ui.alpha(0 … 255)` | Opacity of the node and everything in it. At 0 nothing is drawn and nothing takes clicks. |
| `ui.shift(dx, dy)`, `ui.size(w, h)` | Moves the node without affecting layout; overrides its size (and layout follows). |
| `ui.color(rgba, to, t)` | Background (text: colour) of the node, mixed `t`/255 of the way to `to`. |
| `ui.raise()` | Draws the node on top of everything and outside the clips around it, in place: dragged rows, menus, tooltips. |
| `ui.drag(id, holdMs = 0)`, `ui.dragX`/`dragY` | Makes node `id` draggable (mouse and touch, with a 4 px threshold; a drag never clicks): returns 1 while dragged, 2 on the frame it is dropped. `shift()` it by `dragX`/`dragY` and `raise()` it; `queue()` in `demo/demo.ts` reorders a list this way. With `holdMs` (250 is usual) a finger's swipe up or down scrolls instead, and the node lifts when the finger rests on it that long or moves sideways: use it for anything draggable inside something that scrolls, and give it a grip without a hold for a drag that starts at once. Where nothing can scroll, and with a mouse, it drags at once either way. |
| `on = ui.toggle(id, on, holdMs = 250)` | Makes node `id` a switch, a checkbox or a selectable row: a click or tap flips it, and a press swept across several sets each to what the first became, so a run of them changes in one gesture. Under a finger, where the page can scroll, a swipe up or down scrolls: the sweep starts sideways, or after resting on the first (it flips at that moment). Works on any interactive node; give a small control a whole row as its node, and it is easy to hit and to sweep. |
| `ui.sprite(x, y, w, h, style)` | A box at x/y from the open container's corner: particles, carets, markers. |
| `ui.now`, `ui.dt`, `ui.animate(afterMs?)` | The frame's clock for your own motion: advance by `dt` in draw (it is 0 when draw runs a second time in a frame) and call `animate()` while anything moves; `animate(ms)` wakes the page once, later (a toast timing out). |
| `ui.pointerX`/`pointerY` | Reading them makes pointer moves redraw. |
| `ui.speed` | 0.2 plays everything five times slower, to see what an animation really does. |
| style `shadow`, `shadowColor`, `shadowY`, `bg2` | A soft shadow behind a box; a top-to-bottom gradient from `bg` to `bg2`. |

Keys are small numbers you choose, like ids; give each animated value its own (`KEY.row + rowId`). The modifiers
(`alpha`, `shift`, `size`, `color`, `glide`, `raise`) apply to the node added last, so call them right after `row()`,
`col()`, `bar()`, `text()` or `button()`. `demo/demo.ts` uses all of this.

## Recipes

**Text beyond ASCII.** The font atlas rasterizes ASCII plus the characters you list up front, and adds any other
character the first time text uses it, by rebuilding the atlas within that frame (milliseconds per font). List the
characters you know of to skip that: `mount(canvas, { fonts, extraChars: "éèüñ€★▲▼", draw })`. Each character takes
a glyph in every font, so a multi-script document with many fonts can fill the atlas (the console warns, and the
extra characters are what's lost, never ASCII); use fewer fonts for such content. Once the atlas is full, new
characters draw as "?".

**Text input.** Use a native `<input>` pinned over a box the Ui draws. Native input gets you IME, selection,
clipboard and accessibility for free. Keys typed into it don't reach `onKeyDown`. Call `preventDefault()` on the
canvas's `mousedown`, or clicking the canvas takes focus from the input (and blurs an edit you just opened).

```ts
const app = await mount(canvas, { fonts, draw });  // in draw: ui.bar(-1, -1, S.searchBox, ID.SEARCH)
app.pin(search, ID.SEARCH);                        // `search` is position: absolute; it is moved in after the canvas, follows the box, and is hidden when the box isn't drawn
```

An element is always above the canvas, which matters twice. Anything you draw over the page (a sheet, a menu) is
under it: hide the element while that is up and draw its text with `ui.text()` instead. And it takes the touches
that land on it, so a swipe that starts there scrolls nothing: give it `pointer-events: none` until it has the
focus, and focus it from the box's click (mount draws clicks inside `pointerup`, so the phone's keyboard opens).
`demo/demo.ts` does both for its name field.

**Forms.** The rest of a form is drawn, each control a few lines; `form()` and `menu()` in `demo/demo.ts` have one
of each.
- **Switch, checkbox, selectable row:** an interactive node and `on = ui.toggle(id, on)`; springs for the thumb,
  the fill and the tick.
- **Radios and tabs:** interactive rows that set one value; a spring per dot, or one `glide()`d highlight.
- **Select:** a box that opens a menu drawn last: a col at the box's `hitRect()`, `raise()`d, under it or over it
  as there is room, with a full-window interactive node drawn just before it that closes the menu on any other
  click. Scroll the page with `ui.scroll(px)` rather than `scrollSlot()` while it is open and the page stays put.
  `onKeyDown` gives it arrows, Enter and Escape.
- **Slider:** one interactive row, `ui.drag(id, 250)`, and the value from `ui.pointerX` against the row's
  `hitRect()` on a click or while dragged; rail, fill and thumb are three `sprite()`s.
- **Saying what is missing:** `ui.shift(ui.spring(key, 0, 350, 0.85, 10), 0)` for the frames after a failed submit
  is a shake: the spring starts 10 px off and bounces home.

**Selecting text.** Text on the canvas is selected as text on a page is: a drag across it (over several texts, in
reading order, scrolling on at the top and the bottom edge), a double click for a word, a triple click for the
whole text (either one held and dragged on for more words or texts), Shift to extend, Ctrl/Cmd+A for everything,
Ctrl/Cmd+C to copy, and a right click on it for a menu with Copy and Select all. Under a finger, rest on a word:
it is selected (move on without lifting for the words beside it), with a handle at each end to drag that end by
(a lens above the finger shows what it covers) and the same menu above it once the finger is lifted, with Share
where the browser can. A swipe still scrolls, and the selection goes along;
a tap on text or on nothing lets it go. mount()'s `menu` option names the items in another language. Text
inside a row that takes clicks selects by a drag and clicks by a click; inside something draggable or a
`toggle()`, it drags or flips with it, so a label that should be selected goes beside its switch (which
`ui.label()` names), not in it. A style with `select: false` keeps its text out (an icon, a decoration), a
`button()`'s label is never selected, and neither is text under what is drawn over it and takes presses (a
sheet's scrim). `ui.selectedText()` is the string a Copy button of your own passes on
(pressing a button keeps the selection), `ui.selectAll()` and `ui.deselect()` do what they say, and the
`selection` option is the highlight's colour and the handles'.

**The cursor.** mount() keeps the mouse's cursor saying what a press there would do: a hand over what can be
pressed, an open hand over what `ui.drag()` made draggable and a closed one while it is dragged, an I-beam over
text that can be selected (for as long as a drag selects, too) and over a text field pinned to a node, an arrow
elsewhere and over a `DISABLED` button. `ui.cursor` is that, as CSS, for a canvas you drive yourself; set it in
draw to say otherwise for the frame: `if (ui.hoveredId === id) ui.cursor = "ew-resize"`.

**Finding text.** A browser's own find searches the text of the page, so mount() keeps the canvas's text in the
page too: the mirror below holds every text that was drawn, as transparent text of the same font lying where
its glyphs are, and for every container that scrolls itself an element that scrolls as it does. The browser's
find (Ctrl/Cmd+F on a desktop, "Find in page" in a phone's menu) then counts, highlights and steps through
what the canvas shows, and when it scrolls a match into view the canvas scrolls there. Out of its reach: the
label of a `button()`, a match that runs from one text into the next (a word and the differently styled one
after it), and rows a list has not drawn. A container more than eight million pixels long, which is more than
browsers lay out, has no such element: what is drawn of it is found where it is.

On a keyboard mount() opens a find bar of its own instead, which has none of those limits: Ctrl/Cmd+F opens it,
and what is typed is looked for in the text that can be selected and in buttons' labels, in either case, and
across texts that read as one line; the place becomes the selection and whatever scrolls itself around it
brings it to the middle. Enter goes to the next place and Shift+Enter back, round the ends; Escape shuts the bar
and leaves the place selected. The keys are mount()'s every time, wherever on the page the keyboard is, so that
the browser's bar never opens over it: Ctrl/Cmd+F pressed again in the bar selects what was typed, and the
browser's keys for the next place and the one before (Ctrl/Cmd+G and F3, with Shift) do that here. mount()'s
`find: false` leaves those keys to the browser's find, as the demo does with `?nofind` in its address: for a
page with text of its own around the canvas, or a search field of yours on them. `ui.find(text, step)` is what
the bar calls, for a bar of your own. It reads what the last frame drew: in a list that draws only the rows in
view, those rows (the place is kept when the list scrolls to it, and the count is of what is drawn), so a search
through all the data is yours.

**Keyboard and screen readers.** A canvas has neither, so mount() keeps a mirror of each frame in the page, right
after the canvas: an invisible `<button>` over every node that can be pressed and a `<span>` over every text (the
text inside a control, which names it, is there for the browser's find and hidden from a screen reader), in draw
order, brought up to date a tenth of a second after the last frame (while frames keep coming, once a second, and
not while something is held or scrolled), in groups the browser leaves out of its own work while they are out of
sight: a few thousand texts cost a move of the pointer nothing. Tab
and Shift+Tab walk the controls with a ring drawn around the one they are on, Enter and Space press it, and a
screen reader reads the page and presses what it reads. A `toggle()` is a `role="switch"` with its state,
SELECTED is `aria-current`, DISABLED is `disabled`, and what a scrim covers is `inert`. What a `scrollSlot()`
container has scrolled out of sight stays in the mirror, inside an element that scrolls as the container does:
Tab goes on to it and the container scrolls until it shows, and whatever the browser scrolls into view there
(what a screen reader reads next, a match of its find, a pinned field being typed into) the canvas scrolls to.
Page Up, Page Down, Home and End scroll what the wheel would: under the pointer or, with the keyboard on a node
and the pointer away, in the middle of the canvas; an arrow key scrolls what the keyboard is in, as on a page
(return true from `onKeyDown` to keep a key from both). What is left to you:
- **Names.** A control is named by the text inside it. `ui.label(bytes)` right after it names one whose text
  doesn't (an icon, a slider, a chart bar, a "M" that means Monday). An empty label keeps a node out of the
  mirror, and the text inside it is read as text: a scrim, a sheet that can be dragged.
- **Headings.** Text in a style with `heading: 1` … `6` is a heading of that level, which a screen reader lists
  and jumps between.
- **Sliders.** `ui.range(value, min, max)` right after a node makes it a `role="slider"` that reads its value. Its
  arrow keys are yours, as below.
- **Announcements.** Nothing is read out just for being drawn. `ui.say(bytes)` has a screen reader say it now: a
  toast, what a press led to.
- **Focus.** `ui.focusedId` is the node the keyboard is on. Read it to give that node keys of its own in
  `onKeyDown(e, ui)` (the arrows on a slider, on a row that can be reordered); set it to move the keyboard (into
  a sheet as it opens, back to its button as it closes). The `focusRing` option is the ring's colour.
- **Clicks from code.** `ui.click(id)` does what a press and release on the node would.
- **Motion.** With the system's "reduce motion" setting on, springs and glides arrive at once (`ui.still`).

A pinned element takes its node's place in the mirror, so Tab reaches it in order. Not there yet: the rows of a
`vlist()` that aren't drawn aren't in the mirror, and a control scrolled out of a container you scroll yourself
(`ui.scroll(px)`) is skipped by Tab, not scrolled to.

**Animation.** Mount draws only when invalidated, and [springs and glides](#motion) keep the frames coming until
they rest. For motion of your own (physics, a game), advance it in draw by `ui.dt` and call `ui.animate()` while
it moves; draw runs twice on frames with a click (and when the font atlas gains characters, or the frame has
moved something else under a pointer that is still: a scroll, a sheet that opens; it is hovered in that same
frame), and `dt` is 0 the second time, so nothing advances twice. When state changes outside draw (a network
reply, a timer), call `app.invalidate()` or `ui.invalidate()`.

```ts
function draw(ui: Ui): void {
  if (world.step(ui.dt)) ui.animate();             // true while anything is moving
  drawWorld(ui);
}
```

**Lists that grow and shrink.** `pool()` gives a table rows you add and remove at runtime, kept in insertion order:

```ts
const Todos = defineTable({ done: u8(), title: text() });
const todos = Todos.pool(arena, 1_000);
const id = todos.add();                           // -1 when full
todos.title.set(id, "Buy milk");                  // false when the text heap is full
for (let id = todos.first(), next = 0; id >= 0; id = next) {
  next = todos.next(id);                          // read next before remove()
  if (todos.done[id]) todos.remove(id);
}
```

For rows kept in order by position, the way an array of objects is, use `list()`: rows are 0 … length-1, and
`push`, `insertAt`, `removeAt`, `sortBy` (stable) and `retain` (an in-place filter) shift the columns, text included.
`NumList` does the same for a list of numbers, and `IndexList` is a `NumList` of row indexes that also sorts them
by a column (`sortByKey`). `KeyMap` keeps a few numbers for each of a set of whole-number keys: a hash table, in
which `find(key, true)` adds a key that is new and `retain()` drops the ones a filter rejects (the Ui keeps its
springs and glides in one). All return -1 or false when full instead of growing.

```ts
const Items = defineTable({ score: i32(), name: text() });
const items = Items.list(arena, 1_000);
const r = items.push();                           // -1 when full
items.score[r] = 42; items.name.set(r, "Ada");
items.sortBy((a, b) => items.score[b]! - items.score[a]!);
items.retain((row) => items.score[row]! > 0);
```

**An Arena as large as what is carved, and memory that is outgrown.** `Arena.fit(carve)` runs `carve` twice, the
first time only to measure it, and returns what it returned, carved out of a sealed Arena of exactly that size: no
page count to work out. It is also how memory grows here. Nothing is extended in place: what is outgrown is carved
anew, larger, and the old bytes copied in (`newView.set(oldView)`), at a moment when nothing holds a view of the
old Arena. A `Ui` does so for itself: a frame that has no room in its Arena is built again in a larger one, as a
frame is drawn again after a click. `alias(Type, view)` gives a second view of the same bytes, for records that hold
floats at some places and integers at others.

```ts
const state = Arena.fit((arena) => ({ arena, rows: Rows.alloc(arena, 100_000), order: new IndexList(arena, 100_000) }));
```

**Free positioning and layers.** `ui.place(x, y)` takes the open row or col out of its parent's layout and puts it
at (x, y) from the parent's corner, for sprites, chart gridlines, popovers, drag previews and carets. It takes no
space, a GROW size fills the parent, and what is drawn later is on top and takes clicks first, so `place(0, 0)` on
each of several children stacks them (a selection under text, a caret over it):

```ts
ui.col(S.page);
drawDocument(ui);
if (menuOpen) { ui.col(S.menu, ID.MENU); ui.place(menuX, menuY); drawMenu(ui); ui.end(); } // last: on top
ui.end();
```

What must float above its surroundings from wherever it is in the tree (a row being dragged, a menu under its
button) doesn't need to be drawn last: call `ui.raise()` on it. Raised nodes stack in draw order, so raise a modal's
scrim and sheet as well if something under them is raised. For a box that is just an x/y and a size,
`ui.sprite(x, y, w, h, style)` is `row` + `place` + `end` in one call.

**Scrolling.** `vlist(total, slot, count, drawRow)` scrolls a list by whole rows; for anything else, open a
clipped container and call `ui.scrollSlot(slot)` with a one-element `Uint32Array`: wheel, touch drags and flings
move the slot by the pixel, and layout clamps it to the content. What scrolled shows a thumb along its far edge
(the `scrollbar` option is its colour, 0 for none), which can be held and dragged, so that a hundred thousand
rows are one short drag: the wheel's is up for a second, and for as long as the mouse is on it; a finger's, on
what is more than four screens long, is wider and stays until a tap anywhere, which does what a tap does (on
less it shows and fades, and no swipe that begins there takes it). `ui.scroll(px)` scrolls by an offset you
manage.

**Themes and resizable sizes.** Styles are registered once, but `style(input, id)` rewrites one in place and
`styles(dark, S)` rewrites a whole record; redraw afterwards. Every node using the style changes, so values that
differ between nodes shown at once want one style each, or `ui.color()` and `ui.alpha()` on the node (fades, heat maps).

**Numbers in hot code.** Integers below 2^30 never allocate. A fractional number passed through a call V8 doesn't
inline can be boxed (16 bytes), and so can one *returned* from such a call, including an `f64()` struct field's
getter. Keep per-frame values integral: cents, basis points (`fmt.pct2` takes them), microseconds
(`fmt.msFromUs`), milli-pixels; that is why `ui.spring()` returns whole numbers. The Ui's own geometry
(`measure()`, `ui.width`) is fractional CSS pixels: round it with `(x + .5) | 0` before passing it on. `Math.hypot`
allocates; use `Math.sqrt(x * x + y * y)`. Three more that are easy to miss:
- **Chrome's small integers are 31 bits, Node's 32.** A colour like `0x5b8cffff` is past 2^30, so in Chrome it is
  boxed wherever it has to become a general value: passed to a call, stored in a `let` at module level, or mixed
  with a boolean (`pressed && colour` holds `false` or a number; write `pressed ? colour : 0`). Node shows none of
  this, so measure in Chrome too (`npm run demo:check`).
- **`-0` is not an integer.** `-160 * n` is `-0` when `n` is 0, and boxed.
- **A field that held integers and then gets a fraction** changes type, and V8 throws away every function compiled
  for the old one. Keep fractions in typed arrays (the Ui keeps its own in one `Float64Array`).
- **A number past 2^30 in an object field is copied on every read**, until the function reading it is fully
  compiled, and again whenever it falls back (new input paths do that). `const C = { blue: 0x5b8cffff }` with
  `ui.color(C.blue, …)` on twelve bars measured 290 B a frame in Chrome after one click took a new branch.
  Keep colours used in draw in top-level constants (`const BLUE = 0x5b8cffff`), which are read as they are, or
  in styles.

**Proving zero allocation.** `heapUsed` compared after `gc()` only shows what was *retained*. Short-lived garbage
also costs GCs, so count GC events too (a `PerformanceObserver` on `"gc"`), as `packages/*/scripts/test-alloc.ts`
do. A young generation can absorb megabytes without a GC, so for small leaks also compare `heapUsed` before and
after a run with no GC in between, minus the same measurement of an empty loop: the measuring itself (observer,
timers, promises) adds a few KB whatever the iteration count, while a leak grows with it. Warm up every code path
first, for tens of thousands of iterations (new paths compile new code, which shows up as heap growth), and run a
few iterations again after any forced `gc()`: a full GC can flush V8's compiled caches, and rebuilding them during
the run reads as retained memory. Garbage that appears and disappears is often a deopt loop: `node --trace-deopt`
shows it. To find what allocates, sample with `HeapProfiler.startSampling` (with
`includeObjectsCollectedByMinorGC`): `node scripts/heap-profile.ts <module> [iterations]` does that for any module
that sets `globalThis.bench = { run(n) }` (`packages/gpu/scripts/bench-motion.ts`, `demo/test-alloc.ts`) and prints
the allocating functions with their call paths. `scripts/check-demo.ts` takes the same measurement in Chrome, where
it differs: a page that draws 60 frames a second warms up slowly, so V8 runs it in its middle tiers for the first
seconds, which box more; and measuring changes the result if you patch the object you measure (a property added
to the Ui changes its shape and de-optimises its methods), so count frames from a wrapped `requestAnimationFrame`.

**Wrapped and styled text.** `text()` draws one line in one style. For paragraphs, `breakLines(ui, font, text,
width, ends)` writes each line's end offset into a `Uint32Array` (and returns the line count), so each line is
`ui.text(text, style, start, end - start)`. For mixed styles, measure runs with `ui.measure()` (it excludes padding)
and draw each line as a `row()` of `text()` runs. Bold and italic are separate fonts
(`{ family, size, weight: 700, style: "italic" }`). Give every piece of a wrapped link the same id: they hover and
press together, and the click is reported once, by the first piece drawn. `measure()` and `breakLines()` give a
character the atlas doesn't have yet the width of "?" until the frame adds it (draw runs again then), so list the
characters of text you wrap and cache, or wrap again on the next frame.

**A canvas editor.** Keep focus in a hidden `<textarea>` and listen for `keydown`, `input`, `compositionend` and
`paste` on it yourself; that is what gives you IME, dead keys and the clipboard. Call `preventDefault()` on the
canvas's `mousedown` so clicks don't steal focus, and pin the textarea at the caret with `hitRect()` so IME popups
appear there (`app.pin(textarea, caretId)`). For on-screen keyboards, see below.

**Touch and mobile.**
- **What mount does with touch.** The first finger taps and, past 6 px, drags: it scrolls the self-scrolling
  container under it or calls `onWheel`, and a drag released while moving keeps going with momentum until it stops
  or a finger lands. A finger that lands on a node made draggable with `ui.drag(id)` drags that node instead, and
  one on a `ui.toggle()` sweeps. Given a hold time, they wait only where the swipe could be a scroll: a swipe up
  or down over something that can scroll scrolls it, unless the finger rested first. Sideways, or where nothing
  can scroll, the drag or sweep starts at once. (With `onWheel` set, mount can't know what scrolls, so it always
  waits for the rest.) Other fingers are ignored.
- **Sizes.** Give everything pressable 40 px or more of height, and make the node bigger than the picture where
  the picture is small: the demo's switches are 48 × 28 inside rows 44 px tall that take the tap, and its chart
  bars sit in full-height columns. Hover has no finger equivalent, so what hovering shows, a tap should pin.
- **Your own gestures** (pinches, long-press, drawers). `onPointer(e, ui)` sees every pointer event first; return
  true for the ones you handle, and mount ignores them. Let taps through, and buttons keep working: mount draws
  clicks inside `pointerup`, so clipboard and `window.open` calls made from draw keep the user activation.
- **CSS.** mount sets `touch-action: none`, `user-select: none`, `-webkit-touch-callout: none` and
  `-webkit-tap-highlight-color: transparent` on the canvas, unless your CSS already gives it a `touch-action`
  (then all four are yours to set). On the body: `overscroll-behavior: none`. In the head:
  `<meta name="viewport" content="width=device-width, initial-scale=1">`.
- **Safe areas.** With `viewport-fit=cover`, read `env(safe-area-inset-*)` from a hidden element's computed padding
  and leave room with spacer `bar()`s.
- **On-screen keyboards.**
  - Focus the hidden textarea in `touchend`, the gesture that may open the keyboard. Give it a 16 px font, or iOS
    zooms the page.
  - Size the app to `visualViewport`.
  - Android keyboards send `input` events (keydown key "Unidentified"), not keys. Keep the text around the caret
    in the textarea and diff each `input` against it, so backspace and autocorrect have context.
- **A page left in the background.** A phone takes the GPU device away from a page it has put aside, and GPU
  processes crash. mount gets another device, draws the glyphs again and redraws, with nothing for you to do; if
  you use `createRenderer()` yourself, make a new one when its `lost` promise settles. A lost WebGL2 context is
  handled the same way.
- **Phone GPUs.** Where the GPU has no dual-source blending, text is antialiased in grey, not per colour channel.
  Desktop Chrome always has it, so that path goes unseen unless you hide the feature, as `demo:check` does.
- **Widths.** The demo has three layouts: one column below 700 px, cards two across up to 1040 px (a tablet, a
  phone on its side), and a grid that fills the window above that. `ui.width` in draw is all it takes.
- **Fonts.** Every font is rasterized into one atlas, and 1.5× screens fill it fastest (see `UiOptions.fonts`).
  Register a few text sizes rather than many; the console warns when glyphs don't fit. For a text-size setting or
  pinch zoom, `setFonts(ui, scaledFonts)` rebuilds the atlas on the same GPU device.
- **Browsers.** WebGPU where the browser has it (Chrome and Edge on Android, Safari from iOS 26) and WebGL2
  everywhere else (older iPhones, browsers that have not shipped WebGPU). The fallback draws the same picture,
  with text antialiased in grey, and needs nothing from you.
  - `app.api` says which one is drawing: `"webgpu"` or `"webgl2"`.
  - `mount(canvas, { api: "webgl2", … })` asks for WebGL2 where there is WebGPU, to see or test the fallback.
  - A canvas keeps the kind of context it first gave out. To change renderer on a running page, create the `Ui`
    yourself, `destroy()` the app and mount the same `Ui` on a new canvas, as the demo's switch does: every
    spring carries on from where it was.

## Rules

- **Init once, then seal.** All buffers, slots, strings, and tables are allocated
  from an `Arena` at startup, then `arena.seal()` forbids further allocation.
- **Nothing grows in place.** What is outgrown is carved anew in a larger `Arena` and copied, where no view of the
  old one is held. The Ui follows the same rules: one sealed `Arena`, and a frame that outgrows it is built again.
- **All mutable state lives in the `ArrayBuffer`.** Counters and scalars live in
  arena-backed TypedArray headers/slots, so the entire state is snapshot-, restore-,
  and Worker-transfer-ready.
- **No JS strings, closures, iterators, or `.subarray()` in hot loops.** Text is
  UTF-8 bytes; decoding happens only at the platform boundary (`decode()`, `decodeUtf8`).
- **Typed-array columns under `noUncheckedIndexedAccess`.** `col[i]++` and `col[i] += n` don't typecheck
  ("Object is possibly 'undefined'"); write `col[i] = col[i]! + n`.

## Commands

Requires Node 24+:

```sh
npm install
npm run typecheck   # strict tsc --noEmit across the packages, the demo and the scripts (no enums or parameter properties)
npm run test:alloc  # correctness and V8 zero-allocation checks: every package, then the demo
npm run api         # write API.md from the exported declarations and their doc comments
npm run demo        # the same, then build demo.html: the library, demo/demo.ts and API.md in one standalone file
npm run demo:check  # drive demo.html in headless Chrome: animations, idle, drags, sweeps, frame cost, allocations,
                    # text selection, the Tab key and the accessibility tree, then the same page as a 390 × 844
                    # phone with touch only; the API's search field and the find bar, the table
npm run metrics     # lines of code and cyclomatic complexity per package (--json, --diff before.json)
node scripts/heap-profile.ts packages/gpu/scripts/bench-motion.ts   # what allocates, by function (Node inspector)
```

`demo:check` needs Chrome (set `CHROME_PATH` if it isn't in `/Applications`); `--shots <dir>` keeps a screenshot of
each step, `--headed` shows the window, and `--port <n>` gives a second run at the same time a browser of its own.
