// Packs demo/demo.ts and the library it imports into one standalone file, demo.html:
//
//   npm run demo
//
// The library (only what the demo imports) is bundled and minified into one line. The demo follows it as written:
// its types are blanked out, nothing else changes, so the page's source is the example. API.md goes in as it is,
// in a script element of its own: the demo's API tab draws it.
import { writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build, transform } from "esbuild";

const ROOT = join(import.meta.dirname, ".."), source = await readFile(join(ROOT, "demo/demo.ts"), "utf8"), api = await readFile(join(ROOT, "API.md"), "utf8");
if (/<\/script|<!--/i.test(api)) throw Error("API.md holds what would end the element it is put in");

// `import { a, type B } from "@kite/x";` → the names to bundle, and to destructure from the bundle's global.
const names: string[] = [], reexports: string[] = [];
const body = source.replace(/^import \{([^}]*)\} from "(@kite\/[\w/-]+)";\n/gm, (_line, list: string, from: string) => {
  const used = list.split(",").map((n) => n.trim()).filter((n) => n && !n.startsWith("type "));
  names.push(...used); reexports.push(`export { ${used.join(", ")} } from "${from}";`);
  return "";
});
const bundle = await build({
  stdin: { contents: reexports.join("\n"), resolveDir: ROOT, loader: "ts" },
  bundle: true, minify: true, format: "iife", globalName: "kite", target: "esnext", write: false, legalComments: "none",
});
const library = bundle.outputFiles[0]!.text.trim();

/** Closes the gaps that blanked-out types leave in a line of code (outside its strings and its trailing comment). */
function tidy(line: string): string {
  const [, indent = "", code = "", comment = ""] = /^(\s*)(.*?)(\s+\/\/ .*)?$/.exec(line) ?? [];
  if (code.startsWith("//")) return line.trimEnd();
  const cleaned = code.split(/("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/)
    .map((part, i) => (i % 2 ? part : part.replace(/ {2,}/g, " ").replace(/ ([,;)\]])/g, "$1")))
    .join("").trimEnd();
  // A trailing comment keeps its column where it can.
  return (indent + (comment ? cleaned.padEnd(code.length) + comment : cleaned)).trimEnd();
}
const demo = stripTypeScriptTypes(body, { mode: "strip" }).replace(/^export /gm, "").split("\n").map(tidy).join("\n").trim();
await transform(demo, { loader: "js", format: "esm" });   // fails the build if the tidied code no longer parses

const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0c0e14">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3ClinearGradient id='g' x2='0' y2='1'%3E%3Cstop stop-color='%235b8cff'/%3E%3Cstop offset='1' stop-color='%237c5cff'/%3E%3C/linearGradient%3E%3Cpath d='M16 2 27 13 16 30 5 13z' fill='url(%23g)'/%3E%3C/svg%3E">
<title>kite demo</title>
<style>
  html, body { height: 100%; margin: 0; overflow: hidden; overscroll-behavior: none; background: #0c0e14; color: #8a93a8; font: 14px system-ui, sans-serif; }
  /* The canvas takes every gesture itself: no browser panning, zooming, text selection, callout or tap flash. */
  canvas { display: block; width: 100%; height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
</style>
<canvas></canvas>
<script type="text/markdown" id="api">
${api}</script>
<script type="module">
// @kite/mem and @kite/gpu: the parts this page uses, bundled and minified by \`npm run demo\`.
${library.replaceAll("</script", "<\\/script")}
const { ${names.join(", ")} } = kite;

${demo.replaceAll("</script", "<\\/script")}
</script>
</html>
`;
writeFileSync(join(ROOT, "demo.html"), html);
const kb = (text: string | Buffer): string => (Buffer.byteLength(text) / 1024).toFixed(1) + " kB";
console.log(`demo.html  ${kb(html)} (${kb(gzipSync(html))} gzipped): library ${kb(library)}, demo ${kb(demo)} in ${demo.split("\n").length} lines, API.md ${kb(api)}`);
