// Writes API.md, the reference of everything @kite/gpu and @kite/mem export, from the declarations and their doc
// comments (the demo's API tab draws that file):
//
//   npm run api
//
// A comment is about the declaration after it and the others on that declaration's line. Over a property or a
// getter, and on a line of its own, it is about the properties and getters after it too, up to the next comment
// or blank line: so it is in the source, where one comment heads `pointerX` and `pointerY`. Private members and
// types nothing says anything about are left out. Public members without a comment are listed by signature, under
// "Also", and named on the console. The markdown is kept to what the demo draws: headings, paragraphs with `code`
// and links, and fenced code.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "@typescript/typescript6";

const ROOT = join(import.meta.dirname, ".."), files = ["gpu", "mem"].map((p) => join(ROOT, `packages/${p}/src/index.ts`));
const program = ts.createProgram(files, { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, allowImportingTsExtensions: true, noEmit: true, strict: true, skipLibCheck: true });
const checker = program.getTypeChecker();
/** What a reader looks for first, in this order; the rest follows as the packages export it. */
const FIRST = ["mount", "MountOptions", "MountedApp", "Ui", "UiOptions", "style", "styles", "StyleInput", "FontSpec", "Arena", "defineTable", "defineStruct", "labels", "fmt"];

type Run = { doc: string; nodes: ts.Node[] };
const bare: string[] = [];
const docOf = (symbol: ts.Symbol | undefined): string => (symbol ? ts.displayPartsToString(symbol.getDocumentationComment(checker)).replace(/\s*\n\s*/g, " ").trim() : "");
const nameOf = (node: ts.Node): string => (node as ts.NamedDeclaration).name?.getText() ?? "constructor";
const unique = (names: string[]): string[] => [...new Set(names)];
const hidden = (node: ts.Node): boolean => !!(ts.getCombinedModifierFlags(node as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) || /^\[|^_/.test(nameOf(node));
/** A declaration as it is written, without its body, its comments or `export`, and with the type it returns. */
function head(node: ts.Node): string {
  const source = node.getSourceFile(), init = ts.isVariableDeclaration(node) && node.initializer && ts.isArrowFunction(node.initializer) ? node.initializer : undefined;
  const fn = init ?? (ts.isFunctionLike(node) ? node : undefined), body = (fn as { body?: ts.Node } | undefined)?.body, from = (init ?? node).getStart(source);
  const text = (init ? nameOf(node) : "") + source.text.slice(from, init ? init.equalsGreaterThanToken.getStart(source) : body ? body.getStart(source) : node.getEnd());
  const returns = fn && !fn.type && !ts.isConstructorDeclaration(fn) && !ts.isSetAccessor(fn) ? ": " + checker.typeToString(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(fn)!)) : "";
  return text.replace(/\/\*.*?\*\/ ?/gs, "").replace(/^(export |declare |async |readonly )+/, "").replace(/\s+/g, " ").replace(/[;{ ]+$/, "").trim() + returns;
}
/** Members in runs: each documented one with those its comment heads, then each of the others alone (doc ""). */
function runs(owner: string, members: readonly ts.Node[]): Run[] {
  const out: Run[] = [];
  let open: Run | undefined, line = -1, runs = false;   // the line the run's last member ends on, and whether the run goes on over the lines after it
  for (const m of members) {
    const source = m.getSourceFile(), at = (pos: number): number => source.getLineAndCharacterOfPosition(pos).line, doc = docOf((m as { symbol?: ts.Symbol }).symbol);
    const gap = /\n\s*\n/.test(source.text.slice(m.getFullStart(), m.getStart(source, true))), here = at(m.getStart(source));
    if (hidden(m)) { open = undefined; continue; }
    // Overloads and a get/set pair share their comment: they stay one entry.
    const field = ts.isPropertySignature(m) || ts.isPropertyDeclaration(m) || ts.isGetAccessor(m) || ts.isVariableDeclaration(m);
    if (doc && doc !== open?.doc) { out.push(open = { doc, nodes: [m] }); runs = field && here > at(ts.getLeadingCommentRanges(source.text, (ts.isVariableDeclaration(m) ? m.parent.parent : m).getFullStart())?.at(-1)?.end ?? m.getEnd()); }
    else if (open && (doc || here === line || (runs && field && !gap))) open.nodes.push(m);
    else { open = undefined; bare.push(`${owner}.${nameOf(m)}`); out.push({ doc: "", nodes: [m] }); }
    line = at(m.getEnd());
  }
  return out;
}
/** A class's or a namespace's members: an entry per documented run, then the rest by signature. */
function entries(out: string[], owner: string, list: readonly ts.Node[]): void {
  const all = runs(owner, list), rest = all.filter((r) => !r.doc).flatMap((r) => r.nodes);
  // An overloaded function is its overloads: the signature that implements them is nobody's to call.
  for (const g of all) g.nodes = g.nodes.filter((n) => !(ts.isFunctionLike(n) && checker.isImplementationOfOverload(n)));
  for (const g of all) if (g.doc) out.push(`#### ${unique(g.nodes.map(nameOf)).map((n) => (n === "constructor" ? `new ${owner}` : n)).join(", ")}`, "", "```ts", ...g.nodes.map(head), "```", "", g.doc, "");
  if (rest.length) out.push("#### Also", "", "```ts", ...rest.map(head), "```", "");
}
/** An interface's members, or the interface as it is written when no member has a comment. */
function fields(out: string[], name: string, node: ts.Node, list: readonly ts.Node[]): void {
  if (list.some((m) => docOf((m as { symbol?: ts.Symbol }).symbol))) entries(out, name, list);
  else out.push("```ts", ...head(node).replace(/([{;]) /g, "$1\n  ").replace(/;?\s*}$/, ";\n}").split("\n"), "```", "");
}
function declaration(out: string[], name: string, node: ts.Node, doc: string): void {
  const list = ts.isInterfaceDeclaration(node) ? node.members : ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type) ? node.type.members : undefined;
  // One entry for all of the statement's names.
  const statement = ts.isVariableDeclaration(node) ? node.parent.parent : node, names = ts.isVariableDeclaration(node) ? (node.parent as ts.VariableDeclarationList).declarations.map(nameOf).join(", ") : name;
  out.push(`### ${names}`, "");
  if (ts.isClassDeclaration(node)) { out.push(doc, ""); entries(out, name, node.members); }
  else if (list) { out.push(doc, ""); fields(out, name, node, list); }
  else {
    out.push("```ts", head(statement), "```", "", doc, "");
    // The interfaces a type is put together from, when the package doesn't export them by name (mount's hooks).
    if (ts.isTypeAliasDeclaration(node)) node.type.forEachChild(function visit(child): void {
      const target = ts.isTypeReferenceNode(child) ? checker.getSymbolAtLocation(child.typeName)?.declarations?.[0] : undefined;
      if (target && ts.isInterfaceDeclaration(target) && !target.getSourceFile().isDeclarationFile && !(ts.getCombinedModifierFlags(target) & ts.ModifierFlags.Export)) fields(out, nameOf(target), target, target.members);
      child.forEachChild(visit);
    });
  }
}

const md: string[] = [
  "# kite API", "",
  "Everything `@kite/gpu` and `@kite/mem` export, written from the doc comments in the source by `npm run api`. The [README](README.md) has the tour, the examples and the recipes; the demo draws this file in its API tab.", "",
];
for (const file of files) {
  const source = program.getSourceFile(file)!, pkg = "@kite/" + file.split("/").at(-3)!, seen = new Set<ts.Node>();
  const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(source)!), rank = (s: ts.Symbol): number => (FIRST.indexOf(s.name) + 1 || 99);
  md.push(`## ${pkg}`, "");
  for (const symbol of exported.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((e) => e.s)) {
    // `const A = 1, B = 2` is one statement, with one comment, on its first name.
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol, found = target.declarations?.[0];
    const node = found && ts.isVariableDeclaration(found) ? (found.parent as ts.VariableDeclarationList).declarations[0]! : found, doc = docOf(node && (node as { symbol?: ts.Symbol }).symbol);
    if (!node || seen.has(node)) continue;
    seen.add(node);
    // `export * as fmt`: a namespace of functions.
    if (ts.isSourceFile(node)) { md.push(`### ${symbol.name}`, "", doc, ""); entries(md, symbol.name, node.statements.filter((s) => ts.isFunctionDeclaration(s) || ts.isVariableStatement(s)).flatMap((s): ts.Node[] => (ts.isVariableStatement(s) ? [...s.declarationList.declarations] : [s]))); continue; }
    const isType = ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node), spoken = doc || (ts.isInterfaceDeclaration(node) && node.members.some((m) => docOf((m as { symbol?: ts.Symbol }).symbol)));
    if (!spoken && (isType || ts.isVariableDeclaration(node))) continue;   // named in signatures only
    if (!doc && !isType) bare.push(symbol.name);
    declaration(md, symbol.name, node, doc);
  }
}
const text = md.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
writeFileSync(join(ROOT, "API.md"), text);
console.log(`API.md  ${(Buffer.byteLength(text) / 1024).toFixed(1)} kB, ${text.split("\n").length} lines, ${text.match(/^#{3,4} /gm)?.length ?? 0} entries`);
if (bare.length) console.log(`No comment on: ${bare.join(", ")}`);
