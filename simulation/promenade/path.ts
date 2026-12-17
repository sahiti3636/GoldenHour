import * as T from 'three';
import { roads, benches } from '../district.ts';
import type { Point } from '../solar.ts';

function way(id: number) {
  return roads.find((r) => r.id === id)!.p;
}
const spine = way(741214815);
const outline: Point[] = [
  spine[6],
  spine[5],
  ...way(1254626813).slice().reverse(),
  spine[1],
  ...way(741214814).slice(0, 2).reverse(),
  way(741214480)[0],
  ...way(1254626819).slice(1, 3).reverse(),
  way(1272669586)[1],
];
// Fillet each turn inside the path rather than cutting diagonally across grass.
const raw = outline.map(([x, y]) => new T.Vector3(x, 0.087, -y));
const vertices = raw.map((v, i) => {
  const prev = raw.at(i - 1)!,
    next = raw[(i + 1) % raw.length];
  return Math.min(v.distanceTo(prev), v.distanceTo(next)) < 2.35
    ? v.clone().lerp(prev.clone().lerp(next, 0.5), 0.28)
    : v;
});
const samples: T.Vector3[] = [];
for (let i = 0; i < vertices.length; i++) {
  const p = vertices[i],
    prev = vertices.at(i - 1)!,
    next = vertices[(i + 1) % vertices.length];
  const r = Math.min(2.7, p.distanceTo(prev) * 0.43, p.distanceTo(next) * 0.43);
  const start = p.clone().lerp(prev, r / p.distanceTo(prev));
  const end = p.clone().lerp(next, r / p.distanceTo(next));
  samples.push(...new T.QuadraticBezierCurve3(start, p, end).getPoints(9));
  const stop = next
    .clone()
    .lerp(
      p,
      Math.min(
        2.7,
        p.distanceTo(next) * 0.43,
        next.distanceTo(vertices[(i + 2) % vertices.length]) * 0.43,
      ) / p.distanceTo(next),
    );
  const count = Math.ceil(end.distanceTo(stop) / 1.1);
  for (let k = 1; k < count; k++) samples.push(end.clone().lerp(stop, k / count));
}
export const route = new T.CatmullRomCurve3(samples, true);
route.arcLengthDivisions = 3800;
route.updateArcLengths();
export const length = route.getLength();
export const at = (m: number) => route.getPointAt(T.MathUtils.euclideanModulo(m / length, 1));
export const heading = (m: number, w: number) =>
  at(m + w)
    .sub(at(m - w))
    .normalize();
export const spots = [34, 55, 50, 43, 39, 31].map((n) => {
  const [x, y] = benches[n - 1].p;
  const v = new T.Vector3(x, 0, -y);
  let min = Infinity,
    distance = 0;
  for (let m = 0; m < length; m += 0.25) {
    const d = at(m).distanceTo(v);
    if (d < min) {
      distance = m;
      min = d;
    }
  }
  return { v, distance, n };
});
export function trail() {
  const geo = new T.PlaneGeometry(1, 1, 1, Math.ceil(length * 4));
  const a = geo.attributes.position;
  for (let i = 0; i < a.count; i += 2) {
    const d = (length * i) / (a.count - 2),
      p = at(d),
      dir = heading(d, 1.22);
    for (let j = 0; j < 2; j++)
      a.setXYZ(i + j, p.x + (j ? 1 : -1) * dir.z * 1.34, 0.086, p.z - (j ? 1 : -1) * dir.x * 1.34);
  }
  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    side: T.DoubleSide,
    forceSinglePass: true,
    uniforms: { clock: { value: 0 }, night: { value: 1 } },
    vertexShader: `varying vec2 v; varying float depth;
   void main(){v=uv;vec4 p=modelViewMatrix*vec4(position,1.);depth=-p.z;gl_Position=projectionMatrix*p;}`,
    fragmentShader: `varying vec2 v; varying float depth;uniform float clock,night;
   void main(){
    float y=abs(v.x-.5)*2.68;
    float s=max(.044,depth*.00094);
    float c=exp(-pow(y/s,2.));
    float pulse=.8+.2*sin(6.283*(v.y*14.+clock*.62));
    vec3 rgb=vec3(.47,.92,1.)*c+vec3(.01,.28,.94)*exp(-y/(s*2.5))+vec3(.002,.14,.68)*exp(-y/.47)*pulse;
    gl_FragColor=vec4(rgb, (.82+.18*night)*(1.-smoothstep(1.,1.34,y)));
   }`,
  });
  const path = new T.Mesh(geo, mat);
  path.renderOrder = 3;
  return path;
}
