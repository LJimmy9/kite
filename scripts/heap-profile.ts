// Finds what allocates in steady state, with the V8 inspector: runs a benchmark module in a Node process started
// with --inspect-brk, warms it up, then samples every allocation made while it runs (including objects a minor GC
// has already collected) and prints the allocating functions.
//
//   node scripts/heap-profile.ts packages/gpu/scripts/bench-motion.ts [iterations]
//
// The module sets `globalThis.bench = { run(n) }`: `run(n)` executes n iterations of the code under test.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { connectNode, evaluate, sampleHeap, sleep } from "./cdp.ts";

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
  const usage = async (): Promise<number> => (await node.send<{ usedSize: number }>("Runtime.getHeapUsage")).usedSize;
  let ms = 0, grown = 0;
  const sorted = await sampleHeap(node, 64, async () => {
    const before = await usage(), t0 = performance.now();
    await evaluate(node, `bench.run(${iterations}); 0`);
    ms = performance.now() - t0; grown = (await usage()) - before;
  });
  const sampled = sorted.reduce((sum, s) => sum + s.bytes, 0);
  console.log(`${iterations} iterations in ${ms.toFixed(0)} ms (${((ms * 1e6) / iterations).toFixed(0)} ns each, with the profiler attached)`);
  console.log(`heap grew ${grown} B (${(grown / iterations).toFixed(2)} B/iteration); sampled allocations ${sampled} B (${(sampled / iterations).toFixed(2)} B/iteration)`);
  // The inspector's own evaluate call accounts for a few hundred bytes whatever the iteration count.
  for (const s of sorted.slice(0, 12)) console.log(`${String(s.bytes).padStart(10)} B  ${s.at}\n${" ".repeat(14)}via ${s.via}`);
  if (!sorted.length) console.log("no allocations sampled");
  node.close();
} finally { child.kill(); }
