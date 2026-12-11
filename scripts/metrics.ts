// Line counts and cyclomatic complexity per source group, for before/after comparisons.
//
//   node scripts/metrics.ts                      table of every group (packages/*/src, the demo, scripts)
//   node scripts/metrics.ts --json > a.json      the same numbers as JSON
//   node scripts/metrics.ts --diff a.json        table of what changed since a.json
//
// Lines: physical lines, and code lines (not blank, not only a comment). Complexity (McCabe): each function starts
// at 1 and gains 1 per if, loop, case, catch, ?:, &&, || and ??; a file's module-level code counts as one function.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "@typescript/typescript6";

interface Metrics { files: number; lines: number; code: number; functions: number; complexity: number; max: number }
const ROOT = join(import.meta.dirname, "..");
const zero = (): Metrics => ({ files: 0, lines: 0, code: 0, functions: 0, complexity: 0, max: 0 });

/** Lines that hold something other than whitespace and comments. */
function codeLines(source: ts.SourceFile): number {
  const seen = new Set<number>();
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, source.languageVariant, source.text);
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    const first = source.getLineAndCharacterOfPosition(scanner.getTokenStart()).line;
    const last = source.getLineAndCharacterOfPosition(scanner.getTokenEnd()).line;
    for (let line = first; line <= last; line++) seen.add(line);
  }
  return seen.size;
}

const BRANCH_OPERATORS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken, ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken,
]);
const isBranch = (node: ts.Node): boolean =>
  ts.isIfStatement(node) || ts.isConditionalExpression(node) || ts.isIterationStatement(node, false) ||
  ts.isCaseClause(node) || ts.isCatchClause(node) || (ts.isBinaryExpression(node) && BRANCH_OPERATORS.has(node.operatorToken.kind));

function measureSource(path: string, into: Metrics): void {
  const text = readFileSync(path, "utf8");
  into.files++;
  into.lines += text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  if (!/\.tsx?$/.test(path) || path.endsWith(".d.ts")) { into.code += text.split("\n").filter((l) => l.trim()).length; return; }
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  into.code += codeLines(source);
  // Each function-like node is scored on its own; nested functions don't add to their parent.
  const score = (root: ts.Node): void => {
    let complexity = 1;
    const visit = (node: ts.Node): void => {
      if (node !== root && ts.isFunctionLike(node) && "body" in node && node.body) { score(node); return; }
      if (isBranch(node)) complexity++;
      ts.forEachChild(node, visit);
    };
    visit(root);
    into.functions++; into.complexity += complexity;
    if (complexity > into.max) into.max = complexity;
  };
  score(source);
}

function walk(dir: string, into: Metrics): void {
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, into);
    else if (/\.(tsx?|css|html)$/.test(name) && name !== "test-alloc.ts") measureSource(path, into);
  }
}

function collect(): Record<string, Metrics> {
  const groups: Record<string, Metrics> = {};
  const add = (dir: string): void => {
    try { if (!statSync(dir).isDirectory()) return; } catch { return; }
    const m = zero(); walk(dir, m);
    if (m.files) groups[relative(ROOT, dir)] = m;
  };
  for (const name of readdirSync(join(ROOT, "packages")).sort()) add(join(ROOT, "packages", name, "src"));
  add(join(ROOT, "demo")); add(join(ROOT, "scripts"));
  return groups;
}

function total(groups: Record<string, Metrics>, prefix: string): Metrics {
  const sum = zero();
  for (const [name, m] of Object.entries(groups)) {
    if (!name.startsWith(prefix)) continue;
    sum.files += m.files; sum.lines += m.lines; sum.code += m.code; sum.functions += m.functions; sum.complexity += m.complexity;
    if (m.max > sum.max) sum.max = m.max;
  }
  return sum;
}

const COLUMNS: readonly (keyof Metrics)[] = ["files", "lines", "code", "functions", "complexity", "max"];
const pad = (s: string | number, n: number): string => String(s).padStart(n);

function printTable(now: Record<string, Metrics>, before?: Record<string, Metrics>): void {
  // Totals: the library, and everything measured (a group that no longer exists still counts in the old total).
  const withTotals = (g: Record<string, Metrics>): Record<string, Metrics> => ({ ...g, "TOTAL packages": total(g, "packages"), "TOTAL": total(g, "") });
  const rows = withTotals(now), was = before && withTotals(before);
  const cell = (name: string, key: keyof Metrics): string => {
    const value = rows[name]![key], old = was?.[name]?.[key];
    if (!was) return pad(value, 11);
    if (old === undefined) return pad(`new ${value}`, 16);
    const delta = value - old;
    return pad(`${old}→${value}${delta ? ` (${delta > 0 ? "+" : ""}${delta})` : ""}`, 22);
  };
  const width = was ? 22 : 11;
  console.log("group".padEnd(30) + COLUMNS.map((c) => pad(c === "max" ? "max/fn" : c, was && c === "files" ? 16 : width)).join(""));
  for (const name of Object.keys(rows)) {
    if (was && name in was && COLUMNS.every((c) => rows[name]![c] === was[name]![c])) continue;
    console.log(name.padEnd(30) + COLUMNS.map((c) => (was && c === "files" ? pad(rows[name]!.files, 16) : cell(name, c))).join(""));
  }
  if (was) for (const name of Object.keys(was)) if (!(name in rows)) console.log(`${name.padEnd(30)}  removed (was ${was[name]!.lines} lines, complexity ${was[name]!.complexity})`);
}

const args = process.argv.slice(2), groups = collect();
if (args[0] === "--json") console.log(JSON.stringify(groups, null, 1));
else if (args[0] === "--diff") printTable(groups, JSON.parse(readFileSync(args[1]!, "utf8")) as Record<string, Metrics>);
else printTable(groups);
