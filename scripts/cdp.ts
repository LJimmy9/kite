// A minimal Chrome DevTools Protocol client (no dependencies): the same client drives a browser page and a Node
// process started with --inspect, since both speak CDP over a WebSocket.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

type Json = Record<string, unknown>;
export interface Cdp {
  /** Sends a command and resolves with its result; rejects with the protocol's error message. */
  send<T = Json>(method: string, params?: Json): Promise<T>;
  /** Calls `handler` for every `event` (e.g. "Runtime.consoleAPICalled"). */
  on(event: string, handler: (params: Json) => void): void;
  close(): void;
}

/** Opens a CDP session on a WebSocket debugger URL. */
export function connect(wsUrl: string): Promise<Cdp> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const pending = new Map<number, { ok: (v: never) => void; fail: (e: Error) => void }>();
    const handlers = new Map<string, ((params: Json) => void)[]>();
    let nextId = 1;
    ws.addEventListener("error", () => reject(Error(`CDP: cannot connect to ${wsUrl}`)));
    ws.addEventListener("close", () => { for (const p of pending.values()) p.fail(Error("CDP: connection closed")); pending.clear(); });
    ws.addEventListener("message", (e) => {
      const msg = JSON.parse(String(e.data)) as { id?: number; method?: string; params?: Json; result?: Json; error?: { message: string } };
      if (msg.id !== undefined) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p?.fail(Error(`CDP: ${msg.error.message}`)); else p?.ok(msg.result as never);
      } else if (msg.method) for (const h of handlers.get(msg.method) ?? []) h(msg.params ?? {});
    });
    ws.addEventListener("open", () => resolve({
      send: (method, params = {}) => new Promise((ok, fail) => { const id = nextId++; pending.set(id, { ok, fail }); ws.send(JSON.stringify({ id, method, params })); }),
      on: (event, handler) => { const list = handlers.get(event) ?? []; list.push(handler); handlers.set(event, list); },
      close: () => ws.close(),
    }));
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Polls `http://127.0.0.1:port/json…` until the debugger answers. */
async function debuggerTargets(port: number, path: string, tries = 100): Promise<unknown> {
  for (let i = 0; i < tries; i++) {
    try { const res = await fetch(`http://127.0.0.1:${port}${path}`); if (res.ok) return await res.json(); } catch { /* not up yet */ }
    await sleep(100);
  }
  throw Error(`CDP: nothing answered on port ${port}`);
}

export interface Browser { readonly page: Cdp; readonly process: ChildProcess; close(): Promise<void> }
const CHROME = process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/**
 * Starts Chrome with its own throwaway profile and connects to its first page. Headless by default
 * (`headless: false` opens a window); WebGPU is enabled either way. `args` are more Chrome flags, e.g.
 * `--js-flags=--allow-natives-syntax`.
 */
export async function launchChrome(options: { port?: number; width?: number; height?: number; headless?: boolean; profileDir: string; scale?: number; args?: string[] }): Promise<Browser> {
  const { port = 9333, width = 1100, height = 760, headless = true, profileDir, scale = 2, args = [] } = options;
  mkdirSync(profileDir, { recursive: true });
  const child = spawn(CHROME, [
    ...(headless ? ["--headless=new"] : []),
    `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, `--window-size=${width},${height}`,
    `--force-device-scale-factor=${scale}`, "--enable-unsafe-webgpu", "--enable-features=WebGPU", "--no-first-run",
    "--no-default-browser-check", "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows", "--disable-background-networking", "--disable-component-update",
    "--disable-sync", "--no-pings", ...args, "about:blank",
  ], { stdio: "ignore" });
  const targets = (await debuggerTargets(port, "/json/list")) as { type: string; webSocketDebuggerUrl: string }[];
  const target = targets.find((t) => t.type === "page");
  if (!target) throw Error("CDP: Chrome has no page target");
  const page = await connect(target.webSocketDebuggerUrl);
  await Promise.all([page.send("Page.enable"), page.send("Runtime.enable")]);
  return {
    page, process: child,
    async close() { page.close(); child.kill(); await sleep(200); },
  };
}

/** Connects to a Node process started with `--inspect=port` (or `--inspect-brk`). */
export async function connectNode(port: number): Promise<Cdp> {
  const targets = (await debuggerTargets(port, "/json/list")) as { webSocketDebuggerUrl: string }[];
  return connect(targets[0]!.webSocketDebuggerUrl);
}

/** Evaluates `expression` in the page (awaiting promises) and returns its value; throws what the page threw. */
export async function evaluate<T>(cdp: Cdp, expression: string): Promise<T> {
  const r = await cdp.send<{ result: { value: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>(
    "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw Error(`page threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}

export async function navigate(page: Cdp, url: string): Promise<void> {
  const loaded = new Promise<void>((resolve) => page.on("Page.loadEventFired", () => resolve()));
  await page.send("Page.navigate", { url });
  await loaded;
}

export async function screenshot(page: Cdp, file: string): Promise<void> {
  const { data } = await page.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(data, "base64"));
}

/** Moves, presses or releases the mouse at CSS pixel (x, y); `count` 2 is a double click's press or release. */
export function mouse(page: Cdp, type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, y: number, held = type === "mouseMoved" ? 0 : 1, count = 1): Promise<Json> {
  return page.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" && !held ? "none" : "left", buttons: type === "mouseReleased" ? 0 : held, clickCount: type === "mouseMoved" ? 0 : count });
}
export async function click(page: Cdp, x: number, y: number): Promise<void> {
  await mouse(page, "mouseMoved", x, y); await mouse(page, "mousePressed", x, y); await mouse(page, "mouseReleased", x, y);
}
export const wheel = (page: Cdp, x: number, y: number, deltaY: number, deltaX = 0): Promise<Json> =>
  page.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX, deltaY });

/** A function that allocated during a heap sample: `at` is its name, file and line; `via` the calls that led to it. */
export interface AllocSite { fn: string; file: string; at: string; bytes: number; via: string }
/** Samples every allocation made while `during` runs (objects a GC has collected since too): the functions that allocated, largest first. */
export async function sampleHeap(cdp: Cdp, samplingInterval: number, during: () => Promise<unknown>): Promise<AllocSite[]> {
  type Node = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children?: Node[] };
  await cdp.send("HeapProfiler.enable");
  await cdp.send("HeapProfiler.startSampling", { samplingInterval, includeObjectsCollectedByMinorGC: true, includeObjectsCollectedByMajorGC: true });
  await during();
  const { profile } = await cdp.send<{ profile: { head: Node } }>("HeapProfiler.stopSampling"), sites = new Map<string, AllocSite>();
  (function walk(n: Node, path: string[]): void {
    const f = n.callFrame, file = f.url.replace(/^.*\//, "").replace(/[?#].*/, ""), at = `${f.functionName || "(anonymous)"} ${file}:${f.lineNumber + 1}`, here = [...path, at];
    if (n.selfSize) { const s = sites.get(at) ?? { fn: f.functionName, file, at, bytes: 0, via: here.slice(-4).join(" > ") }; s.bytes += n.selfSize; sites.set(at, s); }
    for (const c of n.children ?? []) walk(c, here);
  })(profile.head, []);
  return [...sites.values()].sort((a, b) => b.bytes - a.bytes);
}

/** Collects console messages and uncaught errors from the page as text lines. */
export function captureConsole(page: Cdp): string[] {
  const lines: string[] = [];
  page.on("Runtime.consoleAPICalled", (p) => {
    const args = (p.args as { value?: unknown; description?: string }[]).map((a) => a.value ?? a.description ?? "").join(" ");
    lines.push(`[${String(p.type)}] ${args}`);
  });
  page.on("Runtime.exceptionThrown", (p) => {
    const d = p.exceptionDetails as { text: string; exception?: { description?: string } };
    lines.push(`[exception] ${d.exception?.description ?? d.text}`);
  });
  return lines;
}

export { sleep };
