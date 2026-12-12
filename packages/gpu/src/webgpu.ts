import { Arena } from "@kite/mem";
import { GL_FRAGMENT, GL_VERTEX, QUAD_BYTES, UNIFORM_BYTES, quadShader } from "./quad.ts";
import { UI_INTERNAL, Ui, type UiOptions } from "./ui.ts";

type U = unknown;
interface GB { destroy(): void }
interface GT extends GB { createView(): U }
interface GD {
  lost: Promise<U>;
  queue: { writeBuffer(b: GB, o: number, d: BufferSource, s?: number, n?: number): void; copyExternalImageToTexture(s: U, d: U, z: [number, number]): void; submit(c: U[]): void };
  createShaderModule(d: U): U; createRenderPipeline(d: U): { getBindGroupLayout(i: number): U };
  createBuffer(d: U): GB; createTexture(d: U): GT; createBindGroup(d: U): U;
  createCommandEncoder(): { beginRenderPass(d: U): { setPipeline(p: U): void; setBindGroup(i: number, b: U): void; draw(v: number, n: number): void; end(): void }; finish(): U };
}
interface GN { requestAdapter(): Promise<{ features: ReadonlySet<string>; requestDevice(d?: U): Promise<GD> } | null>; getPreferredCanvasFormat(): string }

/** What draws a Ui's quads on a canvas. mount() makes and drives one; createRenderer() gives you one to drive yourself. */
export interface Renderer {
  /** Draws the Ui's last frame() into a view of that size in CSS pixels; frees what it holds on the GPU. */
  render(viewW: number, viewH: number, dpr: number, clearColor?: number): void; destroy(): void;
  /** Settles when the browser takes the GPU device away (a page left in the background on a phone, a GPU crash): make a new renderer then. */
  readonly lost: Promise<unknown>;
  /** What draws: WebGPU, or WebGL2 where the browser has no WebGPU (the same picture, with text antialiased in grey). */
  readonly api: "webgpu" | "webgl2";
}
interface MountHooks {
  /** Describes the whole UI; runs whenever the app is invalidated (never while idle). `ui.width`/`ui.height` give the canvas size. */
  readonly draw: (ui: Ui) => void;
  /** Background colour, 0xRRGGBBAA. Read every frame, so a getter can follow a light/dark switch. */
  readonly clearColor?: number;
  /**
   * After each rendered frame: its CPU time (draw, layout, encoding and handing the quads to the GPU), and the quad count. Mount draws only when
   * invalidated; springs and glides keep the frames coming by themselves, and draw can ask for the next one with
   * `ui.animate()`. The first call happens before mount() resolves.
   */
  readonly onFrame?: (frameMs: number, quadCount: number) => void;
  /**
   * Wheel or touch-drag scroll that no self-scrolling container took, in CSS pixels (line and page wheel steps
   * count as 32 px); return true to redraw (and to prevent the page scrolling). `hoveredId` is the id under the
   * pointer or finger. `e` is the WheelEvent (for shiftKey, offsetX…); undefined for touch.
   *
   * Touch: the first finger taps (clicks are drawn inside its pointerup, so clipboard and window.open calls made
   * from draw keep the user activation) and, past 6 px, drags; other fingers are ignored. A finger on a node made
   * draggable or a toggle (ui.drag(), ui.toggle()) drags or sweeps that instead; if it asks for a hold, only after
   * resting there, moving sideways, or where nothing can scroll (with onWheel set, only after resting). A drag released while
   * moving keeps scrolling with momentum, until it stops or a finger lands. For pinches or custom gestures, use
   * onPointer.
   */
  readonly onWheel?: (dx: number, dy: number, hoveredId: number, e?: WheelEvent) => boolean;
  /**
   * Every pointer event on the canvas (down, move, up, leave, cancel; mouse, pen and touch), before mount handles
   * it. Return true to take it: mount ignores it and redraws. E.g. take a second finger's events for a pinch, or a
   * long press for a drag; `ui.hitTest(e.offsetX, e.offsetY)` gives the id under the pointer.
   */
  readonly onPointer?: (e: PointerEvent, ui: Ui) => boolean;
  /**
   * Keys pressed outside text inputs; return true when the key was yours: the frame is drawn again, and neither
   * mount() (Page Up/Down, Home and End scroll) nor the browser (an arrow scrolls what the focus is in) does more.
   * Keys typed into an `<input>`, `<textarea>`, `<select>` or contenteditable element never arrive here; listen on
   * `window` yourself for shortcuts that must work there.
   */
  readonly onKeyDown?: (e: KeyboardEvent, ui: Ui) => boolean;
  /**
   * What Copy, Select all and Share are called in the menu of selected text, to translate them. The menu comes up
   * over a selection a finger made (it has a handle at each end, to drag that end by) and where a right click on
   * one is. Share is there on a touch screen whose browser can share.
   */
  readonly menu?: readonly string[];
  /**
   * `false` leaves Ctrl/Cmd+F, Ctrl/Cmd+G and F3 to the browser, whose own find searches the page around the canvas
   * and, in the mirror, the text the canvas drew, and to you (a search field of your own). Otherwise mount() takes
   * them, wherever on the page the keyboard is, for a find bar that searches what the canvas shows with
   * `ui.find()`: buttons' labels and matches across texts too, which the browser's cannot find.
   */
  readonly find?: boolean;
  /** `"webgl2"` draws with WebGL2 even where the browser has WebGPU (to see or test the fallback). Left out, WebGPU is used wherever there is one. */
  readonly api?: Renderer["api"];
}
/** Ui options, or a `ui` you created yourself (so code outside draw can use it). */
export type MountOptions = MountHooks & (UiOptions | { readonly ui: Ui });
/** A mounted app. Call invalidate() (or `ui.invalidate()`) after changing state outside draw (network data, timers) to redraw once. */
export interface MountedApp {
  /** The Ui being drawn; draw it once more; stop for good: the listeners, the mirror and what the GPU holds are let go. */
  readonly ui: Ui; invalidate(): void; destroy(): void;
  /** What is drawing: WebGPU, or WebGL2 where the browser has no WebGPU. */
  readonly api: Renderer["api"];
  /**
   * Keeps a DOM element (a native `<input>`, say) over interactive node `id`: after every frame it is moved and
   * sized to the node's visible box, and hidden while the node isn't drawn. Give the element `position: absolute`.
   * It becomes the node's place in the Tab order and for a screen reader, so name it (a `<label>`, `aria-label`),
   * and is moved into the mirror, the element mount() puts after the canvas. The mirror lets presses through to
   * the canvas, so the element is given `pointer-events: auto` to take its own; `none` leaves them to the node.
   */
  pin(el: HTMLElement, id: number): void;
}

/** The renderer for browsers without WebGPU: the same quads, uniforms and atlas, drawn with WebGL2. */
function glRenderer(canvas: HTMLCanvasElement, ui: Ui): Renderer {
  const gl = canvas.getContext("webgl2", { antialias: false });
  if (!gl) throw Error("No GPU");
  const inn = ui[UI_INTERNAL], prog = gl.createProgram()!, AB = gl.ARRAY_BUFFER, UB = gl.UNIFORM_BUFFER, T2 = gl.TEXTURE_2D;
  for (const [type, code] of [[gl.VERTEX_SHADER, GL_VERTEX], [gl.FRAGMENT_SHADER, GL_FRAGMENT]] as const) {
    const sh = gl.createShader(type)!; gl.shaderSource(sh, code); gl.compileShader(sh); gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  // A context that is already lost links nothing and says nothing: only a live one can have a real error.
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost()) throw Error("No GPU: " + gl.getProgramInfoLog(prog));
  gl.useProgram(prog); gl.uniformBlockBinding(prog, gl.getUniformBlockIndex(prog, "U"), 0);
  const uBuf = gl.createBuffer(), qBuf = gl.createBuffer(), tex = gl.createTexture();
  gl.bindBufferBase(UB, 0, uBuf); gl.bufferData(UB, UNIFORM_BYTES, gl.DYNAMIC_DRAW);
  gl.bindVertexArray(gl.createVertexArray()); gl.bindBuffer(AB, qBuf);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, QUAD_BYTES, 0); gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1); gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, QUAD_BYTES, 16); gl.vertexAttribDivisor(1, 1);
  gl.bindTexture(T2, tex); gl.texParameteri(T2, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(T2, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  let qB = -1, upV = 0, lc = -1, lcc = 0;
  inn.un.fill(0);   // a second renderer for the same Ui (after a lost context) must send the view size again
  return {
    api: "webgl2",
    // Lost, the context can do nothing until the browser gives it back: that is when to make the renderer again.
    lost: new Promise(r => { canvas.addEventListener("webglcontextlost", e => e.preventDefault(), { once: true }); canvas.addEventListener("webglcontextrestored", r, { once: true }); }),
    render(w, h, dpr, cc = 0x0f1117ff) {
      inn.z(dpr);
      if (inn.V !== upV) {
        upV = inn.V;
        if (inn.f.byteLength !== qB) gl.bufferData(AB, qB = inn.f.byteLength, gl.DYNAMIC_DRAW);
        const a = inn.a;
        if (a.cv) gl.texImage2D(T2, 0, gl.RGBA, a.w, a.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, a.cv);
      }
      // The quads, and the uniforms with the clip rects after them, are sent from where they lie in the Ui's Arena.
      const un = inn.un, by = inn.ar.bytes, vc = +(w !== un[0] || h !== un[1] || dpr !== un[2]);
      if (vc) { un[0] = w; un[1] = h; un[2] = dpr; gl.viewport(0, 0, canvas.width, canvas.height); }
      const cn = inn.K;
      if (vc || cn > 1 || lcc !== 1) { lcc = cn; const o = vc ? 0 : 16; gl.bufferSubData(UB, o, by, un.byteOffset + o, (cn + vc) * 16); }
      const n = ui.quadCount;
      if (n > 0) gl.bufferSubData(AB, 0, by, inn.f.byteOffset, n * QUAD_BYTES);
      if (cc !== lc) { lc = cc; gl.clearColor((cc >>> 24) / 255, (cc >>> 16 & 255) / 255, (cc >>> 8 & 255) / 255, (cc & 255) / 255); }
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (n > 0) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
    },
    destroy() { gl.deleteBuffer(uBuf); gl.deleteBuffer(qBuf); gl.deleteTexture(tex); gl.deleteProgram(prog); },
  };
}

/**
 * Draws a Ui's quads on a canvas with WebGPU, or with WebGL2 where the browser has no WebGPU (or when `api` is
 * `"webgl2"`). Throws where it has neither. A canvas keeps the kind of context it first gave out: to change from
 * one to the other, use a new canvas.
 */
export async function createRenderer(canvas: HTMLCanvasElement, ui: Ui, api?: Renderer["api"]): Promise<Renderer> {
  if (api === "webgl2") return glRenderer(canvas, ui);
  // A browser can have WebGPU and still give no adapter or no device (a GPU it doesn't trust): that is WebGL2's
  // case too. The canvas is asked for its WebGPU context only once there is a device, because it keeps the first
  // kind of context it gives out.
  const gpu = (navigator as U as { gpu?: GN }).gpu, D = "dual-source-blending";
  let dev: GD | undefined, ds = false;
  try { const adp = await gpu?.requestAdapter(); if (adp) dev = await adp.requestDevice((ds = adp.features.has(D)) ? { requiredFeatures: [D] } : {}); } catch { /* WebGL2, then */ }
  const ctx = dev ? canvas.getContext("webgpu") as U as { configure(c: U): void; getCurrentTexture(): GT } | null : null;
  if (!dev || !ctx) return glRenderer(canvas, ui);
  const format = gpu!.getPreferredCanvasFormat(), q = dev.queue;
  ctx.configure({ device: dev, format, alphaMode: "premultiplied" });

  const mod = dev.createShaderModule({ code: quadShader(ds) }), dst = "one-minus-src" + (ds ? "1" : "-alpha");
  const bf = (dstFactor: string) => ({ srcFactor: "one", dstFactor });
  const pipe = dev.createRenderPipeline({
    layout: "auto", primitive: { topology: "triangle-strip" },
    vertex: { module: mod },
    fragment: { module: mod, targets: [{ format, blend: { color: bf(dst), alpha: bf(ds ? dst + "-alpha" : dst) } }] },
  });
  const bgl = pipe.getBindGroupLayout(0), inn = ui[UI_INTERNAL];
  const mkB = (size: number, usage: number) => dev.createBuffer({ size, usage }), uBuf = mkB(UNIFORM_BYTES, 0x48);
  let qB = inn.f.byteLength, qBuf = mkB(qB, 0x88);
  inn.un.fill(0);   // a second renderer for the same Ui (after a lost device) must send the view size again
  const wb = (b: GB, o: number, s: number, n: number) => q.writeBuffer(b, o, inn.ar.buffer, s, n);
  const clr = [0, 0, 0, 1];
  const att = { view: null as U, clearValue: clr, loadOp: "clear", storeOp: "store" }, pDesc = { colorAttachments: [att] }, cmds: [U] = [null];
  let tex: GT | null = null, bg: U = null, upV = 0, lc = -1, lcc = 0;

  return {
    api: "webgpu", lost: dev.lost,
    render(w, h, dpr, cc = 0x0f1117ff) {
      inn.z(dpr);
      if (inn.V !== upV) {
        upV = inn.V;
        if (inn.f.byteLength !== qB) { qBuf.destroy(); qBuf = mkB(qB = inn.f.byteLength, 0x88); }
        const a = inn.a, sz: [number, number] = [a.w, a.h]; tex?.destroy();
        tex = dev.createTexture({ size: sz, format: "rgba8unorm", usage: 0x16 });
        if (a.cv) q.copyExternalImageToTexture({ source: a.cv }, { texture: tex }, sz);
        bg = dev.createBindGroup({ layout: bgl, entries: [uBuf, qBuf, 0].map((r, binding) => ({ binding, resource: r ? { buffer: r } : tex!.createView() })) });
      }
      const un = inn.un, vc = +(w !== un[0] || h !== un[1] || dpr !== un[2]);
      if (vc) { un[0] = w; un[1] = h; un[2] = dpr; }
      const cn = inn.K;
      if (vc || cn > 1 || lcc !== 1) { lcc = cn; const o = vc ? 0 : 16; wb(uBuf, o, un.byteOffset + o, (cn + vc) * 16); }
      const n = ui.quadCount;
      if (n > 0) wb(qBuf, 0, inn.f.byteOffset, n * QUAD_BYTES);
      if (cc !== lc) for (let i = 4, t = lc = cc; i--; t >>>= 8) clr[i] = (t & 255) / 255;
      att.view = ctx.getCurrentTexture().createView();
      const enc = dev.createCommandEncoder(), pass = enc.beginRenderPass(pDesc);
      if (n > 0) { pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(4, n); }
      pass.end(); cmds[0] = enc.finish(); q.submit(cmds); att.view = cmds[0] = null;
    },
    destroy() { [tex, uBuf, qBuf].map(x => x?.destroy()); },
  };
}

/**
 * Draws a Ui on `canvas` and gives it the browser's input: the pointer, fingers, the wheel and keys, text selection
 * with its menu, a find bar on Ctrl/Cmd+F, and the mirror that the Tab key, screen readers and the browser's own
 * find (a phone's "Find in page") use. It draws when something changed and not otherwise, with WebGPU, or with
 * WebGL2 where the browser has none (it throws where it has neither), and resolves once the first frame is drawn.
 */
export async function mount(canvas: HTMLCanvasElement, opts: MountOptions): Promise<MountedApp> {
  const ui = "ui" in opts ? opts.ui : new Ui(opts);
  let ren = await createRenderer(canvas, ui, opts.api);
  const { draw, onFrame, onWheel, onKeyDown, onPointer } = opts, P = performance, inn = ui[UI_INTERNAL];
  // The mirror: what the Tab key, a screen reader and the browser's own find get of a canvas. Over each node that
  // can be pressed lies an invisible <button> (or the element pinned to it) and over each text a <span> of the
  // same text in the same font, its ink transparent, in draw order, brought up to date a moment after the frames.
  // Focus on a button is the Ui's, which draws the ring; a click on one (Enter, Space, a screen reader's) clicks
  // the node. Each has a record: its element, key (the id; texts count down from -1), box, whether it is the
  // mirror's own, the name hash, state and pass it was last given, and the scroll container it is in.
  type Rec = { e: HTMLElement; i: number; bx: number; by: number; bw: number; bh: number; m: number; h: number; s: number; t: number; p: number };
  const pins: Rec[] = [], recs = new Map<number, Rec>(), root = document.createElement("div");
  // What the mirror keeps in numbers, in an Arena of its own (each is told of where it is used).
  const [org, off, hv, box, up, into, cnt, down, hn] = Arena.fit((a) => [a.view(Float64Array, 32), a.view(Float64Array, 16), a.view(Float64Array, 6144), a.view(Float32Array, 4),
    a.view(Int32Array, 16), a.view(Int32Array, 16), a.view(Int32Array, 17), a.view(Uint8Array, 16), a.view(Uint8Array, 16)] as const);
  // What ui.say() is given goes into `live`, which a screen reader reads out whenever its text changes. No press
  // reaches the mirror, so no finger or mouse selects in it; its texts can be selected all the same, because
  // Safari's find only steps through text that can (it goes by the prefixed property), and its buttons cannot.
  const base = "position:absolute;margin:0;padding:0;border:0;pointer-events:none", unseen = base + ";opacity:0;overflow:hidden;user-select:none;-webkit-user-select:none", live = root.appendChild(document.createElement("div"));
  const glass = base + ";color:transparent;white-space:pre;letter-spacing:0;word-spacing:0;text-transform:none;text-indent:0;transform-origin:0 0;user-select:text;-webkit-user-select:text";
  let vw = 1, vh = 1, dpr = 1, dirty = 1, raf = 0, dead = 0, cur = "", wake = 0, due = 0, pass = 0, texts = 0, asked = 0, rolled = 0;
  const rec = (i: number, e: HTMLElement, css: string, m = 1): Rec => {
    const r = { e, i, bx: -1, by: -1, bw: -1, bh: -1, m, h: -1, s: 0, t: 0, p: -1 };
    if (css) e.style.cssText = css;
    if (m < 2) { if (m) e.dataset.k = "" + i; recs.get(i)?.e.remove(); recs.set(i, r); }
    return r;
  };
  // Moves an element to `box`: where it is and how large, or for a text where it starts and its font (`f`), with its
  // line as tall as the canvas has it. The text is set as large as the atlas has its glyphs, in device pixels, and
  // scaled down, since a system font spaces its letters by their size: so it is as wide as what the canvas drew.
  // The DOM is touched only when one of those changed.
  const put = (r: Rec, on: boolean, f = -1) => {
    const e = r.e, s = e.style, p = inn.a.fs[f], d = inn.a.d, x = box[0]!, y = box[1]!, w = box[2]!, h = box[3]!, size = w !== r.bw || h !== r.bh;
    if (e.hidden === on) e.hidden = !on;
    if (on && (size || x !== r.bx || y !== r.by)) {
      s.left = x + "px"; s.top = y + "px";
      if (!p) { s.width = w + "px"; s.height = h + "px"; }
      else if (size) { s.font = `${p.style ?? "normal"} ${p.weight ?? 400} ${p.size * d}px/${h * d}px ${p.family}`; s.transform = `scale(${1 / d})`; }
      r.bx = x; r.by = y; r.bw = w; r.bh = h;
    }
  };
  // A container that scrolls itself has an element in the mirror that scrolls as it does, with what is in it at its
  // place in there, and something at the far end to scroll that far. So what a browser scrolls into view (a match
  // of its find, what a screen reader reads next, a pinned field typed into) scrolls the canvas: the element's
  // offset becomes the slot's. It is one a user could scroll, without a scrollbar and out of the pointer's reach:
  // Chrome's find scrolls no other kind. A container longer than a browser lays out (rows by the hundred thousand)
  // has none: what is drawn of it lies in the one around it (`into`), where the canvas has it. The element is given
  // the slot's offset with each pass of the mirror (`now`), not with each frame, which would have the browser
  // paint the mirror that often: between two passes only what is pinned in it moves. `org` is what to add to a
  // place on the canvas for its place in container j, `off` the offset last given to the element (-1: none yet,
  // or lost on the way to another parent), and `up` the container whose element this one's is in.
  const lays: Rec[] = [], ends: Rec[] = [], tail: (HTMLElement | null)[] = [];
  const nest = (now = 0) => {
    for (let j = 0; j < inn.sc; j++) {
      const q = inn.sl(j), B = inn.B, x = B[0]!, y = B[1]!, w = B[2]!, h = B[3]!, d = down[j] = B[4]!, far = B[5]!, at = inn.ss[j]![0]!, o = up[j] = q < 0 ? -1 : into[q]!;
      into[j] = far > 8e6 ? o : j;
      if (q < -1 || far > 8e6) continue;
      if (!lays[j]) {
        // A scroll that is not the one given last is the browser's. Less than a pixel off is the same one, put on
        // the screen's pixels.
        const e = document.createElement("div"), went = () => {
          const d = down[j]!, to = d ? e.scrollTop : e.scrollLeft;
          if (d ? e.scrollLeft : e.scrollTop) e.scrollTo(d ? 0 : to, d ? to : 0);   // nothing of the canvas scrolls the other way
          if (Math.abs(to - off[j]!) >= 1 && j < inn.sc) { off[j] = to; inn.ss[j]![0] = to; inv(); }
        };
        lays[j] = rec(j, e, "position:absolute;overflow:auto;scrollbar-width:none;overflow-anchor:none;scroll-behavior:auto;pointer-events:none", 2); ends[j] = rec(j, e.appendChild(document.createElement("div")), base, 2);
        e.addEventListener("scroll", went, { signal: s, passive: true }); e.tabIndex = -1;   // or Chrome makes a Tab stop of what scrolls and holds none
      }
      const e = lays[j]!.e;
      box[0] = x + (o < 0 ? 0 : org[2 * o]!); box[1] = y + (o < 0 ? 0 : org[2 * o + 1]!); box[2] = w; box[3] = h; put(lays[j]!, true);
      box[0] = w - 1 + (d ? 0 : far); box[1] = h - 1 + (d ? far : 0); box[2] = box[3] = 1; put(ends[j]!, true);
      if (now && off[j] !== at && e.isConnected) { off[j] = at; if (d) e.scrollTop = at; else e.scrollLeft = at; }
      const has = now || off[j]! < 0 ? at : off[j]!;
      org[2 * j] = (d ? 0 : has) - x; org[2 * j + 1] = (d ? has : 0) - y;
    }
  };
  // What the mirror makes for a container that scrolls down lies in there in groups of 64, in the order it is
  // drawn in, each in an element just as tall as they reach (`gr`): `content-visibility: auto` on it has the browser
  // leave out the groups that are out of sight, when it lays out and paints and, with every move of the pointer,
  // when it looks for what is under it (a document of a few thousand texts took it 3 ms a move). A find still goes
  // through them all. `cnt` counts what a pass has put into each container, `tin` is the last of those in its group,
  // and `held` what the group of the moment holds, with the box, the state and the font of each in `hv`: placed once
  // the group is full or something that is in none (a pinned element, a container) ends it (fill()).
  const gr: Rec[][] = [], tin: (HTMLElement | null)[] = [], held: Rec[] = [];
  const fill = (j: number) => {
    const n = hn[j]!, at = j << 6, g = gr[j]?.[(cnt[j + 1]! - 1) >> 6];
    let top = 1e9, end = -1e9;
    if (!n || !g) return;
    for (let i = 0, k = at * 6; i < n; i++, k += 6) if (hv[k + 4]) { top = Math.min(top, hv[k + 1]!); end = Math.max(end, hv[k + 1]! + hv[k + 3]!); }
    if (end < top) top = end = 0;
    box[0] = 0; box[1] = top; box[2] = lays[j]!.bw; box[3] = end - top; put(g, true);
    for (let i = 0, k = at * 6; i < n; i++, k += 6) { box[0] = hv[k]!; box[1] = hv[k + 1]! - top; box[2] = hv[k + 2]!; box[3] = hv[k + 3]!; put(held[at + i]!, hv[k + 4]! > 0, hv[k + 5]!); }
    hn[j] = 0;
  };
  // Puts `e` after what this pass has put into container j (-1: the root) so far; the container's own element first.
  // `g` 1: into the container's group of the moment; 2: `e` is that group.
  const slip = (j: number, e: HTMLElement, g = 0): boolean => {
    const r = lays[j], c = cnt[j + 1]!;
    let p: HTMLElement = r ? r.e : root, last = tail[j + 1];
    if (r && r.t !== pass) { r.t = pass; if (slip(up[j]!, p)) off[j] = -1; }
    if (g === 1) {
      const to = (gr[j] ??= [])[c >> 6] ??= rec(j, document.createElement("div"), "position:absolute;content-visibility:auto", 2);
      if (!(c & 63)) { fill(j); slip(j, to.e, 2); tin[j + 1] = null; }
      cnt[j + 1] = c + 1; p = to.e; last = tin[j + 1];
    } else if (!g && j >= 0) { fill(j); cnt[j + 1] = (c + 63) & ~63; }
    const next = last ? last.nextSibling : p.firstChild, moved = next !== e;
    if (moved) p.insertBefore(e, next);
    if (g === 1) tin[j + 1] = e; else tail[j + 1] = e;
    return moved;
  };
  // A new element of the mirror is a copy of the first of its kind (a text's: of its font and line), style and all:
  // the browser reads a style once, not for each of a few thousand texts.
  const casts = new Map<string, Rec>();
  const cast = (key: number, tx: number, f: number): Rec => {
    const B = inn.B, k = tx ? f + "," + B[6] + "," + inn.a.d : "";
    let c = casts.get(k);
    if (!c) { casts.set(k, c = rec(0, document.createElement(tx ? "span" : "button"), tx ? glass : unseen, 2)); if (tx) { box[0] = box[1] = 0; box[2] = f + inn.a.d * 256; box[3] = B[6]!; put(c, true, f); } }
    const r = rec(key, c.e.cloneNode() as HTMLElement, "");
    r.bw = c.bw; r.bh = c.bh;
    return r;
  };
  const see = (no: number, id: number, st: number, hash: number) => {
    const tx = st & 4, key = tx ? --texts : id, B = inn.B, c = inn.sa(no, inn.sc), j = c < 0 ? -1 : into[c]!, ox = j < 0 ? 0 : org[2 * j]!, oy = j < 0 ? 0 : org[2 * j + 1]!;
    const r = recs.get(key) ?? cast(key, tx, st >> 12), e = r.e, g = r.m && lays[j] && down[j] ? 1 : 0, set = st & 0xfdb;
    slip(j, e, g); r.t = pass; r.p = j; if (!r.m) return;
    if (tx) { box[0] = B[4]! + ox; box[1] = B[5]! + oy; box[2] = (st >> 12) + inn.a.d * 256; box[3] = B[6]!; } else { box[0] = B[0]! + ox; box[1] = B[1]! + oy; box[2] = B[2]! - B[0]!; box[3] = B[3]! - B[1]!; }
    if (g) { const k = (j << 6) + hn[j]!++; held[k] = r; hv.set(box, k * 6); hv[k * 6 + 4] = +!(st & 32); hv[k * 6 + 5] = tx ? st >> 12 : -1; }
    else put(r, !(st & 32), tx ? st >> 12 : -1);
    // A text is what a browser's find looks through; what is pressed is named beside its text, which stays out of it.
    if (r.h !== hash) { r.h = hash; if (tx) e.textContent = inn.nm(no); else e.ariaLabel = inn.nm(no); }
    if (r.s !== set) {
      const level = (st >> 8) & 7;
      r.s = set; e.inert = !!(st & 64); (e as HTMLButtonElement).disabled = !!(st & 1); e.ariaHidden = st & 2048 ? "true" : null;
      e.role = level ? "heading" : st & 128 ? "slider" : st & 8 ? "switch" : null; e.ariaLevel = level ? "" + level : null;
      e.ariaChecked = st & 8 ? "" + !!(st & 16) : null; e.ariaCurrent = st & 2 ? "true" : null;
    }
    if (st & 128 && e.ariaValueNow !== "" + B[4]) { e.ariaValueNow = "" + B[4]; e.ariaValueMin = "" + B[5]; e.ariaValueMax = "" + B[6]; }
  };
  const gone = (r: Rec, key: number) => { if (r.t !== pass && r.m) { r.e.remove(); recs.delete(key); if (key === ui.focusedId) ui.focusedId = 0; } };
  const mirror = () => {
    due = texts = asked = 0; pass++; tail.fill(null); cnt.fill(0); nest(1); inn.sem(see); recs.forEach(gone);
    for (let j = 0; j < 16; j++) { fill(j); for (let g = gr[j], i = g ? g.length : 0; i-- > (cnt[j + 1]! + 63) >> 6; ) g![i]!.e.remove(); }
    for (const r of lays) if (r && r.t !== pass) r.e.remove();
    nest(1); pin();
    if (inn.sy) { live.textContent = inn.sy; inn.sy = ""; }
    // The Ui's focus becomes the page's. A node the app moved it to (ui.focusedId = id) that can't take it yet (not
    // drawn, still under a closing sheet) gets it as soon as it can; the covered node it left takes nothing with it.
    const f = recs.get(ui.focusedId);
    if (f?.m && document.activeElement !== f.e) f.e.focus({ preventScroll: true });
  };
  // The cursor says what a press would do (ui.cursor): a hand over what can be pressed, an open one over what can be
  // dragged, an I-beam over text that can be selected, and over a text field pinned to the node under the pointer.
  const look = () => {
    let c = ui.cursor;
    for (let i = 0; i < pins.length; i++) if (pins[i]!.i === ui.hoveredId && pins[i]!.e.matches(":read-write")) c = "text";
    if (c !== cur) canvas.style.cursor = cur = c;
  };
  // Moves each pinned element onto its node's box, every frame, in the scroll container the mirror last found it in:
  // whose own element is then put where the frame has that container first (nest(), which the mirror's passes do else).
  const pin = () => {
    for (let i = 0, fresh = 0; i < pins.length; i++) {
      const r = pins[i]!, j = r.p, on = ui.hitRect(r.i, box);
      if (on && j >= 0) { if (!fresh++) { nest(); ui.hitRect(r.i, box); } box[0]! += org[2 * j]!; box[1]! += org[2 * j + 1]!; }
      put(r, on);
    }
  };
  // The selection's menu: Copy and Select all, as buttons of the page, so that the browser takes a press on Copy for
  // the user's. Over a selection a finger made it comes up once the finger is lifted: above the first handle, below
  // the last where there is no room, where it was while neither shows, and not while something covers one. A right
  // click on a selection puts it there (`ms` 1), Copy and Share put it away (2), and the next press starts over.
  const menu = root.appendChild(document.createElement("div"));
  let ms = 0, mx = 0, my = 0;
  ["Copy", "Select all", "Share"].slice(0, "share" in navigator && matchMedia("(pointer: coarse)").matches ? 3 : 2).forEach((name, i) => {
    const b = menu.appendChild(document.createElement("button"));
    b.textContent = opts.menu?.[i] ?? name; b.style.cssText = "border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:12px 16px" + (i ? ";border-left:1px solid #fff3" : "");
    // A page without navigator.clipboard (plain http, some in-app browsers) copies the old way, through the copy event below.
    b.onclick = () => {
      if (i === 1) return ui.selectAll();
      if (i) void navigator.share({ text: ui.selectedText() }).catch(() => 0); else if (navigator.clipboard) void navigator.clipboard.writeText(ui.selectedText()); else document.execCommand("copy");
      ms = 2; inv();
    };
  });
  // The find bar. A browser's own finds in the mirror what is text of its own there, not a button's label nor
  // what runs from one text into the next, so unless the `find` option is false Ctrl/Cmd+F opens this one instead,
  // every time (once more, it selects what was typed into it): each place is found by ui.find(), which selects
  // it. Enter goes to the next and Shift+Enter back, as do the keys a browser has for that, Ctrl/Cmd+G and F3,
  // which would bring its own bar up; Escape shuts it. While it is open the selection is its place, and brings
  // no menu up.
  const bar = root.appendChild(document.createElement("div")), ask = bar.appendChild(document.createElement("input")), told = bar.appendChild(document.createElement("span"));
  const seek = (step: number) => { const n = ui.find(ask.value, step); told.textContent = ask.value ? n ? inn.B[31] + " of " + n : "Not found" : ""; };
  const shut = () => { ask.blur(); bar.hidden = true; };
  ["Previous", "Next", "Close"].forEach((name, i) => {
    const b = bar.appendChild(document.createElement("button"));
    b.textContent = "‹›×"[i]!; b.ariaLabel = name; b.style.cssText = "border:0;background:none;color:inherit;font:inherit;cursor:pointer;padding:4px 10px"; b.onclick = () => i > 1 ? shut() : seek(i * 2 - 1);
  });
  ask.ariaLabel = ask.placeholder = "Find"; ask.oninput = () => seek(0); told.role = "status";
  ask.onkeydown = e => { if (e.key === "Enter") seek(e.shiftKey ? -1 : 1); else if (e.key === "Escape") shut(); };
  // A finger that drags an end of the selection, or rests on a word, covers it: a lens above shows what is under
  // it half as large again, from the canvas's own pixels right after the frame. The end is the one nearer the finger.
  const lens = root.appendChild(document.createElement("canvas")), lc = lens.getContext("2d")!;
  const zoom = () => {
    const B = inn.B, held = inn.th > 0 && tid >= 0 && inn.dg === -2 && inn.dm > 0, x = held ? B[9]! - B[28]! : 0, y = held ? B[10]! - B[29]! : 0;
    const e = held && B[27]! > 0 && (B[24]! <= 0 || Math.abs(x - B[25]!) + Math.abs(y - B[26]!) < Math.abs(x - B[22]!) + Math.abs(y - B[23]!)) ? 25 : 22, on = held && B[e + 2]! > 0;
    // Shown and hidden by its own style, like the menu: a page's rule for its canvas (display: block) would undo the attribute.
    if (lens.hidden === on) lens.style.display = (lens.hidden = !on) ? "none" : "block";
    if (!on) return;
    const w = 132, h = 44, sw = w / 1.5, sh = h / 1.5, ex = B[e]!, ey = B[e + 1]! + B[e + 2]! / 2;
    if (lens.width !== Math.round(w * dpr)) { lens.width = w * dpr; lens.height = h * dpr; }
    lc.drawImage(canvas, Math.max(0, Math.min(vw - sw, ex - sw / 2)) * dpr, Math.max(0, Math.min(vh - sh, ey - sh / 2)) * dpr, sw * dpr, sh * dpr, 0, 0, lens.width, lens.height);
    lens.style.left = Math.max(4, Math.min(vw - w - 4, ex - w / 2)) + "px"; lens.style.top = Math.max(4, Math.min(ey, B[10]!) - h - 36) + "px";
  };
  const tip = () => {
    const B = inn.B, on = ms < 2 && ui.hasSelection && (ms > 0 || (bar.hidden && inn.th > 0 && tid < 0 && B[24]! >= 0 && B[27]! >= 0));
    if (menu.hidden === on) menu.style.display = (menu.hidden = !on) ? "none" : "";
    if (!on || !(ms || B[24] || B[27])) return;
    const a = B[24]!, z = B[27]!, w = menu.offsetWidth, h = menu.offsetHeight, x = ms ? mx : ((a ? B[22]! : B[25]!) + (z ? B[25]! : B[22]!) - w) / 2;
    const y = ms ? my : a && B[23]! > h + 24 ? B[23]! - h - 20 : z ? B[26]! + z + 20 : B[23]! + a + 8;
    menu.style.left = Math.max(4, Math.min(vw - w - 4, x)) + "px"; menu.style.top = Math.max(4, Math.min(vh - h - 4, y)) + "px";
  };
  const sync = () => {
    dpr = devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect(), f = (k: "width" | "height") => { const p = Math.round(r[k] * dpr) || 1; if (canvas[k] !== p) canvas[k] = p; return p / dpr; };
    vw = f("width"); vh = f("height");
    // No larger than the canvas, and cut there: a text lies where it is drawn, also where a clip cut it, and would
    // make the page larger otherwise. Presses go through it, to the canvas.
    root.style.cssText = `position:absolute;left:${canvas.offsetLeft}px;top:${canvas.offsetTop}px;width:${vw}px;height:${vh}px;overflow:clip;pointer-events:none;-webkit-text-size-adjust:none;text-size-adjust:none`;
  };
  const renderNow = () => {
    // Also runs outside requestAnimationFrame (a click draws at once): the frame that was asked for is then
    // called off, or every such click would leave one more chain of frames running while something animates.
    cancelAnimationFrame(raf); raf = 0; if (!dirty || dead) return; dirty = 0; clearTimeout(wake);
    const t0 = P.now(), q = ui.frame(vw, vh, dpr, draw, t0);
    ren.render(vw, vh, dpr, opts.clearColor);
    // A selection dragged to the top or the bottom edge scrolls on into what is beyond it.
    if (inn.dg === -2 && inn.dm) { const py = inn.B[10]!, far = py < 40 ? py - 40 : py > vh - 40 ? py - vh + 40 : 0; if (far && (ui.wheel(inn.B[9]!, py, far / 3) || onWheel?.(0, far / 3, 0))) inv(); }
    // Keep drawing while anything is in motion; otherwise come back when draw asked to (animate(ms)).
    if (ui.animating) inv(); else if (inn.B[16]) wake = window.setTimeout(inv, inn.B[16] - t0);
    look(); pin(); tip(); zoom();
    // The mirror follows a tenth of a second after the last frame. A pass goes through all that is drawn, which a
    // long text would feel with each tenth of a second of an animation, of a search being typed, of a scroll: so
    // while frames keep coming it waits, up to a second, and for as long as something is held or scrolled by the
    // user (in the middle of a fling a pass is a frame or two lost on a phone). What a click or a key has changed
    // does not wait (`asked` -1), so a screen reader says so at once, nor a focus the app has moved, nor what it said.
    // (Counted in whole milliseconds: what runs once a frame is long in the browser's first compiler, where each fraction is allocated.)
    const to = ui.focusedId && recs.get(ui.focusedId)?.e, ti = t0 | 0;
    if (!inn.sy && (!ui.focusedId || document.activeElement === to) && (fr || tid >= 0 || inn.d || ti - rolled < 200 || ti - (asked ||= ti) < 900)) { clearTimeout(due); due = 0; }
    due ||= window.setTimeout(mirror, 100);
    onFrame?.(P.now() - t0, q);
  };
  const inv = inn.Z = () => { if (!dead) { dirty = 1; raf ||= requestAnimationFrame(renderNow); } };
  // A phone takes the GPU device from a page left in the background, and a GPU process can crash: without a new
  // device the canvas would stay frozen until a reload. Try again every second until there is one.
  const heal = (r: Renderer): void => {
    r.lost.then(async () => {
      while (!dead) try { heal(ren = await createRenderer(canvas, ui, opts.api)); return ink(8); } catch { await new Promise(f => setTimeout(f, 1000)); }
    });
  };
  // The canvas the glyphs are drawn on goes with the GPU process, and comes back some time after it, not always
  // with an event: draw them again, and look, until they are there.
  const ink = (tries: number): void => {
    const a = inn.a, c = a.cv?.getContext("2d");
    if (dead || !c) return;
    a.rb(a.d); inn.V++; inv();
    if (tries && !c.getImageData(0, 0, 256, 64).data.some(v => v > 0 && v < 255)) setTimeout(ink, 500, tries - 1);
  };
  heal(ren);
  const ac = new AbortController(), s = ac.signal;
  const on = <E extends Event>(k: string, f: (e: E) => void, t: EventTarget = canvas, p?: boolean) => t.addEventListener(k, f as EventListener, { signal: s, passive: !p });
  // The canvas takes every gesture itself. Unless its CSS already says how touches are handled, the browser must
  // not pan, zoom, select or show a callout: left to, it takes the touch away after a few pixels and no drag,
  // scroll or hold works.
  if (getComputedStyle(canvas).touchAction === "auto") {
    Object.assign(canvas.style, { touchAction: "none", userSelect: "none", webkitUserSelect: "none", webkitTouchCallout: "none", webkitTapHighlightColor: "transparent" });
  }
  let tid = -1, tx = 0, ty = 0, tdr = 0, tt = 0, tn = 0, vx = 0, vy = 0, fr = 0, ft = 0, hold = 0;
  // A finger has rested on a node that asked for a hold (ui.drag(id, ms), ui.toggle()): its drag or sweep begins.
  const lift = () => { hold = tn = 0; if (inn.lf(true)) inv(); };
  // Momentum after a touch drag: px/ms decaying by 0.4% per ms, through the same path as the drag, until it stops.
  const fling = (t: number) => {
    const dt = t - ft, k = .996 ** dt, dx = (vx *= k) * dt, dy = (vy *= k) * dt; ft = t; fr = 0;
    if (vx * vx + vy * vy > .0025 && (ui.wheel(tx, ty, dy) || onWheel?.(dx, dy, ui.hitTest(tx, ty)))) {
      dirty = 1; renderNow(); fr = requestAnimationFrame(fling);
    }
  };
  for (const k of "move down up leave cancel".split(" ")) on<PointerEvent>("pointer" + k, e => {
    if (onPointer?.(e, ui)) return inv();
    const t = e.type[7], d = t === "d", touch = e.pointerType === "touch", ts = e.timeStamp, page = getSelection();
    // What the page has selected in the mirror (a browser leaves its find's last match so) goes with a press, as
    // on a page.
    if (d && root.contains(page?.anchorNode ?? null)) page!.removeAllRanges();
    // Under a finger a selection has its handles and its menu, which is away while the finger is down. A press
    // anywhere starts the menu over.
    if (inn.th !== (inn.th = +touch) || (d && ms)) { ms = 0; inv(); } else if (touch && t !== "m" && ui.hasSelection) inv();
    // One finger at a time: a second finger (a pinch) never presses what is under it.
    if (touch) {
      if (d && (tid < 0 || e.isPrimary)) {
        // Taps are counted here (a second one selects a word, a third the text): only Chrome counts a finger's for the page.
        tn = !fr && ts - tt < 400 && (tx - e.offsetX) ** 2 + (ty - e.offsetY) ** 2 < 900 ? tn + 1 : +!fr;
        tid = e.pointerId; tx = e.offsetX; ty = e.offsetY; tt = ts; vx = vy = 0; tdr = fr ? 1 : 0;
        // A finger landing on a fling stops it and drags on, pressing nothing, like native scrolling: unless it
        // lands on the thumb, which it then holds.
        if (fr) { cancelAnimationFrame(fr); fr = 0; ui.pointer(tx, ty, true); if (inn.dg !== -3) { ui.pointer(-1, -1, false); return; } inn.lf(); tdr = 0; }
      }
      else if (e.pointerId !== tid) return;
      else if (t === "m") {
        const dx = tx - e.offsetX, dy = ty - e.offsetY;
        // Past 6 px the touch scrolls, unless it began on something dragged or swept (ui.drag(), ui.toggle()).
        // One of those that asked for a hold has it cut short by a swipe that could not be a scroll: sideways
        // (touch scrolls up and down), or where nothing under the finger can scroll. Text always waits for the rest.
        if (!tdr && (!inn.dg || hold) && dx * dx + dy * dy > 36) {
          clearTimeout(hold);
          if (hold && !onWheel && !(inn.dh & 0x40000) && (dx * dx > dy * dy || !inn.cs())) { hold = 0; inn.lf(); }
          else { hold = tn = 0; tdr = 1; if (ui.pointer(-1, -1, false)) inv(); }
        }
        if (hold) return;
        if (tdr) {
          const dt = ts - tt; tt = ts;
          if (dt > 0) { vx = vx * .2 + dx / dt * .8; vy = vy * .2 + dy / dt * .8; }
          tx = e.offsetX; ty = e.offsetY; if (ui.wheel(tx, ty, dy) || onWheel?.(dx, dy, ui.hitTest(tx, ty))) inv(); return;
        }
      } else if (t === "u" || t === "c") {
        const wasDrag = tdr; tid = -1; tdr = 0; clearTimeout(hold); hold = 0;
        // Fling if the finger was still moving when lifted.
        if (wasDrag && t === "u" && ts - tt < 50) { ft = ts; fr = requestAnimationFrame(fling); }
        if (wasDrag || t === "c") { if (ui.pointer(-1, -1, false)) inv(); return; }
      }
    }
    if (t === "l" || t === "c") { if (ui.pointer(-1, -1, false)) inv(); }
    else if (t === "m" || !e.button) {
      if (d) canvas.setPointerCapture(e.pointerId);
      if (ui.pointer(e.offsetX, e.offsetY, d || (t === "m" && !!(e.buttons & 1)), d && e.shiftKey)) t === "u" && ui.clickedId ? (dirty = 1, asked = -1, renderNow()) : inv();
      else if (!touch) look();
      if (touch && d && inn.dh & 0xffff) hold = window.setTimeout(lift, inn.dh & 0xffff);
      if (inn.dg === -3) tn = 0;   // on the thumb of what scrolls: no tap to count, whose second would select a word
      // A lifted finger hovers nothing, so hover styles don't stick after a tap.
      if (touch && t === "u" && (ui.pointer(-1, -1, false) || (tn > 1 && (ui.hitTest(e.offsetX, e.offsetY), inn.su(tn > 2 ? 2 : 1))))) inv();
    }
  });
  // A finger resting on the canvas is a hold (a lift, a sweep), never the browser's long-press menu. A right click on
  // a selection gets the selection's menu in the browser's place.
  on<MouseEvent>("contextmenu", e => { if (tid < 0 && ui.hasSelection) { ms = 1; mx = e.offsetX; my = e.offsetY; inv(); } if (tid >= 0 || ms === 1) e.preventDefault(); }, canvas, true);
  // deltaMode 1/2 (lines/pages, e.g. Firefox) count 32 px per unit, so one notch moves ~3 rows everywhere.
  on<WheelEvent>("wheel", e => {
    const k = e.deltaMode ? 32 : 1, dy = e.deltaY * k;
    if (ui.wheel(e.offsetX, e.offsetY, dy) || onWheel?.(e.deltaX * k, dy, ui.hoveredId, e)) { e.preventDefault(); rolled = P.now() | 0; inv(); }
  }, canvas, true);
  // Text selected on the canvas is the page's selection as far as the keyboard goes: a second and a third press
  // select the word and the whole text (and dragged on, more of those), Ctrl/Cmd+A everything, and Ctrl/Cmd+C
  // copies it. Not while typing into an element of the page, which has a selection of its own.
  // Typing is where the focus is: a copy event may still name a field that was left with its caret in it.
  const typing = () => { const el = document.activeElement as HTMLElement | null, t = el?.tagName; return t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || !!el?.isContentEditable; };
  on<MouseEvent>("mousedown", e => { if (e.detail > 1 && !e.button && !inn.th && (ui.hitTest(e.offsetX, e.offsetY), inn.su(e.detail > 2 ? 2 : 1))) inv(); });
  on<ClipboardEvent>("copy", e => { const text = typing() ? "" : ui.selectedText(); if (text) { e.clipboardData?.setData("text/plain", text); e.preventDefault(); } }, document, true);
  // What onKeyDown leaves of Page Up, Page Down, Home and End scrolls what scrolls itself: under the pointer, or with
  // the keyboard on a node and the pointer away, in the middle of the canvas.
  on<KeyboardEvent>("keydown", e => {
    const k = e.key, B = inn.B, over = B[9]! >= 0, dy = (k === "PageDown" ? .9 : k === "PageUp" ? -.9 : k === "End" ? 1e5 : k === "Home" ? -1e5 : 0) * vh;
    if (ms === 1) { ms = 0; inv(); }
    const cmd = e.ctrlKey || e.metaKey, again = k === "F3" || (cmd && (k === "g" || k === "G"));
    if (opts.find !== false && (again || (cmd && k === "f"))) { bar.hidden = false; ask.focus(); if (again) seek(e.shiftKey ? -1 : 1); else ask.select(); e.preventDefault(); }
    if (typing()) return;
    if (cmd && k === "a") { ui.selectAll(); e.preventDefault(); }
    if (onKeyDown?.(e, ui)) { e.preventDefault(); asked = -1; inv(); }
    else if (dy && (over || ui.focusedId) && (ui.wheel(over ? B[9]! : vw / 2, over ? B[10]! : vh / 2, dy) || onWheel?.(0, dy, ui.hoveredId))) { e.preventDefault(); rolled = P.now() | 0; inv(); }
  }, self, true);
  const own = (e: Event) => +((e.target as HTMLElement).dataset.k ?? 0);
  on<Event>("click", e => { if (own(e) > 0 && (e.target as HTMLElement).role !== "slider") { asked = -1; ui.click(own(e)); } }, root);
  on<Event>("focusin", e => { ui.focusedId = own(e) > 0 ? own(e) : 0; }, root);
  on<Event>("focusout", e => { if (ui.focusedId === own(e)) ui.focusedId = 0; }, root);
  const calm = matchMedia("(prefers-reduced-motion: reduce)"), still = () => { ui.still = calm.matches; };
  on<Event>("change", still, calm); still();
  if (inn.a.cv) on<Event>("contextrestored", () => ink(8), inn.a.cv);
  // A page coming back to the foreground draws once: a phone may have dropped what the canvas showed.
  on<Event>("visibilitychange", () => { if (!document.hidden) inv(); }, document);
  const ro = new ResizeObserver(() => { sync(); inv(); });
  menu.style.cssText = "position:absolute;left:4px;top:4px;white-space:nowrap;background:#26272b;color:#fff;font:15px system-ui;border-radius:10px;box-shadow:0 4px 16px #0006;overflow:hidden;user-select:none;-webkit-user-select:none;touch-action:manipulation;pointer-events:auto;display:none";
  bar.style.cssText = "position:absolute;right:8px;top:8px;pointer-events:auto;padding:4px 4px 4px 8px;white-space:nowrap;background:#26272b;color:#fff;font:14px system-ui;border-radius:10px;box-shadow:0 4px 16px #0006";
  ask.style.cssText = "width:150px;margin-right:8px;padding:5px 8px;border:1px solid #fff3;border-radius:6px;background:#0003;color:inherit;font:inherit;outline:0"; told.style.cssText = "opacity:.7;font-variant-numeric:tabular-nums";
  menu.hidden = bar.hidden = lens.hidden = true; menu.onmousedown = e => e.preventDefault(); lens.ariaHidden = "true";
  lens.style.cssText = "position:absolute;left:0;top:0;width:132px;height:44px;border-radius:22px;border:1px solid #fff4;box-shadow:0 4px 16px #0006;pointer-events:none;display:none";
  live.ariaLive = "polite"; live.style.cssText = unseen; canvas.after(root); ro.observe(canvas); sync(); inn.z(dpr); renderNow();
  return {
    ui, invalidate: inv, get api() { return ren.api; },
    pin(e, i) { pins.push(rec(i, e, "", 0)); root.append(e); e.style.pointerEvents = "auto"; pin(); },
    destroy() { if (dead) return; dead = 1; if (inn.Z === inv) inn.Z = null; clearTimeout(wake); clearTimeout(hold); clearTimeout(due); cancelAnimationFrame(raf); cancelAnimationFrame(fr); ro.disconnect(); ac.abort(); ren.destroy(); root.remove(); },
  };
}
