import { Arena, alias } from "@kite/mem";

/**
 * A font for the atlas. `size` and `lineHeight` are CSS pixels (lineHeight defaults to one derived from the font's
 * metrics); `weight` is the CSS numeric weight (default 400); `style: "italic"` selects the italic face.
 */
export interface FontSpec { readonly family: string; readonly size: number; readonly weight?: number; readonly lineHeight?: number; readonly style?: "italic" }

const R3 = ".,-'\"", R4 = R3 + ":/)", R1 = "AOaeioruy" + R4, R2 = "TVWYvwy";
const KS = `A ${R2}OQCGUt-\"'/ VWYFP ${R1} T csw${R1} L ${R2}OQUt-\"' K OCGQU${R2}aeo R O${R2}aeou OD A${R2} CGQ AVWY UX AOaeo aeo vwytx cdu vwy f aeioflr${R3}) r acdego${R4} t aeor${R3} vwy acegosu${R3}) kx aeou ., ${R2}\"')7 - A${R2}ae147 / Aacdego47 '\" AJTVWYaeos :; TVWY ( AJTVWYaf47 147 012479.,-:/ 235689 17 02689 4`.split(" ");
const S = new Set<string>();
for (let i = 0; i < KS.length; i += 2) for (const x of KS[i]!) for (const y of KS[i + 1]!) S.add(x + y);
const KP = [...S];
export const KERN_PAIR_COUNT = KP.length;

export interface FontAtlas {
  readonly stride: number; readonly lh: Float32Array; readonly sh: Uint8Array;
  readonly kernBase: Int32Array; readonly fo: Int32Array;
  readonly cv: HTMLCanvasElement | null; readonly w: number; readonly advances: Float32Array;
  /** The fonts and extra characters it was built from; characters text used that have no glyph yet; glyphs lost to a full atlas. */
  readonly fs: readonly FontSpec[]; readonly xs: string; mx: string; lo: number;
  g: Float32Array; gu: Int32Array; kern: Float32Array; h: number; d: number; id: number;
  rb(dpr: number): void;
  dc(b: Uint8Array, i: number, e: number): number;
  /**
   * Measures `l` bytes of `b` from `o` in font `f` into out[oi] (CSS pixels), kerned. It stops before the first
   * character whose middle is past `stop` device pixels, and returns the offset it reached: the caret nearest there.
   */
  mi(f: number, b: Uint8Array, o: number, l: number, out: Float32Array, oi: number, stop?: number): number;
}

const { ceil: C, round: R, max: X, abs: A } = Math;
const F32 = Float32Array, I32 = Int32Array;
const [bL, bR, bA, bD] = "Left Right Ascent Descent".split(" ").map(k => "actualBoundingBox" + k as "actualBoundingBoxLeft") as [
  "actualBoundingBoxLeft", "actualBoundingBoxRight", "actualBoundingBoxAscent", "actualBoundingBoxDescent",
];

export const FontAtlas = {
  /**
   * `extras`: characters beyond ASCII to rasterize, added to the default "−·". Any other character draws as "?" and
   * is recorded in `mx`, so the Ui can rebuild the atlas with it.
   */
  create(fs: readonly FontSpec[], dpr = 1, extras = ""): FontAtlas {
    const W = 1024, H = 2048, cv = typeof document < "u" ? document.createElement("canvas") : null;
    if (cv) { cv.width = W; cv.height = H; }
    const xc = [...new Set("−·" + extras)].map(c => c.codePointAt(0)!).filter(c => c >= 128), n = fs.length, st = 128 + xc.length;
    // What is as long as the fonts and characters are many, in an Arena of its own; the glyphs and the kerning, which
    // rb() makes for a device pixel ratio, each in another. (ap: each font's baseline in its line.)
    const [lh, ap, adv, kB, fo, ex, fSh] = Arena.fit(a => [a.view(F32, n), a.view(F32, n), a.view(F32, n * st), a.view(I32, n), a.view(I32, n), a.view(Uint32Array, xc.length), a.view(Uint8Array, n)] as const);
    let kA = lh;
    ex.set(xc);

    const dc = (b: Uint8Array, i: number, e: number): number => {
      const a = b[i]!, m = a < 224 ? 2 : a < 240 ? 3 : 4;
      if (a < 192 || a > 247 || i + m > e) return 505;
      let c = a & (127 >> m), x = ex.length;
      for (let k = 1; k < m; k++) c = (c << 6) | (b[i + k]! & 63);
      for (; x-- && ex[x] !== c; );
      if (x < 0 && !self.lo && c < 0x110000) { const ch = String.fromCodePoint(c); if (!self.mx.includes(ch)) self.mx += ch; }
      return ((x < 0 ? 63 : 128 + x) << 3) | m;
    };
    const mi = (f: number, b: Uint8Array, o: number, l: number, out: Float32Array, oi: number, stop = 1e9): number => {
      const ab = f * st, kb = kB[f]!, e = o + l;
      let w = 0, i = o, p = -1;
      for (; i < e; ) {
        const at = i; let s = b[i]!;
        if (s < 128) i++; else { const d = dc(b, i, e); s = d >>> 3; i += d & 7; }
        if (kb >= 0 && p > 31 && p < 128 && s > 31 && s < 128) w += kA[kb + (p - 32) * 96 + s - 32]!;
        if (w + adv[ab + s]! * .5 > stop) { i = at; break; }
        w += adv[ab + s]!; p = s;
      }
      out[oi] = w * self.id;
      return i;
    };

    const self: FontAtlas = {
      stride: st, lh, sh: fSh, kernBase: kB, fo, fs, xs: extras, mx: "", lo: 0,
      cv, w: cv ? W : 1, advances: adv, g: lh, gu: fo, kern: lh, h: 1, d: 0, id: 1, dc, mi,
      rb(d: number) {
        const inv = 1 / d; self.d = d; self.id = inv;
        let tot = 0, pN = 0, px = 1, py = 1, rh = 0, fb = 0, lost = 0;
        // 4 subpixel phases for small text below 2×; at 2× and up a device pixel is fine enough, and the atlas 4× smaller.
        for (let f = 0; f < n; f++) tot += (st << (fSh[f] = cv && d < 2 && fs[f]!.size * d <= 36 ? 2 : 0)) << 3;
        const g = self.g = Arena.fit(a => a.view(F32, tot)), gu = self.gu = alias(I32, g), ctx = cv?.getContext("2d", { alpha: false });
        if (ctx) { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H); ctx.fillStyle = "#fff"; }
        const M = (s: string) => ctx!.measureText(s), sF = (s: FontSpec) => (ctx!.font = `${s.style ?? "normal"} ${s.weight ?? 400} ${s.size * d}px ${s.family}`);
        const refs: Record<string, number> = {}, fk = (s: FontSpec) => (s.style ?? "") + (s.weight ?? 400) + s.family;
        // Rasterizes characters [from, to) of font f (whose canvas font is set) at its record base and baseline ap[f].
        const ras = (f: number, from: number, to: number): void => {
          const sh = fSh[f]!, ph = 1 << sh, ab = f * st, fb = fo[f]!, aPx = ap[f]!;
          for (let i = from; i < to; i++) {
            const cp = i < 128 ? i : ex[i - 128]!, ch = String.fromCodePoint(cp), m = M(ch), mw = m.width;
            const lf = C(m[bL]), tp = C(m[bA]), cw = X(1, lf + C(m[bR]) + +(ph > 1)) + 4, chH = X(1, tp + C(m[bD])) + 4;
            adv[ab + i] = mw;
            for (let p = 0; p < ph; p++) {
              const o = fb + (((i << sh) + p) << 3); g[o] = mw;
              if (cp === 32 || cp === 127) continue;
              if (px + cw + 1 > W) { px = 1; py += rh + 1; rh = 0; }
              if (py + chH + 1 > H) { lost++; break; }
              // Clipped to its cell: a browser's measurements can be smaller than what it then draws (WebKit draws a
              // character it has no glyph for as a box it measures as having no height), and that ink would land on
              // other glyphs.
              ctx!.save(); ctx!.beginPath(); ctx!.rect(px, py, cw, chH); ctx!.clip();
              ctx!.fillText(ch, px + 2 + lf + p * .25, py + 2 + tp);
              ctx!.restore();
              g[o + 1] = -(lf + 2); g[o + 2] = (aPx - tp - 2) * inv; g[o + 3] = cw * inv; g[o + 4] = chH * inv;
              gu[o + 5] = px | (py << 16); px += cw + 1; if (chH > rh) rh = chH;
            }
          }
        };
        for (let f = 0; f < n; f++) {
          const sp = fs[f]!, fp = sp.size * d, sh = fSh[f]!, ab = f * st;
          fo[f] = fb; kB[f] = -1;
          if (!ctx) {
            const l = sp.lineHeight ?? C(sp.size * 1.25), ax = fp * .6, wC = X(1, R(ax)) * inv, hC = X(1, R(fp)) * inv, gy = R(l * .12 * d) * inv;
            lh[f] = l;
            for (let i = 32; i < st; i++) { const o = fb + (i << 3); g[o] = adv[ab + i] = ax; if (i > 32) { g[o + 2] = gy; g[o + 3] = wC; g[o + 4] = hC; } }
          } else {
            sF(sp);
            const prop = A(M("i").width - M("W").width) > .25;
            if (prop) {
              kB[f] = pN++ * 9216;
              const k = fk(sp), p = refs[k]; if (p === undefined || sp.size > fs[p]!.size) refs[k] = f;
            }
            const rf = M("Hg"), asc = rf[bA] || fp * .78, desc = rf[bD] || fp * .22;
            const l = sp.lineHeight ?? C((asc + desc) * inv * 1.15);
            lh[f] = l; ap[f] = R((l * d + asc - desc) * .5);
            ras(f, 32, 128);
          }
          fb += (st << sh) << 3;
        }
        if (!ctx) return;
        // Extra characters after every font's ASCII, so a full atlas loses the rarest glyphs, not whole fonts.
        if (st > 128) for (let f = 0; f < n; f++) { sF(fs[f]!); ras(f, 128, st); }
        self.lo = lost;
        if (lost) console.warn(`kite: font atlas full at devicePixelRatio ${d}; ${lost} glyphs won't draw. Use fewer or smaller fonts.`);
        const hh = X(64, (py + rh + 64) & ~63); self.h = hh > H ? H : hh;
        self.kern = kA = Arena.fit(a => a.view(F32, pN * 9216));
        if (pN) {
          for (const k in refs) {
            const rf = refs[k]!, ab = rf * st, kb = kB[rf]!; sF(fs[rf]!);
            for (const s of KP) {
              const ca = s.charCodeAt(0), cb = s.charCodeAt(1), df = M(s).width - adv[ab + ca]! - adv[ab + cb]!;
              if (A(df) > .05) kA[kb + (ca - 32) * 96 + cb - 32] = df;
            }
          }
          for (let f = 0; f < n; f++) {
            const kb = kB[f]!; let rf: number;
            if (kb >= 0 && (rf = refs[fk(fs[f]!)]!) !== f) {
              const sc = fs[f]!.size / fs[rf]!.size, rb = kB[rf]!;
              for (let i = 9216; i--; ) kA[kb + i] = kA[rb + i]! * sc;
            }
          }
        }
      },
    };
    self.rb(dpr);
    return self;
  },
};
