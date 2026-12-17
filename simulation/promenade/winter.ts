import * as T from 'three';

// Integrate an exponential layer along the sightline. This lets the aerial camera see
// above the inversion, while lower paths still disappear into pockets of cold air.
export function winter(scene: T.Scene, groundLights: T.Texture) {
  const air = {
    mist: { value: 1 },
    elapsed: { value: 0 },
    eveningMix: { value: 1 },
    pools: { value: groundLights },
  };
  const seen = new Set<T.Material>();
  const install = (item: T.Object3D) => {
    if (!(item instanceof T.Mesh)) return;
    const mat = item.material;
    if (!(mat instanceof T.MeshBasicMaterial || mat instanceof T.MeshStandardMaterial) || seen.has(mat))
      return;
    seen.add(mat);
    const orig = mat.onBeforeCompile,
      key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => key + 'winter-2';
    mat.onBeforeCompile = function (s, r) {
      orig.call(this, s, r);
      Object.assign(s.uniforms, air);
      s.vertexShader =
        'varying vec3 airPoint;\n' +
        s.vertexShader.replace(
          '#include <fog_vertex>',
          `#include <fog_vertex>
   airPoint=cameraPosition+mvPosition.xyz*mat3(viewMatrix);`,
        );
      s.fragmentShader =
        `varying vec3 airPoint;
   uniform float mist,elapsed,eveningMix;
   uniform sampler2D pools;
   float hashAir(vec2 p){
     vec3 q=fract(p.xyx*vec3(.1031,.103,.0973));q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);
   }
   float clouds(vec2 p) {
    vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
    return mix(mix(hashAir(i),hashAir(i+vec2(1,0)),f.x),mix(hashAir(i+vec2(0,1)),hashAir(i+1.),f.x),f.y);
   }
   ` +
        s.fragmentShader.replace(
          '#include <fog_fragment>',
          `
    vec3 span=airPoint-cameraPosition;
    float metres=length(span);
    vec3 ray=normalize(span);
    float h1=max(cameraPosition.y,0.);
    float h2=max(airPoint.y,0.);
    float dh=max(.001,abs(h1-h2));
    float layer=exp(-.129*min(h1,h2))*(1.-exp(-.129*dh))/(dh*.129);
    vec2 samplePoint=mix(cameraPosition.xz,airPoint.xz,.76)+vec2(-.43,.18)*elapsed;
    float patches=clouds(samplePoint*.037)*.75+clouds(samplePoint*.092+elapsed*.009)*.25;
    float valley=exp(-.33*abs(airPoint.y-1.4));
    float sunFacing=pow(max(0.,dot(ray,normalize(vec3(.091,.088,-1.)))),6.);
    float highView=1./(1.+.011*h1);
    float depth=max(metres-3.,0.);
    float tau=depth*(.0011+mist*(.0038+layer*(.004+.011*patches)+.012*valley*smoothstep(.28,.81,patches)))*highView;
    float amount=1.-exp(-tau);
    vec3 haze=mix(vec3(.798,.841,.87),vec3(.45,.435,.529),eveningMix);
    haze+=sunFacing*mix(vec3(.13,.088,.036),vec3(.38,.17,.067),eveningMix);
    vec3 winterLight=gl_FragColor.rgb;
    vec2 uvPool=vec2(airPoint.x,-airPoint.z)/352.+.5;
    vec3 amber=texture2D(pools,uvPool).rgb*(1.-smoothstep(162.,175.,max(abs(airPoint.x),abs(airPoint.z))));
    float lamp=eveningMix*exp(-.2*abs(airPoint.y-2.6));
    winterLight+=sqrt(amber)*lamp*min(1.,winterLight.g*4.)*vec3(.66,.43,.21);
    float hot=smoothstep(.61,.98,winterLight.r)*eveningMix;
    winterLight=mix(winterLight,haze,amount*(1.-.38*hot));
    winterLight+=vec3(1.,.58,.26)*mist*sunFacing*sunFacing*.092*eveningMix*smoothstep(10.,90.,metres);
    gl_FragColor.rgb=winterLight;
   `,
        );
    };
  };
  scene.traverse(install);
  return { air, install };
}
