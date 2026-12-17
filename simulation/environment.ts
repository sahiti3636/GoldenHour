import * as T from 'three';
// Share small procedural textures across all instances. No external requests.
let seed = 71217;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
};
const sheet = document.createElement('canvas');
sheet.width = sheet.height = 512;
const ctx = sheet.getContext('2d')!;
for (let i = 0; i < 13500; i++) {
  const a = random() * Math.PI * 2,
    r = Math.sqrt(random()) * (0.75 + 0.09 * Math.sin(a * 7) + 0.075 * Math.cos(a * 11));
  const x = 256 + r * 255 * Math.cos(a),
    y = 256 + r * 255 * Math.sin(a);
  const l = 0.37 + 0.46 * random() + 0.21 * (1 - y / 512);
  ctx.fillStyle = 'rgb(' + l * 246 + ',' + l * 255 + ',' + l * 208 + ')';
  ctx.beginPath();
  ctx.ellipse(x, y, 1.8 + random() * 4, 1 + random() * 1.6, a + random() * 2.3, 0, 7);
  ctx.fill();
}
const foliage = new T.CanvasTexture(sheet);
foliage.colorSpace = T.SRGBColorSpace;
const leaves = new T.MeshLambertMaterial({
  map: foliage,
  alphaTest: 0.47,
  side: T.DoubleSide,
  emissive: 0x0a1003,
});
const card = new T.PlaneGeometry();
type Plant = [number, number, number, number, number, number, string, number?];
export function detailedTrees(trees: Plant[], bushes: Plant[]) {
  const result = new T.Group(),
    temp = new T.Object3D();
  const groups = new Map<string, Plant[]>();
  for (const plant of [...trees, ...bushes]) {
    const key = Math.floor(plant[0] / 105) + ' ' + Math.floor(plant[1] / 105);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(plant);
  }
  for (const group of groups.values()) {
    const count = group.length * 8;
    const batch = new T.InstancedMesh(card, leaves, count);
    batch.receiveShadow = true;
    let k = 0;
    for (const [x, y, z, w, h, d, c] of group) {
      for (let i = 0; i < 8; i++) {
        const a = i * 2.4 + y,
          scale = 0.85 + random() * 0.47;
        temp.position.set(
          x + w * Math.cos(a) * 0.68,
          z + h * (random() - 0.5) * 1.2,
          -y - d * Math.sin(a) * 0.68,
        );
        temp.rotation.set(
          i % 3 === 0 ? Math.PI * 0.43 : random() * 0.86 - 0.43,
          a + 1.57,
          random() * 2.8,
        );
        temp.scale.set(w * scale * 1.85, h * scale * 1.85, 1);
        temp.updateMatrix();
        batch.setMatrixAt(k, temp.matrix);
        batch.setColorAt(k++, new T.Color(c).multiplyScalar(0.98 + random() * 0.55));
      }
    }
    batch.computeBoundingSphere();
    result.add(batch);
  }
  return result;
}
const noise = new Uint8Array(256 * 256 * 4);
for (let i = 0; i < noise.length; i += 4) {
  const v = 255 * random();
  noise.set([v, v, v, 255], i);
}
const grain = new T.DataTexture(noise, 256, 256);
grain.wrapS = grain.wrapT = T.RepeatWrapping;
grain.generateMipmaps = true;
grain.minFilter = T.LinearMipmapLinearFilter;
grain.magFilter = T.LinearFilter;
grain.needsUpdate = true;
export function textureMaterial(mat: T.MeshStandardMaterial, isTree = false) {
  mat.onBeforeCompile = (s) => {
    s.uniforms.grain = { value: grain };
    s.vertexShader =
      'varying vec3 vCoord;\n' +
      s.vertexShader.replace(
        '#include <project_vertex>',
        `
   vec4 world=vec4(transformed,1.);
   #ifdef USE_INSTANCING
    world=instanceMatrix*world;
   #endif
   vCoord=(modelMatrix*world).xyz;
   #include <project_vertex>
  `,
      );
    s.fragmentShader =
      'varying vec3 vCoord; uniform sampler2D grain;\n' +
      s.fragmentShader.replace(
        '#include <color_fragment>',
        `
    #include <color_fragment>
    vec2 uvNoise=vCoord.xz+vCoord.y*vec2(.21,.65);
    float rough=texture2D(grain,uvNoise*.24).r-.5;
    float grain2=texture2D(grain,uvNoise*.042).r-.5;
    float mottled=texture2D(grain,uvNoise*.006).r-.5;
    diffuseColor.rgb*=1.+${isTree ? '1.0*rough+.65*grain2+.32*mottled' : '.61*rough+.19*grain2+.112*mottled'};
  `,
      );
  };
  mat.customProgramCacheKey = () => (isTree ? 'foliage' : 'paving');
}
export function atmosphere() {
  const material = new T.ShaderMaterial({
    side: T.BackSide,
    depthWrite: false,
    uniforms: {
      dir: { value: new T.Vector3() },
      horizon: { value: new T.Color() },
      grain: { value: grain },
    },
    vertexShader: `varying vec3 d;
   void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `varying vec3 d;uniform vec3 dir,horizon;uniform sampler2D grain;
   void main(){
    vec3 ray=normalize(d);
    float elev=max(.0,ray.y);
    float a=max(0.,dot(ray,dir));
    vec3 sky=mix(horizon,vec3(.125,.37,.68),1.-exp(-3.2*elev));
    vec2 uv=ray.xz/(.02+elev)*vec2(.012,.022);
    float n=texture2D(grain,uv).r*.52+texture2D(grain,uv*2.15).r*.24+texture2D(grain,uv*5.2).r*.16+texture2D(grain,uv*10.).r*.08;
    sky=mix(sky,vec3(1.,.95,.87),smoothstep(.54,.79,n)*.64*smoothstep(.025,.26,elev));
    sky+=vec3(1.,.74,.43)*(.34*pow(a,10.)+.51*pow(a,165.)+.92*pow(a,1600.)+2.*smoothstep(.99989,.99997,a));
    gl_FragColor=vec4(sky,1.);
    #include <colorspace_fragment>
   }`,
  });
  const dome = new T.Mesh(new T.SphereGeometry(3000, 32, 16), material);
  dome.visible = false;
  dome.renderOrder = -10;
  return dome;
}
