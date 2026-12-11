// Build-time compiler: owns a TypeScript program over the app's sources, analyses it once (compiled lists, the
// stylesheets every module imports), and emits each module with the kite transform applied.
import ts from "@typescript/typescript6";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { Cascade, parseCss, rootClasses, UA_CSS, type Diagnostic, type Sheet } from "./css.ts";
import { id } from "./ids.ts";
import { ModuleTransform, type FieldInfo, type ListInfo, type Shared } from "./transform.ts";

export type { Diagnostic } from "./css.ts";

export interface CompileOptions {
  /** Project root (the Vite root). */
  readonly root: string;
  /** Sources in the program (default: every .ts/.tsx file under `<root>/src`). */
  readonly files?: readonly string[];
  /** Report unsupported CSS as build errors (default) or as warnings. */
  readonly css?: "error" | "warn";
}

export interface CompileResult {
  readonly code: string;
  readonly map: string | null;
  readonly warnings: readonly Diagnostic[];
  /** Stylesheets the program reads (to watch). */
  readonly cssFiles: readonly string[];
}

export const formatDiagnostic = (d: Diagnostic): string => `${d.file}:${d.line}:${d.col}: ${d.message}`;

export class KiteCompileError extends Error {
  readonly diagnostics: readonly Diagnostic[];
  constructor(diagnostics: readonly Diagnostic[]) {
    super(`kite: ${diagnostics.length} problem${diagnostics.length === 1 ? "" : "s"}\n` + diagnostics.map(formatDiagnostic).join("\n"));
    this.diagnostics = diagnostics;
  }
}

const JSX_TYPES = norm(path.join(path.dirname(fileURLToPath(import.meta.url)), "jsx.d.ts"));
const MIN_LIB = norm(path.join(path.dirname(fileURLToPath(import.meta.url)), "__kite_min_lib.d.ts"));
const MUTATORS = new Set(["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin"]);
const RESERVED = new Set(["count", "length", "capacity", "push", "insertAt", "removeAt", "removeRange", "truncate", "clear", "move", "sortBy", "retain", "some", "every", "findIndex", "reduce"]);
const STORES = new Set(["u8", "u16", "i32", "u32", "f32", "f64"]);

/**
 * Minimal standard library declarations for KiteCompiler. Full DOM/ES2024 typechecking is handled separately by
 * `tsc --noEmit`; KiteCompiler only needs Array, ReadonlyArray, Uint8Array, core prototype return types and utility
 * types so `checker.getTypeAtLocation` resolves accurately without parsing 200+ KB of lib.*.d.ts.
 */
const MIN_LIB_TEXT = `
interface Object { toString(): string; valueOf(): Object; hasOwnProperty(v: PropertyKey): boolean; }
interface Function { (...args: any[]): any; readonly length: number; readonly name: string; }
interface Boolean { valueOf(): boolean; }
interface Number {
  toString(radix?: number): string; toFixed(digits?: number): string;
  toExponential(digits?: number): string; toPrecision(precision?: number): string;
  toLocaleString(): string; valueOf(): number;
}
interface String {
  readonly length: number; readonly [index: number]: string;
  charAt(pos: number): string; charCodeAt(index: number): number; codePointAt(pos: number): number | undefined;
  concat(...strings: string[]): string; indexOf(s: string, pos?: number): number; lastIndexOf(s: string, pos?: number): number;
  includes(s: string, pos?: number): boolean; startsWith(s: string, pos?: number): boolean; endsWith(s: string, pos?: number): boolean;
  slice(start?: number, end?: number): string; substring(start: number, end?: number): string; substr(from: number, len?: number): string;
  toLowerCase(): string; toUpperCase(): string; trim(): string; trimStart(): string; trimEnd(): string;
  padStart(len: number, fill?: string): string; padEnd(len: number, fill?: string): string; repeat(count: number): string;
  replace(s: string | RegExp, r: string | ((...a: any[]) => string)): string;
  replaceAll(s: string | RegExp, r: string | ((...a: any[]) => string)): string;
  split(sep: string | RegExp, limit?: number): string[]; match(r: string | RegExp): string[] | null;
  localeCompare(that: string): number; normalize(form?: string): string; at(index: number): string | undefined;
}
interface RegExp { test(s: string): boolean; exec(s: string): string[] | null; readonly source: string; readonly flags: string; }
interface IArguments { [index: number]: any; length: number; }
interface ArrayLike<T> { readonly length: number; readonly [n: number]: T; }
interface Iterable<T> { [Symbol.iterator](): Iterator<T>; }
interface Iterator<T> { next(): { done?: boolean; value: T }; }
interface IterableIterator<T> extends Iterator<T>, Iterable<T> {}
interface SymbolConstructor { readonly iterator: unique symbol; }
declare var Symbol: SymbolConstructor;
type PropertyKey = string | number | symbol;
interface ReadonlyArray<T> extends Iterable<T> {
  readonly length: number; readonly [n: number]: T;
  toString(): string; toLocaleString(): string;
  concat(...items: (T | ConcatArray<T>)[]): T[];
  join(sep?: string): string; slice(start?: number, end?: number): T[];
  indexOf(s: T, from?: number): number; lastIndexOf(s: T, from?: number): number;
  includes(s: T, from?: number): boolean; at(index: number): T | undefined;
  every<S extends T>(p: (v: T, i: number, a: readonly T[]) => v is S): this is readonly S[];
  every(p: (v: T, i: number, a: readonly T[]) => unknown): boolean;
  some(p: (v: T, i: number, a: readonly T[]) => unknown): boolean;
  forEach(cb: (v: T, i: number, a: readonly T[]) => void): void;
  map<U>(cb: (v: T, i: number, a: readonly T[]) => U): U[];
  filter<S extends T>(p: (v: T, i: number, a: readonly T[]) => v is S): S[];
  filter(p: (v: T, i: number, a: readonly T[]) => unknown): T[];
  reduce(cb: (acc: T, v: T, i: number, a: readonly T[]) => T, init?: T): T;
  reduce<U>(cb: (acc: U, v: T, i: number, a: readonly T[]) => U, init: U): U;
  reduceRight(cb: (acc: T, v: T, i: number, a: readonly T[]) => T, init?: T): T;
  reduceRight<U>(cb: (acc: U, v: T, i: number, a: readonly T[]) => U, init: U): U;
  find<S extends T>(p: (v: T, i: number, a: readonly T[]) => v is S): S | undefined;
  find(p: (v: T, i: number, a: readonly T[]) => unknown): T | undefined;
  findIndex(p: (v: T, i: number, a: readonly T[]) => unknown): number;
  findLast(p: (v: T, i: number, a: readonly T[]) => unknown): T | undefined;
  findLastIndex(p: (v: T, i: number, a: readonly T[]) => unknown): number;
  flat<D extends number = 1>(depth?: D): any[];
  flatMap<U>(cb: (v: T, i: number, a: readonly T[]) => U | readonly U[]): U[];
  toSorted(cmp?: (a: T, b: T) => number): T[]; toReversed(): T[]; toSpliced(start: number, del?: number, ...items: T[]): T[];
  with(index: number, value: T): T[];
  entries(): IterableIterator<[number, T]>; keys(): IterableIterator<number>; values(): IterableIterator<T>;
}
interface ConcatArray<T> { readonly length: number; readonly [n: number]: T; }
interface Array<T> extends ReadonlyArray<T> {
  length: number; [n: number]: T;
  push(...items: T[]): number; pop(): T | undefined; shift(): T | undefined; unshift(...items: T[]): number;
  reverse(): T[]; sort(cmp?: (a: T, b: T) => number): this;
  splice(start: number, deleteCount?: number, ...items: T[]): T[];
  fill(value: T, start?: number, end?: number): this; copyWithin(target: number, start: number, end?: number): this;
}
interface ArrayBuffer { readonly byteLength: number; slice(begin: number, end?: number): ArrayBuffer; }
type ArrayBufferLike = ArrayBuffer;
interface ArrayBufferView { readonly buffer: ArrayBufferLike; readonly byteLength: number; readonly byteOffset: number; }
interface DataView extends ArrayBufferView {
  getUint8(o: number): number; setUint8(o: number, v: number): void;
  getInt32(o: number, le?: boolean): number; setInt32(o: number, v: number, le?: boolean): void;
  getUint32(o: number, le?: boolean): number; setUint32(o: number, v: number, le?: boolean): void;
  getFloat32(o: number, le?: boolean): number; setFloat32(o: number, v: number, le?: boolean): void;
  getFloat64(o: number, le?: boolean): number; setFloat64(o: number, v: number, le?: boolean): void;
}
interface TypedArray extends ArrayBufferView {
  readonly length: number; [index: number]: number;
  subarray(begin?: number, end?: number): this; slice(start?: number, end?: number): this;
  set(array: ArrayLike<number>, offset?: number): void; fill(v: number, start?: number, end?: number): this;
  copyWithin(target: number, start: number, end?: number): this;
}
interface Uint8Array extends TypedArray {} interface Int8Array extends TypedArray {}
interface Uint16Array extends TypedArray {} interface Int16Array extends TypedArray {}
interface Uint32Array extends TypedArray {} interface Int32Array extends TypedArray {}
interface Float32Array extends TypedArray {} interface Float64Array extends TypedArray {}
interface Uint8ClampedArray extends TypedArray {}
interface Promise<T> { then<R = T>(onfulfilled?: ((v: T) => R | PromiseLike<R>) | null): Promise<R>; catch<R = never>(onrejected?: ((r: any) => R | PromiseLike<R>) | null): Promise<T | R>; }
interface PromiseLike<T> { then<R = T>(onfulfilled?: ((v: T) => R | PromiseLike<R>) | null): PromiseLike<R>; }
interface Map<K, V> { readonly size: number; get(k: K): V | undefined; set(k: K, v: V): this; has(k: K): boolean; delete(k: K): boolean; clear(): void; }
interface ReadonlyMap<K, V> { readonly size: number; get(k: K): V | undefined; has(k: K): boolean; }
interface Set<T> { readonly size: number; add(v: T): this; has(v: T): boolean; delete(v: T): boolean; clear(): void; }
interface ReadonlySet<T> { readonly size: number; has(v: T): boolean; }
interface Error { name: string; message: string; stack?: string; }
type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Parameters<T extends (...args: any) => any> = T extends (...args: infer P) => any ? P : never;
type ReturnType<T extends (...args: any) => any> = T extends (...args: any) => infer R ? R : any;
declare var Number: { (v?: any): number; isInteger(v: unknown): boolean; isFinite(v: unknown): boolean; isNaN(v: unknown): boolean; readonly MAX_SAFE_INTEGER: number; };
declare var String: { (v?: any): string; fromCharCode(...c: number[]): string; };
declare var Boolean: { (v?: any): boolean; };
declare var Array: { isArray(a: any): a is any[]; from<T>(a: Iterable<T> | ArrayLike<T>): T[]; new <T>(len?: number): T[]; };
declare var Object: { keys(o: object): string[]; values<T>(o: Record<string, T>): T[]; entries<T>(o: Record<string, T>): [string, T][]; assign<T, U>(t: T, s: U): T & U; };
declare var Math: { floor(x: number): number; ceil(x: number): number; round(x: number): number; abs(x: number): number; min(...v: number[]): number; max(...v: number[]): number; trunc(x: number): number; sqrt(x: number): number; pow(x: number, y: number): number; sin(x: number): number; cos(x: number): number; random(): number; readonly PI: number; };
declare var JSON: { stringify(v: any, r?: any, s?: any): string; parse(t: string): any; };
declare var Uint8Array: { new (len: number): Uint8Array; new (buf: ArrayBufferLike, off?: number, len?: number): Uint8Array; new (a: ArrayLike<number>): Uint8Array; };
declare var Uint16Array: { new (len: number): Uint16Array; new (buf: ArrayBufferLike, off?: number, len?: number): Uint16Array; };
declare var Int32Array: { new (len: number): Int32Array; new (buf: ArrayBufferLike, off?: number, len?: number): Int32Array; };
declare var Uint32Array: { new (len: number): Uint32Array; new (buf: ArrayBufferLike, off?: number, len?: number): Uint32Array; };
declare var Float32Array: { new (len: number): Float32Array; new (buf: ArrayBufferLike, off?: number, len?: number): Float32Array; };
declare var Float64Array: { new (len: number): Float64Array; new (buf: ArrayBufferLike, off?: number, len?: number): Float64Array; };
declare var ArrayBuffer: { new (byteLength: number): ArrayBuffer; };
declare var DataView: { new (buf: ArrayBufferLike, off?: number, len?: number): DataView; };
declare var Map: { new <K, V>(): Map<K, V>; };
declare var Set: { new <T>(): Set<T>; };
declare var Error: { new (message?: string): Error; };
declare var Promise: { new <T>(fn: (res: (v: T) => void, rej: (e?: any) => void) => void): Promise<T>; resolve<T>(v: T): Promise<T>; };
declare function parseInt(s: string, radix?: number): number;
declare function parseFloat(s: string): number;
declare function isNaN(n: number): boolean;
declare function isFinite(n: number): boolean;
`;
const MIN_LIB_SF = ts.createSourceFile(MIN_LIB, MIN_LIB_TEXT, ts.ScriptTarget.ES2022, true);
const sfCache = new Map<string, { mtimeMs: number; size: number; sf: ts.SourceFile }>();

function norm(p: string): string { return path.resolve(p).replace(/\\/g, "/"); }

function cachedSourceFile(name: string, lang: ts.ScriptTarget | ts.CreateSourceFileOptions): ts.SourceFile | undefined {
  const key = norm(name);
  if (key === MIN_LIB) return MIN_LIB_SF;
  let st: fs.Stats;
  try { st = fs.statSync(name); } catch { return undefined; }
  const hit = sfCache.get(key);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.sf;
  const text = fs.readFileSync(name, "utf8");
  const sf = ts.createSourceFile(name, text, lang, true);
  sfCache.set(key, { mtimeMs: st.mtimeMs, size: st.size, sf });
  return sf;
}

export const COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  noUncheckedIndexedAccess: true,
  allowImportingTsExtensions: true,
  verbatimModuleSyntax: true,
  skipLibCheck: true,
  sourceMap: true,
  noLib: true,
  types: [],
};

interface Analysis extends Shared {
  readonly sheets: readonly Sheet[];
  readonly cssFiles: readonly string[];
  readonly cssDiags: readonly Diagnostic[];
}

export class KiteCompiler {
  private program: ts.Program | undefined;
  private host: ts.CompilerHost | undefined;
  private analysis: Analysis | undefined;
  private readonly overrides = new Map<string, string>();
  private readonly extra = new Set<string>();
  private readonly root: string;
  private readonly options: CompileOptions;

  constructor(options: CompileOptions) {
    this.options = options;
    this.root = norm(options.root);
  }

  /** Forget everything derived from the sources (call after any source or stylesheet changes). */
  invalidate(file?: string): void {
    if (file) {
      const f = norm(file);
      this.overrides.delete(f);
      // Stylesheet-only edits don't affect the TypeScript program or its cached TypeChecker.
      if (/\.css$/i.test(f) && this.program && !this.stale) { this.analysis = undefined; return; }
    }
    this.analysis = undefined;
    this.stale = true;
  }
  private stale = true;

  private rootNames(): string[] {
    const files = this.options.files?.map(norm) ?? ts.sys.readDirectory(path.join(this.root, "src"), [".ts", ".tsx"], ["**/node_modules"]).map(norm);
    return [...new Set([...files, ...this.extra, JSX_TYPES, MIN_LIB])];
  }

  private getHost(): ts.CompilerHost {
    if (this.host) return this.host;
    const host = ts.createCompilerHost(COMPILER_OPTIONS, true);
    const readFile = host.readFile.bind(host), fileExists = host.fileExists.bind(host);
    host.fileExists = (name) => {
      const key = norm(name);
      return key === MIN_LIB || this.overrides.has(key) || fileExists(name);
    };
    host.readFile = (name) => {
      const key = norm(name);
      if (key === MIN_LIB) return MIN_LIB_TEXT;
      return this.overrides.get(key) ?? readFile(name);
    };
    host.getSourceFile = (name, lang) => {
      const key = norm(name);
      const text = this.overrides.get(key);
      if (text !== undefined) return ts.createSourceFile(name, text, lang, true);
      return cachedSourceFile(name, lang);
    };
    return (this.host = host);
  }

  private ensure(): { program: ts.Program; analysis: Analysis } {
    if (!this.program || this.stale) {
      this.program = ts.createProgram({ rootNames: this.rootNames(), options: COMPILER_OPTIONS, host: this.getHost(), oldProgram: this.program });
      this.stale = false;
      this.analysis = undefined;
    }
    this.analysis ??= this.analyse(this.program);
    return { program: this.program, analysis: this.analysis };
  }

  private inRoot(sf: ts.SourceFile): boolean {
    const f = norm(sf.fileName);
    return !sf.isDeclarationFile && f.startsWith(this.root + "/") && !f.includes("/node_modules/");
  }

  /** Program-wide facts: compiled lists, module arrays without a capacity, and the stylesheets. */
  private analyse(program: ts.Program): Analysis {
    const checker = program.getTypeChecker();
    const lists = new Map<ts.Symbol, ListInfo>();
    const fileDiags = new Map<string, Diagnostic[]>();
    const report = (node: ts.Node, message: string): void => {
      const sf = node.getSourceFile(), lc = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      const arr = fileDiags.get(sf.fileName) ?? [];
      arr.push({ file: sf.fileName, line: lc.line + 1, col: lc.character + 1, message });
      fileDiags.set(sf.fileName, arr);
    };
    const tag = (node: ts.Node, name: string): string | undefined => {
      for (const t of ts.getJSDocTags(node)) if (t.tagName.text === name) return (typeof t.comment === "string" ? t.comment : ts.getTextOfJSDocComment(t.comment) ?? "").trim();
      return undefined;
    };
    const uncapped = new Map<ts.Symbol, ts.VariableDeclaration>();
    const sources = program.getSourceFiles().filter((sf) => this.inRoot(sf));

    for (const sf of sources) {
      for (const st of sf.statements) {
        if (!ts.isVariableStatement(st)) continue;
        const exported = !!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name)) continue;
          const type = checker.getTypeAtLocation(d.name);
          if (!checker.isArrayType(type)) continue;
          const sym = checker.getSymbolAtLocation(d.name);
          if (!sym) continue;
          const capText = tag(d, "cap");
          if (capText === undefined) {
            if (tag(d, "dynamic") === undefined && (type.getSymbol()?.getName() === "Array")) uncapped.set(sym, d);
            continue;
          }
          const cap = Number(capText.replace(/_/g, ""));
          if (!Number.isInteger(cap) || cap <= 0) { report(d, "@cap takes a positive whole number: the most items the list can hold"); continue; }
          if (type.getSymbol()?.getName() !== "Array") { report(d, "@cap is for arrays that change: a readonly array doesn't need one"); continue; }
          const elem = checker.getTypeArguments(type as ts.TypeReference)[0]!;
          const store = tag(d, "store");
          if (store !== undefined && !STORES.has(store)) { report(d, `@store takes one of ${[...STORES].join(", ")}`); continue; }
          const info = this.listInfo(checker, d, sym, elem, cap, store, exported, report);
          if (info) lists.set(sym, info);
        }
      }
    }

    // Module-level arrays changed at runtime need a capacity (or an explicit opt-out).
    if (uncapped.size) {
      for (const sf of sources) {
        const walk = (n: ts.Node): void => {
          if (ts.isIdentifier(n)) {
            let s = checker.getSymbolAtLocation(n);
            if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
            const d = s && uncapped.get(s);
            if (d && s) {
              const p = n.parent, gp = p?.parent;
              const assigned = (e: ts.Node): boolean => !!e.parent && ts.isBinaryExpression(e.parent) && e.parent.left === e
                && e.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && e.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
              const mutated = (ts.isPropertyAccessExpression(p) && p.expression === n && gp && ts.isCallExpression(gp) && gp.expression === p && MUTATORS.has(p.name.text))
                || (ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === "length" && assigned(p))
                || (ts.isElementAccessExpression(p) && p.expression === n && assigned(p))
                || (assigned(n) && n !== d.name);
              if (mutated) {
                report(d, `\`${d.name.getText()}\` changes at runtime, so as a JS array it allocates as it grows. Give it a capacity to compile it to a list: /** @cap 1000 */ (or mark it /** @dynamic */ to keep a plain array)`);
                uncapped.delete(s);
              }
            }
          }
          ts.forEachChild(n, walk);
        };
        walk(sf);
      }
    }

    // Stylesheets, in the order modules import them; all of them apply everywhere, as in a browser.
    const cssDiags: Diagnostic[] = [];
    const ua = parseCss(UA_CSS, "<kite default styles>", cssDiags, 0);
    const sheets: Sheet[] = [], cssFiles: string[] = [];
    for (const sf of sources) {
      for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || st.importClause) continue;
        const spec = st.moduleSpecifier.text.replace(/\?.*$/, "");
        if (!spec.endsWith(".css")) continue;
        const file = norm(spec.startsWith(".") ? path.resolve(path.dirname(sf.fileName), spec) : path.resolve(this.root, spec.replace(/^\//, "")));
        if (cssFiles.includes(file)) continue;
        let text: string;
        try { text = fs.readFileSync(file, "utf8"); } catch { report(st.moduleSpecifier, `can't read ${spec}`); continue; }
        cssFiles.push(file);
        const diags: Diagnostic[] = [];
        sheets.push(parseCss(text, file, diags));
        for (const d of diags) (fileDiags.get(sf.fileName) ?? fileDiags.set(sf.fileName, []).get(sf.fileName)!).push(d);
      }
    }
    const cascade = new Cascade([ua, ...sheets]);
    const modes = rootClasses(sheets);
    if (modes.length > 3) cssDiags.push({ file: cssFiles[0] ?? this.root, line: 1, col: 1, message: `at most 3 root classes (themes) are supported, found ${modes.join(", ")}` });
    for (const d of cssDiags) { const first = sources[0]; if (first) (fileDiags.get(first.fileName) ?? fileDiags.set(first.fileName, []).get(first.fileName)!).push(d); }
    return { checker, lists, cascade, fileDiags, id, sheets, cssFiles, cssDiags, modes: modes.slice(0, 3) };
  }

  private listInfo(checker: ts.TypeChecker, d: ts.VariableDeclaration, symbol: ts.Symbol, elem: ts.Type, cap: number, store: string | undefined, exported: boolean, report: (n: ts.Node, m: string) => void): ListInfo | undefined {
    const name = (d.name as ts.Identifier).text;
    const is = (t: ts.Type, flags: ts.TypeFlags): boolean => t.isUnion() ? t.types.every((u) => is(u, flags)) : (t.flags & flags) !== 0;
    const base = { name, symbol, elemType: elem, cap, decl: d, exported, fields: new Map<string, FieldInfo>() };
    if (is(elem, ts.TypeFlags.NumberLike)) return { ...base, kind: "num", store: store ?? "f64" };
    if (is(elem, ts.TypeFlags.BooleanLike)) return { ...base, kind: "num", store: "bool" };
    if (is(elem, ts.TypeFlags.StringLike)) return { ...base, kind: "text", store: "" };
    if (!(elem.flags & ts.TypeFlags.Object) || checker.isArrayType(elem) || elem.getCallSignatures().length) {
      report(d, `@cap lists hold numbers, booleans, strings or objects of those, not \`${checker.typeToString(elem)}\``);
      return undefined;
    }
    for (const p of checker.getPropertiesOfType(elem)) {
      const pd = p.valueDeclaration ?? p.declarations?.[0];
      const t = checker.getNonNullableType(checker.getTypeOfSymbol(p));
      if (RESERVED.has(p.name)) { report(pd ?? d, `\`${p.name}\` can't be a field of a compiled list (it is a list member): rename it`); return undefined; }
      const st = pd ? ts.getJSDocTags(pd).find((t2) => t2.tagName.text === "store") : undefined;
      const fieldStore = st ? (typeof st.comment === "string" ? st.comment : "").trim() : undefined;
      if (fieldStore !== undefined && !STORES.has(fieldStore)) { report(pd ?? d, `@store takes one of ${[...STORES].join(", ")}`); return undefined; }
      if (is(t, ts.TypeFlags.NumberLike)) base.fields.set(p.name, { kind: "num", store: fieldStore ?? "f64" });
      else if (is(t, ts.TypeFlags.BooleanLike)) base.fields.set(p.name, { kind: "bool", store: "u8" });
      else if (is(t, ts.TypeFlags.StringLike)) base.fields.set(p.name, { kind: "text", store: "" });
      else { report(pd ?? d, `field \`${p.name}\` of \`${name}\`: compiled lists hold number, boolean and string fields, not \`${checker.typeToString(t)}\``); return undefined; }
    }
    return { ...base, kind: "table", store: "" };
  }

  /** Stylesheets the program reads. */
  cssFiles(): readonly string[] { return this.ensure().analysis.cssFiles; }

  /**
   * Compiles one module. `code` is its current text (when it differs from the file on disk). Returns null when the
   * module needs no changes; throws KiteCompileError listing every problem otherwise.
   */
  transform(fileName: string, code?: string): CompileResult | null {
    const file = norm(fileName);
    if (code !== undefined && this.overrides.get(file) !== code) {
      const disk = ts.sys.readFile(file);
      if (disk !== code) { this.overrides.set(file, code); this.stale = true; }
    }
    let { program, analysis } = this.ensure();
    let sf = program.getSourceFile(file);
    if (!sf) {
      this.extra.add(file); this.stale = true;
      ({ program, analysis } = this.ensure());
      sf = program.getSourceFile(file);
      if (!sf) return null;
    }
    analysis.cascade.beginModule();
    let mt: ModuleTransform | undefined;
    let out = "", map: string | null = null;
    program.emit(sf, (name, text) => {
      if (name.endsWith(".map")) map = text;
      else if (/\.(m?js|jsx)$/.test(name)) out = text;
    }, undefined, false, { before: [(context) => (s) => (mt = new ModuleTransform(s, analysis, context)).run()] });
    if (!mt) return null;
    const isCss = (d: Diagnostic): boolean => /\.css$|\(style attribute\)$|^<kite/.test(d.file);
    const all = [...mt.diags, ...analysis.cascade.diags];
    const warn = this.options.css === "warn";
    const errors = all.filter((d) => !(warn && isCss(d)));
    if (errors.length) throw new KiteCompileError(errors);
    if (!mt.changed) return null;
    return { code: out.replace(/\n\/\/# sourceMappingURL=.*$/, ""), map, warnings: warn ? all.filter(isCss) : [], cssFiles: analysis.cssFiles };
  }
}
