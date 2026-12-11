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

export interface Renderer {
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
   * Keys pressed outside text inputs; return true to redraw. Keys typed into an `<input>`, `<textarea>`, `<select>`
   * or contenteditable element never arrive here; listen on `window` yourself for shortcuts that must work there.
   */
  readonly onKeyDown?: (e: KeyboardEvent) => boolean;
  /** `"webgl2"` draws with WebGL2 even where the browser has WebGPU (to see or test the fallback). Left out, WebGPU is used wherever there is one. */
  readonly api?: Renderer["api"];
}
/** Ui options, or a `ui` you created yourself (so code outside draw can use it). */
export type MountOptions = MountHooks & (UiOptions | { readonly ui: Ui });
/** A mounted app. Call invalidate() (or `ui.invalidate()`) after changing state outside draw (network data, timers) to redraw once. */
export interface MountedApp {
  readonly ui: Ui; invalidate(): void; destroy(): void;
  /** What is drawing: WebGPU, or WebGL2 where the browser has no WebGPU. */
  readonly api: Renderer["api"];
  /**
   * Keeps a DOM element (a native `<input>`, say) over interactive node `id`: after every frame it is moved and
   * sized to the node's visible box, and hidden while the node isn't drawn. Give the element `position: absolute`
   * in the canvas's offset parent.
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
  let qB = -1, by = new Uint8Array(0), uArr = new Float32Array(4), upV = 0, lc = -1, lcc = 0;
  return {
    api: "webgl2",
    // Lost, the context can do nothing until the browser gives it back: that is when to make the renderer again.
    lost: new Promise(r => { canvas.addEventListener("webglcontextlost", e => e.preventDefault(), { once: true }); canvas.addEventListener("webglcontextrestored", r, { once: true }); }),
    render(w, h, dpr, cc = 0x0f1117ff) {
      inn.z(dpr);
      if (inn.V !== upV) {
        upV = inn.V;
        if (inn.f.byteLength !== qB) { qB = inn.f.byteLength; gl.bufferData(AB, qB, gl.DYNAMIC_DRAW); by = new Uint8Array(inn.quadBuffer); uArr = new Float32Array(inn.quadBuffer, qB, 4); uArr.fill(0); }
        const a = inn.a;
        if (a.cv) gl.texImage2D(T2, 0, gl.RGBA, a.w, a.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, a.cv);
      }
      const vc = +(w !== uArr[0] || h !== uArr[1] || dpr !== uArr[2]);
      if (vc) { uArr.set([w, h, dpr]); gl.viewport(0, 0, canvas.width, canvas.height); }
      const cn = inn.K;
      if (vc || cn > 1 || lcc !== 1) { lcc = cn; const o = vc ? 0 : 16; gl.bufferSubData(UB, o, by, qB + o, (cn + vc) * 16); }
      const n = ui.quadCount;
      if (n > 0) gl.bufferSubData(AB, 0, by, 0, n * QUAD_BYTES);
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
  let qB = inn.f.byteLength, qBuf = mkB(qB, 0x88), uArr = new Float32Array(inn.quadBuffer, qB, 4);
  uArr.fill(0);   // a second renderer for the same Ui (after a lost device) must send the view size again
  const wb = (b: GB, o: number, s: number, n: number) => q.writeBuffer(b, o, inn.quadBuffer, s, n);
  const clr = [0, 0, 0, 1];
  const att = { view: null as U, clearValue: clr, loadOp: "clear", storeOp: "store" }, pDesc = { colorAttachments: [att] }, cmds: [U] = [null];
  let tex: GT | null = null, bg: U = null, upV = 0, lc = -1, lcc = 0;

  return {
    api: "webgpu", lost: dev.lost,
    render(w, h, dpr, cc = 0x0f1117ff) {
      inn.z(dpr);
      if (inn.V !== upV) {
        upV = inn.V;
        if (inn.f.byteLength !== qB) { qBuf.destroy(); qB = inn.f.byteLength; qBuf = mkB(qB, 0x88); uArr = new Float32Array(inn.quadBuffer, qB, 4); }
        const a = inn.a, sz: [number, number] = [a.w, a.h]; tex?.destroy();
        tex = dev.createTexture({ size: sz, format: "rgba8unorm", usage: 0x16 });
        if (a.cv) q.copyExternalImageToTexture({ source: a.cv }, { texture: tex }, sz);
        bg = dev.createBindGroup({ layout: bgl, entries: [uBuf, qBuf, 0].map((r, binding) => ({ binding, resource: r ? { buffer: r } : tex!.createView() })) });
      }
      const vc = +(w !== uArr[0] || h !== uArr[1] || dpr !== uArr[2]);
      if (vc) uArr.set([w, h, dpr]);
      const cn = inn.K;
      if (vc || cn > 1 || lcc !== 1) { lcc = cn; const o = vc ? 0 : 16; wb(uBuf, o, qB + o, (cn + vc) * 16); }
      const n = ui.quadCount;
      if (n > 0) wb(qBuf, 0, 0, n * QUAD_BYTES);
      if (cc !== lc) for (let i = 4, t = lc = cc; i--; t >>>= 8) clr[i] = (t & 255) / 255;
      att.view = ctx.getCurrentTexture().createView();
      const enc = dev.createCommandEncoder(), pass = enc.beginRenderPass(pDesc);
      if (n > 0) { pass.setPipeline(pipe); pass.setBindGroup(0, bg); pass.draw(4, n); }
      pass.end(); cmds[0] = enc.finish(); q.submit(cmds); att.view = cmds[0] = null;
    },
    destroy() { [tex, uBuf, qBuf].map(x => x?.destroy()); },
  };
}

export async function mount(canvas: HTMLCanvasElement, opts: MountOptions): Promise<MountedApp> {
  const ui = "ui" in opts ? opts.ui : new Ui(opts);
  let ren = await createRenderer(canvas, ui, opts.api);
  const { draw, onFrame, onWheel, onKeyDown, onPointer } = opts, P = performance, inn = ui[UI_INTERNAL];
  const pins: { e: HTMLElement; i: number; b: Float32Array }[] = [], box = new Float32Array(4);
  let vw = 1, vh = 1, dpr = 1, dirty = 1, raf = 0, dead = 0, cur = 0, wake = 0;
  // Moves each pinned element onto its node's box; the DOM is touched only when the box changed.
  const pin = () => {
    for (let i = 0; i < pins.length; i++) {
      const { e, b } = pins[i]!, on = ui.hitRect(pins[i]!.i, box), s = e.style;
      if (e.hidden === on) e.hidden = !on;
      if (on && (box[0] !== b[0] || box[1] !== b[1] || box[2] !== b[2] || box[3] !== b[3])) {
        b.set(box);
        s.left = canvas.offsetLeft + box[0]! + "px"; s.top = canvas.offsetTop + box[1]! + "px"; s.width = box[2] + "px"; s.height = box[3] + "px";
      }
    }
  };
  const sync = () => {
    dpr = devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect(), f = (k: "width" | "height") => { const p = Math.round(r[k] * dpr) || 1; if (canvas[k] !== p) canvas[k] = p; return p / dpr; };
    vw = f("width"); vh = f("height");
  };
  const renderNow = () => {
    // Also runs outside requestAnimationFrame (a click draws at once): the frame that was asked for is then
    // called off, or every such click would leave one more chain of frames running while something animates.
    cancelAnimationFrame(raf); raf = 0; if (!dirty || dead) return; dirty = 0; clearTimeout(wake);
    const t0 = P.now(), q = ui.frame(vw, vh, dpr, draw, t0);
    ren.render(vw, vh, dpr, opts.clearColor);
    // Hover what the frame moved under a still pointer; keep drawing while anything is in motion; otherwise come
    // back when draw asked to (animate(ms)).
    if (inn.h() || ui.animating) inv(); else if (inn.B[16]) wake = window.setTimeout(inv, inn.B[16] - t0);
    const hv = +!!ui.hoveredId;
    if (hv !== cur) canvas.style.cursor = (cur = hv) ? "pointer" : "default";
    pin();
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
  let tid = -1, tx = 0, ty = 0, tdr = 0, tt = 0, vx = 0, vy = 0, fr = 0, ft = 0, hold = 0;
  // A finger has rested on a node that asked for a hold (ui.drag(id, ms), ui.toggle()): its drag or sweep begins.
  const lift = () => { hold = 0; if (inn.lf()) inv(); };
  // Momentum after a touch drag: px/ms decaying by 0.4% per ms, through the same path as the drag, until it stops.
  const fling = (t: number) => {
    const dt = t - ft, k = .996 ** dt, dx = (vx *= k) * dt, dy = (vy *= k) * dt; ft = t; fr = 0;
    if (vx * vx + vy * vy > .0025 && (ui.wheel(tx, ty, dy) || onWheel?.(dx, dy, ui.hitTest(tx, ty)))) {
      dirty = 1; renderNow(); fr = requestAnimationFrame(fling);
    }
  };
  for (const k of "move down up leave cancel".split(" ")) on<PointerEvent>("pointer" + k, e => {
    if (onPointer?.(e, ui)) return inv();
    const t = e.type[7], d = t === "d", touch = e.pointerType === "touch", ts = e.timeStamp;
    // One finger at a time: a second finger (a pinch) never presses what is under it.
    if (touch) {
      if (d && (tid < 0 || e.isPrimary)) {
        tid = e.pointerId; tx = e.offsetX; ty = e.offsetY; tt = ts; vx = vy = 0; tdr = fr ? 1 : 0;
        // A finger landing on a fling stops it and drags on, pressing nothing, like native scrolling.
        if (fr) { cancelAnimationFrame(fr); fr = 0; return; }
      }
      else if (e.pointerId !== tid) return;
      else if (t === "m") {
        const dx = tx - e.offsetX, dy = ty - e.offsetY;
        // Past 6 px the touch scrolls, unless it began on something dragged or swept (ui.drag(), ui.toggle()).
        // One of those that asked for a hold has it cut short by a swipe that could not be a scroll: sideways
        // (touch scrolls up and down), or where nothing under the finger can scroll.
        if (!tdr && (!inn.dg || hold) && dx * dx + dy * dy > 36) {
          clearTimeout(hold);
          if (hold && !onWheel && (dx * dx > dy * dy || !inn.cs())) { hold = 0; inn.lf(); }
          else { hold = 0; tdr = 1; if (ui.pointer(-1, -1, false)) inv(); }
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
      if (ui.pointer(e.offsetX, e.offsetY, d || (t === "m" && !!(e.buttons & 1)))) t === "u" && ui.clickedId ? (dirty = 1, renderNow()) : inv();
      if (touch && d && inn.dh & 0xffff) hold = window.setTimeout(lift, inn.dh & 0xffff);
      // A lifted finger hovers nothing, so hover styles don't stick after a tap.
      if (touch && t === "u" && ui.pointer(-1, -1, false)) inv();
    }
  });
  // A finger resting on the canvas is a hold (a lift, a sweep), never the browser's long-press menu.
  on<Event>("contextmenu", e => { if (tid >= 0) e.preventDefault(); }, canvas, true);
  // deltaMode 1/2 (lines/pages, e.g. Firefox) count 32 px per unit, so one notch moves ~3 rows everywhere.
  on<WheelEvent>("wheel", e => {
    const k = e.deltaMode ? 32 : 1, dy = e.deltaY * k;
    if (ui.wheel(e.offsetX, e.offsetY, dy) || onWheel?.(e.deltaX * k, dy, ui.hoveredId, e)) { e.preventDefault(); inv(); }
  }, canvas, true);
  if (onKeyDown) on<KeyboardEvent>("keydown", e => {
    const el = e.target as HTMLElement | null, t = el?.tagName;
    if (t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || el?.isContentEditable) return;
    if (onKeyDown(e)) inv();
  }, self, true);
  if (inn.a.cv) on<Event>("contextrestored", () => ink(8), inn.a.cv);
  // A page coming back to the foreground draws once: a phone may have dropped what the canvas showed.
  on<Event>("visibilitychange", () => { if (!document.hidden) inv(); }, document);
  const ro = new ResizeObserver(() => { sync(); inv(); });
  ro.observe(canvas); sync(); inn.z(dpr); renderNow();
  return {
    ui, invalidate: inv, get api() { return ren.api; },
    pin(e, i) { pins.push({ e, i, b: new Float32Array(4).fill(-1) }); pin(); },
    destroy() { if (dead) return; dead = 1; if (inn.Z === inv) inn.Z = null; clearTimeout(wake); clearTimeout(hold); cancelAnimationFrame(raf); cancelAnimationFrame(fr); ro.disconnect(); ac.abort(); ren.destroy(); },
  };
}
