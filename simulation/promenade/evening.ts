import * as T from 'three';
import { roads, park, ground, width, dist, benches, zones } from '../district.ts';
import { inside, type Point } from '../solar.ts';
import { spots, at, heading, length } from './path.ts';
import { type Plant, mix, rnd } from './grove.ts';
import { textureMaterial } from '../environment.ts';
import nightSky from './clouds.jpg';
import daySky from './day.jpg';

export async function sky() {
  const loader = new T.TextureLoader();
  const [evening, day] = await Promise.all([nightSky, daySky].map((url) => loader.loadAsync(url)));
  for (const t of [day, evening]) t.wrapS = T.RepeatWrapping;
  const mat = new T.ShaderMaterial({
    depthWrite: false,
    side: T.BackSide,
    uniforms: {
      evening: { value: evening },
      day: { value: day },
      mist: { value: 1 },
      dusk: { value: 1 },
    },
    vertexShader: `varying vec3 direction;void main(){direction=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform sampler2D evening,day;uniform float dusk,mist;varying vec3 direction;
  void main(){
   vec3 v=normalize(direction);vec2 uv=vec2(.57+atan(v.x,-v.z)/6.283185,.5+asin(v.y)/3.14159);
   vec3 n=texture2D(evening,uv).rgb;
   n=pow(n,vec3(1.28,1.54,1.63))*vec3(1.12,.944,.951)+vec3(.06,.022,.045);
   vec3 sky=mix(texture2D(day,uv).rgb,n,dusk);
   sky=mix(sky,mix(vec3(.81,.83,.87),vec3(.48,.35,.36),dusk),1.-smoothstep(-.05,.04,v.y));
   float light=clamp(dot(v,normalize(vec3(.091,.088,-1.))),0.,1.);
   vec3 veil=mix(vec3(.85,.866,.89),vec3(.48,.443,.543)+vec3(.39,.21,.08)*pow(light,6.),dusk);
   sky=mix(sky,veil,.78*mist*(1.-smoothstep(-.02,.153,v.y)));
   sky+=vec3(1.,.62,.26)*dusk*(.3*pow(light,118.)+.47*pow(light,1560.)+.65*smoothstep(.999894,.999935,light));
   gl_FragColor=vec4(sky,1.);
  }`,
  });
  const mesh = new T.Mesh(new T.SphereGeometry(2900, 48, 22), mat);
  mesh.renderOrder = -5;
  return mesh;
}
type Lamp = [number, number, number, number];
export function lanterns() {
  const lamps: Lamp[] = [];
  for (let i = 1; i < length; i += 13) {
    const v = at(i),
      dir = heading(i, 0.75),
      side = i % 2 === 1 ? 1.56 : -1.56;
    lamps.push([v.x + side * dir.z, -v.z + side * dir.x, 3.3, 1]);
  }
  for (const road of roads) {
    const w = width(road.type);
    for (let i = 1; i < road.p.length; i++) {
      const [x, y] = road.p[i - 1],
        [u, v] = road.p[i],
        l = Math.hypot(x - u, y - v);
      for (let d = 5; d < l; d += w < 4 ? 17 : 33) {
        const px = x + ((u - x) * d) / l + ((v - y) * (w * 0.5 + 0.5)) / l,
          py = y + ((v - y) * d) / l - ((u - x) * (w * 0.5 + 0.5)) / l;
        if (Math.hypot(px, py) > 480 || lamps.some(([a, b]) => (a - px) ** 2 + (b - py) ** 2 < 79))
          continue;
        if (w < 4 && !inside([px, py], park)) continue;
        lamps.push([px, py, w < 4 ? 3.1 : 5.1, w < 4 ? 0.84 : 0.68]);
      }
    }
  }
  const group = new T.Group(),
    lampBody = new T.MeshStandardMaterial({ color: 0x393733, roughness: 0.58 });
  const inst = new T.InstancedMesh(new T.CylinderGeometry(0.49, 0.53, 1, 9), lampBody, lamps.length * 4);
  const light = new T.MeshBasicMaterial({ color: 0xffedb1 });
  const glass = new T.InstancedMesh(new T.CylinderGeometry(0.129, 0.092, 0.36, 9), light, lamps.length);
  const m = new T.Object3D(),
    coords: number[] = [],
    scale: number[] = [],
    rgb: number[] = [];
  lamps.forEach(([x, y, h, w], i) => {
    for (const [j, z, r, s] of [
      [0, h * 0.47, 0.094, h * 0.94],
      [1, 0.29, 0.185, 0.58],
      [2, h + 0.2, 0.41, 0.076],
      [3, h - 0.18, 0.28, 0.088],
    ]) {
      m.position.set(x, z, -y);
      m.scale.set(r, s, r);
      m.updateMatrix();
      inst.setMatrixAt(4 * i + j, m.matrix);
    }
    m.position.set(x, h, -y);
    m.scale.setScalar(1);
    m.updateMatrix();
    glass.setMatrixAt(i, m.matrix);
    coords.push(x, h, -y);
    scale.push(7.3 * w);
    rgb.push(1, 0.66, 0.24);
  });
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
  g.setAttribute('size', new T.Float32BufferAttribute(scale, 1));
  g.setAttribute('hue', new T.Float32BufferAttribute(rgb, 3));
  const material = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: T.AdditiveBlending,
    uniforms: { pixels: { value: 800 }, mist: { value: 1 }, power: { value: 1 } },
    vertexShader: `attribute float size;attribute vec3 hue;varying vec3 h;uniform float pixels,mist;
  void main(){vec4 p=modelViewMatrix*vec4(position,1.);gl_Position=projectionMatrix*p;h=hue*(.94+.09*mist)*exp(-max(0.,-p.z-33.)*(.003+mist*.006)/(1.+cameraPosition.y*.017));gl_PointSize=clamp(pixels*size*(1.+.15*mist)/max(1.,-p.z),14.,275.);}`,
    fragmentShader: `varying vec3 h;uniform float power;void main(){vec2 q=gl_PointCoord.xy-.5;float d=length(q);
   float glow=.78*exp(-11.*d)+.28*exp(-5.*d)+1.4*exp(-46.*d)+1.2*exp(-1800.*d*d);
   glow+=.25*exp(-140.*abs(q.y)-11.*abs(q.x));gl_FragColor=vec4(h*glow,power*(1.-smoothstep(.33,.5,d)));}`,
  });
  const points = new T.Points(g, material);
  points.renderOrder = 5;
  group.add(inst, glass, points);
  function addStreetLights(heads: Point[]) {
    for (const [x, y] of heads) {
      if (Math.hypot(x, y) > 240) continue;
      coords.push(x, 5.81, -y);
      scale.push(6.7);
      rgb.push(0.82, 0.72, 0.51);
    }
    g.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
    g.setAttribute('size', new T.Float32BufferAttribute(scale, 1));
    g.setAttribute('hue', new T.Float32BufferAttribute(rgb, 3));
  }
  return { group, lamps, material, light, addStreetLights };
}
function mapped(el: HTMLCanvasElement) {
  const t = new T.CanvasTexture(el);
  t.colorSpace = T.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
export function landSurface(size: number, res: number, trees: Plant[], lamps: Lamp[]) {
  const fine = size < 500;
  const el = ground(
    size,
    res,
    trees.filter((t) => t.h > 1.6).map((t) => [t.x, t.y, t.w * 0.43]),
  );
  const c = el.getContext('2d')!;
  c.setTransform(res / size, 0, 0, res / size, res / 2, res / 2);
  const mask = document.createElement('canvas');
  mask.width = mask.height = res / 2;
  const glow = mask.getContext('2d')!;
  glow.translate(res / 4, res / 4);
  glow.scale(res / size / 2, res / size / 2);
  glow.fillStyle = 'black';
  glow.fillRect(-size / 2, -size / 2, size, size);
  function pool(x: number, y: number, r: number, w: number) {
    const gradient = glow.createRadialGradient(x, -y, 0, x, -y, r);
    gradient.addColorStop(0, 'rgba(255,190,83,' + 0.92 * w + ')');
    gradient.addColorStop(0.23, 'rgba(255,162,58,' + 0.71 * w + ')');
    gradient.addColorStop(0.56, 'rgba(234,138,55,' + 0.31 * w + ')');
    gradient.addColorStop(1, 'rgba(220,107,37,0)');
    glow.fillStyle = gradient;
    glow.fillRect(x - r, -y - r, r * 2, r * 2);
  }
  for (const [x, y, h, w] of lamps) pool(x, y, h * 2, w);
  for (const { v } of spots) pool(v.x, -v.z, 3.9, 0.86);
  if (fine) {
    for (const road of roads.filter((r) => width(r.type) < 3 && r.p.some((p) => dist(p) < 158))) {
      c.beginPath();
      for (const [x, y] of road.p) c.lineTo(x, -y);
      const w = width(road.type);
      c.strokeStyle = '#26362b';
      c.lineWidth = w + 0.33;
      c.stroke();
      c.strokeStyle = '#ddc4a3';
      c.lineWidth = w + 0.25;
      c.stroke();
      c.strokeStyle = '#a79783';
      c.lineWidth = w;
      c.stroke();
      c.setLineDash([0.026, 0.63]);
      c.lineWidth = w;
      c.strokeStyle = '#54483d65';
      c.stroke();
      c.setLineDash([]);
    }
    for (const road of roads.filter((r) => width(r.type) >= 5 && r.p.some((p) => dist(p) < 200))) {
      c.beginPath();
      for (const [x, y] of road.p) c.lineTo(x, -y);
      c.setLineDash([2.7, 4.3]);
      c.lineWidth = 0.16;
      c.strokeStyle = '#eedec9c9';
      c.stroke();
      c.setLineDash([]);
    }
    // Dappled shade catches the path edges even when the canopy is above the camera.
    for (const t of trees.filter((t) => t.kind < 4 && Math.hypot(t.x, t.y) < 186)) {
      const span = t.w * 0.54;
      for (let j = 0; j < 97; j++) {
        const a = mix(0, Math.PI * 2),
          r = span * Math.sqrt(rnd());
        c.fillStyle = j % 3 ? '#1a241811' : '#131c260b';
        c.beginPath();
        c.ellipse(
          t.x - t.h * 0.34 + r * Math.sin(a),
          -t.y + t.h * 0.5 + 1.2 * r * Math.cos(a),
          mix(0.08, 0.23) * span,
          mix(0.07, 0.19) * span,
          a,
          0,
          7,
        );
        c.fill();
      }
      const root = c.createRadialGradient(t.x, -t.y, 0, t.x, -t.y, 1.5);
      root.addColorStop(0, '#181813e3');
      root.addColorStop(1, '#371f1800');
      c.fillStyle = root;
      c.fillRect(t.x - 1.5, -t.y - 1.5, 3, 3);
    }
    for (const t of trees.filter((t) => t.h < 1.7 && Math.hypot(t.x, t.y) < 195)) {
      c.fillStyle = '#091c1888';
      c.beginPath();
      c.ellipse(t.x, -t.y, t.w * 0.43, t.w * 0.27, 0, 0, 7);
      c.fill();
    }
    for (const t of trees.filter((t) => t.h >= 1.5 && Math.hypot(t.x, t.y) < 195)) {
      c.save();
      c.translate(t.x, -t.y);
      c.rotate(-0.45);
      c.scale(0.95, 1.4);
      const a = c.createRadialGradient(0, -t.h * 0.35, 0, 0, -t.h * 0.35, t.w * 0.62);
      a.addColorStop(0, '#091923af');
      a.addColorStop(0.58, '#10233174');
      a.addColorStop(1, '#13263700');
      c.fillStyle = a;
      c.fillRect(-t.w, -t.h * 0.35 - t.w, 2 * t.w, t.w * 2);
      c.restore();
    }
    for (const b of benches) {
      const [x, y] = b.p;
      c.fillStyle = '#1b2033a6';
      c.fillRect(x - 1, -y - 0.36, 2.16, 0.94);
    }
    for (let j = 0; j < 49000; j++) {
      c.fillStyle = j % 2 ? '#03262119' : '#ffe9ae26';
      c.fillRect(mix(-135, 135), mix(-72, 84), mix(0.04, 0.3), mix(0.023, 0.23));
    }
  }
  const mat = new T.MeshStandardMaterial({
    map: mapped(el),
    emissiveMap: mapped(mask),
    emissive: 0xffffff,
    roughness: 0.96,
  });
  textureMaterial(mat);
  const shader = mat.onBeforeCompile;
  mat.onBeforeCompile = function (s, r) {
    shader.call(this, s, r);
    s.fragmentShader = s.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
     totalEmissiveRadiance*=.14+diffuseColor.rgb*1.14;
     vec2 wetCoord=vCoord.xz*.012;
     float wet=texture2D(grain,wetCoord).r;
     float shine=pow(1.-max(0.,normalize(cameraPosition-vCoord).y),4.);
     totalEmissiveRadiance+=vec3(.074,.066,.069)*shine*smoothstep(.33,.82,wet);`,
    );
  };
  const plane = new T.Mesh(
    fine ? new T.PlaneGeometry(size, size) : new T.CircleGeometry(1000, 300),
    mat,
  );
  plane.rotation.x = -Math.PI / 2;
  plane.position.y = fine ? 0.024 : 0;
  plane.receiveShadow = true;
  return plane;
}

export function reflections(skyMesh: Awaited<ReturnType<typeof sky>>) {
  const water = new T.Group();
  const mat = new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: { clock: { value: 0 }, ...skyMesh.material.uniforms },
    vertexShader: `varying vec3 p;void main(){p=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform float clock,dusk,mist;uniform sampler2D day,evening;varying vec3 p;
   void main(){
    vec3 d=normalize(p-cameraPosition);
    float wave=.007*sin(p.z*42.+clock*2.+1.4*sin(p.x*5.))+.012*sin(p.z*13.-1.8*clock+2.*sin(p.x*3.));
    vec3 r=reflect(d,normalize(vec3(wave*.4,1.,wave)));
    vec2 uv=vec2(.57+atan(r.x,-r.z)/6.283185,.5+asin(r.y)/3.14159);
    vec3 color=mix(texture2D(day,uv).rgb*.7,texture2D(evening,uv).rgb*vec3(.65,.42,.28),dusk);
    color=color*(.97+r.y*-.6)+vec3(.014,.05,.07)+wave*1.55;
    gl_FragColor=vec4(mix(color,mix(vec3(.79,.84,.88),vec3(.47,.43,.53),dusk),mist*(1.-exp(-length(p-cameraPosition)*.009/(1.+cameraPosition.y*.021)))),1.);
   }`,
  });
  for (const z of zones.filter((z) => z.type === 'water' && dist(z.p[0]) < 130)) {
    const p = z.p.slice(0, -1),
      vec = p.map(([x, y]) => new T.Vector2(x, y));
    const g = new T.BufferGeometry().setFromPoints(p.map(([x, y]) => new T.Vector3(x, 0.054, -y)));
    g.setIndex(T.ShapeUtils.triangulateShape(vec, []).flat());
    water.add(new T.Mesh(g, mat));
  }
  return { water, mat };
}
