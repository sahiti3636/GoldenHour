import * as T from 'three';
import { cityMesh, triangleBuilding } from '../scenery.ts';
import { buildings, park, dist, roads } from '../district.ts';
import { inside, type Point } from '../solar.ts';
import { closestStreet, photoURL } from '../walk.ts';
import { trim, updateTrim } from '../frontage.ts';

export function explore(
  camera: T.PerspectiveCamera,
  install: (v: T.Object3D) => void,
  redraw: () => void,
) {
  const ray = new T.Raycaster(),
    plane = new T.Plane(new T.Vector3(0, 1, 0), 0);
  const panel = document.getElementById('explore')!;
  const photos = document.getElementById('photos') as HTMLAnchorElement;
  const road = document.getElementById('road')!;
  const button = document.getElementById('street')!;
  let eye: Point = [0, 0],
    yaw = 0,
    pitch = 0,
    active = false;
  function face(dx: number, dy: number) {
    yaw -= dx * 0.0045;
    pitch = T.MathUtils.clamp(pitch + dy * 0.0045, -1.32, 1.32);
    redraw();
  }
  function orient() {
    camera.position.set(eye[0], 1.68, -eye[1]);
    camera.rotation.set(pitch, -yaw, 0, 'YXZ');
    camera.fov = camera.aspect < 1 ? 81 : 68;
    camera.updateProjectionMatrix();
    photos.href = photoURL(eye, yaw, pitch);
  }
  function place(p: Point, index?: number, keep = false, streetOnly = false) {
    if (dist(p) > 1004) return false;
    const b = index == null ? null : buildings[index];
    if (b) p = b.p.reduce<Point>((a, q) => [a[0] + q[0] / b.p.length, a[1] + q[1] / b.p.length], [0, 0]);
    const snap = closestStreet(p, streetOnly || !inside(p, park));
    if (!snap || Math.hypot(snap.p[0] - p[0], snap.p[1] - p[1]) > 180) return false;
    const seg = snap.seg;
    eye = snap.p;
    if (!keep) {
      const dx = p[0] - eye[0],
        dy = p[1] - eye[1];
      if (b) {
        yaw = Math.atan2(dx, dy);
        pitch = Math.min(0.61, Math.atan2(b.heightM * 0.38, Math.hypot(dx, dy)));
      } else {
        const dir = camera.getWorldDirection(new T.Vector3());
        yaw = Math.atan2(seg.dx, seg.dy) + (dir.x * seg.dx - dir.z * seg.dy < 0 ? Math.PI : 0);
        pitch = -0.028;
      }
    }
    active = true;
    panel.hidden = false;
    button.hidden = true;
    road.textContent = seg.road.name || (inside(eye, park) ? 'Swabhiman Park' : 'HSR Layout');
    if (updateTrim(...eye, 172)) trim.traverse(install);
    orient();
    redraw();
    return true;
  }
  function pick(x: number, y: number) {
    camera.updateMatrixWorld();
    ray.setFromCamera(new T.Vector2((x * 2) / innerWidth - 1, 1 - (y * 2) / innerHeight), camera);
    const hit = ray.intersectObject(cityMesh, false)[0];
    const ground = ray.ray.intersectPlane(plane, new T.Vector3());
    if (hit && (!ground || camera.position.distanceTo(ground) > hit.distance))
      return place([hit.point.x, -hit.point.z], triangleBuilding[hit.faceIndex!]);
    return !!ground && place([ground.x, -ground.z], undefined, active);
  }
  function step(sign: number) {
    const dx = Math.sin(yaw) * sign,
      dy = Math.cos(yaw) * sign;
    let end: Point | undefined,
      best = -1;
    for (const r of roads)
      for (let i = 1; i < r.p.length; i++) {
        const [x, y] = r.p[i - 1],
          [u, v] = r.p[i],
          a = u - x,
          b = v - y,
          len = Math.hypot(a, b);
        if (len < 0.1) continue;
        const f = T.MathUtils.clamp(((eye[0] - x) * a + (eye[1] - y) * b) / (len * len), 0, 1);
        if (Math.hypot(eye[0] - x - f * a, eye[1] - y - f * b) > 1.15) continue;
        const dot = (dx * a + dy * b) / len;
        const g = T.MathUtils.clamp(f + (Math.sign(dot) * 3.6) / len, 0, 1);
        const d = Math.abs(g - f) * len,
          score = Math.abs(dot) + 0.05 * d;
        if (d < 0.1 || score <= best) continue;
        best = score;
        end = [x + g * a, y + g * b];
      }
    if (end) place(end, undefined, true);
  }
  function leave() {
    if (!active) return;
    active = false;
    button.hidden = false;
    panel.hidden = true;
    updateTrim(0, 0, 186);
    redraw();
  }
  return {
    pick,
    place,
    face,
    step,
    leave,
    orient,
    get active() {
      return active;
    },
  };
}
