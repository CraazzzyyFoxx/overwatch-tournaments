import type { CastShades } from "@/lib/cast/palette";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type { CastBackdrop, CastThemeKey } from "@/types/cast.types";

/**
 * What the graphics card draws of a broadcast: the backgrounds that move and
 * the themes' transitions. One program and one canvas for the whole page: the
 * picture is copied to whoever asked for it, so a list of previews does not run
 * into the browser's limit of WebGL contexts.
 */
const FRAGMENT = `precision highp float;
uniform vec2 r; uniform float t, k; uniform vec3 c, ca, cb; uniform int kind;
float h(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*n(p);p=mat2(1.6,1.2,-1.2,1.6)*p+11.3;a*=.5;}return s/.9375;}
float ss(float x){x=clamp(x,0.,1.);return x*x*(3.-2.*x);}
vec4 over(vec4 a,vec4 b){return a+b*(1.-a.a);}

// Smoke: how far a point is under its wavy edge, which climbs at both sides of the screen.
float smoke(vec2 p,float seed,float lift,float side){
  vec2 q=vec2(p.x*1.15+seed*7.3,p.y*.75-t*.05);
  float w=fbm(q*1.2+vec2(0.,t*.03));
  float v=fbm(q*1.5+vec2(w*2.2,w*.9));
  return lift+side*pow(abs(p.x)/.89,2.4)+(v-.5)*1.25-p.y;
}
vec4 sun(vec2 p,float px,bool bright){
  vec3 col=mix(c*.46,c*.09+vec3(.02,.01,.022),ss(p.y*1.05));
  vec2 o=vec2(0.,bright?.565:.5);float R=bright?.315:.36,d=length(p-o);
  col+=c*.42*exp(-d*2.5);
  float y=(p.y-o.y+R)/(2.*R),row=fract(p.y*54.-t*.12),gap=mix(.62,.04,ss(y*1.15));
  float disc=clamp((R-d)/px+.5,0.,1.)*smoothstep(gap-.03,gap+.03,row);
  vec3 face=mix(c*.8,min(mix(c,vec3(1.,.80,.62),.42)*1.08,1.),ss(y));
  col=mix(col,face,disc*(bright?1.:.62));
  float a=smoke(p,1.,-.02,.62),b=smoke(p,2.,-.14,.55),f=smoke(p,3.4,bright?-.20:-.36,.44);
  col=mix(col,c*.20+vec3(.012,.004,.012),clamp(a/px,0.,1.)*.92);
  col=mix(col,mix(c*.52,c*.30,ss(b*2.)),clamp(b/px,0.,1.));
  col=mix(col,mix(c*1.06,c*.66,ss(f*2.6)),clamp(f/px,0.,1.));
  // A stream shows bands in a dark gradient without some noise.
  return vec4(col+(h(gl_FragCoord.xy+fract(t)*61.)-.5)*.018,1.);
}
// A wave of smoke that rises over the screen and leaves it at the top.
vec4 smokeWave(vec2 p,float px){
  float e=(fbm(vec2(p.x*1.5+5.,p.y*.45-t*.5))-.5)*.95+.24*pow(abs(p.x)/.89,2.);
  float up=mix(-.62,1.85,ss(k)),lo=mix(-.62,1.85,ss(k-1.));
  float a=clamp((up+e-p.y)/px,0.,1.)*clamp((p.y-lo-e+.02)/px,0.,1.);
  float b=clamp((up-.17+e*.9-p.y)/px,0.,1.)*clamp((p.y-lo-.17-e*.9)/px,0.,1.);
  vec3 m=mix(c*.55,c*1.02,ss(p.y*.7+.35*fbm(p*2.2+t*.2)));
  return over(vec4(m*b,b),vec4(c*.20*a,a));
}

const vec3 INK=vec3(.051,.051,.063);
const vec3 PAPER=vec3(.955,.957,.965);
// Halftone: dots that grow with the shade.
float dots(vec2 f,float cell,float v){
  vec2 g=fract(mat2(.927,.375,-.375,.927)*f/cell)-.5;
  return v<=0.?0.:clamp((sqrt(clamp(v,0.,1.))*.82-length(g))*cell/1.6+.5,0.,1.);
}
vec4 print(vec2 uv,vec2 f){
  float w=.09*sin(t*.55+uv.x*4.)+.05*sin(t*.8-uv.y*7.),light=dot(pow(c,vec3(2.2)),vec3(.2126,.7152,.0722));
  // Past this light the words on the colour are dark (inkOn), so the dots get lighter instead of darker.
  if(kind==2)return vec4(mix(c,light>.188?mix(c,vec3(1.),.24):c*.70,dots(f,30.,(uv.x*.75+uv.y*.75-.62+w)*1.1)),1.);
  // Words in the bright colour lie over these: the lighter it is, the darker its dots.
  if(kind==3)return vec4(mix(INK,c*mix(.55,.32,smoothstep(.08,.45,light)),dots(f,30.,(.62-uv.y+uv.x*.25+w)*.8)),1.);
  if(kind==4)return vec4(mix(PAPER,mix(c,vec3(1.),.62),dots(f,30.,(uv.x*.6-uv.y*.75+.02+w)*.75)),1.);
  return vec4(mix(c,INK,dots(f,34.,((uv.x*.42+(1.-uv.y))-.62+w*.7)*2.1)),1.);
}
vec4 dotWave(vec2 uv,vec2 f){
  float x=uv.x*.62+uv.y*.38;
  float v=k<=1.?clamp((k*1.75-x)*1.35,0.,1.):1.-clamp(((k-1.)*1.75-x)*1.35,0.,1.);
  float a=dots(f,64.,v);
  return vec4(INK*a,a);
}

vec4 beams(vec2 p,bool teams){
  float fl=.25;bool low=p.y<fl;vec2 q=p;if(low)q.y=fl+(fl-p.y)*2.6;
  vec3 col=vec3(.020,.022,.034)+c*.035;
  float haze=.45+.95*fbm(vec2(q.x*1.7-t*.06,q.y*2.1+t*.025));
  vec3 l=vec3(0.);
  for(int i=0;i<8;i++){
    float f=float(i),x=mix(-1.1,1.1,f/7.);vec2 v=q-vec2(x,1.13);
    float a=-x*.42+.34*sin(t*(.20+.045*mod(f,3.))+f*2.1);
    vec2 d=vec2(sin(a),-cos(a));float y=dot(v,d),o=abs(v.x*d.y-v.y*d.x),w=.010+y*.080;
    float b=exp(-o*o/(w*w))*smoothstep(0.,.10,y)/(1.+y*.9);
    l+=b*(teams?(x<0.?ca:cb):mix(c,vec3(1.),mod(f,2.)*.42));
  }
  col+=l*haze*(low?.24*smoothstep(-.05,fl,p.y):.68);
  // The crowd at the far edge of the floor, and the lights in it.
  vec2 cell=vec2(p.x*95.,(p.y-fl)*95.),id=floor(cell);
  float crowd=smoothstep(.115,.02,p.y-fl)*step(fl,p.y),z=h(id+3.);
  col=mix(col,col*.35,crowd*.8*n(vec2(p.x*60.,9.)));
  col+=crowd*step(.86,z)*smoothstep(.45,.1,length(fract(cell)-.5))*(.35+.65*pow(.5+.5*sin(t*(1.+3.*h(id))+z*80.),4.))*mix(c,vec3(1.),.6)*.8;
  col+=(teams?(p.x<0.?ca:cb):c)*.30*exp(-abs(p.y-fl)*11.);
  if(teams){float x=p.x+(.5-p.y)*.2;col+=vec3(.9)*exp(-abs(x)*210.)+mix(ca,cb,step(0.,x))*.35*exp(-abs(x)*16.);}
  return vec4(col+(h(p*917.+fract(t))-.5)*.012,1.);
}
// Two doors along the site's diagonal, their edges alight.
vec4 lightDoors(vec2 p,float px){
  float x=p.x+(.5-p.y)*.2,e=k<=1.?pow(1.-k,2.2):pow(k-1.,2.2),g=e*1.06;
  float a=clamp((abs(x)-g)/px+1.,0.,1.);
  vec3 m=mix(c*.10+.012,c*.62,ss((x+.95)/1.9))+c*.10*fbm(p*2.+t*.1);
  float line=exp(-abs(abs(x)-g)*70.)*(e>0.?1.:exp(-(1.-abs(k-1.))*3.)*.6);
  return vec4(m*a+mix(c,vec3(1.),.65)*line,max(a,line));
}

void main(){
  vec2 uv=gl_FragCoord.xy/r,p=vec2((uv.x-.5)*r.x/r.y,uv.y),f=gl_FragCoord.xy*1920./r.x;
  float px=1.5/r.y;
  gl_FragColor=kind<2?sun(p,px,kind==0):kind<6?print(uv,f):kind<8?beams(p,kind==7):kind==8?smokeWave(p,px):kind==9?dotWave(uv,f):lightDoors(p,px);
}`;

/** The numbers `kind` stands for above. */
const BACKDROPS: readonly CastBackdrop[] = [
  "sun",
  "dusk",
  "dots",
  "dots-ink",
  "dots-paper",
  "dots-split",
  "beams",
  "beams-teams"
];
const TRANSITIONS: readonly CastThemeKey[] = ["sunset", "poster", "arena"];

export interface BackdropColors {
  event: CastShades;
  a: CastShades;
  b: CastShades;
}

type Context2d = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Uniform = "r" | "t" | "k" | "c" | "ca" | "cb" | "kind";
interface Painter {
  gl: WebGLRenderingContext;
  canvas: OffscreenCanvas;
  at: Record<Uniform, WebGLUniformLocation | null>;
}

function createPainter(): Painter | null {
  if (typeof OffscreenCanvas === "undefined") return null;
  const canvas = new OffscreenCanvas(CAST_WIDTH, CAST_HEIGHT);
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  const program = gl?.createProgram();
  if (!gl || !program) return null;
  for (const [type, source] of [
    [gl.VERTEX_SHADER, "attribute vec2 a;void main(){gl_Position=vec4(a,0,1);}"],
    [gl.FRAGMENT_SHADER, FRAGMENT]
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    // Every scene has a plain background under it: worth a line in the log, not a broken broadcast.
    console.error("The live background of the broadcast did not start:", gl.getProgramInfoLog(program));
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "a");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  const at = (name: Uniform) => gl.getUniformLocation(program, name);
  return {
    gl,
    canvas,
    at: { r: at("r"), t: at("t"), k: at("k"), c: at("c"), ca: at("ca"), cb: at("cb"), kind: at("kind") }
  };
}

/** `undefined` before the first picture and while the card is coming back; `null` where it draws nothing. */
let painter: Painter | null | undefined;
let hasDrawn = false;

const rgb = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);

/** The clock the pictures move by. It starts over once a day, before a float runs out of digits. */
const seconds = () => (performance.now() / 1000) % 86_400;

function paint(target: Context2d, kind: number, colors: BackdropColors, time: number, cover = 0): boolean {
  // The card dropped the context (a driver update, a game that crashed): a new one is opened as soon as it lets us.
  if (painter?.gl.isContextLost()) painter = undefined;
  if (painter === undefined) painter = createPainter() ?? (hasDrawn ? undefined : null);
  if (!painter) return false;
  hasDrawn = true;
  const { gl, canvas, at } = painter;
  const { width, height } = target.canvas;
  gl.viewport(0, 0, width, height);
  gl.uniform2f(at.r, width, height);
  gl.uniform1f(at.t, time);
  gl.uniform1f(at.k, cover);
  gl.uniform3fv(at.c, rgb(colors.event.fill));
  gl.uniform3fv(at.ca, rgb(colors.a.fill));
  gl.uniform3fv(at.cb, rgb(colors.b.fill));
  gl.uniform1i(at.kind, kind);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  // Painted at the target's own size already: a preview that scales what it draws must not scale this too.
  target.save();
  target.resetTransform();
  // WebGL counts rows from the bottom.
  target.drawImage(canvas, 0, CAST_HEIGHT - height, width, height, 0, 0, width, height);
  target.restore();
  return true;
}

/**
 * The size a background is drawn at. The printed dots are nothing but edges;
 * the others are soft, and a smaller picture leaves the card to the game.
 */
export const backdropSize = (kind: CastBackdrop) => (kind.startsWith("dots") ? { w: 1920, h: 1080 } : { w: 1280, h: 720 });

/** A background as it is now, or at `time` seconds. `false` when it cannot be drawn here: the canvas stays as it was. */
export const paintBackdrop = (target: Context2d, kind: CastBackdrop, colors: BackdropColors, time = seconds()) =>
  paint(target, BACKDROPS.indexOf(kind), colors, time);

/** A theme's own transition; `cover` runs from 0 (nothing) over 1 (the whole screen) to 2 (nothing again). */
export const paintTransition = (target: Context2d, theme: CastThemeKey, event: CastShades, time: number, cover: number) =>
  paint(target, BACKDROPS.length + TRANSITIONS.indexOf(theme), { event, a: event, b: event }, time, cover);
