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

// The same shader for WebGL2, where there is no WebGPU: a quad is two instanced attributes instead of a storage
// buffer entry, the uniforms are one std140 block with the same bytes, gl_FragCoord counts rows from the bottom, and
// text is antialiased in grey (no dual-source blending).
const GL = "#version 300 es\nprecision highp float;precision highp int;layout(std140)uniform U{vec2 s;float d;vec4 c[256];}u;";
export const GL_VERTEX = GL + "layout(location=0)in vec4 qb;layout(location=1)in uvec4 qa;flat out vec4 b;flat out uvec4 a;void main(){float e=float(~qa.w&1u)*1.5/u.d;b=qb;a=qa;" +
  "gl_Position=vec4((qb.xy-e+vec2(gl_VertexID&1,gl_VertexID/2)*(qb.zw+e*2.))/u.s*vec2(2,-2)+vec2(-1,1),0,1);}";
export const GL_FRAGMENT = GL + "uniform sampler2D t;flat in vec4 b;flat in uvec4 a;out vec4 O;vec4 un(uint x){return vec4(x>>24,(x>>16)&255u,(x>>8)&255u,x&255u)/255.;}" +
  "void main(){vec2 fc=vec2(gl_FragCoord.x,u.s.y*u.d-gl_FragCoord.y),p=fc/u.d;vec4 l=u.c[(a.w>>1)&255u];if(any(lessThan(p,l.xy))||any(greaterThan(p,l.xy+l.zw)))discard;vec4 c=un(a.x);" +
  "if((a.w&1u)>0u){vec3 r=texelFetch(t,ivec2(fc-b.xy*u.d+vec2(a.y&65535u,a.y>>16)),0).rgb;float n=pow(dot(r,vec3(.2126,.7152,.0722)),1.12)*c.a;if(n<=0.)discard;O=vec4(c.rgb*n,n);return;}" +
  "vec2 h=b.zw*.5;float w=float(a.z>>16)*.25,j=float((a.w>>9)&1u)*w,r=min(float(a.z&65535u)*.25,min(h.x,h.y)-j);vec2 g=abs(p-b.xy-h)-h+j+r;" +
  "float d=length(max(g,vec2(0)))+min(max(g.x,g.y),0.)-r;vec4 o=vec4(c.rgb,1)*c.a;if(j>0.){O=o*(1.-smoothstep(-j,j,d));return;}float x=clamp(.5-d*u.d,0.,1.);if(x<=0.)discard;vec4 k=un(a.y);" +
  "if((a.w&1024u)>0u)o=mix(o,vec4(k.rgb,1)*k.a,(p.y-b.y)/b.w);else if(w>0.)o=mix(vec4(k.rgb,1)*k.a,o,clamp(.5-(d+w)*u.d,0.,1.));O=o*x;}";
