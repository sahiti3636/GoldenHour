import * as T from 'three';
import { at, heading, length } from './path.ts';
import { roads, width, segDist, dist } from '../district.ts';
import { mix, rnd, type Plant } from './grove.ts';

// Model tapered, folded blades instead of enlarging the distant plant sprites.
function tuft() {
  const verts: number[] = [],
    rgb: number[] = [];
  for (let j = 0; j < 26; j++) {
    const angle = j * 2.4,
      dx = Math.cos(angle),
      dz = Math.sin(angle),
      w = mix(0.018, 0.045);
    const h = mix(0.37, 1.1),
      r = mix(0.055, 0.43),
      lean = mix(0.15, 0.6);
    const a = [dx * r, 0, dz * r],
      b = [dx * (r + lean * 0.22), h * 0.67, dz * (r + lean * 0.22)],
      tip = [dx * (r + lean), h, dz * (r + lean)];
    const left = [a[0] + dz * w, 0, a[2] - dx * w],
      right = [a[0] - dz * w, 0, a[2] + dx * w];
    const u = [b[0] + dz * w * 0.67, b[1], b[2] - dx * w * 0.67],
      v = [b[0] - dz * w * 0.67, b[1], b[2] + dx * w * 0.67];
    verts.push(...left, ...right, ...u, ...u, ...right, ...v, ...u, ...v, ...tip);
    for (const n of [0.16, 0.16, 0.7, 0.7, 0.16, 0.58, 0.7, 0.58, mix(0.9, 1.6)])
      rgb.push(n, n, n * 0.86);
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  return g;
}
export function planting(plants: Plant[]) {
  const group = new T.Group(),
    tmp = new T.Object3D();
  const tufts = new T.InstancedMesh(
    tuft(),
    new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }),
    5200,
  );
  const edges = roads
    .filter((r) => width(r.type) < 3 && r.p.some((p) => dist(p) < 160))
    .flatMap((r) => r.p.slice(1).map((b, i) => [r.p[i], b]));
  let k = 0;
  const add = (x: number, z: number, h: number) => {
    if (k >= 5200) return;
    tmp.position.set(x, 0.026, z);
    tmp.rotation.set(0, mix(0, 6.28), 0);
    tmp.scale.set(h * 1.42, h, h * 1.42);
    tmp.updateMatrix();
    tufts.setMatrixAt(k, tmp.matrix);
    tufts.setColorAt(k++, new T.Color().setHSL(mix(0.156, 0.25), mix(0.26, 0.62), mix(0.26, 0.48)));
  };
  const leaves = new T.InstancedMesh(
    new T.CircleGeometry(1, 6),
    new T.MeshBasicMaterial({ side: T.DoubleSide }),
    1200,
  );
  let leafCount = 0;
  for (let m = 0; m < length; m += 0.17) {
    const p = at(m),
      f = heading(m, 0.5),
      sign = rnd() < 0.5 ? -1 : 1;
    const d = sign * mix(1.44, 1.83),
      x = p.x + f.z * d,
      z = p.z - f.x * d;
    if (edges.some(([a, b]) => segDist([x, -z], a, b) < 1.28)) continue;
    const bed = Math.sin(m * 0.48) + 0.5 * Math.sin(m * 1.22) + sign * 0.37;
    add(x, z, bed > 0.26 ? mix(0.14, 0.41) : mix(0.064, 0.17));
    if (bed > 0.5) add(x + f.z * sign * 0.46, z - f.x * sign * 0.46, mix(0.24, 0.57));
    if (leafCount < 1200 && rnd() < 0.56) {
      const l = sign * (0.08 + 1.15 * Math.pow(rnd(), 0.36));
      tmp.position.set(p.x + f.z * l, 0.033, p.z - f.x * l);
      tmp.scale.set(mix(0.032, 0.078), mix(0.012, 0.036), 1);
      tmp.rotation.set(-Math.PI / 2, 0, mix(0, 6.28));
      tmp.updateMatrix();
      leaves.setMatrixAt(leafCount, tmp.matrix);
      leaves.setColorAt(
        leafCount++,
        new T.Color().setHSL(mix(0.048, 0.165), mix(0.2, 0.66), mix(0.18, 0.55)),
      );
    }
  }
  for (const t of plants.filter((t) => t.kind >= 4)) {
    for (let j = 0; j < 4; j++) add(t.x + mix(-0.74, 0.74), -t.y + mix(-0.74, 0.74), mix(0.22, 0.59));
  }
  tufts.count = k;
  leaves.count = leafCount;
  group.add(tufts, leaves);
  const tall = plants.filter((t) => t.kind < 3 && Math.hypot(t.x, t.y) < 180);
  const trunks = new T.InstancedMesh(
    new T.CylinderGeometry(0.64, 1, 1, 10),
    new T.MeshStandardMaterial({ roughness: 1 }),
    tall.length * 4,
  );
  let n = 0;
  for (const t of tall) {
    const root = new T.Vector3(t.x, 0, -t.y),
      fork = root.clone().add(new T.Vector3(-0.09, t.h * 0.34, 0));
    const color = new T.Color().setHSL(0.079, 0.21, mix(0.18, 0.34));
    for (let j = 0; j < 4; j++) {
      const start = j === 0 ? root : fork,
        theta = t.x + j * 2.09;
      const end =
        j === 0
          ? fork
          : fork
              .clone()
              .add(
                new T.Vector3(t.w * 0.187 * Math.sin(theta), t.h * 0.27, t.w * 0.187 * Math.cos(theta)),
              );
      tmp.position.lerpVectors(start, end, 0.5);
      tmp.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), end.clone().sub(start).normalize());
      const r = t.w * (j === 0 ? 0.028 : 0.012);
      tmp.scale.set(r, start.distanceTo(end), r);
      tmp.updateMatrix();
      trunks.setMatrixAt(n, tmp.matrix);
      trunks.setColorAt(n++, color);
    }
  }
  trunks.castShadow = trunks.receiveShadow = true;
  group.add(trunks);
  return { group, mat: tufts.material, leaves: leaves.material };
}
