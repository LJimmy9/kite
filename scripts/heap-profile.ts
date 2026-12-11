// Finds what allocates in steady state, with the V8 inspector: runs a benchmark module in a Node process started
// with --inspect-brk, warms it up, then samples every allocation made while it runs (including objects a minor GC
// has already collected) and prints the allocating functions.
//
//   node scripts/heap-profile.ts packages/gpu/scripts/bench-motion.ts [iterations]
//
// The module sets `globalThis.bench = { run(n) }`: `run(n)` executes n iterations of the code under test.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { connectNode, evaluate, sleep } from "./cdp.ts";

interface ProfileNode { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children?: ProfileNode[] }
const [target, iterArg] = process.argv.slice(2);
if (!target) { console.error("usage: node scripts/heap-profile.ts <bench module> [iterations]"); process.exit(1); }
const iterations = Number(iterArg) || 20_000, port = 9339;

const child = spawn(process.execPath, [`--inspect-brk=${port}`, "--expose-gc", resolve(target)], { stdio: ["ignore", "inherit", "ignore"] });
try {
  const node = await connectNode(port);
  await node.send("Runtime.enable");
  await node.send("Runtime.runIfWaitingForDebugger");
  for (let i = 0; i < 100 && !(await evaluate<boolean>(node, "typeof bench === 'object'")); i++) await sleep(50);

  // Warm up every path until the optimizing compiler has it, then collect what the warm-up left behind.
  await evaluate(node, "for (let i = 0; i < 1000; i++) bench.run(10); bench.run(20000); gc(); gc(); bench.run(100); 0");
  await node.send("HeapProfiler.enable");
  const usage = async (): Promise<number> => (await node.send<{ usedSize: number }>("Runtime.getHeapUsage")).usedSize;
  await node.send("HeapProfiler.startSampling", { samplingInterval: 64, includeObjectsCollectedByMinorGC: true, includeObjectsCollectedByMajorGC: true });
  const before = await usage(), t0 = performance.now();
  await evaluate(node, `bench.run(${iterations}); 0`);
  const ms = performance.now() - t0, grown = (await usage()) - before;
  const { profile } = await node.send<{ profile: { head: ProfileNode } }>("HeapProfiler.stopSampling");

  // Total bytes per allocating function, with the path that led to its largest allocation site.
  const sites = new Map<string, { bytes: number; path: string }>();
  const walk = (n: ProfileNode, path: string[]): void => {
    const f = n.callFrame, name = `${f.functionName || "(anonymous)"} ${f.url.replace(/^.*\//, "")}:${f.lineNumber + 1}`;
    const here = [...path, name];
    if (n.selfSize) { const s = sites.get(name) ?? { bytes: 0, path: "" }; s.bytes += n.selfSize; s.path ||= here.slice(-4).join(" > "); sites.set(name, s); }
    for (const c of n.children ?? []) walk(c, here);
  };
  walk(profile.head, []);
  const sorted = [...sites.entries()].sort((a, b) => b[1].bytes - a[1].bytes), sampled = sorted.reduce((sum, [, s]) => sum + s.bytes, 0);
  console.log(`${iterations} iterations in ${ms.toFixed(0)} ms (${((ms * 1e6) / iterations).toFixed(0)} ns each, with the profiler attached)`);
  console.log(`heap grew ${grown} B (${(grown / iterations).toFixed(2)} B/iteration); sampled allocations ${sampled} B (${(sampled / iterations).toFixed(2)} B/iteration)`);
  // The inspector's own evaluate call accounts for a few hundred bytes whatever the iteration count.
  for (const [name, s] of sorted.slice(0, 12)) console.log(`${String(s.bytes).padStart(10)} B  ${name}\n${" ".repeat(14)}via ${s.path}`);
  if (!sorted.length) console.log("no allocations sampled");
  node.close();
} finally { child.kill(); }
