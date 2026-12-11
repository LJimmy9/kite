// Steady-state allocation-free TypeScript memory primitives (zero Node/DOM dependencies).

export {
  Arena, PAGE_SIZE,
  type History, type Slot, type TypedArray, type TypedArrayCtor,
} from "./arena.ts";
export { ByteRing, IndexList, NumList, sortByF64, sortByI32, sortByU32, sortU32 } from "./collections.ts";
export {
  defineStruct, defineTable, f32, f64, i32, str, text, u16, u32, u8,
  type Field, type ListControl, type MultiRowView, type NumericKind, type PoolControl, type PoolOf,
  type RowOf, type SingleRowView, type StructDef, type StructOf, type StructSchema, type StructView,
  type TableAllocOptions, type TableDef, type TableList, type TablePool, type TablePoolOptions, type TableSchema, type TextColumn,
} from "./schema.ts";
export { TextHeap } from "./heap.ts";
export {
  FixedString, compileFormat, decodeUtf8, encodeUtf8Into, labels, staticBytes,
  type ByteColumn, type Bytes, type CompiledFormat, type FormatPart,
} from "./text.ts";
export { FrameTextWriter } from "./writer.ts";
export * as fmt from "./fmt.ts";