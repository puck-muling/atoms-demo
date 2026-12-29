import { makeCurrent } from './current.js';
// 顺手 · 掌心的光。三维场景：一双光点组成的手，托着一团光。对外只有 createScene()。
import { CanvasTexture, WebGLRenderer, Scene, PerspectiveCamera, BufferGeometry, BufferAttribute, Mesh, Points, ShaderMaterial, Matrix4, Vector3, Quaternion, Group, PlaneGeometry, AdditiveBlending, NormalBlending, Color, Raycaster, Vector2, Plane } from 'three';
import source from './hand.json';
// 光丝沿模型走，先焊接重复顶点并细分一次，避免指尖出现多边形折线。
// 只平滑轮廓，沿用原来的 25 个关节与手势。
function smoothHand(raw) {
  const p=[], j=[], w=[], i=[], ids=new Map(), links=[], edges=new Map();
  const idx=raw.i.map(k=>{
    const xyz=raw.p.slice(3*k,3*k+3), key=xyz.join(',');
    if (!ids.has(key)) {
      ids.set(key,links.length);links.push(new Set());p.push(...xyz);
      j.push(...raw.j.slice(k*4,k*4+4));w.push(...raw.w.slice(k*4,k*4+4));
    }
    return ids.get(key);
  });
  function midpoint(a,b,c) {
    const key=Math.min(a,b)*links.length+Math.max(a,b);
    if(!edges.has(key)){
      links[a].add(b);links[b].add(a);
      edges.set(key,p.length/3);
      const weights=new Map();
      for(const v of [a,b]) for(let t=v*4;t<v*4+4;t++)
        weights.set(j[t],(weights.get(j[t])||0)+w[t]);
      const top=[...weights].sort((a,b)=>b[1]-a[1]).slice(0,4);
      const sum=top.reduce((s,r)=>s+r[1],0);
      for(let t=0;t<4;t++){j.push(top[t]?.[0]||0);w.push((top[t]?.[1]||0)/sum);}
      for(let t=0;t<3;t++)p.push((p[3*a+t]+p[3*b+t])*3/8);
    }
    const m=edges.get(key);
    for(let t=0;t<3;t++)p[3*m+t]+=p[3*c+t]/8;
    return m;
  }
  for(let t=0;t<idx.length;t+=3) {
    const a=idx[t],b=idx[t+1],c=idx[t+2];
    const x=midpoint(a,b,c),y=midpoint(b,c,a),z=midpoint(c,a,b);
    i.push(a,x,z,x,b,y,z,y,c,x,y,z);
  }
  const base=p.slice(0,links.length*3);
  links.forEach((adj,a)=>{
    const weight=(adj.size===3?3/16:3/(8*adj.size));
    for(const b of adj)for(let t=0;t<3;t++)p[3*a+t]+=weight*(base[3*b+t]-base[3*a+t]);
  });
  const geom=new BufferGeometry();
  geom.setAttribute('position',new BufferAttribute(new Float32Array(p),3));
  geom.setIndex(i);geom.computeVertexNormals();
  return {p,j,w,i,n:geom.attributes.normal.array,b:raw.b};
}

const H=smoothHand(source);

const V = (a) => new Vector3(...a), lerp = (a, b, t) => a + (b - a) * t, clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), smooth = (x) => { x = clamp(x); return x * x * (3 - 2 * x); };
const FINGERS = [[1, 2, 3], [6, 7, 8], [11, 12, 13], [16, 17, 18], [21, 22, 23]], TIPS = [4, 9, 14, 19, 24];
const PALM = (() => { const w = V(H.b[0]), i = V(H.b[6]), p = V(H.b[21]); const n = p.clone().sub(i).cross(w.clone().sub(i)).normalize(); const f = V(H.b[11]).sub(w).normalize(); n.addScaledVector(f, -n.dot(f)).normalize(); const c = w.multiplyScalar(.7).add(i).add(p).add(V(H.b[11])).multiplyScalar(1 / 3.7); return { n, f, c }; })();

const NOISE = `float h1(vec3 p){return fract(sin(dot(p,vec3(12.99,78.23,37.72)))*43758.55);}
float ns(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(mix(h1(i),h1(i+vec3(1,0,0)),f.x),mix(h1(i+vec3(0,1,0)),h1(i+vec3(1,1,0)),f.x),f.y),mix(mix(h1(i+vec3(0,0,1)),h1(i+vec3(1,0,1)),f.x),mix(h1(i+vec3(0,1,1)),h1(i+vec3(1,1,1)),f.x),f.y),f.z);}`;
const SKIN = `attribute vec4 aJ,aW;uniform mat4 uB[25];mat4 bone(){return uB[int(aJ.x)]*aW.x+uB[int(aJ.y)]*aW.y+uB[int(aJ.z)]*aW.z+uB[int(aJ.w)]*aW.w;}`;
// 光丝和星屑共用掌心距离，背离光球的手指仍然能自发光。
const LIGHT = `uniform vec3 uL;uniform float uGlow;
float radiance(vec3 p){vec3 d=p-uL;return min(1.,uGlow/(1.+dot(d,d)*1.45));}`;

export function createScene(canvas, { still = false } = {}) {
  let R;
  try {
    const context = canvas.getContext('webgl2', { antialias: true, powerPreference: 'high-performance', alpha: true });
    if (!context) return null;
    R = new WebGLRenderer({ canvas, context });
  } catch { return null; }
  const small = innerWidth < 760, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const N = small ? 10500 : 19000, M = small ? 5200 : 9000;
  let dpr = clamp(devicePixelRatio || 1, small ? 1.65 : 1.35, small ? 1.85 : 1.6); R.setPixelRatio(dpr); R.setClearColor(0x3c4c74);
  const S = new Scene(), cam = new PerspectiveCamera(30, 1, .1, 60), U = {
    uBand: { value: 0 }, uPortrait: { value: 0 }, uL: { value: new Vector3() }, uGlow: { value: 0 }, uForm: { value: still ? 1 : 0 }, uT: { value: 0 }, uPx: { value: 1 }, uFocus: { value: 8 },
    uWarm: { value: new Color(1.0, .685, .455) }, uCool: { value: new Color(.40, .56, .80) }, uPtr: { value: new Vector3(99, 99, 99) }, uPush: { value: 0 }, uFade: { value: 1 },
  };

  // 背景：天亮之前的颜色，光源后面有一圈暖意
  const bg = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { uC: { value: new Vector2() }, uA: { value: 1 }, uPhone: { value: 0 }, uShift: { value: 1 }, uGlow: U.uGlow, uDawn: { value: 0 }, uSoft: { value: 1 } },
    vertexShader: 'varying vec2 v;void main(){v=position.xy;gl_Position=vec4(position.xy,1.,1.);}',
    fragmentShader: `varying vec2 v;uniform vec2 uC;uniform float uA,uGlow,uDawn,uSoft,uPhone,uShift;float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){float y=v.y*.5+.5,x=v.x*.5+.5;vec3 top=vec3(.240,.375,.600),mid=vec3(.455,.480,.680),low=vec3(.960,.680,.550);
vec3 c=mix(mid,top,smoothstep(.34,1.05,y));
float dawn=(1.-smoothstep(-.12,.58,y))*mix(.34,1.,smoothstep(.10,.85,x))*(.72+.28*uDawn);
c=mix(c,low,dawn)*mix(.81,1.04,smoothstep(.05,.62,x));
vec2 d=(v-uC)*vec2(uA,1.);float r=length(d);
c=mix(c,vec3(1.,.805,.635),clamp(uGlow*uSoft*(exp(-r*2.3)*.6+exp(-r*.95)*.26),0.,.88));
// 手后留一片淡紫，暖光在掌心和四周铺开。
float bowl=exp(-dot(d,d)*(uPhone>.5?6.:3.4));
c=mix(c,vec3(.275,.305,.53),.73*bowl*uSoft);
c+=vec3(.10,.055,.025)*exp(-r*r*38.)*uSoft*uGlow;
// 小字所在区域柔和地过渡到晨蓝，保留渐变色相。
float desk=1.-smoothstep(mix(.472,.395,smoothstep(1.35,1.56,uA)),.615,x)*(1.-smoothstep(.73,.912,y));
c+=vec3(.115,.085,.072)*(1.-bowl)*smoothstep(.32,.68,x);
c+=vec3(.06,.04,.015)*exp(-dot(d,d)*.95);
float mobile=1.-smoothstep(.54,.69,y)*(1.-smoothstep(.85,.94,y));
float protect=mix(desk,mobile,uPhone);
if(uShift<1.)protect=mix(max(1.-smoothstep(.13,.29,y),smoothstep(.61,.84,y)),protect,uShift);

vec3 ink=mix(c,vec3(.335,.37,.555),.30);
ink*=min(1.,.411/dot(ink,vec3(.213,.715,.072)));
c=mix(c,ink,protect);
c+=(h(gl_FragCoord.xy)-.5)/160.;gl_FragColor=vec4(c,1.);}` }));
  bg.frustumCulled = false; bg.renderOrder = -10; S.add(bg);

  // 手
  const both = new Group(), mirror = new Group(); S.add(both); both.add(mirror); mirror.scale.x = -1;
  const hands = [0, 1].map((k) => { const g = new Group(), p = new Group(); (k ? mirror : both).add(g); g.add(p); p.scale.setScalar(14.6); return { g, p, u: { ...U, uB: { value: H.b.map(() => new Matrix4()) } } }; });
  const attr = (g, k, a, n) => g.setAttribute(k, new BufferAttribute(a, n));
  const gm = new BufferGeometry(); attr(gm, 'position', new Float32Array(H.p), 3); attr(gm, 'normal', new Float32Array(H.n), 3); attr(gm, 'aJ', new Float32Array(H.j), 4); attr(gm, 'aW', new Float32Array(H.w), 4); gm.setIndex(H.i);
  const center = PALM.c, off = new Matrix4().makeTranslation(-center.x, -center.y, -center.z);
  // 先只写深度，遮住背面星屑和被前一根手指挡住的光丝。
  const handVS = `${SKIN}
    varying vec3 vP,vN,vB;
    void main(){
      mat4 b=bone(); vec4 w=modelMatrix*b*vec4(position,1.);
      vP=w.xyz; vN=normalize(mat3(modelMatrix)*mat3(b)*normal); vB=position;
      gl_Position=projectionMatrix*viewMatrix*w;
    }`;
  const threadMat = (u) => new ShaderMaterial({
    uniforms:u, vertexShader:handVS, transparent:true, depthWrite:false, blending:NormalBlending,
    fragmentShader:`uniform float uForm,uT; varying vec3 vP,vN,vB;
    ${NOISE}${LIGHT}
    void main(){
      vec3 n=normalize(vN),eye=normalize(cameraPosition-vP);
      float edge=1.-abs(dot(n,eye)), hot=radiance(vP);
      float grain=ns(vB*43.);
      float appear=smoothstep(.10,.48,uForm*2.3-(.08-vB.y)/.24+grain*.18);
      float wrist=1.-smoothstep(-.008,.060,vB.y+(grain-.5)*.014);
      float rim=pow(max(0.,edge),2.8);
      // 在静止模型坐标中沿指尖方向分出光丝，随关节弯曲。
      vec3 q=vB*100.;
      float thumb=1.-smoothstep(-3.8,-1.,q.z);
      float along=mix(q.y,.61*q.y+.79*q.z,thumb);
      float arc=(q.z-.85)/(1.-.05*clamp(q.y,-8.,6.));
      float across=arc+.24*q.x;
      // 拇指有独立走向，交汇处交叉淡入，避免等高线绕圈。
      float fan=.59*q.z-.55*q.y-.74*q.x;
      float wristFlow=smoothstep(-4.,7.,q.y);
      float band=mix(fan,q.z-.56*q.x+.5,wristFlow);
      float drift=sin(along*.86+across*.67+uT*.44);
      float phase=across*3.45+drift*.65+grain*1.45;
      float w=max(.002,fwidth(phase)),d=abs(fract(phase)-.5);
      float line=exp(-d*d/(.002+w*w*.48))*(1.-smoothstep(.16,.42,w));
      float side=band*2.82+.53*sin(fan+along*.82+uT*.38)+grain*1.7;
      float sw=max(.002,fwidth(side)),sd=abs(fract(side)-.5);
      float silk=exp(-sd*sd/(.002+sw*sw*.54))*(1.-smoothstep(.16,.42,sw));
      line=mix(line,silk,thumb);
      float wave=.5+.5*sin(along*1.07+uT*1.8+across*1.85+grain*4.);
      float strand=line*(.16+.84*wave*wave)*(.45+.55*grain);
      float a=(rim*1.62+strand+.23*edge*edge)*wrist*appear;
      vec3 gold=mix(vec3(1.,.68,.30),vec3(1.,.989,.87),clamp(.25+rim*.85+hot*.97+wave*.36,0.,1.));
      gl_FragColor=vec4(gold,min(1.,a));
    }` });
  hands.forEach((h) => {
    const mask=new Mesh(gm,new ShaderMaterial({uniforms:h.u,vertexShader:handVS,colorWrite:false,
      fragmentShader:'void main(){gl_FragColor=vec4(0.);}'}));
    const threads=new Mesh(gm,threadMat(h.u));
    mask.frustumCulled=threads.frustumCulled=false;threads.renderOrder=1;
    h.p.add(mask,threads);
  });
  // 表面取点
  const P = new Float32Array(N * 3), NN = new Float32Array(N * 3), J = new Float32Array(N * 4), W = new Float32Array(N * 4), Q = new Float32Array(N * 4);
  { let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; const T = H.i.length / 3, cum = new Float32Array(T); let s = 0; const a = new Vector3(), b = new Vector3(), c = new Vector3(), g = (t, i, k) => t.fromArray(H[k], i * 3);
    for (let t = 0; t < T; t++) { g(a, H.i[t * 3], 'p'); g(b, H.i[t * 3 + 1], 'p'); g(c, H.i[t * 3 + 2], 'p'); s += b.sub(a).cross(c.sub(a)).length(); cum[t] = s; }
    for (let i = 0; i < N; i++) { const r = rnd() * s; let lo = 0, hi = T - 1; while (lo < hi) { const m = lo + hi >> 1; cum[m] < r ? lo = m + 1 : hi = m; } let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const id = [H.i[lo * 3], H.i[lo * 3 + 1], H.i[lo * 3 + 2]], w = [1 - u - v, u, v];
      for (let k = 0; k < 3; k++) { P[i * 3 + k] = id.reduce((x, q, z) => x + H.p[q * 3 + k] * w[z], 0); NN[i * 3 + k] = id.reduce((x, q, z) => x + H.n[q * 3 + k] * w[z], 0); }
      const m = new Map(); id.forEach((q, z) => { for (let k = 0; k < 4; k++) { const wt = H.w[q * 4 + k] * w[z]; if (wt) m.set(H.j[q * 4 + k], (m.get(H.j[q * 4 + k]) || 0) + wt); } }); const top = [...m].sort((x, y) => y[1] - x[1]).slice(0, 4), sum = top.reduce((x, y) => x + y[1], 0); top.forEach(([jj, ww], k) => { J[i * 4 + k] = jj; W[i * 4 + k] = ww / sum; });
      for (let k = 0; k < 4; k++) Q[i * 4 + k] = rnd(); } }
  const gp = new BufferGeometry(); attr(gp, 'position', P, 3); attr(gp, 'normal', NN, 3); attr(gp, 'aJ', J, 4); attr(gp, 'aW', W, 4); attr(gp, 'aQ', Q, 4);
  const dotMat = (u, halo=false) => new ShaderMaterial({ uniforms:u, transparent:true, depthWrite:false, blending:halo?AdditiveBlending:NormalBlending,
    defines:halo?{ HALO:1 }:{},
    vertexShader: `${SKIN}attribute vec4 aQ;uniform float uForm,uT,uPx,uFocus,uPush,uPortrait,uBand;uniform vec3 uPtr;varying vec4 vSpark;${NOISE}${LIGHT}
void main(){
  mat4 b=bone();vec4 w=modelMatrix*b*vec4(position,1.);
  vec3 n=normalize(mat3(modelMatrix)*mat3(b)*normal),v=normalize(cameraPosition-w.xyz);
  float a=smoothstep(0.,1.,uForm*2.3-(.08-position.y)/.24-aQ.x*.22);
  vec3 fl=vec3(ns(w.xyz*.7+uT*.11),ns(w.xyz*.7+9.-uT*.09),ns(w.xyz*.7+17.))-.5;
  float loose=smoothstep(.002,.064,position.y)*(.26+aQ.y);
  vec3 tail=normalize(mat3(modelMatrix)*vec3(0.,1.,0.));float run=fract(aQ.z+uT*.05);
  w.xyz+=tail*loose*run*2.6+fl*loose*run*1.5;
  float stray=pow(aQ.w,28.);
  w.xyz+=n*(.005+.095*stray)+fl*stray*.085;
  w.xyz+=(1.-a)*(vec3(2.4,-1.9,-.6)*(.5+aQ.y)+fl*7.+(aQ.yzw-.5)*3.);
  vec3 e=w.xyz-uPtr;float pr=exp(-dot(e,e)*5.)*uPush;
  w.xyz+=(normalize(e+n*.4)*(.10+.34*aQ.w)+fl*.35)*pr;
  float fade=mix(1.,(1.-run)*(.35+.65*aQ.w),clamp(loose*1.65,0.,1.));
  float face=smoothstep(-.24,.17,dot(n,v)+pr);
  float hot=radiance(w.xyz),rim=1.-clamp(dot(n,v),0.,1.);
  float twinkle=.5+.5*cos(uT*(1.25+aQ.x*2.4)+aQ.z*63.);
  float light=.25+.53*aQ.x+.38*twinkle+.5*hot+.28*rim;
  vec3 color=mix(vec3(1.,.63,.24),vec3(1.,1.,.93),clamp(.05+aQ.z*.72+hot*.69+rim*.22+pr*.3,0.,1.));
  vec4 mv=viewMatrix*w;gl_Position=projectionMatrix*mv;gl_Position.z-=.00028*gl_Position.w;
  float blur=abs(-mv.z-uFocus),scale=uPx/-mv.z;
  float sz=(.0031+.005*aQ.y*aQ.y+.008*pow(aQ.x,34.))*(1.+loose*.5);
  fade*=mix(1.,smoothstep(-.48+.55*uBand,-.26+.55*uBand,gl_Position.y/gl_Position.w),uPortrait);
  fade*=1.-smoothstep(.025,.067,position.y)*.78;
  fade*=smoothstep(-.92,-.69,gl_Position.y/gl_Position.w);
  float px=max(1.12,sz*scale), wide=px+blur*scale*.0016;
  #ifdef HALO
    gl_PointSize=clamp(14.*wide,14.,66.);
  #else
    gl_PointSize=clamp(wide,1.,20.);
  #endif
  vSpark=vec4(color,light*.77*fade*mix(1.,face,a)*(.48+.52*a)*px/wide);
}`,
    fragmentShader: `varying vec4 vSpark;void main(){
      float r=length(gl_PointCoord-.5);
      gl_FragColor=vec4(vSpark.rgb,vSpark.a*(1.-smoothstep(.12,.5,r)));
    }` });
  hands.forEach((h) => { const m = new Points(gp, dotMat(h.u)); m.frustumCulled = false; m.renderOrder = 2; h.p.add(m); });

  // 让少数亮星在边沿晕开，散射光与星屑共用位置和动画。
  const flare = new BufferGeometry();
  for (const [name, data] of Object.entries(gp.attributes)) flare.setAttribute(name, data);
  flare.setDrawRange(0, Math.floor(N / 2));
  hands.forEach((h) => {
    const material=dotMat(h.u,true);
    material.fragmentShader=`varying vec4 vSpark;void main(){
      vec2 d=gl_PointCoord-.5;
      gl_FragColor=vec4(vec3(1.,.58,.22),.048*vSpark.a*exp(-dot(d,d)*23.));
    }`;
    const m=new Points(flare,material);m.frustumCulled=false;m.renderOrder=3;h.p.add(m);
  });
  // 掌心里的东西：一团光，也可以聚成字、代码、小工具
  const shapes = {}, A0 = new Float32Array(M * 3), A1 = new Float32Array(M * 3), AR = new Float32Array(M * 4); for (let i = 0; i < M * 4; i++) AR[i] = Math.random();
  { const o = new Float32Array(M * 3); for (let i = 0; i < M; i++) { const u = Math.random() * 2 - 1, t = Math.random() * 6.283, r = Math.random() < .72 ? .27 + (Math.random() - .5) * .025 : .24 * Math.pow(Math.random(), .8), q = Math.sqrt(1 - u * u); o.set([r * q * Math.cos(t), r * u, r * q * Math.sin(t)], i * 3); } shapes.orb = o; }
  const plates=new Map();
  const plot = (w, h, scale, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = x.strokeStyle = '#fff'; x.lineCap = 'round'; x.textAlign = 'center'; x.textBaseline = 'middle'; draw(x, w, h); const d = x.getImageData(0, 0, w, h).data, s = []; for (let y = 0; y < h; y++) for (let k = 0; k < w; k++) { const a = d[(y * w + k) * 4 + 3]; if (a > 110) s.push(k, y); } const o = new Float32Array(M * 3), n = s.length / 2; for (let i = 0; i < M && n; i++) { const k = (Math.random() * n | 0) * 2; o.set([(s[k] + Math.random() - w / 2) * scale, (h / 2 - s[k + 1] - Math.random()) * scale, (Math.random() - .5) * .05], i * 3); }
    plates.set(o,{texture:new CanvasTexture(c),w:w*scale,h:h*scale});
    return o;
  };
  const FONT = '"PingFang SC","HarmonyOS Sans SC","Microsoft YaHei","Noto Sans SC",sans-serif';
  const say = (t) => { const L = t.length > 9 ? [t.slice(0, Math.ceil(t.length / 2)), t.slice(Math.ceil(t.length / 2))].map((x) => x.slice(0, 11)) : [t]; const z = Math.min(96, 640 / Math.max(...L.map((x) => x.length))) * (L.length > 1 ? .88 : 1); return plot(680, 240, 2.15 / 680, (x, w, h) => { x.font = `500 ${z}px ${FONT}`; L.forEach((l, i) => x.fillText(l, w / 2, h / 2 + (i - (L.length - 1) / 2) * z * 1.35)); }); };
  shapes.say = say('做个番茄钟');
  let endOfCode;
  shapes.code = plot(520, 400, 1.7 / 520, (x) => { let r = 11; const q = () => (r = (r * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 12; i++) { let u = 20 + [0, 1, 2, 2, 3, 2, 1, 1, 2, 3, 2, 0][i] * 34; const e = u + 90 + q() * 250; while (u < e) { const w = 18 + q() * 62; x.beginPath();x.roundRect(u,22+i*31,w,9,4.5);x.fill(); u += w + 12; } endOfCode=new Vector3((u-260)*1.7/520,(200-26.5-i*31)*1.7/520,0); } });
  shapes.tool = plot(640, 640, 1.62 / 640, (x, w) => { x.globalAlpha = .6; x.lineWidth = 3; x.beginPath(); x.arc(320, 320, 296, 0, 7); x.stroke(); x.globalAlpha = 1; x.lineWidth = 14; x.beginPath(); x.arc(320, 320, 270, -Math.PI / 2, Math.PI * .86); x.stroke(); for (let i = 0; i < 60; i++) { const a = i * Math.PI / 30, r = i % 5 ? 236 : 226; x.lineWidth = i % 5 ? 2.5 : 5; x.beginPath(); x.moveTo(320 + Math.cos(a) * r, 320 + Math.sin(a) * r); x.lineTo(320 + Math.cos(a) * 246, 320 + Math.sin(a) * 246); x.stroke(); } x.font = `400 142px "Helvetica Neue","Segoe UI",${FONT}`; x.fillText('25:00', w / 2, 326); });
  const go = new BufferGeometry(); attr(go, 'position', A0, 3); attr(go, 'aTo', A1, 3); attr(go, 'aQ', AR, 4); A0.set(shapes.orb); A1.set(shapes.orb);
  const OU = { uSharp:{value:0}, uK: { value: 1 }, uT: U.uT, uPx: U.uPx, uGlow: U.uGlow, uFlat: { value: 0 }, uFade: U.uFade, uWarm: U.uWarm };
  const orb = new Points(go, new ShaderMaterial({ uniforms: OU, transparent: true, depthWrite: false, depthTest: true, blending: AdditiveBlending,
    vertexShader: `attribute vec3 aTo;attribute vec4 aQ;uniform float uK,uT,uPx,uGlow,uFlat,uFade,uSharp;varying vec3 vC;${NOISE}
void main(){float k=clamp(uK*1.7-aQ.x*.7,0.,1.);k=k*k*(3.-2.*k);vec3 p=mix(position,aTo,k);float mid=sin(k*3.1416);float an=mid*(1.2+aQ.y*1.6);
p.xz=mat2(cos(an),-sin(an),sin(an),cos(an))*p.xz;p*=1.+mid*(.25+.5*aQ.z);
float s=(1.-uFlat);float r=uT*(.18+.25*aQ.z);vec3 q=p;q.xz=mat2(cos(r),-sin(r),sin(r),cos(r))*p.xz;p=mix(p,q,s);p+=(vec3(ns(p*5.+uT*.4),ns(p*5.+7.+uT*.35),ns(p*5.+13.-uT*.3))-.5)*mix(.010,.055,s);
vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;gl_PointSize=clamp(mix(.018,.0095+.009*aQ.w*aQ.w,uFlat)*uPx/-mv.z,1.,9.);
float core=exp(-dot(p,p)*60.);vC=mix(vec3(1.,.76,.39),vec3(1.,.95,.86),uFlat)*mix(.044+.16*core,.62,uFlat)*(.5+aQ.w)*uGlow*uFade*(1.-uSharp);}`,
    fragmentShader: 'varying vec3 vC;void main(){float r=length(gl_PointCoord-.5);gl_FragColor=vec4(vC*smoothstep(.5,.08,r),1.);}' }));
  orb.frustumCulled = false; orb.renderOrder = 4; S.add(orb);
  // 粒子靠拢后沿同一张字形图收束，细线、汉字和钟面在高分屏上保持清楚。
  const glyph=new Mesh(new PlaneGeometry(1,1),new ShaderMaterial({
    transparent:true,depthWrite:false,depthTest:false,
    uniforms:{uInk:{value:null},uSharp:OU.uSharp,uWrite:{value:1},uCode:{value:0}},
    vertexShader:`varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 v;uniform sampler2D uInk;uniform float uSharp,uWrite,uCode;
      void main(){
        vec2 d=1./vec2(textureSize(uInk,0));
        float a=texture2D(uInk,v).a;
        float f=texture2D(uInk,v+vec2(5.,0.)*d).a+texture2D(uInk,v-vec2(5.,0.)*d).a
               +texture2D(uInk,v+vec2(0.,5.)*d).a+texture2D(uInk,v-vec2(0.,5.)*d).a;
        float last=uCode*(1.-smoothstep(.093,.109,v.y));
        float reveal=1.-last*smoothstep(uWrite-.008,uWrite,v.x);
        vec3 light=mix(vec3(1.,.968,.858),vec3(.92,.96,1.),v.y);
        float shine=1.-smoothstep(.0,.12,abs(uWrite-v.x));
        gl_FragColor=vec4(mix(light,vec3(1.,.81,.49),last*shine),min(1.,a+f*.046)*uSharp*reveal);
      }`
  }));
  glyph.renderOrder=5;glyph.visible=false;orb.add(glyph);
  function sharpen(){
    const plate=plates.get(shapes[shape]);
    const focus=OU.uSharp.value=plate?smooth((k-.66)/.31):0;
    glyph.visible=focus>0;
    if(!glyph.visible)return;
    glyph.scale.set(plate.w,plate.h,1);
    glyph.material.uniforms.uInk.value=plate.texture;
    glyph.material.uniforms.uCode.value=shape==='code'?1:0;
    const writing=shape==='code'&&flow&&codeStart!==null;
    const x=writing?smooth((t-codeStart-1.2)/1.04):1;
    glyph.material.uniforms.uWrite.value=lerp(20/520,.5+endOfCode.x/1.7,x);
  }
  const halo = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, uniforms: { ...OU, uS: { value: 1 } }, vertexShader: 'varying vec2 v;uniform float uS;void main(){v=uv-.5;vec4 c=modelViewMatrix*vec4(0.,0.,0.,1.);c.xy+=position.xy*5.2*uS;gl_Position=projectionMatrix*c;}', fragmentShader: 'varying vec2 v;uniform float uGlow,uFlat,uFade;void main(){float r=length(v)*2.;float f=max(0.,1.-r);vec3 c=vec3(1.,.66,.38)*(f*f*f*.31*(1.-uFlat*.85)+exp(-r*r*84.)*.62*(1.-uFlat));gl_FragColor=vec4(c*uGlow*uFade,1.);}' }));
  halo.renderOrder = 3; halo.frustumCulled = false; S.add(halo);

  // 飞进手心的火花
  const K = small ? 260 : 520, sp = new Float32Array(K * 3).fill(99), sa = new Float32Array(K), sk = Array.from({ length: K }, () => ({ t: 1 })); const gs = new BufferGeometry(); attr(gs, 'position', sp, 3); attr(gs, 'aA', sa, 1); let next = 0;
  const sparks = new Points(gs, new ShaderMaterial({ uniforms: OU, transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, vertexShader: 'attribute float aA;uniform float uPx;varying float a;void main(){a=aA;vec4 m=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*m;gl_PointSize=clamp(.05*uPx/-m.z*(.25+aA),1.5,14.);}', fragmentShader: 'varying float a;void main(){float r=length(gl_PointCoord-.5);gl_FragColor=vec4(vec3(1.,.78,.5)*a*smoothstep(.5,.0,r),1.);}' })); sparks.frustumCulled = false; sparks.renderOrder = 6; S.add(sparks);
  // 空气里的微尘
  const D = small ? 260 : 700, dp = new Float32Array(D * 3), dq = new Float32Array(D * 4); for (let i = 0; i < D; i++) { dp.set([(Math.random() - .5) * 15, (Math.random() - .5) * 9, (Math.random() - .5) * 11 + 1], i * 3); for (let k = 0; k < 4; k++) dq[i * 4 + k] = Math.random(); } const gd = new BufferGeometry(); attr(gd, 'position', dp, 3); attr(gd, 'aQ', dq, 4);
  const dust = new Points(gd, new ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: AdditiveBlending,
    vertexShader: `
      attribute vec4 aQ;
      uniform float uT,uPx,uFocus,uGlow,uPortrait;
      uniform vec3 uL,uWarm,uCool;
      varying vec3 vC;
      void main(){
        vec3 p=position;
        p.y+=sin(uT*.13*(.5+aQ.x)+aQ.y*6.3)*.5;
        p.x+=cos(uT*.10*(.5+aQ.z)+aQ.w*6.3)*.5;
        float d=distance(p,uL);
        vec4 m=viewMatrix*vec4(p,1.);
        gl_Position=projectionMatrix*m;
        float b=abs(-m.z-uFocus),s=(.012+b*.016)*uPx/-m.z;
        gl_PointSize=clamp(s,1.,46.);
        // 光尘集中在手边，避开电脑左侧和手机下方的小字、导航与页脚。
        vec2 uv=gl_Position.xy/gl_Position.w*.5+.5;
        float room=mix(smoothstep(.5,.64,uv.x),smoothstep(.55,.66,uv.y),uPortrait);
        room*=smoothstep(.12,.24,uv.y)*(1.-smoothstep(.83,.89,uv.y));
        vC=(uWarm*uGlow*1.5/(1.+d*d*.9)+uCool*.30)*(.30+aQ.x)*.55*room/(1.+b*b*1.6);
      }`,
    fragmentShader: `
      varying vec3 vC;
      void main(){
        float r=length(gl_PointCoord-.5);
        gl_FragColor=vec4(vC*(1.-smoothstep(.34,.5,r)),1.);
      }`,
  }));
  dust.frustumCulled = false; dust.renderOrder = 5; S.add(dust);

  // 手势：弯曲量按手指给，拇指单独一套
  const st = { curl: [.12, .20, .25, .31, .37], fan: [0, .12, .01, -.14, -.31] }, now = [...st.curl], T = new Matrix4(), Rm = new Matrix4(), T2 = new Matrix4(), ax = new Vector3(), qq = new Quaternion();
  function bones(B, curl, wob) { B.forEach((m) => m.identity()); FINGERS.forEach((c, f) => { let acc = new Matrix4(); c.forEach((j, s) => { const p = V(H.b[j]), d = V(H.b[s < 2 ? c[s + 1] : TIPS[f]]).sub(p).normalize(); let a = curl[f] * (f ? [1, 1.25, .8][s] : [.45, .6, .8][s]) + wob[f] * (.5 + .4 * s); ax.copy(d).cross(PALM.n).normalize(); qq.setFromAxisAngle(ax, a); if (s === 0 && f) qq.multiply(new Quaternion().setFromAxisAngle(PALM.n, st.fan[f])); T.makeTranslation(p.x, p.y, p.z); Rm.makeRotationFromQuaternion(qq); T2.makeTranslation(-p.x, -p.y, -p.z); acc = acc.clone().multiply(T).multiply(Rm).multiply(T2); B[j].copy(acc); }); B[TIPS[f]].copy(acc); }); B.forEach((m) => m.premultiply(off)); }
  // 手在世界里的朝向：给出手指方向和掌心方向
  const src = new Matrix4().makeBasis(PALM.f, PALM.n, PALM.f.clone().cross(PALM.n)).invert(), face = (f, n) => { f = V(f).normalize(); n = V(n); n.addScaledVector(f, -n.dot(f)).normalize(); return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(f, n, f.clone().cross(n)).multiply(src)); };

  /* 镜头脚本：滚动到哪一段，就停在哪一个画面 */
  const KEY = [
    { f: [.12, .64, -.72], n: [-.46, .68, .56], gap: .60, hp: [0, -.60, 0], cam: [0, 2.5, 8.0], at: [0, .06, 0], shift: 1, glow: 1, dawn: .5, curl: [.40, .44, .40, .36, .32], fade: 1, shape: 'orb', up: 0 },
    { f: [.12, .62, -.74], n: [-.40, .72, .56], gap: .60, hp: [0, -1.40, 0], cam: [.7, 2.4, 8.3], at: [0, .06, 0], shift: 1, glow: 1, dawn: .55, curl: [.32, .36, .33, .30, .27], fade: 1, shape: 'say', up: 1.66 },
    { f: [.12, .64, -.72], n: [-.46, .68, .56], gap: .60, hp: [0, -1.58, 0], cam: [-1.0, 2.3, 8.5], at: [0, .08, 0], shift: 1, glow: 1.05, dawn: .65, curl: [.40, .44, .40, .36, .32], fade: 1, shape: 'code', up: 2.0 },
    { f: [.12, .62, -.74], n: [-.40, .72, .56], gap: .60, hp: [0, -1.62, .1], cam: [.2, 2.4, 8.3], at: [0, .08, 0], shift: 1, glow: 1.15, dawn: .8, curl: [.32, .36, .33, .30, .27], fade: 1, shape: 'tool', up: 1.98 },
    { f: [.12, .64, -.72], n: [-.46, .68, .56], gap: .60, hp: [0, -5.2, -1], cam: [0, .8, 9], at: [0, .1, 0], shift: 0, glow: .5, dawn: .7, curl: [.40, .44, .40, .36, .32], fade: 1, shape: 'orb', up: 0 },
    { f: [.12, .64, -.72], n: [-.46, .68, .56], gap: .60, hp: [0, -.95, 0], cam: [0, 2.6, 8.9], at: [0, .24, 0], shift: 0, glow: 1.1, dawn: 1, curl: [.40, .44, .40, .36, .32], fade: 1, shape: 'orb', up: 0 },
  ].map((k) => ({ ...k, q: face(k.f, k.n), hp: V(k.hp), cam: V(k.cam), at: V(k.at) }));
  const cur = { hp: new Vector3(), cam: new Vector3(), at: new Vector3(), q: new Quaternion(), shift: 1, glow: 1, dawn: 0, fade: 1, up: 0 }; let target = 0, prog = 0, shape = 'orb', k = 1, flat = 0, kick = 0, squeeze = 0, tempo = 1, held = 0, rise = 0;
  function morph(name, data) { if(data){
      const old=shapes[name];
      if(plates.has(old)){plates.get(old).texture.dispose();plates.delete(old);}
      shapes[name]=data;
    } if (name === shape && !data) return; for (let i = 0; i < M; i++) { const q = clamp(k * 1.7 - AR[i * 4] * .7), e = q * q * (3 - 2 * q); for (let z = 0; z < 3; z++) A0[i * 3 + z] = lerp(A0[i * 3 + z], A1[i * 3 + z], e); } A1.set(shapes[name]); go.attributes.position.needsUpdate = go.attributes.aTo.needsUpdate = true; k = still || calm ? 1 : 0; shape = name; }

  const mouse = new Vector2(0, 0), soft = new Vector2(0, 0), ray = new Raycaster(), pl = new Plane(), hit = new Vector3(); let ptr = false;
  let dock = 0;
  function size() { const w = innerWidth, h = innerHeight; R.setSize(w, h, false); cam.aspect = w / h; U.uPx.value = h * dpr / (2 * Math.tan(cam.fov * Math.PI / 360)); }
  const screenOf = (p) => { const v = p.clone().project(cam); return [(v.x * .5 + .5) * innerWidth, (-v.y * .5 + .5) * innerHeight]; };
  const worldAt = (x, y, z = 0) => { ray.setFromCamera(new Vector2(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2), cam); pl.setFromNormalAndCoplanarPoint(cam.getWorldDirection(new Vector3()).negate(), new Vector3(0, 0, z)); return ray.ray.intersectPlane(pl, new Vector3()) || new Vector3(); };
  let t = 0, last = 0, raf = 0, form = still || calm ? 1 : 0, lit = still || calm ? 1 : 0, slow = 0, beat = 0; const onlight = [];

  const flow=calm||still?null:makeCurrent();
  let codeStart=null, entryStart=null, locate=null, showText, showOrb;
  function streams(){
    if(!flow)return;
    const writing=shape==='code'&&k>.64;
    if(!writing)codeStart=null;
    if(writing&&codeStart===null)codeStart=t;
    const typing=entryStart!==null&&t-entryStart<1.18;
    if(!typing){entryStart=null;locate=null;}
    const dest=typing?locate?.():writing?screenOf(orb.localToWorld(new Vector3((glyph.material.uniforms.uWrite.value-.5)*1.7,endOfCode.y,0))):null;
    if(!dest||dest[1]<0||dest[1]>innerHeight){flow.clear();return;}
    const palms=hands.map(({g})=>screenOf(g.localToWorld(new Vector3(0,0,0)))).sort((a,b)=>a[0]-b[0]);
    flow.draw(palms,dest,t-(typing?entryStart:codeStart),!typing);
  }
  function frame(ms) {
    // 后台恢复时首帧的时间戳可能早于恢复事件，镜头进度不能倒退到第一帧之前。
    const dt = clamp((ms-last)/1000,0,.05); last = ms; t += dt * (calm || still ? 0 : 1); const e = (r) => calm || still ? 1 : 1 - Math.exp(-dt * r);
    form = Math.min(1, form + dt / 2.6); lit += (smooth((form - .38) / .5) - lit) * e(3); prog = clamp(prog+(target-prog)*e(5),0,KEY.length-1);
    const i = Math.min(KEY.length - 2, Math.floor(prog)), u = smooth(prog - i), a = KEY[i], b = KEY[i + 1];
    cur.hp.lerpVectors(a.hp, b.hp, u); cur.cam.lerpVectors(a.cam, b.cam, u); cur.at.lerpVectors(a.at, b.at, u); cur.q.slerpQuaternions(a.q, b.q, u); for (const n of ['shift', 'glow', 'dawn', 'fade', 'up', 'gap']) cur[n] = lerp(a[n], b[n], u);
    const want = KEY[Math.round(prog)].shape; if (!held && want !== shape) morph(want); if (held) { held -= dt; if (held < 0) held = 0; }
    // 跳转工作台前，让聚拢的字停留片刻。滚动叙事沿用原速度。
    k = Math.min(1, k + dt / (shape === 'said' ? .92 : 1.5));
    flat += ((shape === 'orb' ? 0 : 1) - flat) * e(2.6); kick += -kick * e(1.7); squeeze += -squeeze * e(1.5);
    soft.lerp(mouse, e(3.2)); const br = Math.sin(t * 1.15 * tempo), phone = innerWidth <= 980;
    both.position.copy(cur.hp); both.position.y += br * .05; both.rotation.set(-soft.y * .10, soft.x * .22, 0);
    hands.forEach((h, s) => { h.g.position.set(cur.gap + br * .012, s ? .03 : 0, s ? .05 : 0); h.g.quaternion.copy(cur.q); h.g.rotateOnWorldAxis(new Vector3(0, 0, 1), (s ? -.035 : .02) - br * .012); const wob = [0, 1, 2, 3, 4].map((f) => Math.sin(t * .8 * tempo + f * .62 + s * 1.9) * .026); a.curl.forEach((c, f) => { now[f] = lerp(c, b.curl[f], u) + squeeze * (f ? .16 : .12) + (s && f ? .025 * (f - 2) : 0); }); bones(h.u.uB.value, now, wob); }); both.updateMatrixWorld(true);
    const L = U.uL.value.set(0, .72, 1.02).applyMatrix4(both.matrixWorld), palmL = L.clone(); rise += ((shape === 'said' ? 1.42 : 0) - rise) * e(2.4); L.y += cur.up + rise + br * .03;
    // 心跳一样的两下轻微明暗
    const h = (t * tempo * .92) % 1, pulse = Math.exp(-((h - .10) ** 2) * 260) * .10 + Math.exp(-((h - .30) ** 2) * 260) * .06;
    const G = U.uGlow.value = lit * cur.glow * (1 + pulse + kick * .42); U.uT.value = t; U.uForm.value = form; U.uFade.value = cur.fade;
    cam.position.copy(cur.cam); cam.position.x += soft.x * .42; cam.position.y += soft.y * .26; if (phone) cam.position.sub(cur.at).multiplyScalar(cur.shift > .5 ? 1.62 : 1.5).add(cur.at);
    else if(innerWidth/innerHeight < 1.42) cam.position.sub(cur.at).multiplyScalar(lerp(1,1.42*innerHeight/innerWidth,cur.shift)).add(cur.at); cam.lookAt(cur.at); U.uFocus.value = cam.position.distanceTo(both.position) - .3;
    const W0 = innerWidth, H0 = innerHeight; if (phone) cam.setViewOffset(W0, H0, 0, H0 * .245 * cur.shift, W0, H0); else cam.setViewOffset(W0, H0, -W0 * .225 * cur.shift - dock * (.5 - .225 * cur.shift), 0, W0, H0); cam.updateMatrixWorld(true);
    orb.position.copy(L); halo.position.copy(L); const Lt = L.clone(); L.lerp(palmL, .62); halo.material.uniforms.uS.value = .9 + kick * .7; orb.quaternion.copy(cam.quaternion); if (flat < .5) orb.quaternion.identity(); OU.uK.value = k; OU.uFlat.value = flat;
    if (ptr) { hit.copy(worldAt((mouse.x + 1) / 2 * W0, (1 - mouse.y) / 2 * H0, .1)); U.uPtr.value.lerp(hit, e(14)); } U.uPush.value += ((ptr && !calm ? 1 : 0) - U.uPush.value) * e(5);
    let on = false; sk.forEach((s, q) => { if (s.t >= 1) { if (sa[q]) { sa[q] = 0; on = true; } return; } on = true; s.t = Math.min(1, s.t + dt / s.d); const z = s.t * s.t * (3 - 2 * s.t), y = 1 - z; sp[q * 3] = y * y * s.a.x + 2 * y * z * s.b.x + z * z * L.x; sp[q * 3 + 1] = y * y * s.a.y + 2 * y * z * s.b.y + z * z * L.y; sp[q * 3 + 2] = y * y * s.a.z + 2 * y * z * s.b.z + z * z * L.z; sa[q] = Math.min(1, s.t * 6) * (1 - s.t * .3) * s.w; if (s.t >= 1) kick = Math.min(.7, kick + .006); }); if (on) gs.attributes.position.needsUpdate = gs.attributes.aA.needsUpdate = true;
    const c = Lt.clone().project(cam); bg.material.uniforms.uC.value.set(c.x, c.y); bg.material.uniforms.uA.value = W0 / H0; bg.material.uniforms.uPhone.value = U.uPortrait.value = phone ? 1 : 0; U.uBand.value = cur.shift * (shape==='said'?1:(1-flat)); bg.material.uniforms.uShift.value = cur.shift; bg.material.uniforms.uDawn.value = cur.dawn * lit; bg.material.uniforms.uSoft.value = 1 - flat * .72;
    sharpen(); R.render(S, cam); streams(); const xy = screenOf(Lt); L.copy(Lt); onlight.forEach((f) => f(xy[0], xy[1], G));
    beat++; slow = slow * .94 + (dt > .0235 ? .06 : 0); if (beat > 90 && slow > .6 && dpr > .8) { dpr *= .82; R.setPixelRatio(dpr); size(); slow = 0; }
    raf = still ? 0 : requestAnimationFrame(frame);
  }
  const vis = () => { cancelAnimationFrame(raf); if (!document.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } }, mv = (e) => { if (e.pointerType === 'touch' && e.type !== 'pointermove') return; mouse.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); ptr = true; }, out = () => { ptr = false; };
  addEventListener('resize', size); addEventListener('pointermove', mv, { passive: true }); document.documentElement.addEventListener('pointerleave', out); document.addEventListener('visibilitychange', vis); size(); vis();
  return {
    to(x) { target = clamp(x, 0, KEY.length - 1); if (calm || still) { prog = target; if (still) vis(); } },
    tempo(x) { tempo = x; }, tune(i, o, fan) { const k = KEY[i]; Object.assign(k, o); k.q = face(k.f, k.n); for (const z of ['hp', 'cam', 'at']) if (Array.isArray(k[z])) k[z] = V(k[z]); if (fan) st.fan = fan; }, light(f) { onlight.push(f); }, stats: () => ({ dpr, slow }),
    /** 左边被侧栏占掉多宽，手要跟着往右让。 */
    dock(width) { dock = width; },
    spark(x, y, n = 6, wide = 10) { if (calm) return; for (let i = 0; i < n; i++) { const s = sk[next]; next = (next + 1) % K; s.a = worldAt(x + (Math.random() - .5) * wide, y + (Math.random() - .5) * 14, .6); s.b = s.a.clone().lerp(U.uL.value, .45).add(new Vector3((Math.random() - .5) * .9, .5 + Math.random() * 1.2, .5 + Math.random() * 1.1)); s.t = 0; s.d = .75 + Math.random() * .6; s.w = .25 + Math.pow(Math.random(), 3) * 1.1; } },
    // 接住一句话：先聚成那句话，手指合拢，再化成光
    receive(text, caret) {
      entryStart=t;locate=caret;held=3.95;
      clearTimeout(showText);clearTimeout(showOrb);
      showText=setTimeout(()=>{morph('said',say(text));squeeze=.55;kick=.5;},calm?0:1060);
      showOrb=setTimeout(()=>{morph('orb',shapes.orb);kick=.8;squeeze=1;},3760);
    },
    destroy() { clearTimeout(showText);clearTimeout(showOrb);flow?.dispose();for(const {texture} of plates.values())texture.dispose();cancelAnimationFrame(raf); removeEventListener('resize', size); removeEventListener('pointermove', mv); document.documentElement.removeEventListener('pointerleave', out); document.removeEventListener('visibilitychange', vis); S.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); }); R.dispose(); },
  };
}
