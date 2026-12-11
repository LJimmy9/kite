// Vite plugin: compiles JSX components, CSS and `@cap` arrays to @kite/gpu and @kite/mem calls.
//
//   import { kite } from "@kite/compile/vite";
//   export default defineConfig({ plugins: [kite()] });
import * as path from "node:path";
import { KiteCompileError, KiteCompiler, formatDiagnostic, type CompileOptions } from "./compiler.ts";

export interface KitePluginOptions {
  /** Sources in the program (default: every .ts/.tsx file under `<root>/src`). */
  readonly files?: readonly string[];
  /** Report unsupported CSS as build errors (default) or as warnings. */
  readonly css?: CompileOptions["css"];
}

// Structural Vite types, so this package doesn't depend on Vite.
interface PluginContext { warn(message: string): void; error(message: string): never; addWatchFile(file: string): void }
interface HmrContext { readonly file: string; readonly server: { readonly ws: { send(payload: { type: "full-reload" }): void } } }
export interface KitePlugin {
  readonly name: string;
  readonly enforce: "pre";
  configResolved(config: { readonly root: string }): void;
  transform(this: PluginContext, code: string, id: string): { code: string; map: string | null } | null;
  watchChange(id: string): void;
  handleHotUpdate(ctx: HmrContext): [] | undefined;
}

export function kite(options: KitePluginOptions = {}): KitePlugin {
  let compiler: KiteCompiler | undefined, root = "";
  const norm = (p: string): string => path.resolve(p).replace(/\\/g, "/");
  return {
    name: "kite-compile",
    enforce: "pre",
    configResolved(config) {
      root = norm(config.root);
      compiler = new KiteCompiler({ root, ...options });
    },
    transform(code, id) {
      const file = norm(id.replace(/[?#].*$/, ""));
      if (!compiler || !/\.tsx?$/.test(file) || file.includes("/node_modules/") || !file.startsWith(root + "/")) return null;
      try {
        const out = compiler.transform(file, code);
        if (!out) return null;
        for (const css of out.cssFiles) this.addWatchFile(css);
        for (const w of out.warnings) this.warn(formatDiagnostic(w));
        return { code: out.code, map: out.map };
      } catch (e) {
        if (e instanceof KiteCompileError) this.error(e.message);
        throw e;
      }
    },
    watchChange(id) { compiler?.invalidate(id); },
    handleHotUpdate(ctx) {
      // Styles, lists and components are resolved across modules at build time: reload the page.
      if (!/\.(css|tsx?)$/.test(ctx.file)) return undefined;
      compiler?.invalidate(ctx.file);
      ctx.server.ws.send({ type: "full-reload" });
      return [];
    },
  };
}
