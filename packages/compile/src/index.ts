// @kite/compile: compiles JSX components, CSS and `@cap` arrays into allocation-free @kite/gpu and @kite/mem code.
export { COMPILER_OPTIONS, KiteCompileError, KiteCompiler, formatDiagnostic, type CompileOptions, type CompileResult, type Diagnostic } from "./compiler.ts";
export { kite, type KitePlugin, type KitePluginOptions } from "./vite.ts";
