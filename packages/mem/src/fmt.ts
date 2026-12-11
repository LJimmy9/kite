// Formatting without owning a writer: each function formats into one shared FrameTextWriter and returns it as
// Bytes for that value. The writer restarts from the beginning once it is past RESTART_AT, so nothing needs
// resetting per frame; a frame may format up to RESTART_AT bytes before its earliest text could be overwritten.
//
// The returned writer is the same object every call: pass it straight to ui.text() (or copy it) before the
// next fmt call.
//
// Units: u32/u32Comma take whole numbers up to 4,294,967,295; pct1/pct2 take basis points (100 bps = 1%);
// usdCompact takes dollars; ms2 takes milliseconds, msFromUs microseconds. Whole numbers below 2^30 never allocate. A fractional
// number passed through a call V8 doesn't inline may be boxed (16 B), so hot code is best kept in integer
// units (cents, basis points, microseconds).
import { Arena, PAGE_SIZE } from "./arena.ts";
import { FrameTextWriter } from "./writer.ts";

const CAPACITY = 65_536, RESTART_AT = CAPACITY - 4_096;
const shared = /* @__PURE__ */ new FrameTextWriter(/* @__PURE__ */ new Arena(CAPACITY / PAGE_SIZE), CAPACITY);

/** Starts a segment in the shared writer, for mixed text: `fmt.begin().u32(n).bytes(L.items).end()`. */
export function begin(): FrameTextWriter {
  if (shared.pos > RESTART_AT) shared.reset();
  return shared.begin();
}

export const i32 = (value: number): FrameTextWriter => begin().i32(value).end();
export const u32 = (value: number): FrameTextWriter => begin().u32(value).end();
/** 1234567 → "1,234,567" (up to 4,294,967,295; larger values wrap). */
export const u32Comma = (value: number): FrameTextWriter => begin().u32Comma(value).end();
/** 6875 → "$6,875", 231000 → "$231.0K", 1250000 → "$1.25M". */
export const usdCompact = (dollars: number): FrameTextWriter => begin().usdCompact(dollars).end();
/** Basis points: 7230 → "72.3%". */
export const pct1 = (bps: number): FrameTextWriter => begin().pct1(bps).end();
/** Basis points: 418 → "4.18%". */
export const pct2 = (bps: number): FrameTextWriter => begin().pct2(bps).end();
/** Milliseconds, two decimals: 0.42 → "0.42 ms". Fractional in hot code may box; prefer msFromUs. */
export const ms2 = (ms: number): FrameTextWriter => begin().ms2(ms).end();
/** Whole microseconds as milliseconds, two decimals: 420 → "0.42 ms". Integer in, so nothing is boxed. */
export const msFromUs = (us: number): FrameTextWriter => begin()["fmt"](us, 0.1, 32 /* " " */).byte(109 /* "m" */).byte(115 /* "s" */).end();
