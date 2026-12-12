// Runtime correctness & V8 allocation verification harness for @kite/mem.
// Run with: node --expose-gc scripts/test-alloc.ts
// Optional: node --expose-gc scripts/test-alloc.ts --profile (prints V8 allocation sites for canaries)

import * as assert from "node:assert/strict";
import { Session } from "node:inspector/promises";
import { PerformanceObserver } from "node:perf_hooks";
import * as v8 from "node:v8";

import {
  Arena,
  ByteRing,
  FixedString,
  FrameTextWriter,
  IndexList,
  KeyMap,
  NumList,
  PAGE_SIZE,
  TextHeap,
  alias,
  decodeUtf8,
  defineStruct,
  defineTable,
  f64,
  fmt,
  i32,
  labels,
  sortByKey,
  staticBytes,
  str,
  text,
  u32,
  u8,
  type MultiRowView,
  type Slot,
} from "../src/index.ts";

type GcFn = () => void;
const gcFn = (globalThis as { gc?: GcFn }).gc;

if (typeof gcFn !== "function") {
  console.error("ERROR: run with --expose-gc (e.g. node --expose-gc scripts/test-alloc.ts)");
  process.exit(1);
}
const gc: GcFn = gcFn;

const SHOW_PROFILE = process.argv.includes("--profile");
const WARMUP_ENTRY_CALLS = 2_000;
const WARMUP_ENTRY_ITERS = 10;
const WARMUP_LOOP_ITERS = 50_000;
const MEASURE_ITERS = 200_000;

const LABEL_TICK = staticBytes("tick=");
const LABEL_SIGNED = staticBytes(" i32=");
const LABEL_TOKENS = staticBytes(" tokens=");
const LABEL_SPACE = staticBytes(" ");

const SpanSchema = defineTable({ offset: u32(), length: u32() });

interface TestState {
  readonly arena: Arena;
  readonly tick: Slot<Uint32Array>;
  readonly signed: Slot<Int32Array>;
  readonly total: Slot<Float64Array>;
  readonly payload: FixedString;
  readonly log: FixedString;
  readonly spanCount: Slot<Uint32Array>;
  readonly spans: MultiRowView<typeof SpanSchema.schema>;
  readonly nums: IndexList;
  readonly ring: ByteRing;
  readonly ringScratch: Uint8Array;
}

function bindState(arena: Arena, hydrate = false): TestState {
  const tick = arena.slot(Uint32Array);
  const signed = arena.slot(Int32Array);
  const total = arena.slot(Float64Array);
  const payload = new FixedString(arena, 4096);
  const log = new FixedString(arena, 4096);
  const spanCount = arena.slot(Uint32Array, hydrate ? undefined : 0);
  const spans = SpanSchema.alloc(arena, 256, { hydrate });
  const nums = new IndexList(arena, 128, hydrate);
  const ring = new ByteRing(arena, 64, hydrate);
  const ringScratch = arena.view(Uint8Array, 64, 4);
  arena.seal();
  return { arena, tick, signed, total, payload, log, spanCount, spans, nums, ring, ringScratch };
}

function isWhitespace(b: number): boolean {
  return b === 32 || b === 9 || b === 10 || b === 13;
}

// ---------------------------------------------------------------------------
// 1. Unit & invariant checks for every primitive in @kite/mem
// ---------------------------------------------------------------------------

function verifyApiCorrectness(): void {
  // Arena sealing, OOM guards, and 16-byte WebGPU alignment
  const tiny = new Arena(1);
  assert.equal(tiny.byteLength, PAGE_SIZE);
  assert.throws(() => tiny.alloc(PAGE_SIZE + 1), /exhausted/i);
  const pad = tiny.view(Uint8Array, 3);
  assert.equal(pad.byteOffset, 0);
  const vec4s = tiny.view(Float32Array, 16, 16);
  assert.equal(vec4s.byteOffset % 16, 0);
  tiny.seal();
  assert.throws(() => tiny.alloc(4), /sealed/i);

  // Bind state on 4 pages (16 KiB)
  const state = bindState(new Arena(4));
  assert.ok(state.arena.byteLength - state.arena.usedBytes > 0);

  // Slots: u32 wraparound, i32 extremes, f64
  state.tick[0] = 0xffffffff;
  assert.equal<number>(state.tick[0], 0xffffffff);
  state.tick[0]++;
  assert.equal<number>(state.tick[0], 0);
  state.tick[0] += 0x80000005;
  assert.equal<number>(state.tick[0], 0x80000005);

  state.signed[0] = -2147483648;
  assert.equal<number>(state.signed[0], -2147483648);
  state.total[0] += 1.5;
  state.total[0] += 2.25;
  assert.equal<number>(state.total[0], 3.75);

  // FixedString: bytes, u32/i32 formatting, set, equality, decode
  const sample = staticBytes("alpha beta\tgamma");
  state.payload.clear().bytes(sample);
  assert.equal(state.payload.equals(sample), true);

  state.log
    .clear()
    .bytes(LABEL_TICK)
    .u32From(state.tick)
    .bytes(LABEL_SIGNED)
    .i32From(state.signed)
    .byte(32)
    .i32(-42)
    .byte(32)
    .u32(7)
    .byte(32)
    .str(state.payload);
  assert.equal(
    state.log.decode(),
    "tick=2147483653 i32=-2147483648 -42 7 alpha beta\tgamma",
  );

  // SoA spans via defineTable & IndexList (a NumList of row indexes: push, pop, at, indexOf, …)
  state.spanCount[0] = 2;
  state.spans.offset[0] = 0; state.spans.length[0] = 5;
  state.spans.offset[1] = 6; state.spans.length[1] = 4;
  assert.equal(state.spanCount[0], 2);
  assert.equal(state.spans.offset[1], 6);
  assert.equal(state.spans.length[1], 4);

  state.nums.clear();
  for (let i = 0; i < state.nums.capacity + 5; i++) {
    assert.equal(state.nums.push(i * 3), i < state.nums.capacity ? i + 1 : -1);
  }
  assert.equal(state.nums.count[0], state.nums.capacity);
  assert.equal(state.nums.at(-1), (state.nums.capacity - 1) * 3);
  assert.equal(state.nums.indexOf(6), 2);
  assert.equal(state.nums.pop(), (state.nums.capacity - 1) * 3);
  assert.equal(state.nums.count[0], state.nums.capacity - 1);

  // ByteRing wrap-around
  state.ring.clear();
  const chunkA = staticBytes("0123456789abcdefghij0123456789abcdefghij"); // 40 B
  const chunkB = staticBytes("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123"); // 30 B
  assert.equal(state.ring.write(chunkA), 40);
  assert.equal(state.ring.read(state.ringScratch, 0, 25), 25);
  assert.equal(state.ring.count, 15);
  assert.equal(state.ring.write(chunkB), 30);
  assert.equal(state.ring.count, 45);
  assert.equal(state.ring.read(state.ringScratch, 0, 45), 45);
  assert.equal(state.ring.count, 0);
  assert.equal(
    new TextDecoder().decode(state.ringScratch.subarray(0, 45)),
    "56789abcdefghijABCDEFGHIJKLMNOPQRSTUVWXYZ0123",
  );

  // Save + Load + Re-hydration via new Arena(buffer)
  const snapBuf = new Uint8Array(state.arena.persistentBytes);
  state.arena.save(snapBuf);

  const copyBuf = new ArrayBuffer(state.arena.byteLength);
  new Uint8Array(copyBuf).set(snapBuf);
  const hydrated = bindState(new Arena(copyBuf), true);
  assert.equal(hydrated.tick[0], 0x80000005);
  assert.equal(hydrated.signed[0], -2147483648);
  assert.equal(hydrated.total[0], 3.75);
  assert.equal(hydrated.log.decode(), state.log.decode());
  assert.equal(hydrated.spanCount[0], 2);
  assert.equal(hydrated.nums.count[0], state.nums.capacity - 1);

  state.tick[0] = 123;
  state.log.clear();
  state.arena.load(snapBuf);
  assert.equal(state.tick[0], 0x80000005);
  assert.equal(state.log.decode(), hydrated.log.decode());

  // History + markPersistent() prefix snapshots
  const histArena = new Arena(1);
  const histVal = histArena.slot(Uint32Array, 10);
  histArena.markPersistent();
  const scratchStr = new FixedString(histArena, 64);
  histArena.seal();
  assert.equal(histArena.persistentBytes, 4);
  scratchStr.set("not-snapshotted");

  const hist = histArena.history(3);
  assert.equal(hist.byteLength, 12);
  assert.equal(hist.undoCount, 0);
  assert.equal(hist.redoCount, 0);

  histVal[0] = 20;
  hist.commit();
  histVal[0] = 30;
  hist.commit();
  histVal[0] = 40; // wraps ring, evicts 10
  hist.commit();
  assert.equal(hist.undoCount, 2);
  assert.equal(hist.redoCount, 0);

  assert.equal(hist.undo(), true);
  assert.equal(histVal[0], 30);
  assert.equal(hist.undo(), true);
  assert.equal(histVal[0], 20);
  assert.equal(hist.undo(), false);
  assert.equal(hist.redoCount, 2);

  assert.equal(hist.redo(), true);
  assert.equal(histVal[0], 30);
  histVal[0] = 99;
  hist.commit();
  assert.equal(hist.redoCount, 0);
  assert.equal(hist.undo(), true);
  assert.equal(histVal[0], 30);
  // Scratch region after markPersistent() stayed untouched by restore
  assert.equal(scratchStr.decode(), "not-snapshotted");

  hist.reset();
  assert.equal(hist.undoCount, 0);
  assert.equal(hist.redoCount, 0);

  // defineTable (single-row + multi-row SoA + hydrate), formatting from slots, save/load
  const DemoTable = defineTable({
    step: i32(5),
    count: i32(-2147483648),
    clicks: u32(0x80000000),
    out: str(128),
  });
  const tArena = new Arena(1);
  const row = DemoTable.alloc(tArena, 1);
  tArena.seal();
  assert.equal(row.step[0], 5);
  assert.equal(row.count[0], -2147483648);
  assert.equal(row.clicks[0], 0x80000000);

  row.out.clear().bytes(staticBytes("clicks=")).u32From(row.clicks).bytes(staticBytes(" | step=")).i32From(row.step).bytes(staticBytes(" | count=")).i32From(row.count);
  assert.equal(row.out.decode(), "clicks=2147483648 | step=5 | count=-2147483648");

  const snap = new Uint8Array(tArena.persistentBytes);
  tArena.save(snap);
  row.count[0] = 42;
  row.clicks[0]++;
  tArena.load(snap);
  assert.equal(row.count[0], -2147483648);
  assert.equal(row.clicks[0], 0x80000000);

  const hArena = new Arena(tArena.buffer.slice(0));
  const hRow = DemoTable.alloc(hArena, 1, { hydrate: true });
  hArena.seal();
  assert.equal(hRow.count[0], -2147483648);
  assert.equal(hRow.clicks[0], 0x80000000);

  const mArena = new Arena(1);
  const many = DemoTable.alloc(mArena, 4);
  mArena.seal();
  assert.equal(many.step.length, 4);
  assert.equal(many.step[3], 5);
  assert.equal(many.out.length, 4);

  // FixedString decimal edge cases & truncation
  const truncArena = new Arena(1);
  const truncStr = new FixedString(truncArena, 4);
  truncArena.seal();
  assert.equal(truncStr.clear().u32(0).byte(32).u32(99).decode(), "0 99");
  assert.equal(truncStr.clear().u32(123456).decode(), "1234");
  assert.equal(truncStr.clear().u32(0xffffffff).decode(), "4294");

  // TextHeap: full UTF-8 (ASCII, Latin, CJK, emoji), out-of-order compaction, tail reclaim, atomic OOM
  const thArena = new Arena(1);
  const th = new TextHeap(thArena, 8, 48);
  const thOut = new FixedString(thArena, 64);
  thArena.seal();

  const s1 = th.set(0, "alpha");
  const s2 = th.set(0, "café 東京 🚀");
  assert.equal(th.decode(s1), "alpha");
  assert.equal(th.decode(s2), "café 東京 🚀");
  const s1b = th.set(s1, "longer-alpha-text!");
  assert.equal(s1b, s1);
  assert.equal(th.deadBytes, 5);
  const s3 = th.set(0, "twelve-bytes");
  assert.ok(s3 > 0);
  assert.equal(th.deadBytes, 0);
  assert.equal(th.decode(s1), "longer-alpha-text!");
  assert.equal(th.decode(s2), "café 東京 🚀");
  assert.equal(th.decode(s3), "twelve-bytes");
  assert.equal(th.set(s1, "x".repeat(40)), -1);
  assert.equal(th.decode(s1), "longer-alpha-text!");
  const usedBeforeTailFree = th.usedBytes;
  th.free(s3);
  assert.equal(th.usedBytes, usedBeforeTailFree - 12);
  assert.equal(th.deadBytes, 0);
  thOut.clear();
  th.appendTo(s2, thOut);
  assert.equal(thOut.decode(), "café 東京 🚀");

  // IndexList sort > 16 items (exercises multi-gap Shell sort path)
  state.nums.clear();
  for (let i = 0; i < 32; i++) state.nums.push((i * 19 + 7) & 31);
  state.nums.sortBy((x, y) => x - y);
  for (let i = 0; i < 32; i++) assert.equal(state.nums.items[i], i);

  // Intrusive ordered Table.pool + TextHeap + generational handles + IndexList sort + hydration
  const TodoTable = defineTable({
    done: u8(0),
    priority: i32(1),
    title: text(),
    notes: text(),
  });
  const pArena = new Arena(2);
  const pHeap = new TextHeap(pArena, 32, 512);
  const todos = TodoTable.pool(pArena, 8, { textHeap: pHeap, generational: true });
  const view = new IndexList(pArena, 8);
  pArena.seal();

  const a = todos.add();
  const b = todos.add();
  const c = todos.add();
  todos.priority[a] = 30;
  todos.priority[b] = 10;
  todos.priority[c] = 20;
  assert.equal(todos.title.set(a, "First"), true);
  assert.equal(todos.notes.set(a, "Note A"), true);
  assert.equal(todos.title.set(b, "Second"), true);
  assert.equal(todos.title.set(c, "Third"), true);

  const d = todos.insertBefore(b);
  todos.priority[d] = 5;
  todos.done[d] = 1;
  todos.title.set(d, "Before B");

  const collectOrder = (p: typeof todos): number[] => {
    const out: number[] = [];
    for (let id = p.first(); id !== -1; id = p.next(id)) out.push(id);
    return out;
  };
  assert.deepEqual(collectOrder(todos), [a, d, b, c]);
  assert.equal(todos.moveBefore(c, a), true);
  assert.deepEqual(collectOrder(todos), [c, a, d, b]);
  assert.equal(todos.moveBefore(c, -1), true);
  assert.deepEqual(collectOrder(todos), [a, d, b, c]);

  const handleA = todos.handle(a);
  assert.equal(todos.resolve(handleA), a);
  const liveBefore = pHeap.liveCount;
  assert.equal(todos.remove(a), true);
  assert.equal(todos.remove(a), false);
  assert.equal(todos.resolve(handleA), -1);
  assert.equal(pHeap.liveCount, liveBefore - 2);

  const reused = todos.add();
  assert.equal(reused, a);
  assert.equal(todos.done[reused], 0);
  assert.equal(todos.priority[reused], 1);
  assert.equal(todos.title.decode(reused), "");
  assert.equal(todos.resolve(handleA), -1);
  const handleReused = todos.handle(reused);
  assert.equal(todos.resolve(handleReused), reused);

  view.clear();
  for (let id = todos.first(); id !== -1; id = todos.next(id)) {
    if (todos.done[id] === 0) view.push(id);
  }
  view.sortBy((x, y) => (todos.priority[x] ?? 0) - (todos.priority[y] ?? 0));
  assert.deepEqual([view.items[0], view.items[1], view.items[2]], [reused, b, c]);

  // Hydration of pool + TextHeap + IndexList
  const hpArena = new Arena(pArena.buffer.slice(0));
  const hpHeap = new TextHeap(hpArena, 32, 512, true);
  const hTodos = TodoTable.pool(hpArena, 8, { textHeap: hpHeap, generational: true, hydrate: true });
  const hView = new IndexList(hpArena, 8, true);
  hpArena.seal();
  assert.equal(hTodos.count[0], todos.count[0]);
  assert.deepEqual(collectOrder(hTodos), collectOrder(todos));
  assert.equal(hTodos.title.decode(b), "Second");
  assert.equal(hTodos.title.decode(d), "Before B");
  assert.equal(hTodos.resolve(handleReused), reused);
  assert.equal(hView.count[0], 3);
  assert.equal(hView.items[1], b);

  todos.clear();
  assert.equal(todos.count[0], 0);
  assert.equal(todos.first(), -1);
  assert.equal(todos.resolve(handleReused), -1);
  assert.equal(pHeap.liveCount, 0);

  // TextHeap.data / offset, TextColumn.data / offset, defineTable auto-TextHeap + hydration
  const autoArena = new Arena(4);
  const AutoTable = defineTable({ score: f64(0), rank: u32(0), delta: i32(0), label: text() });
  const autoPool = AutoTable.pool(autoArena, 4, { textMaxStrings: 16, textByteCapacity: 256 });
  const writer = new FrameTextWriter(autoArena, 512);
  const fixedSample = new FixedString(autoArena, 32);
  autoArena.seal();

  const r0 = autoPool.add();
  const r1 = autoPool.add();
  assert.equal(autoPool.label.offset(r0), 0);
  assert.equal(autoPool.label.set(r0, "Alpha"), true);
  assert.equal(autoPool.label.set(r1, "BetaGamma"), true);
  assert.equal(autoPool.label.offset(r0), 0);
  assert.equal(autoPool.label.offset(r1), 5);
  assert.equal(
    new TextDecoder().decode(autoPool.label.data.subarray(autoPool.label.offset(r1), autoPool.label.offset(r1) + autoPool.label.length(r1))),
    "BetaGamma",
  );
  // TextHeap.offset edge cases (0, out-of-range, freed)
  const thEdgeArena = new Arena(1);
  const thEdge = new TextHeap(thEdgeArena, 4, 64);
  thEdgeArena.seal();
  assert.equal(thEdge.offset(0), 0);
  assert.equal(thEdge.offset(-1), 0);
  assert.equal(thEdge.offset(99), 0);
  const e1 = thEdge.set(0, "hi");
  const e2 = thEdge.set(0, "there");
  assert.equal(thEdge.offset(e1), 0);
  assert.equal(thEdge.offset(e2), 2);
  assert.equal(new TextDecoder().decode(thEdge.data.subarray(thEdge.offset(e2), thEdge.offset(e2) + thEdge.length(e2))), "there");
  thEdge.free(e2);
  assert.equal(thEdge.offset(e2), 0);

  // Auto-TextHeap with defaults (no textHeap / textMaxStrings / textByteCapacity options)
  const defArena = new Arena(2);
  const DefTextTable = defineTable({ name: text() });
  const defRow = DefTextTable.alloc(defArena, 1);
  defArena.seal();
  assert.equal(defRow.name.set(0, "default-heap"), true);
  assert.equal(defRow.name.decode(0), "default-heap");

  // Auto-TextHeap hydration roundtrip
  const autoHydArena = new Arena(autoArena.buffer.slice(0));
  const autoHydPool = AutoTable.pool(autoHydArena, 4, { hydrate: true, textMaxStrings: 16, textByteCapacity: 256 });
  autoHydArena.seal();
  assert.equal(autoHydPool.label.decode(r0), "Alpha");
  assert.equal(autoHydPool.label.decode(r1), "BetaGamma");

  // FrameTextWriter full API correctness
  const dec = new TextDecoder();
  const readLast = (): string => dec.decode(writer.data.subarray(writer.offset, writer.offset + writer.length));

  writer.reset();
  fixedSample.set("FS");
  writer.begin();
  writer.col(autoPool.label, r0).byte(58).col(autoPool.label, r1, 4).byte(32).fixed(fixedSample);
  assert.equal(writer.end(), writer, "end() returns the writer as Bytes for the segment");
  assert.equal(writer.offset, 0);
  assert.equal(writer.length, 13);
  assert.equal(readLast(), "Alpha:Beta FS");

  writer.begin();
  writer.u32(0).byte(32).u32(99).byte(32).u32(1234).byte(32).u32(56789012).byte(32).u32(0xffffffff);
  writer.end();
  assert.equal(readLast(), "0 99 1234 56789012 4294967295");

  writer.begin();
  writer.i32(-2147483648).byte(32).i32(-42).byte(32).i32(0).byte(32).i32(2147483647);
  writer.end();
  assert.equal(readLast(), "-2147483648 -42 0 2147483647");

  writer.begin();
  writer.u32Comma(0).byte(32).u32Comma(999).byte(32).u32Comma(68750).byte(32).u32Comma(1234567).byte(32).u32Comma(4294967295);
  writer.end();
  assert.equal(readLast(), "0 999 68,750 1,234,567 4,294,967,295");

  writer.begin();
  writer.usdCompact(0).byte(32).usdCompact(68750).byte(32).usdCompact(231000).byte(32).usdCompact(1250000).byte(32).usdCompact(2500000000).byte(32).usdCompact(-231000).byte(32).usdCompact(-68750);
  writer.end();
  assert.equal(readLast(), "$0 $68,750 $231.0K $1.25M $2.50B -$231.0K -$68,750");

  writer.begin();
  writer.pct1(7230).byte(32).pct1(-450).byte(32).pct2(418).byte(32).pct2(5).byte(32).ms2(0.42).byte(32).ms2(16.666);
  writer.end();
  assert.equal(readLast(), "72.3% -4.5% 4.18% 0.05% 0.42 ms 16.67 ms");

  writer.begin();
  writer.pct2(-0.3).byte(32).pct1(-4).byte(32).pct2(-0.5).byte(32).usdCompact(-0.4).byte(32).ms2(-0.004);
  writer.end();
  assert.equal(readLast(), "0.00% 0.0% -0.01% $0 0.00 ms", "values that round to zero get no minus sign");

  writer.reset();
  assert.equal(writer.pos, 0);
  assert.equal(writer.offset, 0);
  assert.equal(writer.length, 0);

  // FrameTextWriter capacity truncation guard
  const tinyWriterArena = new Arena(1);
  const tinyWriter = new FrameTextWriter(tinyWriterArena, 5);
  tinyWriterArena.seal();
  tinyWriter.begin();
  tinyWriter.u32(123456789);
  assert.equal(tinyWriter.end().length, 5);
  assert.equal(dec.decode(tinyWriter.data.subarray(0, tinyWriter.length)), "12345");

  // fmt: formatting without owning a writer; one shared buffer that restarts on its own
  const fmtText = (b: { data: Uint8Array; offset: number; length: number }): string => dec.decode(b.data.subarray(b.offset, b.offset + b.length));
  assert.equal(fmtText(fmt.i32(-42)), "-42");
  assert.equal(fmtText(fmt.u32(4_000_000_000)), "4000000000");
  assert.equal(fmtText(fmt.u32Comma(1_234_567)), "1,234,567");
  assert.equal(fmtText(fmt.usdCompact(1_250_000)), "$1.25M");
  assert.equal(fmtText(fmt.pct1(7230)), "72.3%");
  assert.equal(fmtText(fmt.pct2(418)), "4.18%");
  assert.equal(fmtText(fmt.ms2(0.42)), "0.42 ms");
  assert.equal(fmtText(fmt.msFromUs(420)) + " " + fmtText(fmt.msFromUs(16_667)) + " " + fmtText(fmt.msFromUs(-4)), "0.42 ms 16.67 ms 0.00 ms");
  assert.equal(fmtText(fmt.begin().u32(12).bytes(staticBytes(" items")).end()), "12 items");
  const firstFmt = fmt.u32(111), firstOffset = firstFmt.offset;
  assert.equal(fmt.u32(222), firstFmt, "every call returns the same shared writer");
  assert.equal(dec.decode(firstFmt.data.subarray(firstOffset, firstOffset + 3)), "111", "earlier text stays until the buffer restarts");
  let fmtRestarts = 0, fmtLastOffset = firstFmt.offset;
  for (let i = 0; i < 20_000; i++) {
    const s = fmt.u32(100_000_000 + i);
    if (s.offset < fmtLastOffset) fmtRestarts++;
    fmtLastOffset = s.offset;
    assert.ok(s.offset + s.length <= 65_536 && s.length === 9);
  }
  assert.ok(fmtRestarts >= 2, "the shared buffer restarts instead of filling up");
  assert.equal(fmtText(fmt.u32(100_019_999)), "100019999");

  // defineStruct: named fields over Arena slots, defaults, FixedString fields, slots, hydration, history
  const Session = defineStruct({ screen: u8(), selected: i32(-1), ratio: f64(0.5), status: str(16) });
  const structArena = new Arena(1);
  const session = Session.alloc(structArena);
  structArena.markPersistent();
  const structHistory = structArena.history(4);
  structArena.seal();
  assert.equal(session.screen, 0);
  assert.equal(session.selected, -1);
  assert.equal(session.ratio, 0.5);
  session.screen = 3; session.selected++; session.status.set("Ready");
  assert.equal(session.slots.screen[0], 3);
  assert.equal(session.selected, 0);
  session.screen = 300;
  assert.equal(session.screen, 300 & 255, "u8 fields wrap like their typed array");
  structHistory.commit();
  session.screen = 1;
  assert.equal(structHistory.undo(), true);
  assert.equal(session.screen, 0, "undo returns to the state recorded before the commit");
  assert.equal(structHistory.redo(), true);
  assert.equal(session.screen, 300 & 255);
  const hydratedSession = Session.alloc(new Arena(structArena.buffer.slice(0)), { hydrate: true });
  assert.equal(hydratedSession.screen, 300 & 255);
  assert.equal(hydratedSession.selected, 0);
  assert.equal(hydratedSession.status.decode(), "Ready");
  assert.throws(() => defineStruct({ slots: u8() }));
  const odd = defineStruct({ "any name": u8(7) }).alloc(new Arena(1)); odd["any name"]++; assert.equal(odd.slots["any name"][0], 8);

  // FixedString.popChar removes whole UTF-8 characters; str() accepts any Bytes
  const popArena = new Arena(1);
  const popStr = new FixedString(popArena, 16);
  popStr.set("aé€");
  assert.equal(popStr.popChar().decode(), "aé");
  assert.equal(popStr.popChar().decode(), "a");
  assert.equal(popStr.popChar().popChar().length, 0);
  writer.reset();
  popStr.clear().str(writer.begin().u32(42).end()).str(staticBytes("!"));
  assert.equal(popStr.decode(), "42!");

  // TextColumn.contains / equals accept a FixedString query (case-insensitive contains)
  popStr.set("PHA");
  assert.equal(autoPool.label.contains(r0, popStr), true);
  assert.equal(autoPool.label.contains(r1, popStr), false);
  popStr.set("xxPHAyy");
  assert.equal(autoPool.label.contains(r0, popStr), false);
  assert.equal(autoPool.label.contains(r0, popStr, 2, 3), true, "offset/len narrow a Bytes query");
  popStr.set("Alpha");
  assert.equal(autoPool.label.equals(r0, popStr), true);
  assert.equal(labels({ ok: "OK" }).ok.length, 2);

  // Comparator-free sorts (sortByKey, IndexList.sortByKey) over three kinds of key, for <=16 and >16, asc & desc
  const sortArena = new Arena(2);
  const sortList = new IndexList(sortArena, 32);
  const keysI32 = sortArena.view(Int32Array, 32);
  const keysU32 = sortArena.view(Uint32Array, 32);
  const keysF64 = sortArena.view(Float64Array, 32);
  sortArena.seal();

  for (let i = 0; i < 32; i++) {
    keysI32[i] = ((i * 19 + 7) & 31) - 16;
    keysU32[i] = 0x80000000 + ((i * 23 + 5) & 31);
    keysF64[i] = (((i * 13 + 3) & 31) - 10) * 0.25;
  }

  for (const n of [8, 24]) {
    sortList.clear();
    for (let i = 0; i < n; i++) sortList.push(i);
    sortList.sortByKey(keysI32, true);
    for (let i = 1; i < n; i++) assert.ok(keysI32[sortList.items[i - 1]!]! <= keysI32[sortList.items[i]!]!);
    sortList.sortByKey(keysI32, false);
    for (let i = 1; i < n; i++) assert.ok(keysI32[sortList.items[i - 1]!]! >= keysI32[sortList.items[i]!]!);

    sortList.sortByKey(keysU32, true);
    for (let i = 1; i < n; i++) assert.ok(keysU32[sortList.items[i - 1]!]! <= keysU32[sortList.items[i]!]!);
    sortList.sortByKey(keysU32, false);
    for (let i = 1; i < n; i++) assert.ok(keysU32[sortList.items[i - 1]!]! >= keysU32[sortList.items[i]!]!);

    sortList.sortByKey(keysF64, true);
    for (let i = 1; i < n; i++) assert.ok(keysF64[sortList.items[i - 1]!]! <= keysF64[sortList.items[i]!]!);
    sortList.sortByKey(keysF64, false);
    for (let i = 1; i < n; i++) assert.ok(keysF64[sortList.items[i - 1]!]! >= keysF64[sortList.items[i]!]!);
  }
  // Direct standalone sortBy* calls
  const rawIdx = new Uint32Array([3, 1, 2, 0]);
  sortByKey(rawIdx, 4, keysI32, true);
  for (let i = 1; i < 4; i++) assert.ok(keysI32[rawIdx[i - 1]!]! <= keysI32[rawIdx[i]!]!);
  sortByKey(rawIdx, 4, keysU32, false);
  for (let i = 1; i < 4; i++) assert.ok(keysU32[rawIdx[i - 1]!]! >= keysU32[rawIdx[i]!]!);
  sortByKey(rawIdx, 4, keysF64, true);
  for (let i = 1; i < 4; i++) assert.ok(keysF64[rawIdx[i - 1]!]! <= keysF64[rawIdx[i]!]!);

  // NumList: array-like numeric list
  const nlArena = new Arena(1);
  const nl = new NumList(nlArena, Float64Array, 8);
  const flags = new NumList(nlArena, Uint8Array, 4);
  assert.equal(nl.length, 0);
  assert.equal(nl.pop(), undefined);
  for (const v of [5, -1.5, 3, 9]) assert.ok(nl.push(v) > 0);
  assert.equal(nl.push(7), 5, "push returns the new length");
  assert.deepEqual(Array.from(nl.items.subarray(0, nl.length)), [5, -1.5, 3, 9, 7]);
  assert.equal(nl.at(-1), 7); assert.equal(nl.at(5), undefined);
  assert.equal(nl.indexOf(3), 2); assert.equal(nl.includes(42), false); assert.equal(nl.includes(NaN), false);
  { const at = nl.push(NaN); assert.equal(nl.includes(NaN), true, "like Array.includes, it finds NaN"); nl.removeAt(at - 1); }
  nl.sortAsc(); assert.deepEqual(Array.from(nl.items.subarray(0, 5)), [-1.5, 3, 5, 7, 9]);
  nl.sortDesc(); assert.deepEqual(Array.from(nl.items.subarray(0, 5)), [9, 7, 5, 3, -1.5]);
  nl.sortBy((a, b) => Math.abs(a - 4) - Math.abs(b - 4)); assert.deepEqual(Array.from(nl.items.subarray(0, 2)).sort(), [3, 5]);
  nl.retain((v) => v > 0); assert.equal(nl.length, 4); assert.equal(nl.includes(-1.5), false);
  assert.ok(nl.insertAt(0, 100)); assert.equal(nl.items[0], 100);
  assert.equal(nl.removeAt(0), 100); assert.equal(nl.removeAt(99), undefined);
  nl.sortAsc(); nl.removeRange(1, 2); assert.deepEqual(Array.from(nl.items.subarray(0, nl.length)), [3, 9]);
  nl.reverse(); assert.deepEqual(Array.from(nl.items.subarray(0, 2)), [9, 3]);
  assert.equal(nl.reduce((acc, v) => acc + v, 0), 12);
  assert.equal(nl.some((v) => v === 3), true); assert.equal(nl.every((v) => v > 5), false); assert.equal(nl.findIndex((v) => v === 3), 1);
  nl.truncate(1); assert.equal(nl.length, 1); nl.fill(2); assert.equal(nl.items[0], 2);
  for (let i = 0; i < 4; i++) flags.push(i & 1);
  assert.equal(flags.push(1), -1, "push returns -1 when full");
  nl.clear(); assert.equal(nl.length, 0);
  for (let i = 0; i < 8; i++) nl.push((i * 5) % 8);
  nl.sortAsc(); for (let i = 1; i < 8; i++) assert.ok(nl.items[i - 1]! <= nl.items[i]!);

  // defineTable().list(): dense, ordered rows with text that moves with its row
  const Item = defineTable({ score: i32(), done: u8(), name: text() });
  const listArena = new Arena(8);
  const items = Item.list(listArena, 6);
  listArena.seal();
  assert.throws(() => defineTable({ length: u8() }).list(new Arena(1), 2), /reserved field name length/);
  assert.throws(() => defineTable({ s: str(4) }).list(new Arena(1), 2), /str\(\) fields/);
  const names = ["delta", "alpha", "charlie", "bravo", "echo"];
  for (let k = 0; k < names.length; k++) {
    const r = items.push();
    assert.equal(r, k);
    items.score[r] = (k * 3) % 5; items.name.set(r, names[k]!);
  }
  const rowNames = (): string[] => { const out: string[] = []; for (let r = 0; r < items.length; r++) out.push(items.name.decode(r)); return out; };
  items.sortBy((a, b) => items.name.decode(a) < items.name.decode(b) ? -1 : 1);
  assert.deepEqual(rowNames(), ["alpha", "bravo", "charlie", "delta", "echo"]);
  items.score[0] = items.score[1] = items.score[2] = 1;
  const scoreOf = new Map<string, number>();
  for (let r = 0; r < items.length; r++) scoreOf.set(items.name.decode(r), items.score[r]!);
  items.sortBy((a, b) => items.score[a]! - items.score[b]!);
  for (let r = 0; r < items.length; r++) {
    assert.equal(items.score[r], scoreOf.get(items.name.decode(r)), "sortBy moves text with its row");
    if (r) assert.ok(items.score[r - 1]! <= items.score[r]!);
  }
  const beforeStable = rowNames();
  items.sortBy(() => 0); assert.deepEqual(rowNames(), beforeStable, "sortBy is stable");
  assert.ok(items.removeAt(1)); assert.equal(items.length, 4);
  assert.deepEqual(rowNames(), [beforeStable[0], beforeStable[2], beforeStable[3], beforeStable[4]]);
  assert.equal(items.insertAt(0), 0); assert.equal(items.name.length(0), 0, "inserted rows start empty"); items.name.set(0, "first");
  items.move(0, 4); assert.equal(items.name.decode(4), "first");
  items.done[2] = 1;
  const kept = [rowNames()[0], rowNames()[1], rowNames()[3], rowNames()[4]];
  items.retain((r) => items.done[r] === 0); assert.deepEqual(rowNames(), kept);
  assert.equal(items.some((r) => items.name.equals(r, staticBytes("first"))), true);
  assert.equal(items.findIndex((r) => items.name.length(r) === 0), -1);
  assert.equal(items.reduce((acc, r) => acc + items.name.length(r), 0), kept.join("").length);
  items.push(); items.push(); assert.equal(items.push(), -1, "push returns -1 when full");
  items.truncate(2); assert.equal(items.length, 2); assert.equal(items.name.length(2), 0, "truncated rows free their text");
  items.clear(); assert.equal(items.length, 0);

  // FrameTextWriter.num / str
  const nw = new FrameTextWriter(new Arena(1), 256);
  const numText = (v: number, d?: number): string => { nw.reset(); nw.begin().num(v, d).end(); return decodeUtf8(nw.data, nw.offset, nw.length); };
  for (const v of [0, -0, 7, -42, 1.5, 0.05, -0.25, 3.14159, 123456.789, 2 ** 31, 2 ** 32 + 5, 1e15, 9007199254740991, NaN, Infinity, -Infinity]) {
    assert.equal(numText(v), String(v), `num(${v})`);
  }
  assert.equal(numText(0.1 + 0.2), "0.3", "fractions round to maxDecimals");
  assert.equal(numText(-1e-9), "0", "negative values that round to zero have no sign");
  assert.equal(numText(0.3 - 0.1 - 0.2), "0");
  assert.equal(numText(2.999, 2), "3"); assert.equal(numText(1.005, 0), "1");
  nw.reset(); nw.begin().str("café ").str("★").end();
  assert.equal(decodeUtf8(nw.data, nw.offset, nw.length), "café ★");

  // alias: the same bytes as another type. Arena.fit: as large as what is carved, measured by a first run.
  const mixed = new Arena(1), asF = mixed.view(Float32Array, 6), asI = alias(Int32Array, asF);
  asF[1] = 1; asI[2] = 7;
  assert.deepEqual([asI.length, asI.byteOffset, asI[1], asI[2], asF[1], mixed.usedBytes], [6, asF.byteOffset, 0x3f800000, 7, 1, 24]);
  let carved = 0;
  const fitted = Arena.fit((a) => {
    carved++;
    const head = a.slot(Uint32Array, 9), list = new NumList(a, Float64Array, 1000); a.markPersistent();
    return { a, head, list, text: new TextHeap(a, 16, 5000), keys: new KeyMap(a, 64, 2), rows: defineTable({ n: i32(7), title: text() }).alloc(a, 10) };
  });
  assert.ok(fitted.rows.title.set(3, "carved") && fitted.rows.title.decode(3) === "carved" && fitted.rows.n[9] === 7, "a table carved in it");
  assert.equal(carved, 2, "once to be measured, once for real");
  assert.deepEqual([fitted.a.byteLength, fitted.a.sealed, fitted.head[0], fitted.list.capacity, fitted.a.persistentBytes], [Math.ceil(fitted.a.usedBytes / PAGE_SIZE) * PAGE_SIZE, true, 9, 1000, 8008]);
  assert.ok(fitted.a.usedBytes > 3 * PAGE_SIZE && fitted.list.items.buffer === fitted.a.buffer && fitted.rows.n.buffer === fitted.a.buffer);
  assert.throws(() => fitted.a.view(Uint8Array, 1), /sealed/);
  assert.equal(Arena.fit((a) => a).byteLength, PAGE_SIZE, "nothing carved: a page");

  // KeyMap: keys with values of their own, against a Map
  const km = new KeyMap(new Arena(2), 64, 3), model = new Map<number, number>();
  assert.deepEqual([km.capacity, km.length, km.width, km.find(5)], [64, 0, 3, -1]);
  let seed = 7;
  const rnd = (n: number): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) % n;
  const same = (): void => {
    assert.equal(km.length, model.size);
    for (const [key, val] of model) { const at = km.find(key); assert.ok(at >= 0 && at % 3 === 0, `key ${key}`); assert.deepEqual([km.values[at], km.values[at + 2]], [val, -val]); }
  };
  for (let step = 0; step < 4000; step++) {
    // Keys that collide (multiples of 64 hash alike in their low bits) among keys that do not.
    const key = rnd(3) ? rnd(40) * 64 : rnd(2 ** 31 - 1), at = km.find(key, rnd(4) > 0);
    if (at >= 0) { if (!model.has(key)) assert.deepEqual([km.values[at], km.values[at + 1], km.values[at + 2]], [0, 0, 0], "a new key's values are 0"); km.values[at] = step; km.values[at + 2] = -step; model.set(key, step); }
    else assert.ok(!model.has(key));
    if (model.size === 48) assert.equal(km.find(2 ** 30 + step, true), -1, "three quarters in use: no room");
    if (model.size && rnd(3) === 0) { const gone = [...model.keys()][rnd(model.size)]!; assert.equal(km.remove(gone), true); model.delete(gone); assert.equal(km.remove(gone), false); }
    if (step % 97 === 0) { km.retain((o) => km.values[o]! % 2 === 0); for (const [key, val] of model) if (val % 2) model.delete(key); }
    if (step % 50 === 0) same();
  }
  same();
  const kmBig = new KeyMap(new Arena(2), 128, 3); km.copyTo(kmBig);
  assert.equal(kmBig.length, model.size);
  for (const [key, val] of model) assert.equal(kmBig.values[kmBig.find(key)], val);
  km.clear(); assert.deepEqual([km.length, km.find(0), km.find(-1, true), km.remove(-1), km.length], [0, -1, -1, false, 0], "and -1 is no key");
  assert.throws(() => new KeyMap(new Arena(1), 48), RangeError, "a capacity that is no power of two");
  assert.throws(() => kmBig.copyTo(new KeyMap(new Arena(1), 8, 3)), RangeError, "no room to copy into");

  console.log("PASS API correctness, alignment, prefix-history, schema, pool, text-heap, view, and hydration checks\n");
}

// ---------------------------------------------------------------------------
// 2. V8 steady-state allocation measurement
// ---------------------------------------------------------------------------

interface AllocStats {
  name: string;
  iterations: number;
  elapsedMs: number;
  nsPerIter: number;
  gcEvents: number;
  rawHeapDeltaBytes: number;
  netAllocBytes: number;
  bytesPerIter: number;
}

function readHeapUsedBytes(): number {
  let total = 0;
  const spaces = v8.getHeapSpaceStatistics();
  for (let i = 0; i < spaces.length; i++) {
    const s = spaces[i];
    if (s !== undefined && (s.space_name === "new_space" || s.space_name === "old_space")) {
      total += s.space_used_size;
    }
  }
  return total;
}

async function runMeasuredLoop(
  name: string,
  runLoop: (iters: number) => void,
  baselineOverheadBytes: number,
): Promise<AllocStats> {
  // Many short calls trigger function-entry TurboFan compilation (which survives gc()),
  // whereas a single long loop only triggers OSR code (which V8 flushes on full Mark-Compact GC).
  // Optimized code is compiled on a background thread, and deep call chains tier up in stages; on a busy machine
  // the measured loop could otherwise still run unoptimized code, which boxes doubles. Warm up, give the compiler
  // time, warm up again with the optimized code in place, and let any last compilations finish.
  const sleep = (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 50));
  for (let round = 0; round < 2; round++) {
    for (let c = 0; c < WARMUP_ENTRY_CALLS; c++) {
      runLoop(WARMUP_ENTRY_ITERS);
    }
    runLoop(WARMUP_LOOP_ITERS);
    await sleep();
  }

  gc();
  gc();

  let gcEvents = 0;
  const obs = new PerformanceObserver((list) => {
    gcEvents += list.getEntries().length;
  });
  obs.observe({ entryTypes: ["gc"] });

  const beforeBytes = readHeapUsedBytes();
  const t0 = performance.now();

  runLoop(MEASURE_ITERS);

  const t1 = performance.now();
  const afterBytes = readHeapUsedBytes();

  // Yield one tick so PerformanceObserver delivers any GC entries emitted during the loop.
  await new Promise<void>((resolve) => setImmediate(resolve));
  gcEvents += obs.takeRecords().length;
  obs.disconnect();

  const rawHeapDeltaBytes = afterBytes - beforeBytes;
  const netAllocBytes = Math.max(0, rawHeapDeltaBytes - baselineOverheadBytes);
  const elapsedMs = t1 - t0;

  return {
    name,
    iterations: MEASURE_ITERS,
    elapsedMs,
    nsPerIter: (elapsedMs * 1_000_000) / MEASURE_ITERS,
    gcEvents,
    rawHeapDeltaBytes,
    netAllocBytes,
    bytesPerIter: netAllocBytes / MEASURE_ITERS,
  };
}

interface SamplingNode {
  callFrame: {
    functionName: string;
    url: string;
    lineNumber: number;
  };
  selfSize: number;
  children?: SamplingNode[];
}

async function sampleAllocations(
  runLoop: (iters: number) => void,
  iters = 20_000,
): Promise<string[]> {
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", { samplingInterval: 64 });

  runLoop(iters);

  const result = (await session.post("HeapProfiler.stopSampling")) as {
    profile: { head: SamplingNode };
  };
  await session.post("HeapProfiler.disable");
  session.disconnect();

  const totals = new Map<string, number>();
  const walk = (node: SamplingNode): void => {
    if (node.selfSize > 0) {
      const cf = node.callFrame;
      const url = cf.url || "";
      if (!url.startsWith("node:") && cf.functionName !== "sampleAllocations") {
        const fnName = cf.functionName || "(anonymous)";
        const file = url ? url.split(/[\\/]/).pop() : "<native>";
        const key = `${fnName} (${file}:${cf.lineNumber + 1})`;
        totals.set(key, (totals.get(key) ?? 0) + node.selfSize);
      }
    }
    if (node.children) {
      for (const child of node.children) {
        walk(child);
      }
    }
  };
  walk(result.profile.head);

  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([loc, bytes]) => `    ~${bytes.toLocaleString()} B  ${loc}`);
}

// ---------------------------------------------------------------------------
// 3. Workloads & Negative-Control Canaries
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  verifyApiCorrectness();

  const samplePayload = staticBytes(
    "the quick brown fox jumps over the lazy dog 0123456789 allocation free api",
  );
  const ringChunk = staticBytes("0123456789abcdef"); // 16 B

  const emptyStats = await runMeasuredLoop(
    "baseline (noop)",
    (iters) => {
      for (let i = 0; i < iters; i++) {
        // intentionally empty
      }
    },
    0,
  );
  const baselineOverhead = Math.max(0, emptyStats.rawHeapDeltaBytes);

  const state = bindState(new Arena(4));
  state.payload.clear().bytes(samplePayload);
  state.tick[0] = 0x80000000;
  state.signed[0] = -2147483648;

  const snapshotBuf = new Uint8Array(state.arena.persistentBytes);
  const benchHistArena = new Arena(1);
  const benchHistCell = benchHistArena.slot(Uint32Array, 0);
  benchHistArena.seal();
  const benchHistory = benchHistArena.history(16);

  const BenchSchema = defineTable({
    tick: u32(0x80000000),
    signed: i32(-2147483648),
    log: str(128),
  });
  const benchSchemaArena = new Arena(1);
  const benchRow = BenchSchema.alloc(benchSchemaArena, 1);
  benchSchemaArena.seal();
  const benchStruct = defineStruct({ count: u32(), selected: i32(-1), ratio: f64() }).alloc(new Arena(1));
  let fmtSink = 0;

  // Pool + TextHeap + IndexList steady-state benchmark fixtures
  const BenchTodo = defineTable({
    done: u8(0),
    priority: i32(0),
    title: text(),
  });
  const benchPoolArena = new Arena(4);
  const benchTextHeap = new TextHeap(benchPoolArena, 64, 1024);
  const benchTodos = BenchTodo.pool(benchPoolArena, 32, { textHeap: benchTextHeap });
  const benchView = new IndexList(benchPoolArena, 32);
  benchPoolArena.seal();
  const staticTitles = ["Buy milk 🥛", "Ship core 🚀", "Fix bug #42", "Write café docs"];
  for (let k = 0; k < 16; k++) {
    const id = benchTodos.add();
    benchTodos.priority[id] = (k * 7) & 31;
    benchTodos.done[id] = k & 1;
    benchTodos.title.set(id, staticTitles[k & 3] ?? "item");
  }
  const comparePriority = (x: number, y: number): number =>
    (benchTodos.priority[x] ?? 0) - (benchTodos.priority[y] ?? 0);

  // NumList, Table.list and writer.num/str fixtures
  const benchListArena = new Arena(8);
  const benchNums = new NumList(benchListArena, Float64Array, 64);
  const benchRows = defineTable({ priority: i32(), done: u8(), title: text() }).list(benchListArena, 64);
  benchListArena.seal();
  const byPriority = (a: number, b: number): number => benchRows.priority[a]! - benchRows.priority[b]!;
  const keepOpen = (r: number): boolean => benchRows.done[r] === 0;
  const keepEven = (v: number): boolean => (v & 1) === 0;
  const benchKeys = new KeyMap(new Arena(1), 64, 2), keepLow = (at: number): boolean => benchKeys.values[at]! < 16;
  const numWriter = new FrameTextWriter(new Arena(1), 4096);
  const writerTitle = "Café ★ kite";
  let listSink = 0;

  // Canary sinks (module-level so TurboFan cannot dead-code-eliminate the allocations)
  let sinkView: Uint8Array | null = null;
  let sinkObj: { offset: number; length: number } | null = null;
  let sinkStr = "";

  const benchmarks: ReadonlyArray<{
    name: string;
    expectZeroAlloc: boolean;
    runLoop: (iters: number) => void;
  }> = [
    {
      name: "FixedString + SoA Spans + Slot",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        const { tick, payload, log, spanCount, spans } = state;
        const pData = payload.data;
        const pLen = payload.length;
        for (let iter = 0; iter < iters; iter++) {
          tick[0]++;
          let sc = 0;
          let i = 0;
          while (i < pLen) {
            while (i < pLen && isWhitespace(pData[i] ?? 0)) i++;
            if (i >= pLen) break;
            const start = i;
            while (i < pLen && !isWhitespace(pData[i] ?? 0)) i++;
            spans.offset[sc] = start;
            spans.length[sc] = i - start;
            sc++;
          }
          spanCount[0] = sc;
          log
            .clear()
            .bytes(LABEL_TICK)
            .u32From(tick)
            .bytes(LABEL_TOKENS)
            .u32(sc)
            .bytes(LABEL_SPACE)
            .str(payload);
        }
      },
    },
    {
      name: "High u32 & INT32_MIN formatting",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        const { tick, signed, log } = state;
        for (let iter = 0; iter < iters; iter++) {
          tick[0]++;
          log.clear().u32From(tick).byte(44).i32From(signed);
        }
      },
    },
    {
      name: "fmt (shared writer, restarting)",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        let sink = 0;
        for (let iter = 0; iter < iters; iter++) sink += fmt.usdCompact(iter * 37).length + fmt.u32(iter).length + fmt.msFromUs(iter & 0xffff).length;
        fmtSink ^= sink;
      },
    },
    {
      name: "defineStruct field read/write",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        const s = benchStruct;
        for (let iter = 0; iter < iters; iter++) {
          s.count++;
          s.ratio = s.count * 0.5;
          if (s.selected < s.count) s.selected = s.count - 1;
        }
      },
    },
    {
      name: "IndexList + ByteRing wrap-around",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        const { nums, ring, ringScratch } = state;
        for (let iter = 0; iter < iters; iter++) {
          nums.clear();
          for (let k = 0; k < 16; k++) {
            nums.push(iter + k);
          }
          ring.write(ringChunk, 0, 16);
          ring.read(ringScratch, 0, 16);
        }
      },
    },
    {
      name: "Arena save + load (16KB)",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        const arena = state.arena;
        for (let iter = 0; iter < iters; iter++) {
          arena.save(snapshotBuf);
          arena.load(snapshotBuf);
        }
      },
    },
    {
      name: "defineTable + format from slots (hi u32)",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          benchRow.tick[0]++;
          benchRow.log.clear().u32From(benchRow.tick).byte(44).i32From(benchRow.signed);
        }
      },
    },
    {
      name: "Table.pool + TextHeap (add/rm/compact)",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          const id = benchTodos.add();
          benchTodos.priority[id] = iter & 31;
          benchTodos.title.set(id, staticTitles[iter & 3] ?? "item");
          benchTodos.moveBefore(id, benchTodos.first());
          benchTodos.remove(id);
        }
      },
    },
    {
      name: "Table.pool + IndexList filter & sort",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          benchView.clear();
          for (let id = benchTodos.first(); id !== -1; id = benchTodos.next(id)) {
            if (benchTodos.done[id] === 0) {
              benchView.push(id);
            }
          }
          benchView.sortBy(comparePriority);
        }
      },
    },
    {
      name: "History commit+undo+redo (4KB)",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          benchHistCell[0]++;
          benchHistory.commit();
          benchHistory.undo();
          benchHistory.redo();
        }
      },
    },
    {
      name: "NumList push/sort/retain/remove",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          benchNums.clear();
          for (let k = 0; k < 24; k++) benchNums.push((iter + k * 7) & 63);
          benchNums.sortAsc();
          benchNums.retain(keepEven);
          benchNums.removeAt(0);
          listSink += benchNums.length + benchNums.indexOf(8);
        }
      },
    },
    {
      name: "KeyMap find/add/retain/remove",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          for (let k = 0; k < 32; k++) { const at = benchKeys.find((iter + k) * 37, true); if (at >= 0) benchKeys.values[at] = k; }
          benchKeys.retain(keepLow);
          benchKeys.remove((iter + 3) * 37);
          listSink += benchKeys.length + benchKeys.find(iter * 37);
          if (benchKeys.length > 40) benchKeys.clear();
        }
      },
    },
    {
      name: "Table.list push/sort/retain + text",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          benchRows.clear();
          for (let k = 0; k < 16; k++) {
            const r = benchRows.push();
            benchRows.priority[r] = (iter + k * 5) & 15;
            benchRows.done[r] = k & 1;
            benchRows.title.set(r, staticTitles[k & 3] ?? "item");
          }
          benchRows.sortBy(byPriority);
          benchRows.retain(keepOpen);
          benchRows.removeAt(0);
          benchRows.move(0, benchRows.length - 1);
          listSink += benchRows.length;
        }
      },
    },
    {
      name: "FrameTextWriter num + str",
      expectZeroAlloc: true,
      runLoop: (iters) => {
        for (let iter = 0; iter < iters; iter++) {
          numWriter.reset();
          numWriter.begin().num(iter).num(-iter * 4).str(writerTitle).num(iter & 1023).end();
          listSink += numWriter.length;
        }
      },
    },
    {
      name: "Canary: TypedArray.subarray()",
      expectZeroAlloc: false,
      runLoop: (iters) => {
        const data = state.log.data;
        for (let i = 0; i < iters; i++) {
          sinkView = data.subarray(0, (i & 63) + 1);
        }
      },
    },
    {
      name: "Canary: slice object literal",
      expectZeroAlloc: false,
      runLoop: (iters) => {
        for (let i = 0; i < iters; i++) {
          sinkObj = { offset: i & 63, length: 16 };
        }
      },
    },
    {
      name: "Canary: JS template string",
      expectZeroAlloc: false,
      runLoop: (iters) => {
        for (let i = 0; i < iters; i++) {
          sinkStr = `tick=${i}`;
        }
      },
    },
  ];

  const keepAlive = (): number =>
    (sinkView?.length ?? 0) + (sinkObj?.length ?? 0) + sinkStr.length + (listSink & 1) + (fmtSink & 1);

  console.log(
    `Allocation check (${MEASURE_ITERS.toLocaleString()} steady-state iters after ${(WARMUP_ENTRY_CALLS * WARMUP_ENTRY_ITERS + WARMUP_LOOP_ITERS).toLocaleString()} warmup iters, baseline overhead=${baselineOverhead} B):\n`,
  );
  console.log(
    `${"Benchmark".padEnd(38)} ${"Status".padEnd(8)} ${"GC".padStart(4)} ${"Net Bytes".padStart(12)} ${"B/iter".padStart(9)} ${"ns/iter".padStart(10)}`,
  );
  console.log("-".repeat(86));

  let failed = false;

  for (const bench of benchmarks) {
    const stats = await runMeasuredLoop(bench.name, bench.runLoop, baselineOverhead);
    const allocated = stats.gcEvents > 0 || stats.netAllocBytes > 0;
    const passed = bench.expectZeroAlloc ? !allocated : allocated;
    if (!passed) {
      failed = true;
    }

    const status = passed
      ? bench.expectZeroAlloc
        ? "PASS"
        : "CAUGHT"
      : "FAIL";

    console.log(
      `${stats.name.padEnd(38)} ${status.padEnd(8)} ${String(stats.gcEvents).padStart(4)} ${stats.netAllocBytes.toLocaleString().padStart(12)} ${stats.bytesPerIter.toFixed(2).padStart(9)} ${stats.nsPerIter.toFixed(1).padStart(10)}`,
    );

    if ((!passed && bench.expectZeroAlloc) || (SHOW_PROFILE && !bench.expectZeroAlloc)) {
      const sites = await sampleAllocations(bench.runLoop);
      if (sites.length > 0) {
        console.log("  Top sampled allocation sites:");
        for (const line of sites) {
          console.log(line);
        }
      }
    }
  }

  if (keepAlive() < 0) {
    console.log("unreachable");
  }

  console.log();
  if (failed) {
    console.error("ALLOCATION TEST FAILED");
    process.exit(1);
  }
  console.log("ALL ALLOCATION CHECKS PASSED");
}

await main();
