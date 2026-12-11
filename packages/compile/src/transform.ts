// Per-module transform for @kite/compile: JSX components become @kite/gpu Ui calls, CSS classes become registered
// styles, `@cap` arrays become @kite/mem lists, and code that would allocate on every frame is reported.
// Runs as a TypeScript `before` transformer, so it sees the original nodes and the type checker.
import ts from "@typescript/typescript6";
import * as path from "node:path";
import { BODY_EL, bodyWith, nodeStyle, type Cascade, type Diagnostic, type El, type FontLit, type NodeKind, type NodeStyle, type StyleFields } from "./css.ts";
import { parseColor } from "./colors.ts";

export interface FieldInfo { readonly kind: "num" | "bool" | "text"; readonly store: string }
/** A module-level array declared with `@cap`, lowered to a list. */
export interface ListInfo {
  readonly name: string;
  readonly symbol: ts.Symbol;
  /** num: NumList (numbers or booleans); table: object rows; text: string rows (one text column, `v`). */
  readonly kind: "num" | "table" | "text";
  readonly store: string;
  readonly fields: ReadonlyMap<string, FieldInfo>;
  readonly elemType: ts.Type;
  readonly cap: number;
  readonly decl: ts.VariableDeclaration;
  readonly exported: boolean;
}

/** Program-wide facts the per-module transform needs. */
export interface Shared {
  readonly checker: ts.TypeChecker;
  readonly lists: ReadonlyMap<ts.Symbol, ListInfo>;
  readonly cascade: Cascade;
  /** Root classes the stylesheets switch on (themes): styles are resolved for every combination. */
  readonly modes: readonly string[];
  /** Diagnostics found by the program-wide analysis, per file. */
  readonly fileDiags: ReadonlyMap<string, readonly Diagnostic[]>;
  id(name: string): number;
}

const RT = "__rt", UI = "__ui";
const DISABLED = 1, SELECTED = 2;
const ALLOWED_TAGS = new Set([
  "div", "section", "header", "footer", "nav", "main", "article", "aside", "form", "figure", "figcaption", "blockquote",
  "ul", "ol", "li", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "p", "h1", "h2", "h3", "h4", "h5", "h6", "pre",
  "span", "strong", "b", "em", "i", "code", "small", "label", "kbd", "samp", "mark", "time", "abbr", "s", "u", "a", "button",
]);
const ISLAND_TAGS = new Set(["input", "textarea", "select", "option", "dialog", "video", "audio", "iframe", "canvas"]);
const IGNORED_ATTRS = /^(key|role|title|tabIndex|type|rel|aria-(label|labelledby|describedby|expanded|checked|current|live|hidden|controls|haspopup|level|valuenow|valuemin|valuemax))$/;
const HOOKS = /^use(State|Effect|LayoutEffect|Memo|Ref|Callback|Reducer|Context|Id|Transition|DeferredValue|SyncExternalStore)$/;
const ALLOCATING_METHODS = new Set(["slice", "substring", "substr", "toUpperCase", "toLowerCase", "trim", "trimStart", "trimEnd",
  "padStart", "padEnd", "repeat", "replace", "replaceAll", "split", "concat", "toFixed", "toPrecision", "toLocaleString",
  "toString", "join", "map", "filter", "flat", "flatMap", "toSorted", "toReversed", "toSpliced", "with", "entries", "keys", "values",
  "normalize", "localeCompare", "at", "charAt", "match", "matchAll"]);
/** Array methods that don't change the array: in event handlers they run on a plain copy of the list. */
const READ_METHODS = new Set(["map", "filter", "find", "findLast", "findLastIndex", "slice", "concat", "join", "flatMap",
  "lastIndexOf", "entries", "keys", "values", "toSorted", "toReversed", "with", "toString", "toLocaleString", "flat"]);

interface Alias { readonly list: ListInfo; row: ts.Expression }
interface View { readonly list: ListInfo; readonly ident: ts.Identifier }
interface Ctx {
  /** Code that runs on every drawn frame (component bodies): allocations are reported. */
  readonly frame: boolean;
  /** The innermost function being compiled (original node), for closure capture analysis. */
  readonly fn: ts.Node | null;
}
/** A condition chosen at runtime that picks between class names. */
interface Bit { readonly ident: ts.Identifier; readonly cond: ts.Expression }
interface ElCtx { readonly tag: string; readonly id: string | null; readonly bits: readonly Bit[]; readonly classes: (on: ReadonlySet<Bit>) => string[]; readonly parent: ElCtx | null }
interface Scope {
  readonly ctx: Ctx;
  readonly el: ElCtx | null;
  readonly dir: 0 | 1 | null;
  /** Style for text written directly in the current container (registered on first use). */
  readonly textStyle: () => ts.Expression;
  readonly inLoop: boolean;
}
type Part =
  | { readonly k: "lit"; readonly s: string }
  | { readonly k: "num" | "str" | "bytes" | "fixed" | "any"; readonly e: ts.Expression }
  | { readonly k: "col"; readonly col: ts.Expression; readonly row: ts.Expression }
  | { readonly k: "if"; readonly cond: ts.Expression; readonly yes: readonly Part[]; readonly no: readonly Part[] };

const f = ts.factory;
const id = (name: string): ts.Identifier => f.createIdentifier(name);
const prop = (e: ts.Expression, name: string): ts.PropertyAccessExpression => f.createPropertyAccessExpression(e, name);
const call = (callee: ts.Expression, ...args: ts.Expression[]): ts.CallExpression => f.createCallExpression(callee, undefined, args);
const rt = (name: string): ts.PropertyAccessExpression => prop(id(RT), name);
const ui = (method: string, ...args: ts.Expression[]): ts.CallExpression => call(prop(id(UI), method), ...args);
const stmt = (e: ts.Expression): ts.ExpressionStatement => f.createExpressionStatement(e);
const num = (n: number): ts.Expression => n < 0 ? f.createPrefixUnaryExpression(ts.SyntaxKind.MinusToken, f.createNumericLiteral(-n)) : f.createNumericLiteral(n);
const hex = (n: number): ts.Expression => f.createNumericLiteral("0x" + (n >>> 0).toString(16).padStart(8, "0"));
const constDecl = (name: ts.Identifier | string, init: ts.Expression, kind = ts.NodeFlags.Const): ts.VariableStatement =>
  f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(name, undefined, undefined, init)], kind));
const block = (stmts: readonly ts.Statement[]): ts.Block => f.createBlock(stmts, true);
const elemAt = (e: ts.Expression, i: ts.Expression): ts.ElementAccessExpression => f.createElementAccessExpression(e, i);
const bin = (l: ts.Expression, op: ts.BinaryOperator, r: ts.Expression): ts.BinaryExpression => f.createBinaryExpression(l, op, r);
const cond = (c: ts.Expression, a: ts.Expression, b: ts.Expression): ts.ConditionalExpression => f.createConditionalExpression(c, undefined, a, undefined, b);
const paren = (e: ts.Expression): ts.Expression => f.createParenthesizedExpression(e);
const loop = (v: ts.Identifier, limit: ts.Expression, body: readonly ts.Statement[], label?: ts.Identifier): ts.Statement => {
  const s = f.createForStatement(
    f.createVariableDeclarationList([f.createVariableDeclaration(v, undefined, undefined, num(0))], ts.NodeFlags.Let),
    bin(v, ts.SyntaxKind.LessThanToken, limit), f.createPostfixIncrement(v), block(body));
  return label ? f.createLabeledStatement(label, s) : s;
};

function unparen(e: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression;
  return e;
}

/** Runs `fn` on the first call and returns its result from then on. */
function once<T>(fn: () => T): () => T {
  let done = false, value: T | undefined;
  return () => (done ? value! : ((done = true), (value = fn())));
}

/** JSX text the way React reads it: lines trimmed, blank lines dropped, joined by single spaces. */
function jsxText(raw: string): string {
  if (!raw.includes("\n")) return raw;
  const lines = raw.split(/\r?\n/);
  let out = "";
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!.replace(/\t/g, " ");
    if (i > 0) line = line.replace(/^ +/, "");
    if (i < lines.length - 1) line = line.replace(/ +$/, "");
    if (line) out += (out ? " " : "") + line;
  }
  return out;
}

const decodeEntities = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|middot|times|hellip|mdash|ndash|copy);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(Number(k.slice(1)));
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", middot: "·", times: "×", hellip: "…", mdash: "—", ndash: "–", copy: "©" } as Record<string, string>)[k] ?? m;
  });

/** Stable JSON for style fields (font as a call to __rt.font). */
function styleKey(fields: StyleFields): string {
  return JSON.stringify(Object.keys(fields).sort().map((k) => [k, fields[k]]));
}

export class ModuleTransform {
  readonly diags: Diagnostic[] = [];
  changed = false;
  private readonly checker: ts.TypeChecker;
  private readonly labels = new Map<string, string>();
  private readonly styles = new Map<string, { key: string; fields: readonly StyleFields[] }>();
  private readonly prologue: ts.Statement[] = [];
  private readonly epilogue: ts.Statement[] = [];
  private readonly imports = new Map<string, ts.Identifier>();
  private readonly aliases = new Map<ts.Symbol, Alias>();
  private readonly views = new Map<ts.Symbol, View>();
  private readonly subst = new Map<ts.Symbol, ts.Expression>();
  private readonly linted = new Set<ts.Node>();
  private n = 0;
  private readonly sf: ts.SourceFile;
  private readonly shared: Shared;
  private readonly context: ts.TransformationContext;
  /** <body> for every combination of root classes (theme modes); one entry when there are none. */
  private readonly bodies: readonly El[];

  constructor(sf: ts.SourceFile, shared: Shared, context: ts.TransformationContext) {
    this.sf = sf; this.shared = shared; this.context = context;
    this.checker = shared.checker;
    this.bodies = Array.from({ length: 1 << shared.modes.length }, (_, m) => bodyWith(shared.modes.filter((_, k) => m & (1 << k))));
  }

  private uid(prefix: string): ts.Identifier { return id(`__${prefix}${this.n++}`); }

  err(node: ts.Node, message: string): void {
    const pos = node.pos >= 0 && node.getSourceFile() ? node.getStart(this.sf) : 0;
    const lc = this.sf.getLineAndCharacterOfPosition(pos);
    this.diags.push({ file: this.sf.fileName, line: lc.line + 1, col: lc.character + 1, message });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Symbols and types
  // -------------------------------------------------------------------------------------------------------------

  private sym(node: ts.Node): ts.Symbol | undefined {
    if (node.pos < 0) return undefined;
    let s = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? this.checker.getShorthandAssignmentValueSymbol(node.parent) : this.checker.getSymbolAtLocation(node);
    if (s && s.flags & ts.SymbolFlags.Alias) s = this.checker.getAliasedSymbol(s);
    return s;
  }
  private listOf(e: ts.Expression): ListInfo | undefined {
    e = unparen(e);
    if (!ts.isIdentifier(e)) return undefined;
    const s = this.sym(e);
    return s ? this.shared.lists.get(s) : undefined;
  }
  private aliasOf(e: ts.Expression): Alias | undefined {
    e = unparen(e);
    if (ts.isIdentifier(e)) { const s = this.sym(e); return s ? this.aliases.get(s) : undefined; }
    if (ts.isElementAccessExpression(e)) {
      const list = this.listOf(e.expression);
      if (list && list.kind !== "num") return { list, row: this.visitExpr(e.argumentExpression, { frame: false, fn: null }) };
      const v = this.viewOf(e.expression);
      if (v) return { list: v.list, row: elemAt(prop(v.ident, "items"), this.visitExpr(e.argumentExpression, { frame: false, fn: null })) };
    }
    return undefined;
  }
  private viewOf(e: ts.Expression): View | undefined {
    e = unparen(e);
    if (!ts.isIdentifier(e)) return undefined;
    const s = this.sym(e);
    return s ? this.views.get(s) : undefined;
  }
  private typeIs(t: ts.Type, flags: ts.TypeFlags): boolean {
    if (t.isUnion()) return t.types.every((u) => this.typeIs(u, flags));
    return (t.flags & flags) !== 0;
  }
  private typeName(t: ts.Type): string { return (t.aliasSymbol ?? t.getSymbol())?.getName() ?? ""; }

  /** The expression naming list `l` in this module, importing it when it is declared elsewhere. */
  private listRef(l: ListInfo): ts.Expression {
    const file = l.decl.getSourceFile();
    if (file === this.sf) return id(l.name);
    const key = file.fileName + "#" + l.name;
    let ident = this.imports.get(key);
    if (!ident) {
      // Reuse the module's own import of the list when it has one.
      for (const st of this.sf.statements) {
        const nb = ts.isImportDeclaration(st) ? st.importClause?.namedBindings : undefined;
        if (!nb || !ts.isNamedImports(nb)) continue;
        for (const el of nb.elements) if (!el.isTypeOnly && this.sym(el.name) === l.symbol) ident = id(el.name.text);
      }
    }
    if (!ident) {
      ident = this.uid("l");
      let spec = path.relative(path.dirname(this.sf.fileName), file.fileName).replace(/\\/g, "/");
      if (!spec.startsWith(".")) spec = "./" + spec;
      this.prologue.unshift(f.createImportDeclaration(undefined,
        f.createImportClause(undefined, undefined, f.createNamedImports([f.createImportSpecifier(false, id(l.name), ident)])),
        f.createStringLiteral(spec)));
    }
    this.imports.set(key, ident);
    return ident;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Module
  // -------------------------------------------------------------------------------------------------------------

  run(): ts.SourceFile {
    for (const d of this.shared.fileDiags.get(this.sf.fileName) ?? []) this.diags.push(d);
    const top: Ctx = { frame: false, fn: null };
    const body: ts.Statement[] = [];
    let lastImport = -1;
    for (const s of this.sf.statements) {
      if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && /\.css(\?.*)?$/.test(s.moduleSpecifier.text) && !s.importClause) {
        this.changed = true;
        continue;
      }
      const out = this.visitStmt(s, top, null);
      for (const o of Array.isArray(out) ? out : out ? [out] : []) {
        body.push(o as ts.Statement);
        if (ts.isImportDeclaration(o)) lastImport = body.length - 1;
      }
    }
    if (!this.changed) return this.sf;
    const head: ts.Statement[] = [];
    head.push(f.createImportDeclaration(undefined, f.createImportClause(undefined, undefined, f.createNamespaceImport(id(RT))), f.createStringLiteral("@kite/compile/runtime")));
    const imports = this.prologue.filter(ts.isImportDeclaration), rest = this.prologue.filter((s) => !ts.isImportDeclaration(s));
    head.push(...imports);
    if (this.labels.size) {
      head.push(constDecl("__L", call(rt("labels"), f.createObjectLiteralExpression(
        [...this.labels].map(([text, key]) => f.createPropertyAssignment(key, f.createStringLiteral(text))), true))));
    }
    if (this.styles.size) {
      head.push(constDecl("__S", call(rt("styles"), f.createObjectLiteralExpression(
        [...this.styles.values()].map(({ key, fields }) => f.createPropertyAssignment(key, this.styleObject(fields[0]!))), true))));
    }
    const bgs = this.bodies.map((b) => this.background(b));
    if (this.bodies.length > 1 && this.styles.size) {
      // Every root-class combination: the runtime rewrites the styles in place when a root class changes.
      const variants = this.bodies.map((_, m) => f.createObjectLiteralExpression(
        [...this.styles.values()].map(({ key, fields }) => f.createPropertyAssignment(key, this.styleObject(fields[m]!))), true));
      head.push(stmt(call(rt("themed"), id("__S"), f.createArrayLiteralExpression(this.shared.modes.map((m) => f.createStringLiteral(m))),
        f.createArrayLiteralExpression(variants, true), ...(bgs[0] !== null ? [f.createArrayLiteralExpression(bgs.map((b) => hex(b ?? 0xffffffff)))] : []))));
    }
    if (bgs[0] !== null && this.styles.size) head.push(stmt(call(rt("setBackground"), hex(bgs[0]!))));
    head.push(...rest);
    body.splice(lastImport + 1, 0, ...head);
    body.push(...this.epilogue);
    return f.updateSourceFile(this.sf, body);
  }

  private background(body: El): number | null {
    const c = this.shared.cascade;
    for (let el: El | null = body; el; el = el.parent) {
      const v = c.compute(el).get("background-color");
      if (v) { const col = parseColor(v.v); if (col) return col; }
    }
    return null;
  }

  private styleObject(fields: StyleFields): ts.ObjectLiteralExpression {
    const props: ts.PropertyAssignment[] = [];
    for (const k of Object.keys(fields).sort()) {
      const v = fields[k]!;
      let e: ts.Expression;
      if (typeof v === "boolean") e = v ? f.createTrue() : f.createFalse();
      else if (typeof v === "number") e = /^(bg|hoverBg|activeBg|selectedBg|border|hoverBorder|selectedBorder|color|selectedColor)$/.test(k) ? hex(v) : num(v);
      else {
        const font = v as FontLit;
        const args: ts.Expression[] = [f.createStringLiteral(font.family), num(font.size)];
        const tail: (ts.Expression | undefined)[] = [
          font.weight !== undefined ? num(font.weight) : undefined,
          font.style ? f.createStringLiteral(font.style) : undefined,
          font.lineHeight !== undefined ? num(font.lineHeight) : undefined,
        ];
        while (tail.length && tail[tail.length - 1] === undefined) tail.pop();
        for (const t of tail) args.push(t ?? f.createVoidZero());
        e = call(rt("font"), ...args);
      }
      props.push(f.createPropertyAssignment(k, e));
    }
    return f.createObjectLiteralExpression(props, false);
  }

  private label(text: string): ts.Expression {
    let key = this.labels.get(text);
    if (!key) { key = "l" + this.labels.size; this.labels.set(text, key); }
    this.changed = true;
    return prop(id("__L"), key);
  }

  /** Registers a style (the same in every theme, or one StyleFields per root-class combination). */
  private style(fields: StyleFields | readonly StyleFields[]): ts.Expression {
    const perMode = Array.isArray(fields) ? fields as readonly StyleFields[] : this.bodies.map(() => fields as StyleFields);
    const k = perMode.map(styleKey).join("|");
    let s = this.styles.get(k);
    if (!s) { s = { key: "s" + this.styles.size, fields: perMode }; this.styles.set(k, s); }
    this.changed = true;
    return prop(id("__S"), s.key);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Statements and expressions
  // -------------------------------------------------------------------------------------------------------------

  /** Visits a statement; `ret` replaces return statements (in JSX bodies, inlined handlers and loops). */
  private visitStmt(node: ts.Node, ctx: Ctx, ret: ((r: ts.ReturnStatement) => ts.Statement[]) | null): ts.VisitResult<ts.Node> {
    if (ret && ts.isReturnStatement(node)) return ret(node);
    if (ts.isVariableStatement(node)) {
      const out = this.variableStatement(node, ctx);
      if (out) return out;
    }
    if (ts.isForOfStatement(node)) {
      const out = this.forOf(node, ctx, ret);
      if (out) return out;
    }
    if (ts.isExpressionStatement(node)) {
      const out = this.statementCall(node.expression, ctx);
      if (out) return out;
    }
    if (ts.isBlock(node) || ts.isIfStatement(node) || ts.isIterationStatement(node, false) || ts.isSwitchStatement(node) || ts.isCaseBlock(node)
      || ts.isCaseClause(node) || ts.isDefaultClause(node) || ts.isTryStatement(node) || ts.isCatchClause(node) || ts.isLabeledStatement(node)) {
      return ts.visitEachChild(node, (c) => (ts.isStatement(c) || ts.isCaseBlock(c) || ts.isCaseClause(c) || ts.isDefaultClause(c) || ts.isCatchClause(c) || ts.isBlock(c))
        ? this.visitStmt(c, ctx, ret) : this.visit(c, ctx), this.context);
    }
    return this.visit(node, ctx);
  }

  private visitExpr(e: ts.Expression, ctx: Ctx): ts.Expression { return this.visit(e, ctx) as ts.Expression; }

  private visit(node: ts.Node, ctx: Ctx): ts.VisitResult<ts.Node> {
    if (ctx.frame) this.lint(node);
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
      this.err(node, "JSX must be returned from a component (or written inside other JSX): it isn't a value at runtime");
      return f.createNull();
    }
    if (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
      if (this.returnsJsx(node)) return this.component(node, ctx);
      const inner: Ctx = { frame: false, fn: node };
      return ts.visitEachChild(node, (c) => c === node.body && ts.isBlock(c) ? this.visitStmt(c, inner, null) : this.visit(c, inner), this.context);
    }
    if (ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node) || ts.isGetAccessor(node) || ts.isSetAccessor(node)) {
      const inner: Ctx = { frame: false, fn: node };
      return ts.visitEachChild(node, (c) => this.visit(c, inner), this.context);
    }
    if (ts.isCallExpression(node)) { const out = this.callExpr(node, ctx); if (out) return out; }
    if (ts.isPropertyAccessExpression(node)) { const out = this.propertyAccess(node, ctx); if (out) return out; }
    if (ts.isElementAccessExpression(node)) { const out = this.elementAccess(node, ctx); if (out) return out; }
    if (ts.isBinaryExpression(node)) { const out = this.binary(node, ctx); if (out) return out; }
    if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)) {
      const target = this.fieldTarget(node.operand, ctx, node);
      if (target) {
        this.changed = true;
        return ts.isPrefixUnaryExpression(node) ? f.createPrefixUnaryExpression(node.operator, target) : f.createPostfixUnaryExpression(target, node.operator);
      }
    }
    if (ts.isVariableStatement(node)) { const out = this.variableStatement(node, ctx); if (out) return out; }
    if (ts.isIdentifier(node)) return this.identifier(node, ctx);
    if (ts.isStatement(node) && !ts.isExpressionStatement(node)) {
      return ts.visitEachChild(node, (c) => ts.isStatement(c) || ts.isBlock(c) ? this.visitStmt(c, ctx, null) : this.visit(c, ctx), this.context);
    }
    return ts.visitEachChild(node, (c) => this.visit(c, ctx), this.context);
  }

  private identifier(node: ts.Identifier, ctx: Ctx): ts.Node {
    const s = this.sym(node);
    if (!s) return node;
    const sub = this.subst.get(s);
    if (sub && !this.isDeclName(node)) return sub;
    const parent = node.parent;
    if (this.isDeclName(node) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent) || ts.isTypeQueryNode(parent)) return node;
    if (this.shared.lists.has(s)) {
      this.err(node, `\`${node.text}\` is a list compiled into columns: it can't be passed around as an array. Use its methods, index it, or loop over it (at the boundary, \`[...${node.text}]\` isn't available: use \`${node.text}.map(…)\` in an event handler)`);
      return node;
    }
    const alias = this.aliases.get(s);
    if (alias) {
      if (ts.isBinaryExpression(parent) && /^(===|!==|==|!=)$/.test(ts.tokenToString(parent.operatorToken.kind) ?? "")) { this.changed = true; return alias.row; }
      this.err(node, `\`${node.text}\` is a row of \`${alias.list.name}\` (compiled into columns), not an object: read its fields (\`${node.text}.field\`), or pass it to a component prop typed as the row type`);
      return alias.row;
    }
    if (this.views.has(s)) this.err(node, `\`${node.text}\` is a filtered view of \`${this.views.get(s)!.list.name}\`: use \`.map()\`, \`.length\` or index it`);
    void ctx;
    return node;
  }

  private isDeclName(node: ts.Identifier): boolean {
    const p = node.parent;
    return (ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isBindingElement(p) || ts.isPropertyAssignment(p)
      || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isClassDeclaration(p) || ts.isInterfaceDeclaration(p)
      || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isEnumMember(p)) && (p as { name?: ts.Node }).name === node
      || (ts.isPropertyAccessExpression(p) && p.name === node) || ts.isQualifiedName(p) || ts.isLabeledStatement(p) || ts.isBreakOrContinueStatement(p)
      || ts.isJsxAttribute(p) || (ts.isTypeReferenceNode(p));
  }

  /** Frame code: report constructs that allocate on every drawn frame. */
  private lint(node: ts.Node): void {
    if (this.linted.has(node)) return;
    let what = "";
    if (ts.isArrayLiteralExpression(node)) what = "An array literal";
    else if (ts.isObjectLiteralExpression(node)) what = "An object literal";
    else if (ts.isSpreadElement(node) || ts.isSpreadAssignment(node)) what = "Spreading";
    else if (ts.isTemplateExpression(node)) what = "A template string";
    else if (ts.isNewExpression(node)) what = "`new`";
    else if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) what = "A function created here";
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
      && (this.typeIs(this.checker.getTypeAtLocation(node.left), ts.TypeFlags.StringLike) || this.typeIs(this.checker.getTypeAtLocation(node.right), ts.TypeFlags.StringLike))) {
      what = "Joining strings with `+`";
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && (callee.text === "String" || callee.text === "Number" && false)) what = "`String()`";
      else if (ts.isPropertyAccessExpression(callee)) {
        const name = callee.name.text, obj = callee.expression;
        if (ts.isIdentifier(obj) && (obj.text === "JSON" || (obj.text === "Object" && /^(keys|values|entries|assign|fromEntries)$/.test(name)) || (obj.text === "Array" && /^(from|of)$/.test(name)))) what = `\`${obj.text}.${name}()\``;
        else if (ALLOCATING_METHODS.has(name) && !this.listOf(obj) && !this.viewOf(obj)) {
          const t = this.checker.getTypeAtLocation(obj);
          if (this.typeIs(t, ts.TypeFlags.StringLike) || this.checker.isArrayType(t) || this.checker.isTupleType(t) || (t.flags & ts.TypeFlags.NumberLike && /^to/.test(name))) what = `\`.${name}()\``;
        }
      }
    }
    if (what) {
      this.linted.add(node);
      this.err(node, `${what} allocates on every frame in a component. Move it to an event handler or startup code, or precompute it outside the component`);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lists
  // -------------------------------------------------------------------------------------------------------------

  private variableStatement(node: ts.VariableStatement, ctx: Ctx): ts.Statement[] | undefined {
    // Which declarations need rewriting: lowered lists, row aliases (`const t = todos[i]`), per-frame views.
    type Special = { kind: "list"; list: ListInfo } | { kind: "alias"; list: ListInfo; init: ts.ElementAccessExpression } | { kind: "view"; list: ListInfo; init: ts.CallExpression };
    const specials = node.declarationList.declarations.map((d): Special | undefined => {
      if (!ts.isIdentifier(d.name)) return undefined;
      const s = this.sym(d.name);
      const list = s ? this.shared.lists.get(s) : undefined;
      if (list && list.decl === d) return { kind: "list", list };
      const init = d.initializer ? unparen(d.initializer) : undefined;
      if (init && ts.isElementAccessExpression(init)) {
        const l = this.listOf(init.expression);
        if (l && l.kind !== "num") return { kind: "alias", list: l, init };
      }
      if (ctx.frame && init && ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression) && init.expression.name.text === "filter") {
        const l = this.listOf(init.expression.expression);
        if (l && l.kind !== "num") return { kind: "view", list: l, init };
      }
      return undefined;
    });
    if (!specials.some(Boolean)) return undefined;
    this.changed = true;
    const out: ts.Statement[] = [];
    node.declarationList.declarations.forEach((d, k) => {
      const sp = specials[k];
      if (!sp) { out.push(f.createVariableStatement(node.modifiers, f.createVariableDeclarationList([this.visit(d, ctx) as ts.VariableDeclaration], node.declarationList.flags))); return; }
      const name = d.name as ts.Identifier, s = this.sym(name)!;
      if (sp.kind === "list") out.push(this.listDeclaration(node, d, sp.list));
      else if (sp.kind === "alias") {
        const row = this.visitExpr(sp.init.argumentExpression, ctx);
        this.aliases.set(s, { list: sp.list, row: id(name.text) });
        out.push(constDecl(name.text, row));
      } else out.push(...this.viewDeclaration(s, sp.list, sp.init, ctx));
    });
    return out;
  }

  private listDeclaration(node: ts.VariableStatement, d: ts.VariableDeclaration, l: ListInfo): ts.Statement {
    const top: Ctx = { frame: false, fn: null };
    const init = d.initializer ? unparen(d.initializer) : undefined;
    let initArg: ts.Expression | undefined;
    if (init && !(ts.isArrayLiteralExpression(init) && init.elements.length === 0)) {
      if (!ts.isArrayLiteralExpression(init)) this.err(init, `initialize \`${l.name}\` with an array literal (or [] and fill it at startup)`);
      else initArg = this.visitExpr(init, top);
    }
    const name = f.createStringLiteral(l.name);
    let value: ts.Expression;
    if (l.kind === "num") value = call(rt("numList"), name, f.createStringLiteral(l.store), num(l.cap), ...(initArg ? [initArg] : []));
    else if (l.kind === "text") value = call(rt("textList"), name, num(l.cap), ...(initArg ? [initArg] : []));
    else {
      const schema = f.createObjectLiteralExpression([...l.fields].map(([k, fi]) => f.createPropertyAssignment(k, f.createStringLiteral(fi.kind === "num" ? fi.store : fi.kind))), false);
      value = call(rt("tableList"), name, schema, num(l.cap), ...(initArg ? [initArg] : []));
    }
    const mods = node.modifiers?.filter((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    return f.createVariableStatement(mods, f.createVariableDeclarationList([f.createVariableDeclaration(l.name, undefined, undefined, value)], ts.NodeFlags.Const));
  }

  private viewDeclaration(s: ts.Symbol, l: ListInfo, init: ts.CallExpression, ctx: Ctx): ts.Statement[] {
    const ident = this.uid("v");
    this.prologue.push(constDecl(ident, call(rt("view"), num(l.cap))));
    this.views.set(s, { list: l, ident });
    const pred = init.arguments[0];
    const r = this.uid("r");
    const test = pred ? this.inlinePredicate(pred, l, [r, r], ctx) : undefined;
    if (!test) return [];
    return [
      stmt(call(prop(ident, "clear"))),
      loop(r, prop(this.listRef(l), "length"), [f.createIfStatement(test, stmt(call(prop(ident, "push"), r)))]),
    ];
  }

  /** The body of a one-expression predicate, with its parameters bound to `args` (row or value, then index). */
  private inlinePredicate(fn: ts.Expression, l: ListInfo, args: readonly ts.Expression[], ctx: Ctx): ts.Expression | undefined {
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) { this.err(fn, "pass an inline function here"); return undefined; }
    let body: ts.Expression | undefined;
    if (!ts.isBlock(fn.body)) body = fn.body;
    else if (fn.body.statements.length === 1 && ts.isReturnStatement(fn.body.statements[0]!) && fn.body.statements[0].expression) body = fn.body.statements[0].expression;
    if (!body) { this.err(fn, "use a one-expression predicate here (`t => !t.done`)"); return undefined; }
    const restore = this.bindParams(fn, l, args);
    const out = this.visitExpr(body, ctx);
    restore();
    return out;
  }

  /** Binds callback parameters: row aliases for table/text lists, plain values otherwise. Returns an undo. */
  private bindParams(fn: ts.SignatureDeclaration, l: ListInfo, rows: readonly ts.Expression[]): () => void {
    const set: ts.Symbol[] = [], subs: ts.Symbol[] = [];
    fn.parameters.forEach((p, k) => {
      if (!ts.isIdentifier(p.name)) { this.err(p, "destructuring list items isn't supported: name the item"); return; }
      const s = this.sym(p.name);
      if (!s || k >= rows.length) return;
      if (k === 0 && l.kind !== "num") { this.aliases.set(s, { list: l, row: rows[0]! }); set.push(s); }
      else { this.subst.set(s, rows[k]!); subs.push(s); }
    });
    return () => { for (const s of set) this.aliases.delete(s); for (const s of subs) this.subst.delete(s); };
  }

  /** `for (const t of todos)`: an index loop. */
  private forOf(node: ts.ForOfStatement, ctx: Ctx, ret: ((r: ts.ReturnStatement) => ts.Statement[]) | null): ts.Statement | undefined {
    const l = this.listOf(node.expression), v = l ? undefined : this.viewOf(node.expression);
    if (!l && !v) return undefined;
    this.changed = true;
    const decl = ts.isVariableDeclarationList(node.initializer) ? node.initializer.declarations[0] : undefined;
    if (!decl || !ts.isIdentifier(decl.name)) { this.err(node.initializer, "name the loop variable (destructuring list items isn't supported)"); return f.createEmptyStatement(); }
    const s = this.sym(decl.name)!;
    const list = (l ?? v!.list), k = this.uid("k");
    const body = (): ts.Statement[] => {
      const b = this.visitStmt(node.statement, ctx, ret);
      return (Array.isArray(b) ? b : [b]) as ts.Statement[];
    };
    if (list.kind === "num") {
      const ref = this.listRef(list), read = elemAt(prop(ref, "items"), k);
      return loop(k, prop(ref, "length"), [constDecl(decl.name.text, list.store === "bool" ? bin(read, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0)) : read), ...body()]);
    }
    if (v) {
      this.aliases.set(s, { list, row: id(decl.name.text) });
      return loop(k, elemAt(prop(v.ident, "count"), num(0)), [constDecl(decl.name.text, elemAt(prop(v.ident, "items"), k)), ...body()]);
    }
    const row = id(decl.name.text);
    this.aliases.set(s, { list, row });
    return loop(row, prop(this.listRef(list), "length"), body());
  }

  /** Statement-level list calls whose value is unused: splice, sort, forEach, push of objects… */
  private statementCall(e: ts.Expression, ctx: Ctx): ts.Statement | ts.Statement[] | undefined {
    e = unparen(e);
    if (!ts.isCallExpression(e) || !ts.isPropertyAccessExpression(e.expression)) return undefined;
    const l = this.listOf(e.expression.expression);
    if (!l) return undefined;
    const method = e.expression.name.text, ref = this.listRef(l), args = e.arguments;
    this.changed = true;
    switch (method) {
      case "forEach": {
        const fn = args[0];
        if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) { this.err(e, "pass an inline function to forEach"); return f.createEmptyStatement(); }
        const k = this.uid("k"), label = this.uid("e");
        const pre: ts.Statement[] = [];
        let restore: () => void;
        if (l.kind === "num") {
          const read = elemAt(prop(ref, "items"), k);
          const item = this.uid("x");
          pre.push(constDecl(item, l.store === "bool" ? bin(read, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0)) : read));
          restore = this.bindParams(fn, l, [item, k]);
        } else restore = this.bindParams(fn, l, [k, k]);
        const body = ts.isBlock(fn.body)
          ? (this.visitStmt(fn.body, { frame: ctx.frame, fn: ctx.fn }, (r) => [...(r.expression ? [stmt(this.visitExpr(r.expression, ctx))] : []), f.createContinueStatement(label)]) as ts.Statement)
          : stmt(this.visitExpr(fn.body, ctx));
        restore();
        return loop(k, prop(ref, "length"), [...pre, body], label);
      }
      case "splice": {
        if (args.length < 1) return undefined;
        // splice() clamps its start: negative counts from the end, past the end means the end.
        const at = this.uid("i");
        const out: ts.Statement[] = [constDecl(at, call(rt("spliceAt"), ref, this.visitExpr(args[0]!, ctx)))];
        if (args.length >= 2) out.push(stmt(call(prop(ref, "removeRange"), at, this.visitExpr(args[1]!, ctx))));
        else out.push(stmt(call(prop(ref, "truncate"), at)));
        args.slice(2).forEach((a, k) => out.push(stmt(this.insertCall(l, ref, bin(at, ts.SyntaxKind.PlusToken, num(k)), a, ctx))));
        return block(out);
      }
      case "pop":
        if (l.kind !== "num") return stmt(call(prop(ref, "truncate"), bin(prop(ref, "length"), ts.SyntaxKind.MinusToken, num(1))));
        return undefined;
      case "shift":
        if (l.kind !== "num") return stmt(call(prop(ref, "removeAt"), num(0)));
        return undefined;
      default:
        return undefined;
    }
  }

  private insertCall(l: ListInfo, ref: ts.Expression, at: ts.Expression, value: ts.Expression, ctx: Ctx): ts.Expression {
    const v = this.visitExpr(value, ctx);
    return l.kind === "num" ? call(rt("insert1"), ref, at, this.numValue(l, v)) : l.kind === "text" ? call(rt("insertText"), ref, at, v) : call(rt("insertRow"), ref, at, v);
  }
  private pushCall(l: ListInfo, ref: ts.Expression, value: ts.Expression, ctx: Ctx): ts.Expression {
    const v = this.visitExpr(value, ctx);
    return l.kind === "num" ? call(rt("push1"), ref, this.numValue(l, v)) : l.kind === "text" ? call(rt("pushText"), ref, v) : call(rt("pushRow"), ref, v);
  }
  private numValue(l: ListInfo, v: ts.Expression): ts.Expression { return l.store === "bool" ? cond(paren(v), num(1), num(0)) : v; }
  /** A value read from a number list: booleans for boolean lists (undefined stays undefined). */
  private boolOut(l: ListInfo, e: ts.Expression): ts.Expression { return l.store === "bool" ? call(rt("asBool"), e) : e; }

  private callExpr(node: ts.CallExpression, ctx: Ctx): ts.Node | undefined {
    const callee = node.expression;
    if (ts.isIdentifier(callee) && HOOKS.test(callee.text)) {
      this.err(node, `\`${callee.text}\` (React hooks) isn't supported: keep state in module-level variables or @cap lists, and change it in event handlers`);
      return undefined;
    }
    if (!ts.isPropertyAccessExpression(callee)) {
      if (this.isJsxFunctionCall(node)) this.err(node, "a function returning JSX can only be called inside JSX (`{renderRow(i)}`)");
      return undefined;
    }
    const obj = callee.expression, method = callee.name.text;
    // Text fields: t.title.includes(q), t.title.toLowerCase().includes(q.toLowerCase()).
    if (method === "includes" || method === "startsWith" || method === "endsWith") {
      const out = this.textSearch(node, ctx);
      if (out) return out;
    }
    const view = this.viewOf(obj);
    if (view) {
      if (method === "map") { this.err(node, "`.map()` over a filtered view renders JSX: use it inside JSX"); return undefined; }
      this.err(node, `\`${method}\` isn't available on a filtered view: use \`.map()\` in JSX, \`.length\` or an index`);
      return undefined;
    }
    // todos.filter(p).length: count without building an array.
    const l = this.listOf(obj);
    if (!l) {
      if (ts.isCallExpression(obj) && ts.isPropertyAccessExpression(obj.expression) && obj.expression.name.text === "filter" && this.listOf(obj.expression.expression)) {
        this.err(node, `\`.filter(…).${method}()\` builds an array: loop over the list instead`);
      }
      return undefined;
    }
    this.changed = true;
    const ref = this.listRef(l), args = node.arguments;
    // A handler or callback that is just a call (`() => todos.sort(…)`) ignores its value.
    const used = !ts.isExpressionStatement(node.parent) && !(ts.isArrowFunction(node.parent) && node.parent.body === node);
    const a = (k: number): ts.Expression => this.visitExpr(args[k]!, ctx);
    switch (method) {
      case "push": {
        if (!args.length) return prop(ref, "length");
        const calls = args.map((v) => this.pushCall(l, ref, v, ctx));
        return calls.length === 1 ? calls[0] : f.createCommaListExpression(calls);
      }
      case "unshift": {
        const calls = args.map((v, k) => this.insertCall(l, ref, num(k), v, ctx));
        return calls.length === 1 ? calls[0] : f.createCommaListExpression(calls);
      }
      case "pop": return l.kind === "num" ? this.boolOut(l, call(prop(ref, "pop"))) : this.boundaryOnly(node, ctx, call(rt("popRow"), ref));
      case "shift": return l.kind === "num" ? this.boolOut(l, call(prop(ref, "removeAt"), num(0))) : this.boundaryOnly(node, ctx, call(rt("shiftRow"), ref));
      case "at": case "indexOf": case "includes":
        if (l.kind === "num") {
          // at(i) takes an index; indexOf/includes take a value (0/1 in a boolean list).
          const callArgs = args.map((_, k) => k === 0 && method !== "at" ? this.numValue(l, a(k)) : a(k));
          const c = call(prop(ref, method), ...callArgs);
          return method === "at" ? this.boolOut(l, c) : c;
        }
        // todos.indexOf(todo) for a row of todos is the row itself.
        if (method === "indexOf" && args[0]) { const al = this.aliasOf(args[0]); if (al && al.list === l) return al.row; }
        break;
      case "fill": if (l.kind === "num" && args.length === 1 && !used) return call(prop(ref, "fill"), this.numValue(l, a(0))); break;
      case "reverse": if (l.kind === "num" && !used) return call(prop(ref, "reverse")); break;
      case "sort": {
        if (used) { this.err(node, "use `sort()` as a statement: it sorts the list in place"); return node; }
        const fn = args[0];
        if (!fn) { this.err(node, "pass a comparator to sort(): without one, JavaScript sorts numbers as strings"); return node; }
        if (l.kind === "num" && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters.length === 2) {
          const [p, q] = fn.parameters.map((x) => x.name.getText(this.sf));
          const body = ts.isBlock(fn.body) ? undefined : unparen(fn.body).getText(this.sf).replace(/\s+/g, "");
          if (body === `${p}-${q}`) return call(prop(ref, "sortAsc"));
          if (body === `${q}-${p}`) return call(prop(ref, "sortDesc"));
        }
        return this.hoistedCall(ref, "sortBy", fn, l, ctx, 2);
      }
      case "some": case "every": case "findIndex":
        return this.hoistedCall(ref, method, args[0]!, l, ctx, l.kind === "num" ? 2 : 1);
      case "reduce": {
        if (args.length !== 2) { this.err(node, "pass an initial value to reduce()"); return node; }
        return this.hoistedCall(ref, "reduce", args[0]!, l, ctx, l.kind === "num" ? 3 : 2, a(1), true);
      }
      case "find":
        if (l.kind === "num") return this.hoistedCall(rt("findNum"), "", args[0]!, l, ctx, 2, undefined, false, ref);
        if (ctx.frame) { this.err(node, `\`find()\` returns an object: use \`findIndex()\` and \`${l.name}[i].field\``); return node; }
        break;
      case "forEach":
        this.err(node, "use forEach as a statement");
        return node;
      case "splice":
        if (!used) return undefined;
        this.err(node, "splice's return value isn't available on a compiled list");
        return node;
    }
    if (READ_METHODS.has(method) || method === "at" || method === "indexOf" || method === "includes" || method === "find" || method === "some") {
      if (ctx.frame) {
        this.err(node, `\`${l.name}.${method}()\` builds a new array on every frame. Loop over the list in JSX (\`{${l.name}.map(…)}\`), or use it in an event handler`);
        return node;
      }
      // Event handlers and startup code: run the method on a plain copy.
      return call(prop(call(rt("toArray"), ref), method), ...args.map((_, k) => a(k)));
    }
    this.err(node, `\`${l.name}.${method}()\` isn't supported on a compiled list`);
    return node;
  }

  private boundaryOnly(node: ts.Node, ctx: Ctx, e: ts.Expression): ts.Expression {
    if (ctx.frame) this.err(node, "this returns an object, which allocates on every frame: use it in an event handler");
    return e;
  }

  /**
   * `list.method(fn)` with `fn` hoisted to a module-level function (no closure per call). Captured local variables
   * travel through module-level cells set just before the call.
   */
  private hoistedCall(target: ts.Expression, method: string, fn: ts.Expression, l: ListInfo, ctx: Ctx, arity: number, extra?: ts.Expression, accFirst = false, listArg?: ts.Expression): ts.Expression {
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
      this.err(fn, "pass an inline function here");
      return f.createNull();
    }
    const name = this.uid("f");
    const params = Array.from({ length: arity }, (_, k) => fn.parameters[k] && ts.isIdentifier(fn.parameters[k]!.name) ? id((fn.parameters[k]!.name as ts.Identifier).text) : this.uid("p"));
    // Row parameters: comparators take two rows, predicates one, reducers (acc, row).
    const rowParams = l.kind === "num" ? [] : method === "sortBy" ? [0, 1] : accFirst ? [1] : [0];
    const set: ts.Symbol[] = [];
    fn.parameters.forEach((p, k) => {
      if (!ts.isIdentifier(p.name)) { this.err(p, "destructuring list items isn't supported: name the item"); return; }
      const s = this.sym(p.name);
      if (s && rowParams.includes(k)) { this.aliases.set(s, { list: l, row: params[k]! }); set.push(s); }
    });
    // Table predicates get (row): an index parameter is the same number; so do reducers' (acc, row, index).
    const pre: ts.Statement[] = [];
    const indexParam = l.kind === "num" || method === "sortBy" ? undefined : fn.parameters[accFirst ? 2 : 1];
    if (indexParam && ts.isIdentifier(indexParam.name)) pre.push(constDecl(indexParam.name.text, params[accFirst ? 1 : 0]!));
    // Boolean lists store 0/1: their value parameters see booleans.
    if (l.store === "bool") {
      for (const k of method === "sortBy" ? [0, 1] : accFirst ? [1] : [0]) {
        const p = fn.parameters[k];
        if (!p || !ts.isIdentifier(p.name)) continue;
        const raw = this.uid("p");
        params[k] = raw;
        pre.push(constDecl(p.name.text, bin(raw, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0))));
      }
    }
    const captured = this.captures(fn, ctx);
    const cells: ts.Expression[] = [];
    const restoreSubst: ts.Symbol[] = [], restoreAlias: [ts.Symbol, ts.Expression][] = [];
    for (const [s, ident] of captured) {
      const cell = this.uid("c");
      this.prologue.push(f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(cell)], ts.NodeFlags.Let)));
      const alias = this.aliases.get(s);
      cells.push(bin(cell, ts.SyntaxKind.EqualsToken, alias ? alias.row : (this.subst.get(s) ?? id(ident))));
      if (alias) { restoreAlias.push([s, alias.row]); alias.row = cell; }
      else { restoreSubst.push(s); this.subst.set(s, cell); }
    }
    const inner: Ctx = { frame: ctx.frame, fn };
    const body = ts.isBlock(fn.body) ? this.visitStmt(fn.body, inner, null) as ts.Block : block([f.createReturnStatement(this.visitExpr(fn.body, inner))]);
    for (const s of set) this.aliases.delete(s);
    for (const s of restoreSubst) this.subst.delete(s);
    for (const [s, row] of restoreAlias) this.aliases.get(s)!.row = row;
    this.epilogue.push(f.createFunctionDeclaration(undefined, undefined, name, undefined,
      params.map((p) => f.createParameterDeclaration(undefined, undefined, p)), undefined, block([...pre, ...body.statements])));
    const c = listArg ? call(target, listArg, name) : call(prop(target, method), name, ...(extra ? [extra] : []));
    return cells.length ? f.createCommaListExpression([...cells, c]) : c;
  }

  /** Local variables of enclosing functions that `fn` reads (they must travel to a hoisted copy of it). */
  private captures(fn: ts.Node, ctx: Ctx): Map<ts.Symbol, string> {
    void ctx;
    const out = new Map<ts.Symbol, string>();
    const local = (d: ts.Node): boolean => {
      for (let p = d.parent; p && !ts.isSourceFile(p); p = p.parent) if (ts.isFunctionLike(p) || ts.isClassStaticBlockDeclaration(p)) return true;
      return false;
    };
    const walk = (n: ts.Node): void => {
      if (ts.isIdentifier(n) && !this.isDeclName(n)) {
        const s = this.sym(n);
        const d = s?.valueDeclaration ?? s?.declarations?.[0];
        if (s && d && d.getSourceFile() === this.sf && !(d.pos >= fn.pos && d.end <= fn.end) && local(d)
          && s.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.FunctionScopedVariable)) {
          if (ts.isBinaryExpression(n.parent) && n.parent.left === n && n.parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
            this.err(n, `a callback here can't assign \`${n.text}\` from the enclosing function: it runs as a separate function`);
          }
          out.set(s, n.text);
        }
      }
      ts.forEachChild(n, walk);
    };
    walk(fn);
    return out;
  }

  /** t.title.includes(q) and friends on a text field: searches the column's bytes. */
  private textSearch(node: ts.CallExpression, ctx: Ctx): ts.Expression | undefined {
    const callee = node.expression as ts.PropertyAccessExpression;
    let target = unparen(callee.expression), insensitive = false;
    let arg = node.arguments[0];
    if (!arg) return undefined;
    if (ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === "toLowerCase" && !target.arguments.length) {
      const a = unparen(arg);
      if (ts.isCallExpression(a) && ts.isPropertyAccessExpression(a.expression) && a.expression.name.text === "toLowerCase") { arg = a.expression.expression; insensitive = true; target = target.expression.expression; }
      else return undefined;
    }
    const field = this.textField(target, ctx);
    if (!field) return undefined;
    this.changed = true;
    const name = callee.name.text;
    if (insensitive && name !== "includes") { this.err(node, "only `.includes()` can ignore case on a compiled text field"); return f.createFalse(); }
    return call(rt(insensitive ? "textContains" : name === "includes" ? "textIncludes" : name === "startsWith" ? "textStartsWith" : "textEndsWith"), field.col, field.row, this.visitExpr(arg, ctx));
  }

  /** A text field read (`t.title`, `todos[i].title`, a text-list item): its column and row. */
  private textField(e: ts.Expression, ctx: Ctx): { col: ts.Expression; row: ts.Expression } | undefined {
    e = unparen(e);
    if (ts.isPropertyAccessExpression(e)) {
      const a = this.aliasOf(e.expression);
      const fi = a?.list.fields.get(e.name.text);
      if (a && fi?.kind === "text") return { col: prop(this.listRef(a.list), e.name.text), row: this.rowExpr(a, ctx) };
      return undefined;
    }
    const a = this.aliasOf(e);
    if (a && a.list.kind === "text") return { col: prop(this.listRef(a.list), "v"), row: this.rowExpr(a, ctx) };
    void ctx;
    return undefined;
  }
  private rowExpr(a: Alias, ctx: Ctx): ts.Expression { void ctx; return a.row; }

  /** Field reads and the `length` of lists and views. */
  private propertyAccess(node: ts.PropertyAccessExpression, ctx: Ctx): ts.Expression | undefined {
    const name = node.name.text;
    const v = this.viewOf(node.expression);
    if (v && name === "length") { this.changed = true; return elemAt(prop(v.ident, "count"), num(0)); }
    if (this.listOf(node.expression)) { if (name === "length") { this.changed = true; return prop(this.listRef(this.listOf(node.expression)!), "length"); } return undefined; }
    // todos.filter(p).length
    const inner = unparen(node.expression);
    if (name === "length" && ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression) && inner.expression.name.text === "filter") {
      const l = this.listOf(inner.expression.expression);
      if (l && inner.arguments[0]) return this.countCall(l, inner.arguments[0], ctx);
    }
    const a = this.aliasOf(node.expression);
    if (!a) return undefined;
    this.changed = true;
    if (a.list.kind === "text") {
      if (name === "length") { this.err(node, "the length of a compiled text item is in bytes: compare it with `=== \"\"` instead, or decode it in an event handler"); return num(0); }
      return undefined;
    }
    const fi = a.list.fields.get(name);
    if (!fi) { this.err(node, `\`${a.list.name}\` rows have no field \`${name}\``); return node; }
    const col = prop(this.listRef(a.list), name), row = a.row;
    if (fi.kind === "num") return elemAt(col, row);
    if (fi.kind === "bool") return paren(bin(elemAt(col, row), ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0)));
    // Text: comparisons with literals read bytes; elsewhere decode, which allocates.
    const parent = node.parent;
    if (ts.isBinaryExpression(parent) && /^(===|!==|==|!=)$/.test(ts.tokenToString(parent.operatorToken.kind) ?? "")) return undefined;
    if (ctx.frame) { this.err(node, `reading the text field \`${name}\` as a string allocates on every frame: draw it in JSX, compare it, or search it with .includes()`); return node; }
    return call(prop(col, "decode"), row);
  }

  /** `list.filter(p).length`: a hoisted counting reducer, so nothing is allocated. */
  private countCall(l: ListInfo, fn: ts.Expression, ctx: Ctx): ts.Expression {
    this.changed = true;
    const ref = this.listRef(l), acc = this.uid("a"), item = this.uid("r"), index = l.kind === "num" ? this.uid("i") : item;
    const name = this.uid("f"), cells: ts.Expression[] = [];
    const restoreSubst: ts.Symbol[] = [], restoreAlias: [ts.Symbol, ts.Expression][] = [];
    for (const [s, ident] of this.captures(fn, ctx)) {
      const cell = this.uid("c");
      this.prologue.push(f.createVariableStatement(undefined, f.createVariableDeclarationList([f.createVariableDeclaration(cell)], ts.NodeFlags.Let)));
      const alias = this.aliases.get(s);
      cells.push(bin(cell, ts.SyntaxKind.EqualsToken, alias ? alias.row : (this.subst.get(s) ?? id(ident))));
      if (alias) { restoreAlias.push([s, alias.row]); alias.row = cell; } else { this.subst.set(s, cell); restoreSubst.push(s); }
    }
    const test = this.inlinePredicate(fn, l, [l.store === "bool" ? paren(bin(item, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0))) : item, index], { frame: ctx.frame, fn });
    for (const s of restoreSubst) this.subst.delete(s);
    for (const [s, row] of restoreAlias) this.aliases.get(s)!.row = row;
    if (!test) return num(0);
    const params = l.kind === "num" ? [acc, item, index] : [acc, item];
    this.epilogue.push(f.createFunctionDeclaration(undefined, undefined, name, undefined, params.map((p) => f.createParameterDeclaration(undefined, undefined, p)), undefined,
      block([f.createReturnStatement(bin(acc, ts.SyntaxKind.PlusToken, paren(cond(paren(test), num(1), num(0)))))])));
    const c = call(prop(ref, "reduce"), name, num(0));
    return cells.length ? f.createCommaListExpression([...cells, c]) : c;
  }

  private elementAccess(node: ts.ElementAccessExpression, ctx: Ctx): ts.Expression | undefined {
    const l = this.listOf(node.expression);
    if (!l) {
      const v = this.viewOf(node.expression);
      if (v) { this.err(node, "a view item is a row: read its fields (`open[i].title`)"); return node; }
      return undefined;
    }
    this.changed = true;
    const ref = this.listRef(l), i = this.visitExpr(node.argumentExpression, ctx);
    if (l.kind === "num") {
      const read = elemAt(prop(ref, "items"), i);
      return l.store === "bool" ? paren(bin(read, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0))) : read;
    }
    if (l.kind === "text") {
      if (ctx.frame) { this.err(node, `reading \`${l.name}[i]\` as a string allocates on every frame: draw it in JSX or compare it`); return node; }
      return call(prop(prop(ref, "v"), "decode"), i);
    }
    if (ctx.frame) { this.err(node, `\`${l.name}[i]\` is a row, not an object: read its fields (\`${l.name}[i].field\`)`); return node; }
    return call(rt("rowObject"), ref, i);
  }

  /** The writable location for `t.field`, `list[i]` (numbers) or `list[i].field`; reports text/bool misuse. */
  private fieldTarget(e: ts.Expression, ctx: Ctx, op: ts.Node): ts.Expression | undefined {
    e = unparen(e);
    if (ts.isPropertyAccessExpression(e)) {
      const a = this.aliasOf(e.expression);
      if (!a || a.list.kind === "text") return undefined;
      const fi = a.list.fields.get(e.name.text);
      if (!fi) { this.err(e, `\`${a.list.name}\` rows have no field \`${e.name.text}\``); return undefined; }
      if (fi.kind !== "num") { this.err(op, `\`${e.name.text}\` is a ${fi.kind === "bool" ? "boolean" : "text"} field: assign it with \`=\``); return undefined; }
      return elemAt(prop(this.listRef(a.list), e.name.text), a.row);
    }
    if (ts.isElementAccessExpression(e)) {
      const l = this.listOf(e.expression);
      if (!l) return undefined;
      if (l.kind !== "num" || l.store === "bool") { this.err(op, "only number list items can be changed with ++, -- or compound operators"); return undefined; }
      return elemAt(prop(this.listRef(l), "items"), this.visitExpr(e.argumentExpression, ctx));
    }
    return undefined;
  }

  private binary(node: ts.BinaryExpression, ctx: Ctx): ts.Node | undefined {
    const op = node.operatorToken.kind, left = unparen(node.left);
    // Equality of a text field with a string literal: compare bytes.
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) {
      for (const [a, b] of [[node.left, node.right], [node.right, node.left]] as const) {
        const field = this.textField(a, ctx);
        if (!field) continue;
        const other = unparen(b);
        this.changed = true;
        const eq = ts.isStringLiteralLike(other) ? call(prop(field.col, "equals"), field.row, this.label(other.text)) : call(rt("textEquals"), field.col, field.row, this.visitExpr(b, ctx));
        return op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.EqualsEqualsToken ? eq : f.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, eq);
      }
      return undefined;
    }
    if (op < ts.SyntaxKind.FirstAssignment || op > ts.SyntaxKind.LastAssignment) return undefined;
    const right = (): ts.Expression => this.visitExpr(node.right, ctx);
    // Whole-list reassignment (React style): todos = todos.filter(…), [...todos, x], [].
    const l = this.listOf(left);
    if (l && op === ts.SyntaxKind.EqualsToken) return this.reassign(node, l, ctx);
    if (ts.isPropertyAccessExpression(left)) {
      const lst = this.listOf(left.expression);
      if (lst && left.name.text === "length" && op === ts.SyntaxKind.EqualsToken) { this.changed = true; return call(prop(this.listRef(lst), "truncate"), right()); }
      const a = this.aliasOf(left.expression);
      if (a && a.list.kind === "table") {
        const fi = a.list.fields.get(left.name.text);
        if (!fi) { this.err(left, `\`${a.list.name}\` rows have no field \`${left.name.text}\``); return node; }
        this.changed = true;
        const col = prop(this.listRef(a.list), left.name.text);
        if (fi.kind === "num") return bin(elemAt(col, a.row), op as ts.BinaryOperator, right());
        if (op !== ts.SyntaxKind.EqualsToken) { this.err(node, `\`${left.name.text}\` is a ${fi.kind === "bool" ? "boolean" : "text"} field: assign it with \`=\``); return node; }
        if (fi.kind === "bool") return bin(elemAt(col, a.row), ts.SyntaxKind.EqualsToken, cond(paren(right()), num(1), num(0)));
        return call(rt("setTextOrThrow"), col, a.row, right(), f.createStringLiteral(`${a.list.name}.${left.name.text}`));
      }
    }
    if (ts.isElementAccessExpression(left)) {
      const lst = this.listOf(left.expression);
      if (lst) {
        this.changed = true;
        const ref = this.listRef(lst), i = this.visitExpr(left.argumentExpression, ctx);
        if (lst.kind === "num") {
          if (op !== ts.SyntaxKind.EqualsToken && lst.store === "bool") { this.err(node, "assign boolean items with `=`"); return node; }
          return bin(elemAt(prop(ref, "items"), i), op as ts.BinaryOperator, op === ts.SyntaxKind.EqualsToken ? this.numValue(lst, right()) : right());
        }
        if (op !== ts.SyntaxKind.EqualsToken) { this.err(node, "assign list items with `=`"); return node; }
        return lst.kind === "text" ? call(rt("setText"), ref, i, right()) : call(rt("setRow"), ref, i, right());
      }
    }
    return undefined;
  }

  private reassign(node: ts.BinaryExpression, l: ListInfo, ctx: Ctx): ts.Expression {
    this.changed = true;
    const ref = this.listRef(l), r = unparen(node.right);
    if (ts.isArrayLiteralExpression(r)) {
      if (r.elements.length === 0) return call(prop(ref, "clear"));
      const els = r.elements;
      const spreadAt = els.findIndex((e) => ts.isSpreadElement(e) && this.listOf(e.expression) === l);
      if (spreadAt >= 0 && els.filter(ts.isSpreadElement).length === 1) {
        const calls: ts.Expression[] = [];
        els.forEach((e, k) => {
          if (k < spreadAt) calls.push(this.insertCall(l, ref, num(k), e, ctx));
          else if (k > spreadAt) calls.push(this.pushCall(l, ref, e, ctx));
        });
        return calls.length === 1 ? calls[0]! : f.createCommaListExpression(calls);
      }
    }
    if (ts.isCallExpression(r) && ts.isPropertyAccessExpression(r.expression) && r.expression.name.text === "filter" && this.listOf(r.expression.expression) === l && r.arguments[0]) {
      return this.hoistedCall(ref, "retain", r.arguments[0], l, ctx, l.kind === "num" ? 2 : 1);
    }
    this.err(node, `\`${l.name}\` is a compiled list: change it in place (\`${l.name}.push(…)\`, \`${l.name}[i].field = …\`, \`${l.name}.splice(i, 1)\`). Reassigning supports \`= []\`, \`= [...${l.name}, item]\` and \`= ${l.name}.filter(…)\``);
    return node;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Components
  // -------------------------------------------------------------------------------------------------------------

  /** Whether a function returns JSX (then it draws: it takes the Ui as its first parameter). */
  returnsJsx(fn: ts.SignatureDeclaration): boolean {
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (!body) return false;
    if (!ts.isBlock(body)) return this.isJsxish(body);
    let found = false;
    const walk = (n: ts.Node): void => {
      if (found || ts.isFunctionLike(n)) return;
      if (ts.isReturnStatement(n) && n.expression && this.isJsxish(n.expression, true)) { found = true; return; }
      ts.forEachChild(n, walk);
    };
    ts.forEachChild(body, walk);
    return found;
  }

  private isJsxFunctionCall(node: ts.CallExpression): boolean {
    const s = this.sym(node.expression);
    const d = s?.valueDeclaration;
    if (!d) return false;
    const fn = ts.isFunctionDeclaration(d) ? d : ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) ? d.initializer : undefined;
    return !!fn && this.returnsJsx(fn);
  }

  /** Expressions that render: JSX, conditionals and loops of JSX, calls of JSX functions, null/false. */
  private isJsxish(e: ts.Expression, strict = false): boolean {
    e = unparen(e);
    if (ts.isJsxElement(e) || ts.isJsxSelfClosingElement(e) || ts.isJsxFragment(e)) return true;
    if (ts.isConditionalExpression(e)) return this.isJsxish(e.whenTrue, true) || this.isJsxish(e.whenFalse, true);
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return this.isJsxish(e.right, true);
    if (ts.isCallExpression(e)) {
      if (ts.isPropertyAccessExpression(e.expression) && e.expression.name.text === "map") {
        const fn = e.arguments[0];
        return !!fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && this.returnsJsx(fn);
      }
      return this.isJsxFunctionCall(e);
    }
    if (!strict && (e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.FalseKeyword)) return true;
    return false;
  }

  private component(fn: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression, ctx: Ctx): ts.Node {
    this.changed = true;
    const inner: Ctx = { frame: true, fn };
    const params: ts.ParameterDeclaration[] = [f.createParameterDeclaration(undefined, undefined, UI)];
    const first = fn.parameters[0];
    if (first && ts.isObjectBindingPattern(first.name)) {
      if (fn.parameters.length > 1) this.err(fn.parameters[1]!, "a component takes one props object");
      for (const el of first.name.elements) {
        if (el.dotDotDotToken || !ts.isIdentifier(el.name)) { this.err(el, "props must be plain names (`{ todo, index = 0 }`): rest and nested patterns aren't supported"); continue; }
        params.push(f.createParameterDeclaration(undefined, undefined, el.name.text, undefined, undefined, el.initializer ? this.visitExpr(el.initializer, ctx) : undefined));
        const s = this.sym(el.name);
        const row = s ? this.rowList(this.checker.getTypeAtLocation(el.name)) : undefined;
        if (s && row) this.aliases.set(s, { list: row, row: id(el.name.text) });
      }
    } else {
      if (first && ts.isIdentifier(first.name) && fn.parameters.length === 1 && (ts.isFunctionDeclaration(fn) ? /^[A-Z]/.test(fn.name?.text ?? "") : false)) {
        this.err(first, "destructure a component's props in its parameter (`function Row({ todo, index })`)");
      }
      for (const p of fn.parameters) {
        params.push(f.createParameterDeclaration(undefined, undefined, p.name.getText(this.sf), undefined, undefined, p.initializer ? this.visitExpr(p.initializer, ctx) : undefined));
        if (ts.isIdentifier(p.name)) {
          const s = this.sym(p.name), row = s ? this.rowList(this.checker.getTypeAtLocation(p.name)) : undefined;
          if (s && row) this.aliases.set(s, { list: row, row: id(p.name.text) });
        }
      }
    }
    const scope: Scope = { ctx: inner, el: null, dir: null, textStyle: once(() => this.rootTextStyle()), inLoop: false };
    let body: ts.Block;
    if (ts.isBlock(fn.body!)) {
      const ret = (r: ts.ReturnStatement): ts.Statement[] => [...(r.expression ? this.render(r.expression, scope) : []), f.createReturnStatement()];
      body = this.visitStmt(fn.body, inner, ret) as ts.Block;
    } else body = block(this.render(fn.body!, scope));
    if (ts.isFunctionDeclaration(fn)) return f.updateFunctionDeclaration(fn, fn.modifiers, undefined, fn.name, undefined, params, undefined, body);
    if (ts.isArrowFunction(fn)) return f.updateArrowFunction(fn, fn.modifiers, undefined, params, undefined, fn.equalsGreaterThanToken, body);
    return f.updateFunctionExpression(fn, fn.modifiers, undefined, fn.name, undefined, params, undefined, body);
  }

  /** The style of text written directly in a component's root: what it inherits from the page (body). */
  private rootTextStyle(): ts.Expression {
    return this.style(this.bodies.map((b) => nodeStyle(this.shared.cascade, b, "container", null).textFields));
  }

  /** The object list whose rows have type `t`, for component props that receive a row. */
  private rowList(t: ts.Type): ListInfo | undefined {
    if (!(t.flags & ts.TypeFlags.Object)) return undefined;
    let found: ListInfo | undefined;
    for (const l of this.shared.lists.values()) {
      if (l.kind !== "table" || l.elemType !== t) continue;
      if (found) return undefined;
      found = l;
    }
    return found;
  }

  // -------------------------------------------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------------------------------------------

  /** Statements drawing a rendering expression. */
  private render(e: ts.Expression, scope: Scope): ts.Statement[] {
    const x = unparen(e);
    if (ts.isJsxElement(x) || ts.isJsxSelfClosingElement(x)) return this.element(x, scope);
    if (ts.isJsxFragment(x)) return this.children(x.children, scope);
    if (x.kind === ts.SyntaxKind.NullKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.TrueKeyword || (ts.isIdentifier(x) && x.text === "undefined")) return [];
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
      return [f.createIfStatement(this.visitExpr(x.left, scope.ctx), block(this.render(x.right, scope)))];
    }
    if (ts.isConditionalExpression(x)) {
      const no = this.render(x.whenFalse, scope);
      return [f.createIfStatement(this.visitExpr(x.condition, scope.ctx), block(this.render(x.whenTrue, scope)), no.length ? block(no) : undefined)];
    }
    if (ts.isCallExpression(x)) {
      if (ts.isPropertyAccessExpression(x.expression) && x.expression.name.text === "map") return this.mapLoop(x, scope);
      if (this.isJsxFunctionCall(x)) {
        const args = x.arguments.map((a) => { const al = this.aliasOf(a); return al ? al.row : this.visitExpr(a, scope.ctx); });
        return [stmt(call(this.visitExpr(x.expression, scope.ctx), id(UI), ...args))];
      }
    }
    this.err(e, "can't render this expression: render JSX, `cond && <X />`, `cond ? <A /> : <B />`, `list.map(item => <X />)` or a call of a function that returns JSX");
    return [];
  }

  private mapLoop(node: ts.CallExpression, scope: Scope): ts.Statement[] {
    const callee = node.expression as ts.PropertyAccessExpression, fn = node.arguments[0];
    if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) { this.err(node, "pass an inline function to .map()"); return []; }
    let source = unparen(callee.expression), filter: ts.Expression | undefined;
    if (ts.isCallExpression(source) && ts.isPropertyAccessExpression(source.expression) && source.expression.name.text === "filter" && source.arguments[0]) {
      filter = source.arguments[0];
      source = unparen(source.expression.expression);
    }
    const ctx = scope.ctx, label = this.uid("m"), k = this.uid("k");
    const inner: Scope = { ...scope, inLoop: true };
    const l = this.listOf(source), v = l ? undefined : this.viewOf(source);
    const p0 = fn.parameters[0], p1 = fn.parameters[1];
    const pre: ts.Statement[] = [];
    let loopVar = k, limit: ts.Expression;
    const cleanup: (() => void)[] = [];
    const bindRow = (list: ListInfo, row: ts.Expression): void => {
      if (p0 && ts.isIdentifier(p0.name)) { const s = this.sym(p0.name); if (s) { this.aliases.set(s, { list, row }); cleanup.push(() => this.aliases.delete(s)); } }
    };
    let rowList: ListInfo | undefined, rowExpr: ts.Expression | undefined;
    if (l && l.kind !== "num") {
      if (p0 && ts.isIdentifier(p0.name)) loopVar = id(p0.name.text);
      limit = prop(this.listRef(l), "length");
      bindRow(l, loopVar); rowList = l; rowExpr = loopVar;
      if (p1 && ts.isIdentifier(p1.name)) pre.push(constDecl(p1.name.text, loopVar));
    } else if (v) {
      limit = elemAt(prop(v.ident, "count"), num(0));
      const row = p0 && ts.isIdentifier(p0.name) ? id(p0.name.text) : this.uid("r");
      pre.push(constDecl(row, elemAt(prop(v.ident, "items"), k)));
      bindRow(v.list, row); rowList = v.list; rowExpr = row;
      if (p1 && ts.isIdentifier(p1.name)) pre.push(constDecl(p1.name.text, k));
    } else {
      // A number list or a plain (constant) array: items are values.
      const ref = l ? this.listRef(l) : this.uid("a");
      const arr = l ? prop(ref, "items") : ref;
      limit = prop(ref, "length");
      if (p0) {
        if (!ts.isIdentifier(p0.name)) { this.err(p0, "destructuring list items isn't supported: name the item"); return []; }
        const read = elemAt(arr, k);
        pre.push(constDecl(p0.name.text, l?.store === "bool" ? bin(read, ts.SyntaxKind.ExclamationEqualsEqualsToken, num(0)) : read));
      }
      if (p1 && ts.isIdentifier(p1.name)) pre.push(constDecl(p1.name.text, k));
      if (!l) {
        const arrDecl = constDecl(ref as ts.Identifier, this.visitExpr(source, ctx));
        const out = this.mapBody(fn, inner, label, pre, filter, undefined, undefined, k);
        cleanup.forEach((c) => c());
        return [arrDecl, loop(k, limit, out, label)];
      }
    }
    const out = this.mapBody(fn, inner, label, pre, filter, rowList, rowExpr, loopVar);
    cleanup.forEach((c) => c());
    return [loop(loopVar, limit, out, label)];
  }

  private mapBody(fn: ts.ArrowFunction | ts.FunctionExpression, scope: Scope, label: ts.Identifier, pre: ts.Statement[], filter: ts.Expression | undefined, rowList: ListInfo | undefined, rowExpr: ts.Expression | undefined, k: ts.Identifier): ts.Statement[] {
    const out = [...pre];
    if (filter) {
      let test: ts.Expression | undefined;
      if (rowList && rowExpr) {
        if (!(ts.isArrowFunction(filter) || ts.isFunctionExpression(filter))) this.err(filter, "pass an inline function to .filter()");
        else {
          const restore = this.bindParams(filter, rowList, [rowExpr, rowExpr]);
          const body = ts.isBlock(filter.body) ? undefined : filter.body;
          if (!body) this.err(filter, "use a one-expression predicate in .filter().map()");
          else test = this.visitExpr(body, scope.ctx);
          restore();
        }
      } else if ((ts.isArrowFunction(filter) || ts.isFunctionExpression(filter)) && !ts.isBlock(filter.body)) {
        const p = fn.parameters[0], q = filter.parameters[0];
        const subs: ts.Symbol[] = [];
        if (q && ts.isIdentifier(q.name) && p && ts.isIdentifier(p.name)) { const s = this.sym(q.name); if (s) { this.subst.set(s, id(p.name.text)); subs.push(s); } }
        const q1 = filter.parameters[1];
        if (q1 && ts.isIdentifier(q1.name)) { const s = this.sym(q1.name); if (s) { this.subst.set(s, k); subs.push(s); } }
        test = this.visitExpr(filter.body, scope.ctx);
        for (const s of subs) this.subst.delete(s);
      } else this.err(filter, "use a one-expression predicate in .filter().map()");
      if (test) out.push(f.createIfStatement(f.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, paren(test)), f.createContinueStatement(label)));
    }
    if (ts.isBlock(fn.body)) {
      const ret = (r: ts.ReturnStatement): ts.Statement[] => [...(r.expression ? this.render(r.expression, scope) : []), f.createContinueStatement(label)];
      const b = this.visitStmt(fn.body, scope.ctx, ret) as ts.Block;
      out.push(...b.statements);
    } else out.push(...this.render(fn.body, scope));
    return out;
  }

  private children(children: ts.NodeArray<ts.JsxChild>, scope: Scope): ts.Statement[] {
    const out: ts.Statement[] = [];
    let run: Part[] = [];
    const flush = (): void => { if (run.length) { out.push(...this.textNode(run, scope.textStyle())); run = []; } };
    for (const c of children) {
      if (ts.isJsxText(c)) {
        const t = decodeEntities(jsxText(c.text));
        if (t && !(c.containsOnlyTriviaWhiteSpaces && t.trim() === "")) run.push({ k: "lit", s: t });
        continue;
      }
      if (ts.isJsxExpression(c)) {
        if (!c.expression) continue;
        if (this.isJsxish(c.expression)) { flush(); out.push(...this.render(c.expression, scope)); }
        else run.push(...this.parts(c.expression, scope.ctx));
        continue;
      }
      flush();
      out.push(...this.render(c as ts.Expression, scope));
    }
    flush();
    return out;
  }

  /** Text pieces of an expression written in JSX. */
  private parts(e: ts.Expression, ctx: Ctx): Part[] {
    const x = unparen(e);
    if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) return x.text ? [{ k: "lit", s: x.text }] : [];
    if (ts.isNumericLiteral(x)) return [{ k: "lit", s: String(Number(x.text)) }];
    if (x.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(x) && x.text === "undefined")) return [];
    if (ts.isTemplateExpression(x)) {
      const out: Part[] = x.head.text ? [{ k: "lit", s: x.head.text }] : [];
      for (const span of x.templateSpans) { out.push(...this.parts(span.expression, ctx)); if (span.literal.text) out.push({ k: "lit", s: span.literal.text }); }
      return out;
    }
    if (ts.isConditionalExpression(x)) return [{ k: "if", cond: this.visitExpr(x.condition, ctx), yes: this.parts(x.whenTrue, ctx), no: this.parts(x.whenFalse, ctx) }];
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return [{ k: "if", cond: this.visitExpr(x.left, ctx), yes: this.parts(x.right, ctx), no: [] }];
    const type = this.checker.getNonNullableType(this.checker.getTypeAtLocation(x));
    if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken && this.typeIs(type, ts.TypeFlags.StringLike)) return [...this.parts(x.left, ctx), ...this.parts(x.right, ctx)];
    const field = this.textField(x, ctx);
    if (field) return [{ k: "col", col: field.col, row: field.row }];
    if (this.typeIs(type, ts.TypeFlags.NumberLike)) return [{ k: "num", e: this.visitExpr(x, ctx) }];
    if (this.typeIs(type, ts.TypeFlags.StringLike)) return [{ k: "str", e: this.visitExpr(x, ctx) }];
    if (this.typeIs(type, ts.TypeFlags.BooleanLike)) { this.err(x, "a boolean renders nothing: write `cond && \"text\"` or `cond ? \"yes\" : \"no\"`"); return []; }
    const name = this.typeName(type);
    if (name === "Uint8Array") return [{ k: "bytes", e: this.visitExpr(x, ctx) }];
    if (name === "FixedString") return [{ k: "fixed", e: this.visitExpr(x, ctx) }];
    if (type.getProperty("data") && type.getProperty("length")) return [{ k: "any", e: this.visitExpr(x, ctx) }];
    this.err(x, `can't draw a value of type \`${this.checker.typeToString(type)}\` as text`);
    return [];
  }

  /** Merges adjacent literals. */
  private merge(parts: readonly Part[]): Part[] {
    const out: Part[] = [];
    for (const p of parts) {
      const last = out[out.length - 1];
      if (p.k === "lit" && last?.k === "lit") out[out.length - 1] = { k: "lit", s: last.s + p.s };
      else if (p.k === "if") out.push({ k: "if", cond: p.cond, yes: this.merge(p.yes), no: this.merge(p.no) });
      else out.push(p);
    }
    return out;
  }

  /**
   * The Bytes to draw for some text, and statements that must run first (writing into the shared frame writer).
   * Returns a column and row instead when the text is exactly one text field (drawn straight from its bytes).
   */
  private content(parts: readonly Part[]): { pre: ts.Statement[]; bytes?: ts.Expression; col?: { col: ts.Expression; row: ts.Expression } } {
    const ps = this.merge(parts);
    if (ps.length === 0) return { pre: [], bytes: this.label("") };
    if (ps.length === 1) {
      const p = ps[0]!;
      if (p.k === "lit") return { pre: [], bytes: this.label(p.s) };
      if (p.k === "bytes" || p.k === "fixed" || p.k === "any") return { pre: [], bytes: p.e };
      if (p.k === "col") return { pre: [], col: { col: p.col, row: p.row } };
      if (p.k === "if" && p.yes.every((q) => q.k === "lit") && p.no.every((q) => q.k === "lit") && p.yes.length <= 1 && p.no.length <= 1) {
        const lit = (q: readonly Part[]): ts.Expression => this.label(q.length ? (q[0] as { s: string }).s : "");
        return { pre: [], bytes: cond(p.cond, lit(p.yes), lit(p.no)) };
      }
    }
    const w = this.uid("w"), pre: ts.Statement[] = [constDecl(w, call(rt("begin")))];
    const write = (list: readonly Part[], into: ts.Statement[]): void => {
      for (const p of list) {
        switch (p.k) {
          case "lit": into.push(stmt(call(prop(w, "bytes"), this.label(p.s)))); break;
          case "num": into.push(stmt(call(prop(w, "num"), p.e))); break;
          case "str": into.push(stmt(call(prop(w, "str"), p.e))); break;
          case "bytes": into.push(stmt(call(prop(w, "bytes"), p.e))); break;
          case "fixed": into.push(stmt(call(prop(w, "fixed"), p.e))); break;
          case "col": into.push(stmt(call(prop(w, "col"), p.col, p.row))); break;
          case "any": this.err(this.sf, "Bytes from another writer can't be mixed with other text: draw them as their own element"); break;
          case "if": {
            const yes: ts.Statement[] = [], no: ts.Statement[] = [];
            write(p.yes, yes); write(p.no, no);
            into.push(f.createIfStatement(p.cond, block(yes), no.length ? block(no) : undefined));
          }
        }
      }
    };
    write(ps, pre);
    pre.push(stmt(call(prop(w, "end"))));
    return { pre, bytes: w };
  }

  private textNode(parts: readonly Part[], style: ts.Expression): ts.Statement[] {
    const c = this.content(parts);
    if (c.col) return [stmt(ui("cell", c.col.col, c.col.row, style))];
    return [...c.pre, stmt(ui("text", c.bytes!, style))];
  }

  // -------------------------------------------------------------------------------------------------------------
  // Elements
  // -------------------------------------------------------------------------------------------------------------

  private element(node: ts.JsxElement | ts.JsxSelfClosingElement, scope: Scope): ts.Statement[] {
    const opening = ts.isJsxElement(node) ? node.openingElement : node;
    const tagNode = opening.tagName;
    const children = ts.isJsxElement(node) ? node.children : f.createNodeArray<ts.JsxChild>([]);
    if (!ts.isIdentifier(tagNode) || /^[A-Z]/.test(tagNode.text) || tagNode.text.includes(".")) return this.componentCall(opening, children, scope);
    const tag = tagNode.text;
    if (ISLAND_TAGS.has(tag)) { this.err(tagNode, `<${tag}> has no GPU equivalent yet: keep it as a native DOM element over the canvas (see "Text input" in the README) and give its box an id`); return []; }
    if (tag === "img" || tag === "svg") { this.err(tagNode, `<${tag}> arrives with image support (the paint extensions)`); return []; }
    if (!ALLOWED_TAGS.has(tag)) { this.err(tagNode, `<${tag}> isn't supported`); return []; }
    const ctx = scope.ctx;

    // Attributes.
    let classAttr: ts.Expression | undefined, idName: string | null = null, onClick: ts.Expression | undefined, href: ts.Expression | undefined, target: ts.Expression | undefined;
    let disabled: ts.Expression | undefined, selected: ts.Expression | undefined, inline: StyleFields | undefined;
    for (const attr of opening.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr)) { this.err(attr, "spreading attributes isn't supported"); continue; }
      const name = attr.name.getText(this.sf);
      const init = attr.initializer;
      const value: ts.Expression = !init ? f.createTrue() : ts.isJsxExpression(init) ? (init.expression ?? f.createTrue()) : init as ts.Expression;
      if (name === "class" || name === "className") classAttr = value;
      else if (name === "id") {
        if (init && ts.isStringLiteral(init)) idName = init.text;
        else this.err(attr, "id must be a string literal");
      } else if (name === "onClick") onClick = value;
      else if (name === "href") href = value;
      else if (name === "target") target = value;
      else if (name === "disabled") disabled = value;
      else if (name === "aria-selected" || name === "aria-pressed") selected = value;
      else if (name === "style") inline = this.inlineStyle(value);
      else if (name === "ref") this.err(attr, "refs aren't supported: give the element an id and use ui.hitRect(id(\"name\"), box)");
      else if (/^on[A-Z]/.test(name)) this.err(attr, `\`${name}\` isn't supported yet: only onClick (pointer, keyboard and focus events arrive with focus support)`);
      else if (!IGNORED_ATTRS.test(name)) this.err(attr, `the \`${name}\` attribute isn't supported`);
    }

    const cls = this.classExpr(classAttr, ctx);
    const el: ElCtx = { tag, id: idName, bits: cls.bits, classes: cls.classes, parent: scope.el };
    const flagExpr = (v: ts.Expression | undefined, bit: number): ts.Expression | undefined => {
      if (!v) return undefined;
      const x = unparen(v);
      if (x.kind === ts.SyntaxKind.TrueKeyword || (ts.isStringLiteral(x) && x.text === "true")) return num(bit);
      if (x.kind === ts.SyntaxKind.FalseKeyword || (ts.isStringLiteral(x) && x.text === "false")) return undefined;
      const test = ts.isStringLiteral(x) ? f.createFalse() : this.visitExpr(v, ctx);
      return paren(cond(test, num(bit), num(0)));
    };
    const flagParts = [flagExpr(disabled, DISABLED), flagExpr(selected, SELECTED)].filter((x): x is ts.Expression => !!x);
    const flags = flagParts.length ? flagParts.reduce((a, b) => bin(a, ts.SyntaxKind.BarToken, b)) : undefined;

    // Children: text only, or elements.
    const elementChild = children.some((c) => !ts.isJsxText(c) && !(ts.isJsxExpression(c) && (!c.expression || !this.isJsxish(c.expression))));
    const textOnly = !elementChild && children.some((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces) && !(ts.isJsxExpression(c) && !c.expression));

    // Styles for every combination of the dynamic classes in scope (and of the theme's root classes). The first pass
    // only finds out whether the element needs a box; it resolves as text, which reports no container-only problems.
    const allBits = this.bitsInScope(el);
    const probe = this.resolve(el, allBits, "text", scope.dir, !!selected, inline);
    const needsBox = !!onClick || !!href || probe.flat().some((s) => s.stateful || s.place || s.scroll) || !!selected || !!idName;
    const kind: NodeKind = tag === "button" && !elementChild ? "button" : textOnly && !needsBox ? "text" : "container";
    const styles = kind === "text" ? probe : this.resolve(el, allBits, kind, scope.dir, !!selected, inline);
    const first = styles[0]![0]!;
    for (const modes of styles) {
      for (const s of modes) {
        if (s.dir !== first.dir) this.err(opening, "flex-direction (or display) can't change with a dynamic or root class");
        if (!!s.place !== !!first.place || s.scroll !== first.scroll) this.err(opening, "position and overflow can't change with a dynamic or root class");
        if (s.hidden !== modes[0]!.hidden) this.err(opening, "display: none can't depend on a root class: render the element conditionally");
      }
    }
    if (first.scroll && scope.inLoop) this.err(opening, "a scrolling element inside a loop would share one scroll position: move the scroll container outside the loop");
    const interactive = needsBox || kind === "button" || styles.flat().some((s) => s.stateful);

    const out: ts.Statement[] = [];
    for (const b of cls.bits) out.push(constDecl(b.ident, f.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, f.createPrefixUnaryExpression(ts.SyntaxKind.ExclamationToken, paren(this.visitExpr(b.cond, ctx))))));
    const pick = this.pick(styles, allBits, (s) => s.hidden ? null : s.fields);
    if (pick === null) return out;
    const textPick = once(() => this.pick(styles, allBits, (s) => s.hidden ? null : s.textFields));
    let styleExpr = pick.expr;
    const body: ts.Statement[] = [];
    if (pick.mayHide) {
      const sv = this.uid("s");
      out.push(constDecl(sv, pick.expr));
      styleExpr = sv;
    }

    const idExpr = idName ? num(this.shared.id(idName)) : num(-1);
    const handler = this.handler(onClick, href, target, ctx);
    if (kind === "text") {
      body.push(...this.textNode(this.childParts(children, ctx), styleExpr));
    } else if (kind === "button") {
      const c = this.content(this.childParts(children, ctx));
      body.push(...c.pre);
      const args = c.col
        ? [idExpr, prop(c.col.col, "data"), styleExpr, flags ?? num(0), call(prop(c.col.col, "offset"), c.col.row), call(prop(c.col.col, "length"), c.col.row)]
        : [idExpr, c.bytes!, styleExpr, ...(flags ? [flags] : [])];
      const clicked = ui("button", ...args);
      body.push(handler.length ? f.createIfStatement(clicked, block(handler)) : stmt(clicked));
    } else {
      const open = ui(first.dir ? "row" : "col", styleExpr, ...(interactive ? [idExpr, ...(flags ? [flags] : [])] : []));
      body.push(handler.length ? f.createIfStatement(open, block(handler)) : stmt(open));
      if (first.place) body.push(stmt(ui("place", num(first.place[0]), num(first.place[1]))));
      if (first.scroll) {
        const slot = this.uid("slot");
        this.prologue.push(constDecl(slot, f.createNewExpression(id("Uint32Array"), undefined, [num(1)])));
        body.push(stmt(ui("scrollSlot", slot)));
      }
      const inner: Scope = { ctx, el, dir: first.dir, textStyle: once(() => textPick()?.expr ?? this.style({})), inLoop: scope.inLoop };
      body.push(...this.children(children, inner));
      body.push(stmt(ui("end")));
    }
    if (pick.mayHide) out.push(f.createIfStatement(bin(styleExpr, ts.SyntaxKind.GreaterThanEqualsToken, num(0)), block(body)));
    else out.push(...body);
    return out;
  }

  private childParts(children: ts.NodeArray<ts.JsxChild>, ctx: Ctx): Part[] {
    const out: Part[] = [];
    for (const c of children) {
      if (ts.isJsxText(c)) { const t = decodeEntities(jsxText(c.text)); if (t && !(c.containsOnlyTriviaWhiteSpaces && !t.trim())) out.push({ k: "lit", s: t }); }
      else if (ts.isJsxExpression(c) && c.expression) out.push(...this.parts(c.expression, ctx));
    }
    return out;
  }

  /** Inlines an onClick handler (or a link's navigation) as statements. */
  private handler(onClick: ts.Expression | undefined, href: ts.Expression | undefined, target: ts.Expression | undefined, ctx: Ctx): ts.Statement[] {
    const out: ts.Statement[] = [];
    const ev: Ctx = { frame: false, fn: ctx.fn };
    if (onClick) {
      const h = unparen(onClick);
      if (ts.isArrowFunction(h) || ts.isFunctionExpression(h)) {
        for (const p of h.parameters) {
          const s = ts.isIdentifier(p.name) ? this.sym(p.name) : undefined;
          let used = false;
          const walk = (n: ts.Node): void => { if (!used && ts.isIdentifier(n) && n !== p.name && s && this.sym(n) === s) used = true; ts.forEachChild(n, walk); };
          walk(h.body);
          if (used || !ts.isIdentifier(p.name)) this.err(p, "onClick handlers don't receive an event object");
        }
        if (ts.isBlock(h.body)) {
          const label = this.uid("h");
          const b = this.visitStmt(h.body, ev, (r) => [...(r.expression ? [stmt(this.visitExpr(r.expression, ev))] : []), f.createBreakStatement(label)]) as ts.Block;
          out.push(f.createLabeledStatement(label, b));
        } else {
          const s = this.statementCall(h.body, ev);
          if (s) out.push(...(Array.isArray(s) ? s : [s]));
          else out.push(stmt(this.visitExpr(h.body, ev)));
        }
      } else if (ts.isIdentifier(h) || ts.isPropertyAccessExpression(h)) {
        out.push(stmt(call(this.visitExpr(h, ev))));
      } else this.err(onClick, "onClick takes an inline function or a function name");
    }
    if (href) {
      const tgt = target ? this.visitExpr(target, ev) : f.createStringLiteral("_self");
      out.push(stmt(call(prop(id("window"), "open"), this.visitExpr(href, ev), tgt, f.createStringLiteral("noopener"))));
    }
    return out;
  }

  private inlineStyle(value: ts.Expression): StyleFields | undefined {
    const o = unparen(value);
    if (!ts.isObjectLiteralExpression(o)) { this.err(value, "style takes an object literal of constant values (dynamic styles: use classes)"); return undefined; }
    let css = "";
    for (const p of o.properties) {
      if (!ts.isPropertyAssignment(p)) { this.err(p, "style takes plain `property: value` pairs"); continue; }
      const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : "";
      const v = unparen(p.initializer);
      const name = key.startsWith("--") ? key : key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
      if (ts.isStringLiteral(v) || ts.isNoSubstitutionTemplateLiteral(v)) css += `${name}: ${v.text};`;
      else if (ts.isNumericLiteral(v)) css += `${name}: ${v.text}${/^(flex|flex-grow|font-weight|line-height|opacity|z-index)$/.test(name) || v.text === "0" ? "" : "px"};`;
      else this.err(p.initializer, "inline style values must be constants: use a class for values that change");
    }
    return { __inline: css } as unknown as StyleFields;
  }

  /** Class names: literals, and literals chosen by conditions. */
  private classExpr(e: ts.Expression | undefined, ctx: Ctx): { bits: Bit[]; classes: (on: ReadonlySet<Bit>) => string[] } {
    const bits: Bit[] = [];
    const build = (x: ts.Expression): ((on: ReadonlySet<Bit>) => string) | null => {
      x = unparen(x);
      if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x)) { const t = x.text; return () => t; }
      if (ts.isTemplateExpression(x)) {
        const pieces = x.templateSpans.map((s) => [build(s.expression), s.literal.text] as const);
        if (pieces.some(([b]) => !b)) return null;
        const head = x.head.text;
        return (on) => head + pieces.map(([b, lit]) => b!(on) + lit).join("");
      }
      if (ts.isConditionalExpression(x)) {
        const a = build(x.whenTrue), b = build(x.whenFalse);
        if (!a || !b) return null;
        const bit: Bit = { ident: this.uid("b"), cond: x.condition };
        bits.push(bit);
        return (on) => on.has(bit) ? a(on) : b(on);
      }
      if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
        const a = build(x.right);
        if (!a) return null;
        const bit: Bit = { ident: this.uid("b"), cond: x.left };
        bits.push(bit);
        return (on) => on.has(bit) ? a(on) : "";
      }
      if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const a = build(x.left), b = build(x.right);
        return a && b ? (on) => a(on) + b(on) : null;
      }
      if (x.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(x) && x.text === "undefined")) return () => "";
      return null;
    };
    if (!e) return { bits, classes: () => [] };
    const fn = build(e);
    if (!fn) { this.err(e, "class must be built from string literals chosen by conditions (`cond ? \"a\" : \"b\"`, `` `btn ${on ? \"on\" : \"\"}` ``), so styles can be resolved at build time"); return { bits: [], classes: () => [] }; }
    if (bits.length > 4) this.err(e, "at most 4 class conditions per element");
    void ctx;
    return { bits, classes: (on) => fn(on).split(/\s+/).filter(Boolean) };
  }

  private bitsInScope(el: ElCtx): Bit[] {
    const out: Bit[] = [];
    for (let e: ElCtx | null = el; e; e = e.parent) out.unshift(...e.bits);
    return out;
  }

  /** NodeStyles for every assignment of `bits` (index bit k = bits[k]), each for every theme mode. */
  private resolve(el: ElCtx, bits: readonly Bit[], kind: NodeKind, parentDir: 0 | 1 | null, selectable: boolean, inline: StyleFields | undefined): NodeStyle[][] {
    if (bits.length > 6) { this.err(this.sf, "too many class conditions in one element and its ancestors (at most 6)"); bits = bits.slice(0, 6); }
    const out: NodeStyle[][] = [];
    const inlineCss = inline ? (inline as unknown as { __inline: string }).__inline : "";
    for (let m = 0; m < 1 << bits.length; m++) {
      const on = new Set(bits.filter((_, k) => m & (1 << k)));
      out.push(this.bodies.map((body) => {
        const chain = (e: ElCtx): El => ({ tag: e.tag, classes: e.classes(on), id: e.id, parent: e.parent ? chain(e.parent) : body });
        let target = chain(el);
        if (inlineCss) target = { ...target, classes: [...target.classes, this.inlineClass(inlineCss)] };
        return nodeStyle(this.shared.cascade, target, kind, parentDir, selectable);
      }));
    }
    return out;
  }

  /** Inline styles become a generated class with the highest priority. */
  private inlineClass(css: string): string {
    return this.shared.cascade.inlineClass(css, this.sf.fileName);
  }

  /** An expression picking the registered style for the current class combination. */
  private pick(styles: readonly NodeStyle[][], bits: readonly Bit[], fields: (s: NodeStyle) => StyleFields | null): { expr: ts.Expression; mayHide: boolean } | null {
    const perCombo = styles.map((modes) => { const v = modes.map(fields); return v.some((x) => !x) ? null : v as StyleFields[]; });
    const keys = perCombo.map((v) => v ? v.map(styleKey).join("|") : "hidden");
    if (keys.every((k) => k === "hidden")) return null;
    // Keep only the conditions that change the result.
    const used = bits.map((_, k) => keys.some((key, m) => key !== keys[m ^ (1 << k)]));
    const usedBits = bits.filter((_, k) => used[k]);
    const exprs = perCombo.map((v) => v ? this.style(v) : num(-1));
    if (!usedBits.length) return { expr: exprs[0]!, mayHide: keys[0] === "hidden" };
    const table: ts.Expression[] = [];
    for (let m = 0; m < 1 << usedBits.length; m++) {
      let full = 0;
      usedBits.forEach((b, k) => { if (m & (1 << k)) full |= 1 << bits.indexOf(b); });
      table.push(exprs[full]!);
    }
    const arr = this.uid("C");
    this.prologue.push(constDecl(arr, f.createArrayLiteralExpression(table)));
    const index = usedBits.map((b, k) => paren(cond(b.ident, num(1 << k), num(0)))).reduce((a, b) => bin(a, ts.SyntaxKind.BarToken, b));
    return { expr: elemAt(arr, index), mayHide: keys.includes("hidden") };
  }

  private componentCall(opening: ts.JsxOpeningElement | ts.JsxSelfClosingElement, children: ts.NodeArray<ts.JsxChild>, scope: Scope): ts.Statement[] {
    const ctx = scope.ctx;
    const s = this.sym(opening.tagName);
    const d = s?.valueDeclaration;
    const fn = d && (ts.isFunctionDeclaration(d) ? d : ts.isVariableDeclaration(d) && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) ? d.initializer : undefined);
    if (!fn) { this.err(opening.tagName, `can't find the component \`${opening.tagName.getText(this.sf)}\` (components are functions that return JSX)`); return []; }
    if (children.some((c) => !(ts.isJsxText(c) && c.containsOnlyTriviaWhiteSpaces))) this.err(opening, "passing children to a component isn't supported yet: pass data as props");
    const first = fn.parameters[0];
    const names: string[] = [], rows: (ListInfo | undefined)[] = [];
    if (first && ts.isObjectBindingPattern(first.name)) {
      for (const el of first.name.elements) {
        const key = el.propertyName ? el.propertyName.getText(fn.getSourceFile()) : (el.name as ts.Identifier).text;
        names.push(key);
        rows.push(ts.isIdentifier(el.name) ? this.rowList(this.checker.getTypeAtLocation(el.name)) : undefined);
      }
    } else if (fn.parameters.length) {
      this.err(opening, "this component doesn't destructure its props, so they can't be passed by name");
      return [];
    }
    const args: (ts.Expression | undefined)[] = names.map(() => undefined);
    for (const attr of opening.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attr)) { this.err(attr, "spreading props isn't supported"); continue; }
      const name = attr.name.getText(this.sf);
      if (name === "key") continue;
      const k = names.indexOf(name);
      if (k < 0) { this.err(attr, `\`${opening.tagName.getText(this.sf)}\` has no prop \`${name}\``); continue; }
      const init = attr.initializer;
      const value: ts.Expression = !init ? f.createTrue() : ts.isJsxExpression(init) ? (init.expression ?? f.createTrue()) : init as ts.Expression;
      const row = rows[k];
      if (row) {
        const a = this.aliasOf(value);
        if (!a || a.list !== row) { this.err(value, `\`${name}\` takes a row of \`${row.name}\`: pass a loop item or \`${row.name}[i]\``); continue; }
        args[k] = a.row;
      } else args[k] = this.visitExpr(value, ctx);
    }
    while (args.length && args[args.length - 1] === undefined) args.pop();
    return [stmt(call(this.visitExpr(opening.tagName as ts.Expression, { frame: false, fn: ctx.fn }), id(UI), ...args.map((a) => a ?? f.createVoidZero())))];
  }
}
