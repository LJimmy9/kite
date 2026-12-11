/** The numeric Ui id for `id="name"`: an FNV-1a hash, 1 … 2^29 - 1 (ids at and above 2^29 are kite's AUTO ids). */
export function id(name: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) { h ^= name.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return ((h >>> 0) % 0x1fffffff) + 1;
}
