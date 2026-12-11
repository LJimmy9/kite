// The CSS subset @kite/compile understands: parse stylesheets, run the cascade for an element whose tag, classes and
// ancestors are known at build time, and map the computed values onto @kite/gpu StyleInput fields. Anything that
// has no GPU equivalent yet is reported as a diagnostic instead of being dropped.
import { parseColor } from "./colors.ts";

export interface Diagnostic { readonly file: string; readonly line: number; readonly col: number; readonly message: string }

/** State a rule applies in: base, :hover, :active, or [aria-selected="true"] / [aria-pressed="true"]. */
type State = 0 | 1 | 2 | 3;
const STATE_NAMES = ["", ":hover", ":active", "[aria-selected]"] as const;

interface Compound { tag: string | null; ids: string[]; classes: string[]; root: boolean }
interface Selector { parts: Compound[]; combs: (">" | " ")[]; spec: number; state: State }
interface Decl { prop: string; value: string; important: boolean; pos: number }
interface Rule { sels: Selector[]; decls: Decl[]; order: number }

export interface Sheet {
  readonly file: string;
  /** 0: the built-in defaults (user agent); 1: author stylesheets. */
  readonly origin: 0 | 1;
  readonly rules: Rule[];
  readonly lines: number[];
}

let ruleOrder = 0;

function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) out.push(i + 1);
  return out;
}

export function diagAt(sheet: Sheet, pos: number, message: string): Diagnostic {
  let lo = 0, hi = sheet.lines.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (sheet.lines[mid]! <= pos) lo = mid; else hi = mid - 1; }
  return { file: sheet.file, line: lo + 1, col: pos - sheet.lines[lo]! + 1, message };
}

// ---------------------------------------------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------------------------------------------

const SIDES = ["top", "right", "bottom", "left"] as const;
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"] as const;

/** Longhands the mapping reads. */
const LONGHANDS = new Set<string>([
  "display", "flex-direction", "flex-grow", "flex-shrink", "flex-basis", "flex-wrap", "width", "height",
  "min-width", "min-height", "max-width", "max-height", "row-gap", "column-gap", "align-items", "justify-content",
  "text-align", "background-color", "color", "overflow-x", "overflow-y", "position", "left", "top", "right", "bottom",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "visibility",
  ...SIDES.map((s) => "padding-" + s), ...SIDES.map((s) => "margin-" + s),
  ...SIDES.flatMap((s) => ["border-" + s + "-width", "border-" + s + "-style", "border-" + s + "-color"]),
  ...CORNERS.map((c) => "border-" + c + "-radius"),
]);
const SHORTHANDS = new Set(["padding", "margin", "border", "border-width", "border-style", "border-color", "border-radius",
  "background", "flex", "gap", "overflow", "flex-flow", ...SIDES.map((s) => "border-" + s)]);
/** Accepted and ignored: they change nothing a canvas UI draws, or only take a value that is already the default. */
const NO_OPS: Readonly<Record<string, RegExp>> = {
  "box-sizing": /./, "cursor": /./, "user-select": /./, "-webkit-user-select": /./, "-webkit-tap-highlight-color": /./,
  "touch-action": /./, "pointer-events": /^auto$/, "-webkit-font-smoothing": /./, "-moz-osx-font-smoothing": /./,
  "text-rendering": /./, "list-style": /^none$/, "list-style-type": /^none$/, "text-decoration": /^none$/,
  "text-decoration-line": /^none$/, "outline": /^(none|0)$/, "outline-style": /^none$/, "outline-width": /^0(px)?$/,
  "white-space": /^(nowrap|pre|normal)$/, "font-variant-numeric": /^(normal|tabular-nums)$/,
  "font-feature-settings": /./, "-webkit-text-size-adjust": /./, "text-size-adjust": /./, "font-synthesis": /./,
};
/** Properties a child takes from its parent when it doesn't set them. */
const INHERITED = new Set(["color", "font-family", "font-size", "font-weight", "font-style", "line-height", "text-align", "visibility"]);

const UNSUPPORTED_HINT: Readonly<Record<string, string>> = {
  "box-shadow": "shadows arrive with the paint extensions", "opacity": "opacity arrives with the paint extensions",
  "transform": "transforms arrive with the paint extensions", "transition": "transitions arrive with the paint extensions",
  "animation": "animations arrive with the paint extensions", "z-index": "draw order decides what is on top: draw it later",
  "background-image": "images and gradients arrive with the paint extensions", "font": "use font-family, font-size and font-weight",
  "grid-template-columns": "grid arrives with the layout extensions", "flex-wrap": "wrapping arrives with the layout extensions",
};

/** Whether `prop` is something the compiler understands (or ignores on purpose). */
function knownProperty(prop: string, value: string): string | null {
  if (prop.startsWith("--") || LONGHANDS.has(prop) || SHORTHANDS.has(prop)) return null;
  const ok = NO_OPS[prop];
  if (ok) return ok.test(value.trim().toLowerCase()) ? null : `\`${prop}: ${value}\` isn't supported (only ${ok.source.replace(/[\^$]/g, "")})`;
  const hint = UNSUPPORTED_HINT[prop];
  return `\`${prop}\` isn't supported yet` + (hint ? `: ${hint}` : "");
}

// ---------------------------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------------------------

/** Splits on `sep` outside parentheses, brackets and quotes. */
function splitTop(s: string, sep: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  let depth = 0, quote = "", start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) { out.push({ text: s.slice(start, i), at: start }); start = i + 1; }
  }
  out.push({ text: s.slice(start), at: start });
  return out;
}

const IDENT = /^-?[_a-zA-Z\u00a0-\uffff][-_a-zA-Z0-9\u00a0-\uffff]*/;
const STATE_ATTR = /^\[\s*aria-(selected|pressed)\s*=\s*(["']?)true\2\s*\]/;

function parseSelector(src: string): Selector | string {
  const parts: Compound[] = [], combs: (">" | " ")[] = [];
  let cur: Compound | null = null, pending: ">" | " " | null = null, state: State = 0, statePart = -1;
  let ids = 0, cls = 0, tags = 0, i = 0;
  const start = (): Compound => {
    if (cur && pending) { parts.push(cur); combs.push(pending); cur = null; }
    pending = null;
    return (cur ??= { tag: null, ids: [], classes: [], root: false });
  };
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; if (cur && !pending) pending = " "; continue; }
    if (c === ">") { if (!cur) return "a selector can't start with `>`"; pending = ">"; i++; continue; }
    if (c === "+" || c === "~") return "sibling combinators (`+`, `~`) aren't supported";
    if (c === ",") return "unexpected `,`";
    const cp = start();
    if (c === "*") { i++; continue; }
    if (c === "." || c === "#") {
      const m = IDENT.exec(src.slice(i + 1));
      if (!m) return `expected a name after \`${c}\``;
      if (c === ".") { cp.classes.push(m[0]); cls++; } else { cp.ids.push(m[0]); ids++; }
      i += 1 + m[0].length; continue;
    }
    if (c === "[") {
      const m = STATE_ATTR.exec(src.slice(i));
      if (!m) return "only `[aria-selected=\"true\"]` and `[aria-pressed=\"true\"]` attribute selectors are supported";
      if (state) return "a selector can have one state (`:hover`, `:active` or `[aria-selected]`)";
      state = 3; statePart = parts.length; cls++; i += m[0].length; continue;
    }
    if (c === ":") {
      if (src[i + 1] === ":") return "pseudo-elements (`::before`, `::after`, …) aren't supported";
      const m = IDENT.exec(src.slice(i + 1));
      if (!m) return "expected a pseudo-class after `:`";
      const name = m[0].toLowerCase();
      i += 1 + m[0].length;
      if (name === "root") { cp.root = true; cls++; continue; }
      if (name === "hover" || name === "active") {
        if (state) return "a selector can have one state (`:hover`, `:active` or `[aria-selected]`)";
        state = name === "hover" ? 1 : 2; statePart = parts.length; cls++; continue;
      }
      if (/^(focus|focus-visible|focus-within|disabled|enabled|checked)$/.test(name)) return `\`:${name}\` arrives with focus and semantics support`;
      if (/^(first|last|nth|only)-/.test(name)) return `\`:${name}\` (structural pseudo-classes) isn't supported yet`;
      return `\`:${name}\` isn't supported`;
    }
    const m = IDENT.exec(src.slice(i));
    if (!m) return `unexpected \`${c}\``;
    if (cp.tag || cp.classes.length || cp.ids.length || cp.root) return `a type selector must come first: \`${m[0]}\``;
    cp.tag = m[0].toLowerCase(); tags++; i += m[0].length;
  }
  if (!cur) return "empty selector";
  if (pending === ">") return "a selector can't end with `>`";
  parts.push(cur);
  if (state && statePart !== parts.length - 1) return `\`${STATE_NAMES[state]}\` must be on the last part of a selector (\`.row:hover .cell\` isn't supported)`;
  return { parts, combs, spec: ids * 1e6 + cls * 1e3 + tags, state };
}

/** Replaces comments with spaces, keeping positions. */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

function skipBlock(text: string, i: number): number {
  let depth = 0;
  for (; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}") { if (--depth <= 0) return i + 1; }
    else if (c === ";" && depth === 0) return i + 1;
  }
  return i;
}

/** Parses a stylesheet. Problems are appended to `diags`; what could be parsed is kept. */
export function parseCss(source: string, file: string, diags: Diagnostic[], origin: 0 | 1 = 1): Sheet {
  const text = stripComments(source);
  const sheet: Sheet = { file, origin, rules: [], lines: lineStarts(source) };
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i]!)) i++;
    if (i >= text.length) break;
    if (text[i] === "@") {
      const name = /^@[-\w]+/.exec(text.slice(i))?.[0] ?? "@";
      const hint = name === "@media" ? ": responsive styles arrive in a later milestone" : name === "@font-face" ? ": list fonts in mount()" : "";
      diags.push(diagAt(sheet, i, `\`${name}\` isn't supported yet${hint}`));
      i = skipBlock(text, i);
      continue;
    }
    const open = text.indexOf("{", i);
    if (open < 0) { diags.push(diagAt(sheet, i, "expected `{`")); break; }
    let close = open + 1, depth = 1, quote = "";
    for (; close < text.length; close++) {
      const c = text[close]!;
      if (quote) { if (c === "\\") close++; else if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "'") quote = c;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) break;
    }
    if (depth) { diags.push(diagAt(sheet, open, "unclosed `{`")); break; }
    const prelude = text.slice(i, open), body = text.slice(open + 1, close);
    const rule: Rule = { sels: [], decls: [], order: ruleOrder++ };
    for (const part of splitTop(prelude, ",")) {
      const sel = parseSelector(part.text.trim());
      if (typeof sel === "string") diags.push(diagAt(sheet, i + part.at + (part.text.length - part.text.trimStart().length), sel));
      else rule.sels.push(sel);
    }
    if (body.includes("{")) diags.push(diagAt(sheet, open + 1 + body.indexOf("{"), "nested rules aren't supported"));
    else {
      for (const part of splitTop(body, ";")) {
        const t = part.text, colon = t.indexOf(":");
        if (!t.trim()) continue;
        const at = open + 1 + part.at + (t.length - t.trimStart().length);
        if (colon < 0) { diags.push(diagAt(sheet, at, `expected \`property: value\`, got \`${t.trim()}\``)); continue; }
        const rawProp = t.slice(0, colon).trim(), prop = rawProp.startsWith("--") ? rawProp : rawProp.toLowerCase();
        let value = t.slice(colon + 1).trim(), important = false;
        const imp = /!\s*important\s*$/i.exec(value);
        if (imp) { important = true; value = value.slice(0, imp.index).trim(); }
        const problem = knownProperty(prop, value);
        if (problem) { diags.push(diagAt(sheet, at, problem)); continue; }
        rule.decls.push({ prop, value, important, pos: at });
      }
    }
    if (rule.sels.length && rule.decls.length) sheet.rules.push(rule);
    i = close + 1;
  }
  return sheet;
}

/** Defaults standing in for a browser's user-agent stylesheet (only what affects kite's drawing). */
export const UA_CSS = `
html { font-family: system-ui, sans-serif; font-size: 16px; color: #000; }
div, section, header, footer, nav, main, article, aside, form, ul, ol, li, p, h1, h2, h3, h4, h5, h6, table, thead, tbody, tfoot, td, th, pre, figure, figcaption, blockquote, dialog { display: block; }
span, strong, b, em, i, code, a, label, small, kbd, samp, abbr, time, mark, s, u, sub, sup, q, cite { display: inline; }
button { display: inline-block; text-align: center; }
tr { display: table-row; }
h1 { font-size: 2em; font-weight: 700; } h2 { font-size: 1.5em; font-weight: 700; } h3 { font-size: 1.17em; font-weight: 700; }
h4 { font-weight: 700; } h5 { font-size: 0.83em; font-weight: 700; } h6 { font-size: 0.67em; font-weight: 700; }
strong, b, th { font-weight: 700; } em, i, cite { font-style: italic; } small { font-size: 0.83em; }
code, pre, kbd, samp { font-family: monospace; }
`;

// ---------------------------------------------------------------------------------------------------------------
// Matching and the cascade
// ---------------------------------------------------------------------------------------------------------------

/** An element as the compiler knows it: its tag, classes, id and parent (null above the html element). */
export interface El {
  readonly tag: string;
  readonly classes: readonly string[];
  readonly id: string | null;
  readonly parent: El | null;
}

export const HTML_EL: El = { tag: "html", classes: [], id: null, parent: null };
export const BODY_EL: El = { tag: "body", classes: [], id: null, parent: HTML_EL };

/** Classes stylesheets put on <html>, <body> or :root: the root classes apps switch at runtime (themes). */
export function rootClasses(sheets: readonly Sheet[]): string[] {
  const out = new Set<string>();
  for (const s of sheets) for (const r of s.rules) for (const sel of r.sels) for (const cp of sel.parts) {
    if (cp.root || cp.tag === "html" || cp.tag === "body") for (const c of cp.classes) out.add(c);
  }
  return [...out];
}

/** The <body> element (with its <html> parent) when the root classes `on` are set on both. */
export function bodyWith(on: readonly string[]): El {
  if (!on.length) return BODY_EL;
  const html: El = { tag: "html", classes: on, id: null, parent: null };
  return { tag: "body", classes: on, id: null, parent: html };
}

function matchCompound(cp: Compound, el: El): boolean {
  if (cp.tag && cp.tag !== el.tag) return false;
  if (cp.root && el.tag !== "html") return false;
  for (const id of cp.ids) if (el.id !== id) return false;
  for (const c of cp.classes) if (!el.classes.includes(c)) return false;
  return true;
}

function matches(sel: Selector, k: number, el: El): boolean {
  if (!matchCompound(sel.parts[k]!, el)) return false;
  if (k === 0) return true;
  if (sel.combs[k - 1] === ">") return !!el.parent && matches(sel, k - 1, el.parent);
  for (let p = el.parent; p; p = p.parent) if (matches(sel, k - 1, p)) return true;
  return false;
}

interface Cand { decl: Decl; prio: number; sheet: Sheet }
/** A computed value and where it came from (for diagnostics). */
export interface Value { readonly v: string; readonly sheet: Sheet | null; readonly pos: number }
export type Computed = ReadonlyMap<string, Value>;

/** Everything a cascade needs: the stylesheets in order and a cache of computed styles. */
export class Cascade {
  readonly sheets: Sheet[];
  private readonly cache = new Map<string, Computed>();
  /** Problems found while computing each cached entry, replayed on every cache hit (so every module reports them). */
  private readonly entryDiags = new Map<string, Diagnostic[]>();
  private readonly recording: Diagnostic[][] = [];
  private sink: { list: Diagnostic[]; seen: Set<string> } = { list: [], seen: new Set() };
  constructor(sheets: readonly Sheet[]) { this.sheets = [...sheets]; }

  /** Problems reported since the last beginModule() (or since construction). */
  get diags(): Diagnostic[] { return this.sink.list; }
  /** Starts collecting problems for one module: each module reports every CSS problem that applies to it. */
  beginModule(): void { this.sink = { list: [], seen: new Set() }; }

  report(sheet: Sheet | null, pos: number, message: string, fallback?: Diagnostic): void {
    const d = sheet ? diagAt(sheet, pos, message) : fallback;
    if (d) this.emit(d);
  }
  private emit(d: Diagnostic): void {
    this.recording[this.recording.length - 1]?.push(d);
    const key = `${d.file}:${d.line}:${d.col}:${d.message}`;
    if (!this.sink.seen.has(key)) { this.sink.seen.add(key); this.sink.list.push(d); }
  }

  private key(el: El | null, state: State): string {
    let k = String(state);
    for (let e = el; e; e = e.parent) k += `/${e.tag}.${e.classes.join(".")}#${e.id ?? ""}`;
    return k;
  }

  /** The computed values of `el` in `state`: longhands, inherited properties and custom properties. */
  compute(el: El, state: State = 0): Computed {
    const key = this.key(el, state);
    const hit = this.cache.get(key);
    if (hit) {
      for (const d of this.entryDiags.get(key) ?? []) this.emit(d);
      return hit;
    }
    const parent = el.parent ? this.compute(el.parent) : null;
    const found: Diagnostic[] = [];
    this.recording.push(found);
    try {
      const out = this.computeNew(el, state, parent);
      this.cache.set(key, out);
      if (found.length) this.entryDiags.set(key, found);
      return out;
    } finally {
      this.recording.pop();
    }
  }

  private computeNew(el: El, state: State, parent: Computed | null): Map<string, Value> {
    const cands: { decl: Decl; sheet: Sheet; prio: number }[] = [];
    for (const sheet of this.sheets) {
      for (const rule of sheet.rules) {
        let spec = -1;
        for (const sel of rule.sels) {
          if ((sel.state === 0 || sel.state === state) && sel.spec > spec && matches(sel, sel.parts.length - 1, el)) spec = sel.spec;
        }
        if (spec < 0) continue;
        for (const decl of rule.decls) {
          // Importance and origin first (author important > UA important > author > UA), then specificity, then order.
          const band = decl.important ? 3 - sheet.origin : sheet.origin;
          cands.push({ decl, sheet, prio: band * 1e15 + spec * 1e5 + rule.order });
        }
      }
    }
    cands.sort((a, b) => a.prio - b.prio);
    const out = new Map<string, Value>();
    // Custom properties first: other values may use them.
    for (const c of cands) if (c.decl.prop.startsWith("--")) out.set(c.decl.prop, { v: c.decl.value, sheet: c.sheet, pos: c.decl.pos });
    if (parent) for (const [k, v] of parent) if (k.startsWith("--") && !out.has(k)) out.set(k, v);
    for (const c of cands) {
      if (c.decl.prop.startsWith("--")) continue;
      const value = this.substitute(c.decl.value, out, c.sheet, c.decl.pos);
      if (value === null) continue;
      for (const [prop, v] of this.expand(c.decl.prop, value, c.sheet, c.decl.pos)) out.set(prop, { v, sheet: c.sheet, pos: c.decl.pos });
    }
    for (const [prop, v] of out) {
      if (v.v === "inherit") { const pv = parent?.get(prop); if (pv) out.set(prop, pv); else out.delete(prop); }
      else if (v.v === "initial" || v.v === "unset" || v.v === "revert") out.delete(prop);
    }
    if (parent) for (const prop of INHERITED) if (!out.has(prop)) { const pv = parent.get(prop); if (pv) out.set(prop, pv); }
    // `color: currentColor` is the inherited colour.
    const col = out.get("color");
    if (col && col.v.trim().toLowerCase() === "currentcolor") { const pv = parent?.get("color"); if (pv) out.set("color", pv); else out.delete("color"); }
    // Font sizes resolve here so children inherit pixels, not ems.
    const fs = out.get("font-size");
    if (fs) {
      const parentPx = parent ? Number(parent.get("font-size")?.v ?? 16) : 16, rootPx = this.rootFontSize();
      const px = fontSizePx(fs.v, parentPx, rootPx);
      if (px === null) { this.report(fs.sheet, fs.pos, `unsupported font-size \`${fs.v}\` (use px, em, rem or %)`); out.delete("font-size"); }
      else out.set("font-size", { v: String(px), sheet: fs.sheet, pos: fs.pos });
    }
    // So do line heights with units (unitless ones stay factors of each element's own font size).
    const lh = out.get("line-height"), lm = lh && /^([\d.]+)(px|em|rem|%)$/.exec(lh.v.trim().toLowerCase());
    if (lh && lm) {
      const n = Number(lm[1]), own = Number(out.get("font-size")?.v ?? 16);
      const px = lm[2] === "px" ? n : lm[2] === "em" ? n * own : lm[2] === "rem" ? n * this.rootFontSize() : (n / 100) * own;
      out.set("line-height", { v: px + "px", sheet: lh.sheet, pos: lh.pos });
    }
    return out;
  }

  private rootPx = 0;
  private readonly inlineNames = new Map<string, string>();
  private readonly inlineDiags = new Map<string, Diagnostic[]>();
  /** Registers inline `style` declarations as a generated class that beats every author rule, and returns it. */
  inlineClass(css: string, file: string): string {
    let name = this.inlineNames.get(css);
    if (!name) {
      name = "__inline" + this.inlineNames.size;
      this.inlineNames.set(css, name);
      const found: Diagnostic[] = [];
      const sheet = parseCss(`.${name}{${css}}`, file + " (style attribute)", found, 1);
      for (const r of sheet.rules) for (const s of r.sels) s.spec = 9e8;
      this.sheets.push(sheet);
      this.inlineDiags.set(name, found);
    }
    for (const d of this.inlineDiags.get(name)!) this.emit(d);
    return name;
  }
  rootFontSize(): number {
    if (!this.rootPx) {
      this.rootPx = 16;
      const v = this.compute(HTML_EL).get("font-size");
      this.rootPx = v ? Number(v.v) : 16;
    }
    return this.rootPx;
  }

  private substitute(value: string, vars: ReadonlyMap<string, Value>, sheet: Sheet, pos: number, depth = 0): string | null {
    if (!value.includes("var(")) return value;
    if (depth > 16) { this.report(sheet, pos, "var() references form a cycle"); return null; }
    let out = "", i = 0;
    while (i < value.length) {
      const at = value.indexOf("var(", i);
      if (at < 0) { out += value.slice(i); break; }
      out += value.slice(i, at);
      let d = 1, j = at + 4;
      for (; j < value.length && d; j++) { if (value[j] === "(") d++; else if (value[j] === ")") d--; }
      const inner = value.slice(at + 4, j - 1), comma = inner.indexOf(",");
      const name = (comma < 0 ? inner : inner.slice(0, comma)).trim(), fallback = comma < 0 ? null : inner.slice(comma + 1).trim();
      const v = vars.get(name);
      const sub = v ? this.substitute(v.v, vars, sheet, pos, depth + 1) : fallback !== null ? this.substitute(fallback, vars, sheet, pos, depth + 1) : null;
      if (sub === null) { this.report(sheet, pos, `\`${name}\` is not defined`); return null; }
      out += sub;
      i = j;
    }
    return out;
  }

  /** Expands a declaration to longhands; reports values it can't split. */
  private expand(prop: string, value: string, sheet: Sheet, pos: number): [string, string][] {
    const words = value.trim().split(/\s+(?![^(]*\))/);
    const four = (prefix: string, suffix: string): [string, string][] | null => {
      if (words.length < 1 || words.length > 4) return null;
      const [t, r = t, b = t, l = r] = words as [string, string?, string?, string?];
      return [[prefix + "top" + suffix, t], [prefix + "right" + suffix, r!], [prefix + "bottom" + suffix, b!], [prefix + "left" + suffix, l!]];
    };
    const bad = (): [string, string][] => { this.report(sheet, pos, `can't read \`${prop}: ${value}\``); return []; };
    switch (prop) {
      case "padding": return four("padding-", "") ?? bad();
      case "margin": return four("margin-", "") ?? bad();
      case "border-width": return four("border-", "-width") ?? bad();
      case "border-style": return four("border-", "-style") ?? bad();
      case "border-color": return four("border-", "-color") ?? bad();
      case "border-radius": {
        if (value.includes("/")) { this.report(sheet, pos, "elliptical corners (`/` in border-radius) aren't supported"); return []; }
        const f = four("", ""); if (!f) return bad();
        return f.map(([, v], k) => ["border-" + CORNERS[k] + "-radius", v]);
      }
      case "border": case "border-top": case "border-right": case "border-bottom": case "border-left": {
        let width = "medium", style = "none", color = "currentcolor";
        for (const w of words) {
          const lw = w.toLowerCase();
          if (/^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(lw)) style = lw;
          else if (/^(thin|medium|thick)$/.test(lw) || /^[\d.]/.test(lw)) width = lw;
          else color = w;
        }
        const sides = prop === "border" ? SIDES : [prop.slice(7) as (typeof SIDES)[number]];
        return sides.flatMap((s): [string, string][] => [["border-" + s + "-width", width], ["border-" + s + "-style", style], ["border-" + s + "-color", color]]);
      }
      case "background": {
        if (words.length !== 1 || /url\(|gradient\(/i.test(value)) { this.report(sheet, pos, "only a background colour is supported (images and gradients arrive with the paint extensions)"); return []; }
        return [["background-color", value.toLowerCase() === "none" ? "transparent" : value]];
      }
      case "flex": {
        const w0 = words[0]!.toLowerCase();
        if (w0 === "none") return [["flex-grow", "0"]];
        if (w0 === "auto") return [["flex-grow", "1"]];
        return /^[\d.]+$/.test(w0) ? [["flex-grow", w0]] : bad();
      }
      case "flex-flow": {
        const out: [string, string][] = [];
        for (const w of words) out.push([/wrap/.test(w) ? "flex-wrap" : "flex-direction", w]);
        return out;
      }
      case "gap": return words.length <= 2 ? [["row-gap", words[0]!], ["column-gap", words[1] ?? words[0]!]] : bad();
      case "overflow": return words.length <= 2 ? [["overflow-x", words[0]!], ["overflow-y", words[1] ?? words[0]!]] : bad();
      default: return [[prop, value.trim()]];
    }
  }
}

function fontSizePx(v: string, parentPx: number, rootPx: number): number | null {
  const s = v.trim().toLowerCase();
  const KEYWORDS: Record<string, number> = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32 };
  if (s in KEYWORDS) return KEYWORDS[s]!;
  // Already computed (inherited) sizes are plain pixel numbers.
  if (/^[\d.]+$/.test(s)) return Number(s);
  if (s === "smaller") return parentPx / 1.2;
  if (s === "larger") return parentPx * 1.2;
  const m = /^([\d.]+)(px|em|rem|%)$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "px" ? n : m[2] === "em" ? n * parentPx : m[2] === "rem" ? n * rootPx : (n / 100) * parentPx;
}

// ---------------------------------------------------------------------------------------------------------------
// Mapping computed values to kite styles
// ---------------------------------------------------------------------------------------------------------------

export interface FontLit { readonly family: string; readonly size: number; readonly weight?: number; readonly style?: "italic"; readonly lineHeight?: number }
/** StyleInput fields (font as a FontLit for the compiler to register). */
export type StyleFields = { [field: string]: number | boolean | FontLit };

/** How an element draws: a text node, a button, or a row/col container. */
export type NodeKind = "text" | "button" | "container";

export interface NodeStyle {
  readonly hidden: boolean;
  /** Container axis: 0 col, 1 row. */
  readonly dir: 0 | 1;
  readonly fields: StyleFields;
  /** position: absolute offsets for place(). */
  readonly place: readonly [number, number] | null;
  /** overflow: auto/scroll: the container scrolls itself. */
  readonly scroll: boolean;
  /** Has :hover or :active styles, so the node must be interactive to show them. */
  readonly stateful: boolean;
  /** Style for text written directly inside a container (inherited font, colour and alignment). */
  readonly textFields: StyleFields;
}

const SIZE_FIT = 0, SIZE_GROW = -1;
const START = 0, CENTER = 1, END = 2, STRETCH = 3;

interface Ctx { c: Cascade; comp: Computed; fontPx: number }

function len(ctx: Ctx, prop: string, allowPct = false): number | "auto" | "pct100" | null {
  const val = ctx.comp.get(prop);
  if (!val) return null;
  const s = val.v.trim().toLowerCase();
  if (s === "auto" || s === "none" || s === "normal" || s === "fit-content" || s === "max-content" || s === "min-content") return "auto";
  if (s === "0") return 0;
  const m = /^(-?[\d.]+)(px|em|rem|%)$/.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (m[2] === "px") return n;
    if (m[2] === "em") return n * ctx.fontPx;
    if (m[2] === "rem") return n * ctx.c.rootFontSize();
    if (allowPct && n === 100) return "pct100";
  }
  ctx.c.report(val.sheet, val.pos, `unsupported \`${prop}: ${val.v}\` (use px, em or rem${allowPct ? ", or 100%" : ""})`);
  return null;
}

function px(ctx: Ctx, prop: string): number {
  const v = len(ctx, prop);
  return typeof v === "number" ? v : 0;
}

function word(comp: Computed, prop: string, fallback: string): string { return (comp.get(prop)?.v ?? fallback).trim().toLowerCase(); }

function color(ctx: Ctx, prop: string, current?: number): number | undefined {
  const val = ctx.comp.get(prop);
  if (!val) return undefined;
  if (val.v.trim().toLowerCase() === "currentcolor") return prop === "color" ? 0x000000ff : current ?? color(ctx, "color") ?? 0x000000ff;
  const c = parseColor(val.v);
  if (c === null) ctx.c.report(val.sheet, val.pos, `unsupported colour \`${val.v}\``);
  return c ?? undefined;
}

function same(ctx: Ctx, props: readonly string[], what: string): string | undefined {
  const vals = props.map((p) => ctx.comp.get(p)?.v.trim().toLowerCase() ?? "");
  if (vals.every((v) => v === vals[0])) return vals[0] || undefined;
  const at = props.map((p) => ctx.comp.get(p)).find(Boolean);
  ctx.c.report(at?.sheet ?? null, at?.pos ?? 0, `${what} must be the same on every side for now`);
  return vals.find(Boolean);
}

function font(ctx: Ctx): FontLit {
  const comp = ctx.comp;
  const family = (comp.get("font-family")?.v ?? "system-ui, sans-serif").replace(/\s+/g, " ").trim();
  const w = word(comp, "font-weight", "400");
  const weight = w === "normal" ? 400 : w === "bold" ? 700 : Number(w);
  if (!Number.isFinite(weight)) { const v = comp.get("font-weight"); ctx.c.report(v?.sheet ?? null, v?.pos ?? 0, `unsupported font-weight \`${w}\` (use 100–900, normal or bold)`); }
  const st = word(comp, "font-style", "normal");
  const lhv = comp.get("line-height");
  let lineHeight: number | undefined;
  if (lhv && lhv.v.trim() !== "normal") {
    const s = lhv.v.trim().toLowerCase();
    if (/^[\d.]+$/.test(s)) lineHeight = Number(s) * ctx.fontPx;
    else {
      const l = /^([\d.]+)%$/.exec(s);
      if (l) lineHeight = (Number(l[1]) / 100) * ctx.fontPx;
      else { const v = len(ctx, "line-height"); if (typeof v === "number") lineHeight = v; }
    }
  }
  const out: { -readonly [K in keyof FontLit]: FontLit[K] } = { family, size: round(ctx.fontPx) };
  if (Number.isFinite(weight) && weight !== 400) out.weight = weight;
  if (st === "italic" || st === "oblique") out.style = "italic";
  if (lineHeight !== undefined) out.lineHeight = round(lineHeight);
  return out;
}

const round = (n: number): number => Math.round(n * 100) / 100;

function textAlign(comp: Computed): number {
  const t = word(comp, "text-align", "start");
  return t === "center" ? CENTER : t === "right" || t === "end" ? END : START;
}

/** Element kinds that differ by state, per state: which computed properties may change. */
const STATE_PROPS: readonly (readonly string[])[] = [
  [],
  ["background-color", ...SIDES.map((s) => "border-" + s + "-color")],
  ["background-color"],
  ["background-color", "color", ...SIDES.map((s) => "border-" + s + "-color")],
];

/**
 * Maps the computed style of `el` onto kite style fields for a node of `kind`. `parentDir` is the parent's axis
 * (null for a component's root, whose parent isn't known at build time). `selectable` is whether the element sets
 * aria-selected or aria-pressed, so its selected styles apply.
 */
export function nodeStyle(c: Cascade, el: El, kind: NodeKind, parentDir: 0 | 1 | null, selectable = false): NodeStyle {
  const comp = c.compute(el);
  const ctx: Ctx = { c, comp, fontPx: Number(comp.get("font-size")?.v ?? 16) };
  const report = (prop: string, message: string): void => { const v = comp.get(prop); c.report(v?.sheet ?? null, v?.pos ?? 0, message); };
  const display = word(comp, "display", "inline");
  const hidden = display === "none";
  if (/^(grid|inline-grid|contents|inline-table)$/.test(display)) report("display", `\`display: ${display}\` isn't supported yet`);
  const flex = display === "flex" || display === "inline-flex";
  const fdir = word(comp, "flex-direction", "row");
  if (flex && fdir.endsWith("-reverse")) report("flex-direction", "reversed flex directions aren't supported");
  const inlineRow = display === "inline" || display === "inline-block";
  const dir: 0 | 1 = flex ? (fdir.startsWith("row") ? 1 : 0) : display === "table-row" || inlineRow ? 1 : 0;
  if (word(comp, "visibility", "visible") !== "visible") report("visibility", "`visibility` isn't supported: render conditionally instead");
  for (const p of ["min-width", "min-height", "max-width", "max-height"]) {
    const v = comp.get(p);
    if (v && !/^(0|0px|none|auto)$/.test(v.v.trim())) report(p, `\`${p}\` isn't supported yet: it arrives with the layout extensions`);
  }
  for (const s of SIDES) {
    const v = comp.get("margin-" + s);
    if (v && !/^(0|0px|auto)$/.test(v.v.trim())) report("margin-" + s, "margins aren't supported yet: use gap or padding");
  }
  if (word(comp, "flex-wrap", "nowrap") !== "nowrap") report("flex-wrap", "wrapping arrives with the layout extensions");

  const fields: StyleFields = {};
  // Sizes: px, 100% (GROW) or auto (FIT); flex-grow grows along the parent's axis.
  const grow = Number(word(comp, "flex-grow", "0")) > 0;
  if (grow && parentDir === null) report("flex-grow", "flex-grow on a component's root element: its parent isn't known at build time, so use width/height: 100%");
  for (const [prop, field, axis] of [["width", "w", 1], ["height", "h", 0]] as const) {
    const v = len(ctx, prop, true);
    const size = typeof v === "number" ? v : v === "pct100" || (grow && parentDir === axis) ? SIZE_GROW : SIZE_FIT;
    if (size !== SIZE_FIT) fields[field] = round(size);
  }
  // Padding must be symmetric: kite has padX and padY.
  const pt = px(ctx, "padding-top"), pr = px(ctx, "padding-right"), pb = px(ctx, "padding-bottom"), pl = px(ctx, "padding-left");
  if (pt !== pb || pl !== pr) report(pt !== pb ? "padding-top" : "padding-left", "padding must be symmetric for now (top = bottom, left = right)");
  if (pl || pr) fields.padX = round(Math.max(pl, pr));
  if (pt || pb) fields.padY = round(Math.max(pt, pb));

  const bg = color(ctx, "background-color");
  if (bg) fields.bg = bg;
  const style = same(ctx, SIDES.map((s) => "border-" + s + "-style"), "border style");
  if (style && style !== "none" && style !== "hidden") {
    if (style !== "solid") report("border-top-style", `\`${style}\` borders aren't supported: only solid`);
    const wv = same(ctx, SIDES.map((s) => "border-" + s + "-width"), "border width") ?? "medium";
    const bw = wv === "thin" ? 1 : wv === "medium" ? 3 : wv === "thick" ? 5 : px(ctx, "border-top-width");
    const bc = same(ctx, SIDES.map((s) => "border-" + s + "-color"), "border colour");
    const col = bc === undefined || bc === "currentcolor" ? color(ctx, "color") ?? 0x000000ff : color(ctx, "border-top-color");
    if (bw > 0 && col) { fields.border = col; fields.borderWidth = round(bw); }
  }
  const radius = same(ctx, CORNERS.map((k) => "border-" + k + "-radius"), "border-radius");
  if (radius) { const r = px(ctx, "border-top-left-radius"); if (r) fields.radius = round(r); }

  const ox = word(comp, "overflow-x", "visible"), oy = word(comp, "overflow-y", "visible");
  const scroll = /^(auto|scroll)$/.test(ox) || /^(auto|scroll)$/.test(oy);
  if (scroll || /^(hidden|clip)$/.test(ox) || /^(hidden|clip)$/.test(oy)) fields.clip = true;

  let place: [number, number] | null = null;
  const position = word(comp, "position", "static");
  if (position === "absolute") {
    for (const p of ["right", "bottom"]) { const v = comp.get(p); if (v && v.v.trim() !== "auto") report(p, `\`${p}\` isn't supported yet: position with left and top`); }
    const l = len(ctx, "left"), t = len(ctx, "top");
    place = [typeof l === "number" ? l : 0, typeof t === "number" ? t : 0];
  } else if (position === "fixed" || position === "sticky") report("position", `\`position: ${position}\` isn't supported yet`);

  const textFields: StyleFields = { font: font(ctx), color: color(ctx, "color") ?? 0x000000ff };
  if (textAlign(comp) !== START) textFields.align = textAlign(comp);

  if (kind === "container") {
    const ai = word(comp, "align-items", "normal");
    const align = ai === "center" ? CENTER : /^(flex-end|end|self-end)$/.test(ai) ? END : /^(flex-start|start|self-start)$/.test(ai) ? START
      : /^(normal|stretch)$/.test(ai) ? (inlineRow && !flex ? CENTER : STRETCH) : -1;
    if (align < 0) report("align-items", `\`align-items: ${ai}\` isn't supported (use start, center, end or stretch)`);
    else if (align !== START) fields.align = align;
    const jc = word(comp, "justify-content", "normal");
    const justify = jc === "center" ? CENTER : /^(flex-end|end|right)$/.test(jc) ? END : jc === "space-between" ? 3 : /^(normal|flex-start|start|left)$/.test(jc) ? START : -1;
    if (justify < 0) report("justify-content", `\`justify-content: ${jc}\` isn't supported (use start, center, end or space-between)`);
    else if (justify !== START) fields.justify = justify;
    const gv = len(ctx, dir ? "column-gap" : "row-gap");
    if (typeof gv === "number" && gv) fields.gap = round(gv);
  } else {
    Object.assign(fields, textFields);
    if (kind === "text" && word(comp, "text-align", "start") === "justify") report("text-align", "`text-align: justify` isn't supported");
  }

  // State styles: only colours change, and kite keeps one per state.
  let stateful = false;
  for (const state of selectable ? [1, 2, 3] as const : [1, 2] as const) {
    const sc = c.compute(el, state);
    if (sc === comp) continue;
    let changed = false;
    for (const prop of new Set([...sc.keys(), ...comp.keys()])) {
      if ((sc.get(prop)?.v ?? "") === (comp.get(prop)?.v ?? "")) continue;
      if (prop.startsWith("--")) continue;
      if (!STATE_PROPS[state]!.includes(prop) || (state === 3 && prop === "color" && kind === "container")) {
        const v = sc.get(prop) ?? comp.get(prop);
        c.report(v?.sheet ?? null, v?.pos ?? 0, `\`${prop}\` can't change on \`${STATE_NAMES[state]}\` (only ${STATE_PROPS[state]!.filter((p) => !p.startsWith("border-") || p === "border-top-color").map((p) => p.replace("border-top-color", "border-color")).join(", ")}${state === 3 ? "; color only on text and buttons" : ""})`);
        continue;
      }
      changed = true;
    }
    if (!changed) continue;
    const sctx: Ctx = { c, comp: sc, fontPx: ctx.fontPx };
    const sbg = color(sctx, "background-color") ?? 0;
    const sbc = sc.get("border-top-color") ? color(sctx, "border-top-color") : undefined;
    if (state === 1) { fields.hoverBg = sbg; if (sbc !== undefined && fields.border) fields.hoverBorder = sbc; stateful = true; }
    else if (state === 2) { fields.activeBg = sbg; stateful = true; }
    else {
      fields.selectedBg = sbg;
      if (sbc !== undefined && fields.border) fields.selectedBorder = sbc;
      const scol = color(sctx, "color");
      if (kind !== "container" && scol !== undefined && scol !== fields.color) fields.selectedColor = scol;
    }
  }
  return { hidden, dir, fields, place, scroll, stateful, textFields };
}
