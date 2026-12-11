// A frame that uses every motion primitive at once, for scripts/heap-profile.ts and for timing:
//
//   node scripts/heap-profile.ts packages/gpu/scripts/bench-motion.ts     what allocates per frame (nothing, ideally)
//   node packages/gpu/scripts/bench-motion.ts                             ns per frame
import { Ui, styles } from "../src/index.ts";

const ui = new Ui({ fonts: [{ family: "sans-serif", size: 10 }], maxQuads: 256 });
const S = styles({
  view: { w: 100, h: 50, clip: true }, item: { w: 100, h: 20, bg: 0x222222ff },
  card: { w: 60, h: 30, bg: 0x111111ff, radius: 6, shadow: 12, clip: true },
});
const T_X = new TextEncoder().encode("x");
let tick = 0;

function draw(u: Ui): void {
  const flip = (tick >> 5) & 1;
  u.col(S.view); u.size(-1, u.spring(1, flip ? 50 : 30, 150));
  for (let i = 0; i < 3; i++) {
    const id = flip ? 2 - i : i;
    u.bar(-1, -1, S.item, 80 + id); u.glide(10 + id, 180, 0.2);
    u.color(0x222222ff, 0x2266ccff, u.spring(20 + id, (tick >> 4) % 3 === id ? 255 : 0, 120));
  }
  u.end();
  u.row(S.card, 90); u.alpha(u.spring(2, flip ? 255 : 40)); u.shift(u.spring(3, flip ? 0 : 24, 200, 0.4), 0); u.raise();
  u.text(T_X); u.sprite(tick & 31, 4, 3, 3, S.item);
  u.end();
  u.drag(80); u.animate(300);
}

const bench = { run(n: number): void { for (let i = 0; i < n; i++) { tick++; ui.frame(800, 600, 1, draw); } } };
(globalThis as { bench?: typeof bench }).bench = bench;

if (!process.execArgv.some((a) => a.startsWith("--inspect"))) {
  for (let i = 0; i < 1000; i++) bench.run(10);
  bench.run(20_000);
  const t0 = performance.now(); bench.run(200_000);
  console.log(`motion frame: ${(((performance.now() - t0) * 1e6) / 200_000).toFixed(0)} ns`);
} else setInterval(() => {}, 1000);   // stay alive for the inspector
