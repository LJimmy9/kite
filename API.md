# kite API

Everything `@kite/gpu` and `@kite/mem` export, written from the doc comments in the source by `npm run api`. The [README](README.md) has the tour, the examples and the recipes; the demo draws this file in its API tab.

## @kite/gpu

### mount

```ts
function mount(canvas: HTMLCanvasElement, opts: MountOptions): Promise<MountedApp>
```

Draws a Ui on `canvas` and gives it the browser's input: the pointer, fingers, the wheel and keys, text selection with its menu, a find bar on Ctrl/Cmd+F, and the mirror that the Tab key, screen readers and the browser's own find (a phone's "Find in page") use. It draws when something changed and not otherwise, with WebGPU, or with WebGL2 where the browser has none (it throws where it has neither), and resolves once the first frame is drawn.

### MountOptions

```ts
type MountOptions = MountHooks & (UiOptions | { readonly ui: Ui })
```

Ui options, or a `ui` you created yourself (so code outside draw can use it).

#### draw

```ts
draw: (ui: Ui) => void
```

Describes the whole UI; runs whenever the app is invalidated (never while idle). `ui.width`/`ui.height` give the canvas size.

#### clearColor

```ts
clearColor?: number
```

Background colour, 0xRRGGBBAA. Read every frame, so a getter can follow a light/dark switch.

#### onFrame

```ts
onFrame?: (frameMs: number, quadCount: number) => void
```

After each rendered frame: its CPU time (draw, layout, encoding and handing the quads to the GPU), and the quad count. Mount draws only when invalidated; springs and glides keep the frames coming by themselves, and draw can ask for the next one with `ui.animate()`. The first call happens before mount() resolves.

#### onWheel

```ts
onWheel?: (dx: number, dy: number, hoveredId: number, e?: WheelEvent) => boolean
```

Wheel or touch-drag scroll that no self-scrolling container took, in CSS pixels (line and page wheel steps count as 32 px); return true to redraw (and to prevent the page scrolling). `hoveredId` is the id under the pointer or finger. `e` is the WheelEvent (for shiftKey, offsetX…); undefined for touch. Touch: the first finger taps (clicks are drawn inside its pointerup, so clipboard and window.open calls made from draw keep the user activation) and, past 6 px, drags; other fingers are ignored. A finger on a node made draggable or a toggle (ui.drag(), ui.toggle()) drags or sweeps that instead; if it asks for a hold, only after resting there, moving sideways, or where nothing can scroll (with onWheel set, only after resting). A drag released while moving keeps scrolling with momentum, until it stops or a finger lands. For pinches or custom gestures, use onPointer.

#### onPointer

```ts
onPointer?: (e: PointerEvent, ui: Ui) => boolean
```

Every pointer event on the canvas (down, move, up, leave, cancel; mouse, pen and touch), before mount handles it. Return true to take it: mount ignores it and redraws. E.g. take a second finger's events for a pinch, or a long press for a drag; `ui.hitTest(e.offsetX, e.offsetY)` gives the id under the pointer.

#### onKeyDown

```ts
onKeyDown?: (e: KeyboardEvent, ui: Ui) => boolean
```

Keys pressed outside text inputs; return true when the key was yours: the frame is drawn again, and neither mount() (Page Up/Down, Home and End scroll) nor the browser (an arrow scrolls what the focus is in) does more. Keys typed into an `<input>`, `<textarea>`, `<select>` or contenteditable element never arrive here; listen on `window` yourself for shortcuts that must work there.

#### menu

```ts
menu?: readonly string[]
```

What Copy, Select all and Share are called in the menu of selected text, to translate them. The menu comes up over a selection a finger made (it has a handle at each end, to drag that end by) and where a right click on one is. Share is there on a touch screen whose browser can share.

#### find

```ts
find?: boolean
```

`false` leaves Ctrl/Cmd+F, Ctrl/Cmd+G and F3 to the browser, whose own find searches the page around the canvas and, in the mirror, the text the canvas drew, and to you (a search field of your own). Otherwise mount() takes them, wherever on the page the keyboard is, for a find bar that searches what the canvas shows with `ui.find()`: buttons' labels and matches across texts too, which the browser's cannot find.

#### api

```ts
api?: Renderer["api"]
```

`"webgl2"` draws with WebGL2 even where the browser has WebGPU (to see or test the fallback). Left out, WebGPU is used wherever there is one.

### MountedApp

A mounted app. Call invalidate() (or `ui.invalidate()`) after changing state outside draw (network data, timers) to redraw once.

#### ui, invalidate, destroy

```ts
ui: Ui
invalidate(): void
destroy(): void
```

The Ui being drawn; draw it once more; stop for good: the listeners, the mirror and what the GPU holds are let go.

#### api

```ts
api: Renderer["api"]
```

What is drawing: WebGPU, or WebGL2 where the browser has no WebGPU.

#### pin

```ts
pin(el: HTMLElement, id: number): void
```

Keeps a DOM element (a native `<input>`, say) over interactive node `id`: after every frame it is moved and sized to the node's visible box, and hidden while the node isn't drawn. Give the element `position: absolute`. It becomes the node's place in the Tab order and for a screen reader, so name it (a `<label>`, `aria-label`), and is moved into the mirror, the element mount() puts after the canvas. The mirror lets presses through to the canvas, so the element is given `pointer-events: auto` to take its own; `none` leaves them to the node.

### Ui

An immediate-mode UI: each frame, draw() describes the whole tree (row/col/end, text, button, bar); Ui lays it out and encodes it into one quad buffer. Interactive nodes have numeric ids; a click is reported as true on its frame.

#### still

```ts
still = false
```

Springs and glides arrive at once: set from the system's "reduce motion" setting by mount().

#### new Ui

```ts
constructor(o: UiOptions)
```

A Ui of its own, for when mount() should be handed one (`{ ui }`) or frames are driven by hand, as in a test.

#### hoveredId, pressedId, clickedId

```ts
get hoveredId(): number
get pressedId(): number
get clickedId(): number
```

The ids of the interactive node under the pointer, of the one held down and of the one clicked in this frame; 0 for none.

#### cursor

```ts
set cursor(css: string)
get cursor(): string
```

What a press where the pointer is would do, as a CSS cursor (mount() gives it to the canvas): "grab" over a node made draggable and "grabbing" while one is dragged, "pointer" over anything else that can be pressed, "text" over text that can be selected and for as long as a drag is selecting it, else "default". To say otherwise, set it in draw, which holds for that frame: `if (ui.hoveredId === id) ui.cursor = "ew-resize"`.

#### quadCount, hitCount

```ts
get quadCount(): number
get hitCount(): number
```

How many quads, and how many boxes that take the pointer, the last frame came to.

#### width, height

```ts
get width(): number
get height(): number
```

The size in CSS pixels of the frame being drawn (or last drawn): read it in draw to virtualize or pick a layout. It may be fractional (at devicePixelRatio 1.25, say); `| 0` it before passing it on in hot code, as fractional numbers can be boxed.

#### dpr

```ts
get dpr(): number
```

The device pixel ratio the text is rasterized for (e.g. to snap offsets to device pixels).

#### now

```ts
get now(): number
```

The time of the frame being drawn, in milliseconds: the same value however often draw runs in the frame.

#### dt

```ts
get dt(): number
```

Milliseconds since the previous frame (16.67 after a pause). It is 0 when draw runs a second time in a frame (after a click), so state advanced by `dt` in draw moves once per frame. Call animate() to get a next frame.

#### speed

```ts
get speed(): number
set speed(v: number)
```

How fast time passes for `dt`, spring() and glide(): 1 is real time, 0.2 plays every animation five times slower (to see what one really does), 0 holds them still.

#### animating

```ts
get animating(): boolean
```

Whether the last frame asked for another: a spring() or glide() still moving, or animate().

#### pointerX, pointerY

```ts
get pointerX(): number
get pointerY(): number
```

The pointer's position in the canvas, in CSS pixels (-1 when it is away). A draw that reads it is redrawn whenever the pointer moves.

#### dragX, dragY

```ts
get dragX(): number
get dragY(): number
```

How far the pointer has moved since the press began, in CSS pixels: while pressed, and still on the frame a drag is dropped (drag() returns 2), so a drop can be acted on with where it happened. Otherwise 0.

#### animate

```ts
animate(afterMs = 0): void
```

Asks for another frame: the next one, or with `afterMs` one that many (whole) milliseconds from now, with none drawn in between. Call it from draw for as long as something you animate yourself moves, or to come back when something is due (a toast timing out, a caret blinking). Like everything in draw, it only lasts one frame.

#### invalidate

```ts
invalidate(): void
```

Asks mount() to draw a frame soon, after state changed outside draw (network data, timers). Does nothing until mounted.

#### focusedId

```ts
get focusedId(): number
set focusedId(id: number)
```

The node the keyboard is on (0: none), drawn with a ring around it. mount() moves it with Tab, and Enter and Space click it. Set it to move there yourself (into a dialog as it opens); read it to give that node keys of its own (the arrows on a slider).

#### click

```ts
click(id: number): void
```

Clicks node `id` as a press and release on it would, on the next frame: what Enter does, and a screen reader.

#### hitTest

```ts
hitTest(x: number, y: number): number
```

The id of the topmost interactive node at (x, y) in the last frame, or 0.

#### hitRect

```ts
hitRect(id: number, out: Float32Array): boolean
```

Writes the visible part (inside any clip containers) of interactive node `id`'s box in the last frame into `out` as [x, y, width, height]; false if not drawn or clipped away.

#### pointer

```ts
pointer(x: number, y: number, down: boolean, extend = false): boolean
```

Feeds pointer input (x, y < 0 means the pointer left). Returns true when hover, press or click changed. `pointer(-1, -1, false)` also cancels a press without a click, e.g. when a long-press or pinch takes over. A press on text that is then dragged selects it; with `extend` (the Shift key) the press itself extends the selection to where it lands. What was selected is let go by a click on text or on nothing, not by the press: one that is taken away (a finger's, to scroll) leaves it.

#### hasSelection

```ts
get hasSelection(): boolean
```

Whether any text is selected.

#### selectAll

```ts
selectAll(): void
```

Selects all the text that can be selected (mount does on Ctrl/Cmd+A).

#### deselect

```ts
deselect(): void
```

Lets the selection go.

#### selectedText

```ts
selectedText(): string
```

The selected text as a string ("" when there is none), for the clipboard: mount copies it on Ctrl/Cmd+C, and a Copy button of your own can pass it to `navigator.clipboard.writeText()` (pressing a button doesn't deselect). Texts on one line are joined by a tab where there is space between them, and lines by "\n" unless the line before ends in a space, as lines wrapped by breakLines() do: a paragraph comes out as one line.

#### find

```ts
find(text: string, step = 0): number
```

Selects the next place where the text that can be selected, or a button's label, says `text`, in either case, and scrolls it into view: what a find bar does (mount() opens one on Ctrl/Cmd+F). `step` 1 looks on from the end of the selection and -1 back from its start, round to the other end after the last; 0, for a text still being typed, starts where the selection does. Returns how many places say it (0: the selection is left alone). It reads the text as selectedText() gives it, of what the last frame drew: not the rows a list has yet to draw.

#### col

```ts
col(style: Style = S_DEF, id = 0, flags: Flags = 0): boolean
```

Opens a column (children stacked vertically); close it with end(). With a non-zero `id` (or AUTO) the column is interactive (hover, press, selection colours) and this returns true on the frame it was clicked.

#### row

```ts
row(style: Style = S_DEF, id = 0, flags: Flags = 0): boolean
```

Opens a row (children side by side); close it with end(). `id` and `flags` work as for col().

#### scroll

```ts
scroll(px: number): void
```

Scrolls the innermost open row() or col(): its children move `px` pixels back along its main axis (left for a row, up for a col; negative moves them forward). Give the container a `clip` style so they stay inside it. To have the container scroll itself, use scrollSlot().

#### scrollSlot

```ts
scrollSlot(slot: Uint32Array): void
```

Makes the innermost open row() or col() scroll itself by the pixel, keeping its offset in `slot` (a one-element Uint32Array, such as a defineStruct field's `slots.x`): wheel, touch drags and flings over it move the slot, and layout clamps it to the drawn content's overflow. Give the container a `clip` style. Clamping happens after draw, so draw may see a slot past the end once (after the content shrank). It scrolls one axis, and only what is drawn: for virtualized content or two axes, keep offsets yourself from onWheel and use scroll() or place().

#### place

```ts
place(x: number, y: number): void
```

Takes the innermost open row() or col() out of its parent's layout and puts it at (x, y) from the parent's top-left corner. It moves with the parent's scroll on the parent's main axis (y in a col, x in a row). It takes no space in the parent; a GROW size fills the parent's. Use it for sprites, overlays, popovers and stacked layers. Nodes drawn later are on top and take clicks first, so draw overlays last.

#### end

```ts
end(): void
```

Closes the innermost open row() or col().

#### alpha

```ts
alpha(a: number): void
```

Fades the node added last, and everything inside it, to `a` / 255 of its opacity (0 … 255, like a colour's alpha byte). Fades nest by multiplying. At 0 nothing is drawn and nothing takes clicks, but it keeps its place in the layout.

#### shift

```ts
shift(dx: number, dy: number): void
```

Moves the node added last, and everything inside it, by (dx, dy) pixels from where layout put it, without moving anything else: a slide, a shake, a lift on hover, a drag.

#### color

```ts
color(rgba: number, to = rgba, t = 0): void
```

Paints the node added last in `rgba` instead of its style's colour: the background of a row, col, bar or button, the glyphs of a text. With `to` and `t` (0 … 255) the colour is the mix `t` / 255 of the way from `rgba` to `to`, e.g. `ui.color(grey, green, ui.spring(key, on ? 255 : 0))`. Hover, press and selection colours of the style still apply over it. Pass colours as literals or constants: one computed at runtime is a number too large to pass without boxing it (for one colour per item, register a style each; for a scale, mix two).

#### size

```ts
size(w: number, h: number): void
```

Sizes the node added last to `w` × `h` pixels instead of what its style and content give (a negative one keeps that). With a spring this animates a size: `ui.col(S.panel); ui.size(-1, ui.spring(key, open ? 240 : 0))`. A GROW style still grows.

#### raise

```ts
raise(): void
```

Draws the node added last, and everything inside it, on top of everything else in the frame and outside the clips around it; it takes clicks first too. Its layout doesn't change. For what must float above its surroundings from wherever it is in the tree: a row being dragged, a menu under its button, a tooltip. Several raised nodes stack in draw order.

#### label

```ts
label(text: Bytes, offset = 0, length?: number): void
```

Names the node added last for a screen reader, when the text inside it doesn't: a switch beside its caption, a slider, a button that is an icon. (Text styled `select: false` is no name either.) An empty label keeps the node from the keyboard and the screen reader, which read the text inside it as text: for what is pressed only in passing (a scrim, a sheet that can be dragged) and has its controls as nodes of their own.

#### range

```ts
range(value: number, min: number, max: number): void
```

Tells a screen reader that the node added last is a slider at `value` of `min` … `max`. Its keys are yours: see focusedId.

#### say

```ts
say(text: Bytes, offset = 0, length?: number): void
```

Has a screen reader say `text` now (a toast, what a press led to): nothing is announced just for being drawn.

#### glide

```ts
glide(key: number, ms = 250, bounce = 0): void
```

Animates the node added last (and everything inside it) to wherever it is laid out: when its position inside its parent differs from the previous frame's, it travels there over about `ms` milliseconds instead of jumping. Reordered rows, a list closing a gap, a panel that place() moved, a dropped drag: one call each. `key` names the node from frame to frame (as for spring(); the two don't clash). Scrolling the parent doesn't count as moving, and a node drawn for the first time starts where it is. glide() also eases a shift() made before it, and none made after it: `ui.shift(ui.dragX, ui.dragY); ui.glide(key, dragging ? 0 : 250)` follows the pointer exactly, then eases home once released.

#### spring

```ts
spring(key: number, target: number, ms = 250, bounce = 0, from = target): number
```

A number that follows `target` like a spring: call it every frame and use what it returns. When `target` changes, the value travels there over about `ms` milliseconds; `bounce` (0 … 1) makes it overshoot and settle. Frames keep coming until it rests, and it advances once per frame however often draw runs. It returns a whole number, so nothing is allocated: pick units whole numbers resolve, such as pixels, 0 … 255 for alpha() or color(), or 0 … 1000 for a fraction. `key` names the spring from frame to frame (a whole number below 2^30; number them as you number ids). The first frame a key is used, and again after any frame that didn't use it, the value starts at `from` (default: at the target, so nothing moves): pass `from` to animate something in when it appears, e.g. `ui.alpha(ui.spring(key, 255, 200, 0, 0))`.

#### drag

```ts
drag(id: number, holdMs = 0): number
```

Makes interactive node `id` draggable; call it every frame the node is drawn. Returns 1 while it is being dragged (pressed and moved more than 4 px; dragX/dragY say how far), 2 on the frame it is dropped, else 0. A drag never clicks, the dragged node stays the hovered one, and a touch that starts on it drags it instead of scrolling. Inside something that scrolls, give it a `holdMs` (250 is usual): a swipe up or down then scrolls, and the finger lifts the node by resting on it that long (drag() returns 1 from that moment) or by moving sideways, which is no scroll. Where nothing can scroll, and with a mouse, it drags at once either way.

#### toggle

```ts
toggle(id: number, on: boolean, holdMs = 250): boolean
```

Makes interactive node `id` a toggle and returns what `on` should be now: `on = ui.toggle(id, on)`. A click or tap flips it. Pressing one and sweeping across others sets each of them to what the first became: a run of switches, checkboxes or list rows changes in one gesture. Under a finger, where the page can scroll, a swipe up or down scrolls it: the sweep starts by moving sideways first, or by resting `holdMs` on the first one (which flips at that moment). Call it every frame the node is drawn, and don't act on the node's own click as well.

#### text

```ts
text(text: Bytes, style: Style = S_DEF, offset = 0, length?: number): void
```

Draws one line of text: Bytes, optionally narrowed to `length` bytes from `offset` (byte counts, not characters: "é" is 2 bytes, "♥" 3). There is no wrapping, "\n" is not a line break and "\t" has no width; to wrap, break lines yourself with measure(). Never interactive; wrap it in an interactive row() to make it clickable.

#### cell

```ts
cell(column: ByteColumn, row: number, style: Style = S_DEF): void
```

Draws row `row` of a text column (such as a TextColumn), e.g. one table cell.

#### button

```ts
button(label: Bytes, style: Style, flags?: Flags): boolean
button(id: number, label: Bytes, style: Style, flags?: Flags, offset?: number, length?: number): boolean
```

Draws a button; returns true on the frame it was clicked. Without an id (or with AUTO) the Ui assigns one. `offset`/`length` narrow `label` to part of its bytes. The label is always centred; for a left- or right-aligned clickable label, use an interactive row(style, id) holding text().

#### bar

```ts
bar(width: number, height: number, style: Style, id = 0, flags: Flags = 0): boolean
```

Draws a filled box of `width` × `height` (e.g. a chart bar, or a placeholder whose hitRect() positions a DOM element); interactive when `id` is non-zero (or AUTO). A negative width or height comes from the style (its fixed size, else twice its padding); a GROW style still grows.

#### sprite

```ts
sprite(x: number, y: number, width: number, height: number, style: Style): void
```

Draws a box of `width` × `height` at (x, y) from the innermost open container's corner, outside its layout: a one-call place() for a particle, a caret, a marker. It takes no space and moves with the container's scroll.

#### vlist

```ts
vlist(total: number, first: number | Uint32Array, count: number, drawRow: (slot: number, index: number, ui: Ui) => void): void
```

Draws the visible window of a list: calls `drawRow(slot, index, ui)` for up to `count` items starting at `first` (clamped to `total`). `slot` counts from 0 on screen, e.g. for zebra striping and stable row ids. Define drawRow once, outside draw: an arrow function created inside draw allocates every frame. Pass a scroll slot (a one-element Uint32Array, such as a defineStruct field's `slots.x`) instead of a number and the list scrolls itself: wheel and touch-drag movement over its container moves and clamps the slot, one whole row per row height. For pixel-smooth or variable-height content, use a container with scrollSlot(slot).

#### wheel

```ts
wheel(x: number, y: number, dy: number): boolean
```

Scrolls the innermost self-scrolling container under (x, y) (a vlist given a slot, or scrollSlot(slot)) by `dy` pixels of wheel or drag movement: whole rows for a vlist, pixels otherwise. Returns true when one took the movement (redraw); false when there is none under the pointer or it is already at its end, so the movement can scroll something else.

#### measure

```ts
measure(font: number, text: Bytes, offset = 0, length?: number): number
```

The width in CSS pixels of `text` (optionally `length` bytes from `offset`) in font `font`, kerned, excluding the style's padding. Usually fractional: round with `(x + .5) | 0` before passing it on in hot code. Without a DOM (Node), every glyph is 0.6 × the font size wide, so results are deterministic but not the browser's.

#### lineHeight

```ts
lineHeight(font: number): number
```

Line height of `font` in CSS pixels: FontSpec.lineHeight if set, else a whole number derived from the font's metrics.

#### frame

```ts
frame(width: number, height: number, dpr: number, draw: (ui: Ui) => void, now?: number): number
```

Builds, lays out and encodes one frame of `width` × `height` CSS pixels by calling `draw`. When the pointer clicked something, `draw` runs twice so the click's effects show in the same frame, and once more when the frame has moved something else under a pointer that is still (a scroll, a sheet that opens): it is hovered in this frame, not in the next. Returns the quad count. Throws if `draw` throws, leaves a row()/col() open, calls end() too often, or nests deeper than 32; the click is still consumed and the previous frame's quads stay, so the next frame starts clean. `now` is the frame's time in milliseconds, which springs and `dt` advance by; left out, each frame is 16.67 ms after the one before (so headless frames animate the same way every run).

### UiOptions

#### fonts

```ts
fonts: readonly FontSpec[]
```

Every font the styles use, rasterized up front into one 1024 × 2048 device-pixel atlas. Below devicePixelRatio 2, fonts whose size × devicePixelRatio is at most 36 get 4 subpixel phases, so 1.5× screens use the most room: about 8 body-size fonts fit. Glyphs that don't fit draw as nothing, with a console warning. setFonts() replaces them at runtime (e.g. to scale text).

#### extraChars

```ts
extraChars?: string
```

Characters beyond ASCII to rasterize up front (é, €, ★, …), added to the default "−·". Others are added the first time text uses them, by rebuilding the atlas within that frame (milliseconds per font); list the ones you know to avoid that. Each one takes a glyph in every font. Once the atlas is full, further new characters draw as "?", and the rarest glyphs (extra characters, not ASCII) are the ones that don't fit.

#### maxNodes, maxQuads, rootStyle

```ts
maxNodes?: number
maxQuads?: number
rootStyle?: Style
```

Starting capacities: nodes (each row/col/text/button/bar is one; default 256) and quads (each glyph and painted box is one; default 2048). All a Ui holds is carved out of one `@kite/mem` Arena. A frame that has no room in it is built again in a larger one (allocating once), so size them for your largest frame to keep steady state allocation-free. Clip containers are capped at 256 per frame; further `clip` styles are ignored.

#### selection, focusRing, scrollbar

```ts
selection?: number
focusRing?: number
scrollbar?: number
```

The colour behind selected text (default 0x3b82f670; opaque, of a finger's handles on it), of the ring around the node the keyboard is on (0x93c5fdff), and of the thumb that shows, along the far edge of what scrolls itself, where it has been scrolled to, and can be dragged there (0x80808099; 0 for none).

### style

```ts
function style(s: StyleInput = {}, id: number = stCnt++): Style
```

Registers a style and returns its id. Styles are global and permanent: create them once, at startup. Pass an existing `id` to rewrite that style in place (a theme switch, a resized column), then redraw: every node using it changes. For values that differ between nodes drawn at once (fade steps), register one style per value.

### styles

```ts
function styles<const T extends Readonly<Record<string, StyleInput>>>(inputs: T, into?: { readonly [K in keyof T]: Style }): { readonly [K in keyof T]: Style }
```

Registers a record of styles at once: `const S = styles({ title: {…}, body: {…} })` gives `S.title`, `S.body`. `styles(light, S)` rewrites the styles of `S` in place instead, e.g. to switch themes.

### StyleInput

#### w

```ts
w?: number
```

Width: FIT (default), GROW, or pixels.

#### h

```ts
h?: number
```

Height: FIT (default), GROW, or pixels.

#### pad, padX, padY

```ts
pad?: number
padX?: number
padY?: number
```

Padding in pixels on every side; `padX` (left and right) and `padY` (top and bottom) each override it.

#### gap

```ts
gap?: number
```

Space between children (may be negative, to overlap them).

#### align

```ts
align?: number
```

Cross-axis alignment of children (START, CENTER, END, STRETCH); for text, its horizontal alignment.

#### justify

```ts
justify?: number
```

Main-axis distribution of children (START, CENTER, END, BETWEEN).

#### font

```ts
font?: number
```

Index into the `fonts` given to Ui/mount.

#### clip

```ts
clip?: boolean
```

Clip children to this node's box.

#### select

```ts
select?: boolean
```

`false`: text in this style can't be selected (an icon, a decoration). Text is selectable otherwise; a button's label never is.

#### heading

```ts
heading?: number
```

1 … 6: text in this style is a heading of that level to a screen reader.

#### bg, hoverBg, activeBg, selectedBg, border, hoverBorder, selectedBorder, color, selectedColor, radius, borderWidth

```ts
bg?: number
hoverBg?: number
activeBg?: number
selectedBg?: number
border?: number
hoverBorder?: number
selectedBorder?: number
color?: number
selectedColor?: number
radius?: number
borderWidth?: number
```

Colours are 0xRRGGBBAA; 0 means none.

#### bg2

```ts
bg2?: number
```

The colour at the bottom of a top-to-bottom gradient that starts with `bg` (a gradient box draws no border).

#### shadow, shadowColor, shadowY

```ts
shadow?: number
shadowColor?: number
shadowY?: number
```

A soft shadow behind the box: its blur in pixels (up to 255), colour (default 0x00000066) and downward offset (default blur / 3).

### FontSpec

A font for the atlas. `size` and `lineHeight` are CSS pixels (lineHeight defaults to one derived from the font's metrics); `weight` is the CSS numeric weight (default 400); `style: "italic"` selects the italic face.

```ts
interface FontSpec {
  readonly family: string;
  readonly size: number;
  readonly weight?: number;
  readonly lineHeight?: number;
  readonly style?: "italic";
}
```

### AUTO

```ts
const AUTO = -1
```

Pass as an id to have the Ui assign one: ids are then numbered in draw order, so they stay stable while the layout does. Ids you choose yourself must be below 2^29. Several nodes may share an id (e.g. the pieces of a wrapped link): they hover and press together, and the first of them drawn reports the click.

### START, CENTER, END, STRETCH, BETWEEN

```ts
const START = 0, CENTER = 1, END = 2, STRETCH = 3, BETWEEN = 3
```

Cross-axis `align`: START, CENTER, END, STRETCH. Main-axis `justify`: START, CENTER, END, BETWEEN.

### DISABLED, SELECTED

```ts
const DISABLED = 1, SELECTED = 2
```

Flags for interactive nodes: DISABLED dims and ignores input, SELECTED applies the selected colours.

### FIT, GROW

```ts
const FIT = 0, GROW = -1
```

Sizes (StyleInput `w`/`h`): FIT sizes to content, GROW shares the remaining space. Any positive number is pixels.

### breakLines

```ts
function breakLines(ui: Ui, font: number, text: Bytes, width: number, out: Uint32Array, offset = 0, length?: number): number
```

Word-wraps `text` (optionally `length` bytes from `offset`) in font `font` to `width` CSS pixels. Writes each line's end offset to `out`: line i is the bytes from out[i - 1] (or `offset`) to out[i], ready for `ui.text(text, style, start, end - start)`. Lines break after spaces and "\n", which stay at the end of their line and draw nothing; a word wider than `width` breaks between characters. Returns the line count, which may exceed out.length (only that many are written), so a first call can size the array.

### setFonts

```ts
function setFonts(ui: Ui, fonts: readonly FontSpec[], extraChars?: string): void
```

Replaces the Ui's fonts at runtime, e.g. `setFonts(ui, base.map(f => ({ ...f, size: f.size * scale })))` to scale text. Rebuilds the font atlas (milliseconds per font), so call it on a change, not every frame, then redraw. Styles keep their font indexes. `extraChars` defaults to the characters the atlas has already.

### Flags

```ts
type Flags = number | false
```

Node flags; `false` means none, so `cond && SELECTED` works.

### Style

```ts
type Style = number & { readonly __brand: "Style" }
```

A registered style; create once at startup with style().

### createRenderer

```ts
function createRenderer(canvas: HTMLCanvasElement, ui: Ui, api?: Renderer["api"]): Promise<Renderer>
```

Draws a Ui's quads on a canvas with WebGPU, or with WebGL2 where the browser has no WebGPU (or when `api` is `"webgl2"`). Throws where it has neither. A canvas keeps the kind of context it first gave out: to change from one to the other, use a new canvas.

### Renderer

What draws a Ui's quads on a canvas. mount() makes and drives one; createRenderer() gives you one to drive yourself.

#### render, destroy

```ts
render(viewW: number, viewH: number, dpr: number, clearColor?: number): void
destroy(): void
```

Draws the Ui's last frame() into a view of that size in CSS pixels; frees what it holds on the GPU.

#### lost

```ts
lost: Promise<unknown>
```

Settles when the browser takes the GPU device away (a page left in the background on a phone, a GPU crash): make a new renderer then.

#### api

```ts
api: "webgpu" | "webgl2"
```

What draws: WebGPU, or WebGL2 where the browser has no WebGPU (the same picture, with text antialiased in grey).

## @kite/mem

### Arena

One fixed-size ArrayBuffer that every typed view, string and table is carved out of at startup. After seal() nothing more can be allocated, so the whole state is one block of bytes to save, load, hand to a Worker or undo.

#### buffer, bytes

```ts
buffer: ArrayBuffer
bytes: Uint8Array
```

The whole buffer, and the same bytes as a Uint8Array.

#### new Arena

```ts
constructor(pagesOrBuffer: number | ArrayBuffer)
```

Creates an Arena of `pages` × PAGE_SIZE bytes, or wraps (hydrates) an existing page-sized buffer.

#### fit

```ts
static fit<T>(carve: (arena: Arena) => T): T
```

Runs `carve` on an Arena exactly as large (to the page) as what it takes from it, seals that, and returns what `carve` returned. `carve` runs twice, the first time only to be measured, with views that are then thrown away: have it do nothing but allocate. No page count to work out by hand; and what is outgrown at runtime is carved anew, larger, and the old bytes copied in.

#### alloc

```ts
alloc(byteLength: number, align = 4): number
```

Reserves `byteLength` bytes aligned to `align` and returns their byte offset. Throws once sealed or full.

#### view

```ts
view<T extends TypedArray>(Type: TypedArrayCtor<T>, length: number, align?: number): T
```

A new `Type` view of `length` elements (aligned to its element size unless `align` is given).

#### slot

```ts
slot<T extends TypedArray>(Type: TypedArrayCtor<T>, initial?: number): Slot<T>
```

A one-element view, optionally set to `initial` (leave it undefined when hydrating).

#### markPersistent

```ts
markPersistent(): void
```

Marks everything allocated so far as persistent: the bytes save(), load() and history() cover.

#### save

```ts
save(target: Uint8Array): void
```

Copies the persistent bytes into `target`.

#### load

```ts
load(source: Uint8Array): void
```

Overwrites the persistent bytes from `source`.

#### history

```ts
history(capacity: number): History
```

Undo/redo over the persistent bytes, keeping up to `capacity` steps. Snapshots: it reserves `capacity` × persistentBytes up front and each commit()/undo()/redo() copies all persistent bytes, so keep the persistent region small (app state, not documents). For large buffers such as an editor's text, keep an operation log instead.

#### Also

```ts
get byteLength(): number
get usedBytes(): number
get persistentBytes(): number
get sealed(): boolean
seal(): void
```

### defineTable

```ts
function defineTable<const S extends TableSchema>(schema: S): TableDef<S>
```

Describes a Struct-of-Arrays table: one typed array (or text column) per field, one element per row. const Accounts = defineTable({ id: u32(), name: text() }); const accounts = Accounts.alloc(arena, 256);   // accounts.id[row], accounts.name.set(row, "…")

### defineStruct

```ts
function defineStruct<const S extends StructSchema>(schema: S): StructDef<S>
```

Describes named scalar state kept in an Arena, so it is snapshotted, restored and undone with everything else. const Session = defineStruct({ screen: u8(), selectedRow: i32(-1), status: str(128) }); const session = Session.alloc(arena); session.screen = 2; session.selectedRow++; session.status.set("Ready");

### labels

```ts
const labels = <const T extends Record<string, string>>(strings: T): { readonly [K in keyof T]: Uint8Array } => { const out: Record<string, Uint8Array> = {}; for (const key in strings) out[key] = enc.encode(strings[key]!); return out as { [K in keyof T]: Uint8Array }; }
```

Encodes every value of a record once: `labels({ save: "Save" }).save` is the UTF-8 bytes of "Save".

### fmt

#### begin

```ts
function begin(): FrameTextWriter
```

Starts a segment in the shared writer, for mixed text: `fmt.begin().u32(n).bytes(L.items).end()`.

#### u32Comma

```ts
u32Comma(value: number): FrameTextWriter
```

1234567 → "1,234,567" (up to 4,294,967,295; larger values wrap).

#### usdCompact

```ts
usdCompact(dollars: number): FrameTextWriter
```

6875 → "$6,875", 231000 → "$231.0K", 1250000 → "$1.25M".

#### pct1

```ts
pct1(bps: number): FrameTextWriter
```

Basis points: 7230 → "72.3%".

#### pct2

```ts
pct2(bps: number): FrameTextWriter
```

Basis points: 418 → "4.18%".

#### ms2

```ts
ms2(ms: number): FrameTextWriter
```

Milliseconds, two decimals: 0.42 → "0.42 ms". Fractional in hot code may box; prefer msFromUs.

#### msFromUs

```ts
msFromUs(us: number): FrameTextWriter
```

Whole microseconds as milliseconds, two decimals: 420 → "0.42 ms". Integer in, so nothing is boxed.

#### Also

```ts
CAPACITY = 65_536
RESTART_AT = CAPACITY - 4_096
shared = new FrameTextWriter(new Arena(CAPACITY / PAGE_SIZE), CAPACITY)
i32(value: number): FrameTextWriter
u32(value: number): FrameTextWriter
```

### PAGE_SIZE

```ts
const PAGE_SIZE = 4096
```

Arena sizes are whole pages of this many bytes.

### alias

```ts
const alias = <T extends TypedArray>(Type: TypedArrayCtor<T>, of: TypedArray): T => new Type(of.buffer as ArrayBuffer, of.byteOffset, of.byteLength / Type.BYTES_PER_ELEMENT)
```

The bytes of `of` as a `Type`: a second view of what an Arena has given out, for records that hold numbers of two kinds side by side (floats at some places, integers at others).

### History

Undo/redo over the Arena's persistent bytes (everything allocated before markPersistent()).

#### commit

```ts
commit(): void
```

Records the current persistent bytes as a new undo step and drops any redo steps.

#### undo

```ts
undo(): boolean
```

Restores the previous step. Returns false if there is nothing to undo.

#### redo

```ts
redo(): boolean
```

Re-applies the next step. Returns false if there is nothing to redo.

#### reset

```ts
reset(): void
```

Forgets all steps and records the current bytes as the starting point.

#### Also

```ts
capacity: number
byteLength: number
undoCount: number
redoCount: number
```

### Slot

```ts
type Slot<T extends TypedArray> = T & { 0: number }
```

A one-element typed array holding a single number at index 0.

### ByteRing

A queue of bytes of a fixed capacity in an Arena: write() takes as many as there is room for and read() hands out the oldest, each returning how many bytes it moved.

#### Also

```ts
constructor(arena: Arena, cap: number, hyd = false)
get capacity(): number
get count(): number
clear(): void
write(s: Uint8Array, off = 0, len = s.length - off): number
read(d: Uint8Array, off = 0, max = d.length - off): number
```

### IndexList

A NumList of row indexes (e.g. the visible, filtered order of a table), which a column can sort as well.

#### sortByKey

```ts
sortByKey(k: NumericKeys, asc = true): void
```

Sorts the items by `k[item]`, e.g. a table column (see sortByKey: not stable).

#### Also

```ts
constructor(arena: Arena, cap: number, hyd = false)
```

### KeyMap

Whole-number keys (0 … 2^31 - 2), each with `width` Float64 values of its own, in an Arena: a hash table of a fixed `capacity` (a power of two), which takes keys until three quarters of it are in use. A key's values are `width` numbers of `values` from where find() says, and stay there until a key is removed, which may move others.

#### find

```ts
find(key: number, add = false): number
```

Where `key`'s values start in `values`, or -1 if it is not here. With `add`, a key that is not here is added, its values 0, and -1 says there was no room for it.

#### remove

```ts
remove(key: number): boolean
```

Removes `key`; false if it was not here.

#### retain

```ts
retain(keep: (at: number) => boolean): void
```

Keeps only the keys `keep` accepts, given where each one's values start: a filter in place, which may ask about a key twice.

#### copyTo

```ts
copyTo(to: KeyMap): void
```

Adds every key here, with its values, to `to`, which has room for them: a larger map, to grow into.

#### Also

```ts
values: Float64Array
width: number
constructor(arena: Arena, capacity: number, width = 1, hyd = false)
get length(): number
get capacity(): number
clear(): void
```

### NumList

A fixed-capacity list of numbers in an Arena, with the methods of a JS array that don't allocate: `items[i]` is element `i` (valid below `length`). `push` returns the new length, or -1 when full. Booleans store as 0/1 in a Uint8Array.

#### truncate

```ts
truncate(n: number): void
```

Drops the items from `n` on (no-op when `n` ≥ length).

#### insertAt

```ts
insertAt(p: number, v: number): boolean
```

Inserts `v` before position `p` (0 … length); false when full or out of range.

#### removeAt

```ts
removeAt(p: number): number | undefined
```

Removes and returns the item at `p`, or undefined when out of range.

#### removeRange

```ts
removeRange(p: number, k: number): void
```

Removes `k` items from position `p`, like `splice(p, k)` without the returned array.

#### sortBy

```ts
sortBy(cmp: (a: number, b: number) => number): void
```

Sorts with a comparator over two values (Shellsort: no allocation, not stable).

#### retain

```ts
retain(keep: (v: number, i: number) => boolean): void
```

Keeps only the items `keep(value, index)` accepts, in order: an in-place `filter`.

#### Also

```ts
count: Slot<Uint32Array>
items: T
constructor(arena: Arena, Type: TypedArrayCtor<T>, cap: number, hyd = false)
get length(): number
get capacity(): number
clear(): void
push(v: number): number
pop(): number | undefined
at(i: number): number | undefined
indexOf(v: number, from = 0): number
includes(v: number): boolean
fill(v: number): void
reverse(): void
sortAsc(): void
sortDesc(): void
some(pred: (v: number, i: number) => boolean): boolean
every(pred: (v: number, i: number) => boolean): boolean
findIndex(pred: (v: number, i: number) => boolean): number
reduce(fn: (acc: number, v: number, i: number) => number, init: number): number
```

### sortByKey

```ts
function sortByKey(a: Uint32Array, n: number, k: NumericKeys, asc = true): void
```

Sorts the first `n` row indexes in `a` by `k[index]`, ascending unless `asc` is false (quicksort: in place, no allocation, not stable; equal keys may swap places). For a stable order, break ties in the key itself, e.g. `key * 2^17 + row` in a Float64Array.

### sortU32

```ts
function sortU32(a: Uint32Array, n: number, cmp: (a: number, b: number) => number): void
```

Sorts the first `n` items of `a` with a comparator (Shellsort: in place, no allocation, not stable). For large `n` with an expensive comparator, the built-in `a.subarray(0, n).sort(cmp)` is often several times faster but allocates the subarray view.

### u8, u16, i32, u32, f32, f64

```ts
const u8 = num("u8"), u16 = num("u16"), i32 = num("i32"), u32 = num("u32"), f32 = num("f32"), f64 = num("f64")
```

Numeric fields for defineTable/defineStruct; the argument is the initial value (default 0). A struct field can be narrowed to a union of values at no runtime cost, e.g. `screen: u8<Screen>(Screen.Login)` reads as `Screen`.

### str

```ts
function str(capacity: number): Field<"str">
```

A FixedString field of `capacity` bytes.

### text

```ts
const text = (): Field<"text"> => ({ k: "text" })
```

A variable-length UTF-8 text field, stored in a shared TextHeap (tables only).

### ListControl

The list half of a list(): rows 0 … length-1 in order, like a JS array of objects stored column by column. Removing or inserting a row shifts the rows after it (their text moves with them). Field names must not clash with these members.

#### count, length, capacity

```ts
count: Slot<Uint32Array>
length: number
capacity: number
```

Row count, as a slot: `list.count[0]`.

#### push

```ts
push(): number
```

Appends a row with the fields' default values (text cleared); returns its index, or -1 when full.

#### insertAt

```ts
insertAt(at: number): number
```

Inserts a row with default values before row `at` (0 … length); returns `at`, or -1 when full or out of range.

#### removeAt

```ts
removeAt(at: number): boolean
```

Removes row `at` and frees its text; false when out of range.

#### removeRange

```ts
removeRange(at: number, count: number): void
```

Removes `count` rows from `at`, like `splice(at, count)` without the returned array.

#### truncate

```ts
truncate(n: number): void
```

Removes the rows from `n` on.

#### move

```ts
move(from: number, to: number): void
```

Moves row `from` to position `to`, shifting the rows between.

#### sortBy

```ts
sortBy(cmp: (a: number, b: number) => number): void
```

Sorts the rows with a comparator over two row indexes (stable; allocation-free after the first call).

#### retain

```ts
retain(keep: (row: number) => boolean): void
```

Keeps only the rows `keep(row)` accepts, in order: an in-place `filter`.

#### Also

```ts
clear(): void
some(pred: (row: number) => boolean): boolean
every(pred: (row: number) => boolean): boolean
findIndex(pred: (row: number) => boolean): number
reduce(fn: (acc: number, row: number) => number, init: number): number
```

### PoolControl

The list half of a pool(): live rows form a doubly linked list in insertion order, and removed rows are reused. Iterate with `for (let id = p.first(); id >= 0; id = p.next(id))`; to remove while iterating, read `next(id)` before `remove(id)`. Field names must not clash with these members.

#### count, capacity

```ts
count: Slot<Uint32Array>
capacity: number
```

Live row count, as a slot: `pool.count[0]`.

#### first, last

```ts
first(): number
last(): number
```

First / last live row, or -1 when empty.

#### next, prev

```ts
next(id: number): number
prev(id: number): number
```

The row after / before `id`, or -1 at the end.

#### add

```ts
add(): number
```

Adds a row at the end with the fields' default values (text cleared); returns its id, or -1 when full.

#### insertBefore

```ts
insertBefore(beforeId: number): number
```

Adds a row before `beforeId` (-1: at the end); returns its id, or -1 when full or `beforeId` is not alive.

#### remove

```ts
remove(id: number): boolean
```

Removes a live row and frees its text; false if it was not alive.

#### moveBefore

```ts
moveBefore(id: number, beforeId: number): boolean
```

Moves live row `id` before `beforeId` (-1: to the end).

#### clear

```ts
clear(): void
```

Removes every row.

#### handle

```ts
handle(id: number): number
```

With `generational: true`: a handle that stops resolving once `id` is removed, even if the row is reused.

#### resolve

```ts
resolve(handle: number): number
```

The row id for a handle, or -1 if that row was removed since.

#### Also

```ts
isAlive(id: number): boolean
```

### StructDef

#### alloc

```ts
alloc(arena: Arena, options?: { readonly hydrate?: boolean }): StructView<S>
```

Allocates the fields in `arena`, in schema order. With `hydrate`, keeps the values already in the buffer.

#### Also

```ts
schema: S
```

### StructView

```ts
type StructView<S extends StructSchema> = { -readonly [K in NumericKeys<S>]: ValueOf<S[K]> } & { readonly [K in StrKeys<S>]: FixedString } & { readonly slots: { readonly [K in NumericKeys<S>]: Col<S[K], true> } }
```

Named state in an Arena: numeric fields read and write like plain properties; str fields are FixedStrings.

### TableAllocOptions

`textMaxStrings` / `textByteCapacity` size the text heap shared by the table's text() columns (default: one string per text cell, 32 bytes each); TextColumn.set returns false when it is full.

```ts
type TableAllocOptions = {
  readonly hydrate?: boolean;
  readonly textHeap?: TextHeap;
  readonly textMaxStrings?: number;
  readonly textByteCapacity?: number;
}
```

### TableDef

#### pool

```ts
pool(arena: Arena, capacity: number, options?: TablePoolOptions): TablePool<S>
```

A table whose rows are added and removed at runtime (see PoolControl), for lists that change size.

#### list

```ts
list(arena: Arena, capacity: number, options?: TableAllocOptions): TableList<S>
```

A table used like an array of objects: rows 0 … length-1 in order, pushed, inserted, removed, sorted and filtered in place (see ListControl). Only numeric and text() fields.

#### Also

```ts
schema: S
alloc(arena: Arena, rows?: 1, options?: TableAllocOptions): SingleRowView<S>
alloc(arena: Arena, rows: number, options?: TableAllocOptions): MultiRowView<S>
```

### TextColumn

#### offset

```ts
offset(row: number): number
```

Where row `row`'s bytes start in `data`. Positions move when the text heap compacts, so read them when drawing.

#### set

```ts
set(row: number, value: string): boolean
```

Replaces row `row` with `value` as UTF-8. Returns false (unchanged) when the text heap is full.

#### contains

```ts
contains(row: number, query: Bytes, offset?: number, len?: number): boolean
```

Whether row `row` contains `query` (optionally `len` bytes from `offset` within it), ignoring ASCII case.

#### Also

```ts
data: Uint8Array
setBytes(row: number, src: Uint8Array, offset?: number, len?: number): boolean
clear(row: number): void
length(row: number): number
appendTo(row: number, dst: FixedString): void
equals(row: number, other: Bytes, offset?: number, len?: number): boolean
decode(row: number): string
```

### TextHeap

Variable-length UTF-8 strings in one byte slab, addressed by integer ids (1 and up; 0 is the empty string). String `id` is `length(id)` bytes of `data` from `offset(id)`, so `ui.text(heap.data, style, heap.offset(id), heap.length(id))` draws it without copying. setBytes()/set() take the current id (0 for a new string) and return the id to keep, which may differ, or -1 when the heap is full. Shrinking reuses the bytes in place; growing appends a fresh copy and leaves the old bytes dead (`deadBytes`). When the slab runs out, the next write compacts it first, which costs time proportional to the live strings (milliseconds at ~100k), so size `byteCap` with room to spare. The compaction scratch (4 B per string) is the only memory outside the Arena.

#### Also

```ts
constructor(arena: Arena, maxStrings: number, byteCap: number, hyd = false)
get data(): Uint8Array
get byteCapacity(): number
get usedBytes(): number
get deadBytes(): number
get liveCount(): number
offset(id: number): number
length(id: number): number
free(id: number): void
compact(): void
setBytes(eid: number, src: Uint8Array, off = 0, len = src.length - off): number
set(eid: number, s: string): number
appendTo(id: number, dst: FixedString): void
equals(id: number, o: Uint8Array, off = 0, len = o.length - off): boolean
contains(id: number, q: Uint8Array, off = 0, len = q.length - off): boolean
clear(): void
decode(id: number): string
```

### FixedString

A UTF-8 string with a fixed byte capacity, allocated in an Arena. Its length lives in the Arena too, so it is part of snapshots and history when allocated before markPersistent(). Appends past the capacity are truncated.

#### popChar

```ts
popChar(): this
```

Removes the last UTF-8 character (all of its bytes), as Backspace does.

#### bytes

```ts
bytes(source: Uint8Array, offset = 0, length = source.length - offset): this
```

Appends `length` bytes of `source` from `offset`.

#### str

```ts
str(source: Bytes): this
```

Appends any Bytes (another FixedString, a writer segment, a Uint8Array).

#### u32From

```ts
u32From(s: Uint32Array, i = 0): this
```

As u32(), for the number in `s[i]`: read here, a value of 2^30 or more is never boxed on its way in.

#### set

```ts
set(value: string): boolean
```

Replaces the contents with `value` encoded as UTF-8. Returns false (unchanged) if it doesn't fit.

#### equals

```ts
equals(o: Uint8Array, off = 0, len = o.length - off): boolean
```

Whether the contents equal `length` bytes of `other` from `offset`.

#### Also

```ts
data: Uint8Array
constructor(arena: Arena, capacity: number)
get capacity(): number
get length(): number
clear(): this
byte(value: number): this
u32(val: number): this
i32(val: number): this
i32From(s: Int32Array, i = 0): this
decode(): string
```

### decodeUtf8

```ts
const decodeUtf8 = (b: Uint8Array, o: number, l: number): string => dec.decode(b.subarray(o, o + l))
```

Decodes `l` bytes of UTF-8 from `b` at `o` into a string (allocates: for boundaries such as clipboard or URLs).

### encodeUtf8Into

```ts
function encodeUtf8Into(s: string, d: Uint8Array | null, off: number, lim: number): number
```

Encodes `s` as UTF-8 into `d` from `off`, writing no further than `lim`; returns the byte count, or -1 if it didn't fit. With `d` = null it only counts the bytes. Allocation-free (lone surrogates become U+FFFD).

### staticBytes

```ts
const staticBytes = (s: string): Uint8Array => enc.encode(s)
```

Encodes a string once, at startup, for drawing or comparing without per-frame encoding.

### ByteColumn

Text stored per row, such as a TextColumn: row `r` is `length(r)` bytes of `data` starting at `offset(r)`.

```ts
interface ByteColumn {
  readonly data: Uint8Array;
  offset(row: number): number;
  length(row: number): number;
}
```

### Bytes

```ts
type Bytes = Uint8Array | { readonly data: Uint8Array; readonly length: number; readonly offset?: number }
```

UTF-8 text without a JS string: a whole Uint8Array, or `length` bytes of `data` starting at `offset` (default 0). FixedString and FrameTextWriter (after end()) are Bytes, and so is any object of this shape: what `@kite/gpu` takes as text.

### FrameTextWriter

Formats numbers and text into one buffer that is reset once per frame. Each piece of text is a segment: ui.text(writer.begin().usdCompact(balance).end(), style); After end(), the writer is Bytes for that segment (`data`, `offset`, `length`), valid until reset().

#### pos

```ts
pos: number
```

Where the next byte is written.

#### offset

```ts
offset: number
```

Start of the last segment (set by begin()).

#### length

```ts
length: number
```

Byte length of the last segment (set by end()).

#### reset

```ts
reset(): void
```

Discards everything written; call once at the start of each frame.

#### begin

```ts
begin(): this
```

Starts a new segment.

#### end

```ts
end(): this
```

Ends the segment started by begin(); the writer is now Bytes for it.

#### col

```ts
col(column: ByteColumn, row: number, maxBytes = 1e9): this
```

Appends row `row` of a text column, cut to at most `maxBytes`.

#### num

```ts
num(val: number, maxDecimals = 6): this
```

Any number the way JavaScript prints typical values: whole numbers in full, fractions with up to `maxDecimals` digits (0 … 9; trailing zeros dropped), "NaN" and "Infinity". No exponent notation.

#### str

```ts
str(s: string): this
```

A JS string as UTF-8 (nothing when it doesn't fit). Encoding an existing string allocates nothing.

#### u32Comma

```ts
u32Comma(val: number): this
```

1234567 → "1,234,567". For 0 … 4,294,967,295: like u32(), larger values wrap (use usdCompact for big totals).

#### usdCompact

```ts
usdCompact(dollars: number): this
```

Dollars, compact: 6875 → "$6,875", 231000 → "$231.0K", 1250000 → "$1.25M", 1.5e9 → "$1.50B".

#### pct1

```ts
pct1(bps: number): this
```

Basis points as a percent with one decimal: 7230 → "72.3%".

#### pct2

```ts
pct2(bps: number): this
```

Basis points as a percent with two decimals: 418 → "4.18%".

#### ms2

```ts
ms2(ms: number): this
```

Milliseconds with two decimals: 0.42 → "0.42 ms". A fractional argument may be boxed in hot code; see fmt.msFromUs.

#### Also

```ts
data: Uint8Array
constructor(arena: Arena, capacity: number)
byte(b: number): this
bytes(s: Uint8Array, off = 0, len = s.length - off): this
fixed(fs: FixedString): this
u32(val: number): this
i32(val: number): this
```
