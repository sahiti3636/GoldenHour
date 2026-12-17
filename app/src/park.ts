// The park itself. Geometry comes from the simulation's evening walk. The light does not: every
// surface here responds to the sun's true position, so moving the time slider moves the shadows.
import * as T from 'three';
import { city, cityMesh, fixtures, world } from '../../simulation/scenery.ts';
import { streetFurniture, trim, updateTrim } from '../../simulation/frontage.ts';
import { grove, layout } from '../../simulation/promenade/grove.ts';
import { planting } from '../../simulation/promenade/planting.ts';
import { landSurface, lanterns } from '../../simulation/promenade/evening.ts';
import { park, zones } from '../../simulation/district.ts';
import { festive, treeSite } from './festive.ts';

const smooth = T.MathUtils.smoothstep;

/** Uniforms shared by the foliage, sky, water and buildings. */
export const light = {
  sunDir: { value: new T.Vector3(0, 1, 0) },
  sunColor: { value: new T.Color() },
  fillColor: { value: new T.Color() },
  zenith: { value: new T.Color() },
  horizon: { value: new T.Color() },
  night: { value: 0 },
  clock: { value: 0 },
  /** The look of the scene: evening, snow on the ground, and mist, each from 0 to 1. */
  dark: { value: 0 },
  snow: { value: 0 },
  mist: { value: 0 },
  haze: { value: new T.Color() },
};
/** The haze again, in display colour, for materials that blend it after tone mapping. */
const hazeShown = { value: new T.Color() };

const NOISE = `
float h21(vec2 p){vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
 return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
float fbm(vec2 p){return vnoise(p)*.5+vnoise(p*2.03+7.1)*.27+vnoise(p*4.1+3.7)*.15+vnoise(p*8.3)*.08;}`;

function skyDome() {
  const mat = new T.ShaderMaterial({
    side: T.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: light,
    vertexShader: `varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 d;uniform vec3 sunDir,sunColor,zenith,horizon,haze;uniform float night,dark,mist;${NOISE}
    void main(){
      vec3 v=normalize(d);float up=max(0.,v.y),a=max(0.,dot(v,sunDir));
      vec3 sky=mix(horizon,zenith,1.-exp(-4.2*up));
      float low=1.-smoothstep(.1,.6,sunDir.y);
      sky+=vec3(1.,.5,.2)*low*.55*pow(a,5.)*exp(-3.*up)*(1.-dark);
      vec2 uv=v.xz/(.11+up);
      float c=smoothstep(.46,.8,fbm(uv*1.5+4.))*smoothstep(.0,.1,up);
      vec3 cloud=mix(vec3(1.),vec3(1.,.66,.52),low)*(.82+.3*pow(a,3.));
      cloud=mix(cloud*(1.-.6*night),horizon*1.25,dark);
      sky=mix(sky,cloud,c*.62);
      vec3 cell=floor(v*210.);
      float star=step(.9975,h21(cell.xy+cell.z*17.3));
      sky+=vec3(.9,.92,1.)*star*dark*(1.-c)*smoothstep(.08,.4,up)*(1.-smoothstep(.2,.5,length(fract(v*210.)-.5)))*.9;
      // By night the same direction carries the moon, so shadows still make sense.
      sky+=vec3(.95,.95,.88)*dark*(1.1*smoothstep(.99925,.99945,a)+.1*pow(a,60.));
      sky+=vec3(1.,.76,.46)*(.32*pow(a,24.)+.6*pow(a,340.))*(1.-night)+vec3(1.,.93,.78)*3.*smoothstep(.99955,.9998,a)*(1.-night);
      sky=mix(sky,haze,mist*.94*exp(-4.5*up));
      gl_FragColor=vec4(sky,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const mesh = new T.Mesh(new T.SphereGeometry(2900, 40, 20), mat);
  mesh.renderOrder = -10;
  mesh.frustumCulled = false;
  return mesh;
}

function ponds() {
  const mat = new T.ShaderMaterial({
    side: T.DoubleSide,
    uniforms: light,
    vertexShader: `varying vec3 p;void main(){p=(modelMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
    fragmentShader: `varying vec3 p;uniform vec3 sunDir,sunColor,zenith,horizon,haze;uniform float clock,night,mist;${NOISE}
    void main(){
      vec3 e=normalize(cameraPosition-p);
      vec2 q=p.xz*.9+vec2(clock*.14,clock*.09);
      float far=1./(1.+length(cameraPosition-p)*.012);
      vec2 g=vec2(vnoise(q*1.7)-vnoise(q*1.7+vec2(.35,0.)),vnoise(q*1.7)-vnoise(q*1.7+vec2(0.,.35)));
      vec3 n=normalize(vec3(g.x*.55*far,1.,g.y*.55*far));
      float f=.06+.94*pow(1.-max(0.,dot(n,e)),4.);
      vec3 r=reflect(-e,n);
      vec3 sky=mix(horizon,zenith,1.-exp(-3.*max(0.,r.y)));
      vec3 deep=mix(vec3(.025,.17,.18),vec3(.07,.3,.29),fbm(p.xz*.3))*(.35+.65*sunColor);
      vec3 col=mix(deep,sky,clamp(f+.2,0.,1.));
      col+=sunColor*2.6*pow(max(0.,dot(r,sunDir)),220.)*(1.-night);
      col=mix(col,haze,mist*(1.-exp(-length(cameraPosition-p)*.011/(1.+.011*cameraPosition.y))));
      gl_FragColor=vec4(col,1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  const group = new T.Group();
  for (const z of zones) {
    if (z.type !== 'water' || Math.hypot(...z.p[0]) > 900) continue;
    const ring = z.p.slice(0, -1);
    const g = new T.BufferGeometry().setFromPoints(ring.map(([x, y]) => new T.Vector3(x, 0.06, -y)));
    g.setIndex(T.ShapeUtils.triangulateShape(ring.map(([x, y]) => new T.Vector2(x, y)), []).flat());
    group.add(new T.Mesh(g, mat));
  }
  return group;
}

/** The simulation's leaf cards are unlit. Light them as if each crown were a soft volume. */
function lightFoliage(mat: T.MeshBasicMaterial) {
  const before = mat.onBeforeCompile,
    key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key + 'sunlit';
  mat.onBeforeCompile = function (s, r) {
    before.call(this, s, r);
    Object.assign(s.uniforms, light);
    const project = 'vec4 mvPosition=viewMatrix*vec4(worldCard,1.);';
    if (!s.vertexShader.includes(project)) throw Error('Foliage shader changed');
    s.vertexShader =
      'varying vec3 vOff;varying vec3 vAt;\n' +
      s.vertexShader.replace(project, `vAt=worldCard;vOff=(worldCard-midpoint)/vec3(max(w,.1),max(height,.1),max(w,.1));${project}`);
    s.fragmentShader =
      'varying vec3 vOff;varying vec3 vAt;uniform vec3 sunDir,sunColor,fillColor;uniform float snow;\n' +
      s.fragmentShader.replace(
        '#include <opaque_fragment>',
        `vec3 nL=normalize(vOff*vec3(1.,1.15,1.)+vec3(0.,.16,0.));
         float facing=clamp(dot(nL,sunDir)*.62+.4,0.,1.);
         float through=pow(max(0.,dot(normalize(vAt-cameraPosition),sunDir)),3.);
         float inner=.62+.38*smoothstep(-.35,.32,vOff.y);
         outgoingLight*=inner*(fillColor+sunColor*(1.5*facing*facing+.55*through));
         float dust=snow*smoothstep(-.12,.5,vOff.y)*smoothstep(.03,.3,diffuseColor.g);
         outgoingLight=mix(outgoingLight,vec3(.94,.97,1.)*(fillColor*1.05+sunColor*facing),dust*.6);
         #include <opaque_fragment>`,
      );
  };
}

/** Cream plaster, clearer glass and evening windows on top of the simulation's facade shader. */
function finishBuildings() {
  const mat = cityMesh.material as T.MeshStandardMaterial;
  const before = mat.onBeforeCompile;
  mat.customProgramCacheKey = () => 'app-city';
  mat.onBeforeCompile = function (s, r) {
    before.call(this, s, r);
    Object.assign(s.uniforms, light);
    s.fragmentShader =
      'uniform float night,snow;uniform vec3 horizon;\n' +
      s.fragmentShader
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float lum=dot(diffuseColor.rgb,vec3(.3,.59,.11));
          bool isGlass=lum<.12&&vWall.y>0.;
          if(!isGlass)diffuseColor.rgb=mix(diffuseColor.rgb,vWall.y>0.?vec3(.98,.91,.82)*(.36+.72*lum):vec3(.79,.66,.55)*(.42+.62*lum),vWall.y>0.?.62:.7);
          else{diffuseColor.rgb=mix(diffuseColor.rgb,horizon*.4,.3);roughnessFactor=.25;}
          if(vWall.y<=0.)diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.88,.92,1.),snow*.78);
          if(vWall.y>0.)diffuseColor.rgb*=.8+.2*smoothstep(0.,.7,vWall.y);`,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          float chance=fract(sin(dot(floor(vWall+.0001),vec2(8.28,42.1))+floor(vColor.b/vColor.g*94.)*12.9)*3181.);
          if(isGlass&&chance>.55)totalEmissiveRadiance+=vec3(1.,.56,.2)*night*(.5+chance);`,
        );
  };
}

export function buildPark() {
  const scene = new T.Scene();
  const fog = new T.Fog('#e9c9a8', 300, 1300);
  scene.fog = fog;

  const heads: [number, number][] = [];
  const lamps = lanterns();
  const grown = layout();
  const site = treeSite(grown);
  // Keep one small clearing on the lawn. The festive tree stands there.
  const plants = grown.filter((t) => Math.hypot(t.x - site[0], t.y - site[1]) > (t.h > 2 ? 3.6 + t.w * 0.3 : 4));
  const trees = grove(plants);
  trees.mats.forEach(lightFoliage);
  const garden = planting(plants);
  // Baked tree shade is left out of the ground because the shadows here are live.
  const ground = [landSurface(2000, 3072, [], lamps.lamps), landSurface(352, 4096, [], lamps.lamps)];
  for (const g of ground) {
    // Lift the simulation's night-time asphalt and grass to daylight values.
    const before = g.material.onBeforeCompile;
    const size = g === ground[0] ? 'wide' : 'near';
    g.material.customProgramCacheKey = () => 'app-ground-' + size;
    g.material.onBeforeCompile = function (s, r) {
      before.call(this, s, r);
      Object.assign(s.uniforms, { snow: light.snow });
      s.fragmentShader = 'uniform float snow;\n' + NOISE + '\n' + s.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float green=smoothstep(.0,.07,diffuseColor.g-max(diffuseColor.r,diffuseColor.b));
        float blue=smoothstep(-.01,.03,diffuseColor.b-diffuseColor.r);
        vec3 paved=vec3(dot(diffuseColor.rgb,vec3(.33)))*vec3(1.5,1.36,1.2)+.035;
        diffuseColor.rgb=mix(diffuseColor.rgb*1.12,paved,blue*(1.-green));
        diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*vec3(1.38,1.3,.86),green);
        if(snow>0.){vec2 at=(vMapUv-.5)*${g === ground[0] ? '2000.' : '352.'};
          float lie=smoothstep(.3,.62,vnoise(at*.16)*.55+vnoise(at*.9)*.3+vnoise(at*4.)*.15+green*.12);
          diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.8,.86,.96),snow*lie*mix(.3,.86,green));}`,
      );
    };
  }
  city();
  finishBuildings();
  fixtures(true);
  streetFurniture(heads);
  lamps.addStreetLights(heads);

  // Leaf cards turn to face the camera, so hidden crowns cast the shadows instead.
  const crowns = plants.filter((t) => t.kind < 4 && t.h > 2 && Math.hypot(t.x, t.y) < 470);
  const casters = new T.InstancedMesh(
    new T.IcosahedronGeometry(1, 1),
    new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
    crowns.length * 4,
  );
  const tmp = new T.Object3D();
  crowns.forEach((t, i) => {
    for (let j = 0; j < 4; j++) {
      const a = j * 2.1 + t.x,
        r = j ? t.w * 0.24 : 0,
        s = t.w * (j ? 0.19 : 0.26);
      tmp.position.set(t.x + Math.cos(a) * r, t.h * (j ? 0.6 + 0.07 * j : 0.72), -t.y + Math.sin(a) * r);
      tmp.scale.set(s, s * 0.8, s);
      tmp.rotation.y = a;
      tmp.updateMatrix();
      casters.setMatrixAt(i * 4 + j, tmp.matrix);
    }
  });
  casters.castShadow = true;
  casters.frustumCulled = false;

  const forest = new T.Group();
  forest.add(trees.root, garden.group, casters);

  const edge = new T.Group();
  const outline = [...park, park[0]].map(([x, y]) => new T.Vector3(x, 0.35, -y));
  edge.add(ribbon(outline, '#fff0cf', 0.9, 0.85));

  const base = new T.Mesh(new T.CircleGeometry(2800, 64), new T.MeshBasicMaterial({ color: '#8d8a78' }));
  base.rotation.x = -Math.PI / 2;
  base.position.y = -0.6;
  const dome = skyDome();
  const key = new T.DirectionalLight();
  const fill = new T.HemisphereLight();
  key.castShadow = true;
  scene.add(dome, base, ...ground, ponds(), world, trim, forest, lamps.group, edge, key, key.target, fill);
  const party = festive(plants, lamps.lamps, site);
  const glow = new T.PointLight('#ffb866', 0, 34, 1.6);
  glow.position.set(site[0], 4.5, 5 - site[1]);
  scene.add(party.group, glow);
  // Trim is built on demand with one shared material. Make some now so it picks up the mist.
  updateTrim(0, 0, 120);
  misty(scene);

  const tint = new T.Color();
  const c = (hex: string) => new T.Color(hex);
  const mixed = (a: string, b: string, t: number) => c(a).lerp(c(b), t);
  /** height: sun elevation in degrees. */
  function relight(dir: T.Vector3, height: number) {
    const day = smooth(height, 2, 34),
      up = smooth(height, -3, 5),
      dark = light.dark.value,
      night = Math.max(dark, 1 - smooth(height, -2, 3.5));
    const toward = (color: T.Color, hex: string, power = 1) => color.lerp(tint.set(hex).multiplyScalar(power), dark);
    light.sunDir.value.copy(dir);
    light.night.value = night;
    light.sunColor.value.copy(mixed('#ff9a4a', '#ffedc8', day)).multiplyScalar((1.75 + 0.15 * day) * up);
    light.fillColor.value.copy(mixed('#b79aa6', '#c9d2c9', day)).multiplyScalar(0.42 + 0.46 * up);
    light.zenith.value.copy(mixed('#7a7fae', '#5f9dd0', day)).multiplyScalar(0.55 + 0.45 * up);
    light.horizon.value.copy(mixed('#ffb27a', '#e9e6dc', day)).multiplyScalar(0.72 + 0.28 * up);
    key.color.copy(mixed('#ff9f58', '#fff0d2', day));
    key.intensity = (3.7 + 1.5 * (1 - day)) * up;
    fill.color.copy(mixed('#d7b6bd', '#e3e6ea', day));
    fill.groundColor.copy(mixed('#c08f70', '#cbb994', day));
    fill.intensity = 1.0 + 1.15 * up;
    // Evening keeps the true direction of the light but cools and dims it, like moonlight.
    toward(light.sunColor.value, '#8fa4dc', 0.34);
    toward(light.fillColor.value, '#66709f', 0.62 + 0.3 * light.snow.value);
    toward(light.zenith.value, '#0d1433', 1);
    toward(light.horizon.value, '#4b4468', 0.9);
    toward(key.color, '#a8bbf2');
    toward(fill.color, '#8d99d2');
    toward(fill.groundColor, '#5b4a5c');
    key.intensity += (0.75 * Math.max(0.35, up) - key.intensity) * dark;
    fill.intensity += (0.95 - fill.intensity) * dark;
    light.haze.value.copy(mixed('#e2bd9f', '#cdd8de', day));
    toward(light.haze.value, '#4e5070', 0.95);
    hazeShown.value.copy(light.haze.value).convertLinearToSRGB();
    glow.intensity = 130 * light.snow.value;
    party.shared.power.value = light.snow.value;
    party.group.visible = light.snow.value > 0.01;
    fog.color.copy(light.horizon.value);
    (base.material as T.MeshBasicMaterial).color.copy(light.horizon.value).multiplyScalar(0.8);
    const tuft = light.fillColor.value.clone().add(light.sunColor.value.clone().multiplyScalar(0.8));
    garden.mat.color.copy(tuft);
    garden.leaves.color.copy(tuft);
    lamps.material.uniforms.power.value = night;
    lamps.material.uniforms.mist.value = 0.2 + 0.8 * light.mist.value;
    lamps.light.color.set('#b9b3a4').lerp(c('#ffedb8'), night);
    for (const g of ground) g.material.emissiveIntensity = 0.04 + night * 0.95;
  }
  return { scene, fog, dome, key, forest, edge, lamps, breeze: trees.clock, relight, party: party.shared, site };
}

/**
 * Ground mist, from the simulation's winter walk: a shallow layer integrated along the line of
 * sight, so it pools on the paths and thins out from above.
 */
export function misty(root: T.Object3D) {
  root.traverse((item) => {
    if (!(item instanceof T.Mesh)) return;
    const mat = item.material;
    if (!(mat instanceof T.MeshBasicMaterial || mat instanceof T.MeshStandardMaterial) || mat.userData.misty) return;
    mat.userData.misty = true;
    const before = mat.onBeforeCompile,
      key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => key + 'misty';
    mat.onBeforeCompile = function (s, r) {
      before.call(this, s, r);
      Object.assign(s.uniforms, { airMist: light.mist, airClock: light.clock, airHaze: hazeShown, airSun: light.sunDir });
      s.vertexShader =
        'varying vec3 airPoint;\n' +
        s.vertexShader.replace(
          '#include <fog_vertex>',
          '#include <fog_vertex>\nairPoint=cameraPosition+mvPosition.xyz*mat3(viewMatrix);',
        );
      s.fragmentShader =
        `varying vec3 airPoint;uniform float airMist,airClock;uniform vec3 airHaze,airSun;
        float airHash(vec2 p){vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
        float airNoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
          return mix(mix(airHash(i),airHash(i+vec2(1,0)),f.x),mix(airHash(i+vec2(0,1)),airHash(i+1.),f.x),f.y);}\n` +
        s.fragmentShader.replace(
          '#include <fog_fragment>',
          `#include <fog_fragment>
          if(airMist>0.){
            vec3 span=airPoint-cameraPosition;float metres=length(span);
            float h1=max(cameraPosition.y,0.),h2=max(airPoint.y,0.),dh=max(.001,abs(h1-h2));
            float layer=exp(-.129*min(h1,h2))*(1.-exp(-.129*dh))/(dh*.129);
            vec2 at=mix(cameraPosition.xz,airPoint.xz,.76)+vec2(-.43,.18)*airClock;
            float patches=airNoise(at*.037)*.75+airNoise(at*.092+airClock*.009)*.25;
            float valley=exp(-.33*abs(airPoint.y-1.4));
            float tau=max(metres-3.,0.)*airMist*(.0045+layer*(.005+.012*patches)+.013*valley*smoothstep(.28,.81,patches))/(1.+.011*h1);
            float toSun=pow(max(0.,dot(span/metres,airSun)),6.);
            gl_FragColor.rgb=mix(gl_FragColor.rgb,airHaze+toSun*vec3(.12,.08,.04),1.-exp(-tau));
          }`,
        );
    };
    mat.needsUpdate = true;
  });
}

/** Flat strip with mitred joints, so turns stay even. */
export function ribbon(path: T.Vector3[], color: string | null, width: number, opacity = 1, colors?: T.Color[]) {
  const clean: T.Vector3[] = [],
    tint: T.Color[] = [];
  path.forEach((p, i) => {
    if (clean.length && clean[clean.length - 1].distanceToSquared(p) < 1e-4) return;
    clean.push(p);
    if (colors) tint.push(colors[i]);
  });
  const pos: number[] = [],
    rgb: number[] = [],
    along: number[] = [],
    index: number[] = [];
  let d = 0;
  clean.forEach((p, i) => {
    const a = clean[Math.max(0, i - 1)],
      b = clean[Math.min(clean.length - 1, i + 1)];
    const u = p.clone().sub(a).setY(0).normalize(),
      v = b.clone().sub(p).setY(0).normalize();
    if (!u.lengthSq()) u.copy(v);
    if (!v.lengthSq()) v.copy(u);
    const t = u.clone().add(v);
    if (t.lengthSq() < 0.01) t.copy(u);
    t.normalize();
    const half = (width / 2) * Math.min(1.8, 1 / Math.max(0.3, t.dot(u)));
    if (i) d += p.distanceTo(a);
    pos.push(p.x - t.z * half, p.y, p.z + t.x * half, p.x + t.z * half, p.y, p.z - t.x * half);
    along.push(d, d);
    const k = tint[i] ?? new T.Color(1, 1, 1);
    rgb.push(k.r, k.g, k.b, k.r, k.g, k.b);
    if (i) index.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i, 2 * i - 1, 2 * i + 1);
  });
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  g.setAttribute('along', new T.Float32BufferAttribute(along, 1));
  g.setIndex(index);
  const m = new T.MeshBasicMaterial({
    color: color ?? '#ffffff',
    vertexColors: !!colors,
    transparent: true,
    opacity,
    side: T.DoubleSide,
    depthWrite: false,
    fog: false,
    toneMapped: false,
  });
  return new T.Mesh(g, m);
}
