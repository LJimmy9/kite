export const QUAD_FLOATS = 8, QUAD_BYTES = 32, QUAD_RECT = 0, QUAD_GLYPH = 1, MAX_CLIPS = 256, UNIFORM_BYTES = 4112;
const q4 = (v: number) => v > 0 ? (v > 16383.75 ? 65535 : (v * 4 + .5) | 0) : 0;
export const packRadiusBorder = (r: number, b: number) => (q4(r) | (q4(b) << 16)) >>> 0;

const T = "let |@group(0)@binding(|@location(0)|@builtin(|unpack4x8unorm(a.|saturate(.5-|{discard;}|vec3f(.2126,.7152,.0722)|struct |return |v4(|L|q.b.|u.d|min(|u32|Q|R|max(|c.rgb|U|V|v2(|).wzyx;|65535|v.o.xy".split("|");
// The fragment shader draws three kinds of quad, told apart by the tag (a.w): a glyph (bit 0) copies the atlas; a
// shadow (bit 9) is a rounded box's distance field smoothed over its blur (kept in the border width slot, j); any
// other is a rounded box with an optional border, or (bit 10) a top-to-bottom gradient to the colour in a.y.
export function quadShader(ds: boolean): string {
  const out = ds ? "R(o,Ko.a))" : "o";
  return `${ds ? "enable dual_source_blending;" : ""}alias v2=vec2f;alias v4=vec4f;alias f=f32;IU{s:v2,d:f,c:array<v4,${MAX_CLIPS}>}IQ{b:v4,a:vec4u}B0)var<uniform>u:U;B1)var<storage>s:array<Q>;B2)var t:texture_2d<f>;IV{Dposition)o:v4,C@interpolate(flat)i:P}${ds ? "IR{C@blend_src(0)c:v4,C@blend_src(1)b:v4}" : ""}@vertex fn vs(Dvertex_index)v:P,Dinstance_index)i:P)->V{Aq=s[i];Ae=f(~q.a.w&1)*1.5/N;JV(K(Mxy-e+Wvec2u(v&1,v/2))*(Mzw+e*2))/u.s*W2,-2)+W-1,1),0,1),i);}@fragment fn fs(v:V)->${ds ? "R" : "Cv4"}{Aq=s[v.i];Aa=q.a;Ap=Z/N;Al=u.c[(a.w>>1)&255];if any((p<l.xy)|(p>l.xy+l.zw))GAc=ExXif a.w%2>0{Ar=textureLoad(t,vec2i(Z-Mxy*N+Wvec2u(a.y&Y,a.y>>16))),0).rgb;${ds ? "Am=pow(r,vec3f(1.22-.18*dot(T,H)))*c.a;An=Sm.r,Sm.g,m.b))" : "An=pow(dot(r,H),1.12)*c.a"};if n<=0GJ${ds ? "R(KT*m,n),Km,n))" : "KT*n,n)"};}Ah=Mzw*.5;Ab=f(a.z>>16)*.25;Aj=f((a.w>>9)&1)*b;Ar=Of(a.z&Y)*.25,Oh.x,h.y)-j);Ag=abs(p-Mxy-h)-h+j+r;Ad=length(Sg,W)))+OSg.x,g.y),0)-r;var o=KT,1)*c.a;if j>0{o*=1-smoothstep(-j,j,d);J${out};}Ax=Fd*N);if x<=0GAk=EyXif(a.w&1024)>0{o=mix(o,Kk.rgb,1)*k.a,(p.y-My)/Mw);}else if b>0{o=mix(Kk.rgb,1)*k.a,o,F(d+b)*N));}o*=x;J${out};}`.replace(/[A-Z]/g, c => T[c.charCodeAt(0) - 65]!);
}
