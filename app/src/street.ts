// First-person street view, after the simulation's own: stand on any mapped road or path, look
// around, walk on, and open the same view in Google Street View.
import * as T from 'three';
import { cityMesh, triangleBuilding } from '../../simulation/scenery.ts';
import { buildings, dist, park, roads } from '../../simulation/district.ts';
import { inside, type Point } from '../../simulation/solar.ts';
import { closestStreet, photoURL } from '../../simulation/walk.ts';

export type StreetInfo = { road: string; note: string; facing: string; photo: string; p: Point };
const EYE = 1.68;
const winds = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const turnTo = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
const ease = (x: number) => x * x * (3 - 2 * x);

type Stand = { p: Point; yaw: number; pitch: number; road: string; note: string };

/** Work out where to stand, and which way to face, for a tap on the map. */
function standAt(target: Point, camera: T.Camera, index?: number): Stand | undefined {
  const b = index === undefined ? undefined : buildings[index];
  const to: Point = b
    ? [b.p.reduce((n, v) => n + v[0], 0) / b.p.length, b.p.reduce((n, v) => n + v[1], 0) / b.p.length]
    : target;
  const near = closestStreet(to, !!b && !inside(to, park));
  if (!near) return;
  const { seg, p } = near;
  const dx = to[0] - p[0],
    dy = to[1] - p[1],
    d = Math.hypot(dx, dy);
  let yaw = Math.atan2(dx, dy),
    pitch = 0.03;
  if (b) pitch = Math.min(0.6, Math.atan2(b.heightM * 0.5 - EYE, d));
  else if (d < 2.4) {
    // On the path itself: look along it, the way the map was facing.
    const f = camera.getWorldDirection(new T.Vector3());
    yaw = Math.atan2(seg.dx, seg.dy) + (f.x * seg.dx - f.z * seg.dy < 0 ? Math.PI : 0);
  }
  const how = { 'ob-2023': 'satellite estimate', assumed: 'assumed', 'osm-levels': 'from mapped floors' } as Record<string, string>;
  return {
    p,
    yaw,
    pitch,
    road: seg.road.name || (inside(p, park) ? 'Swabhiman Park' : 'HSR Layout'),
    note: b ? `Building about ${Math.round(b.heightM)} m tall, ${how[b.heightSource] ?? 'mapped'}` : '',
  };
}

export function createStreet(
  camera: T.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  calm: () => boolean,
  hooks: { tappable: () => boolean; enter: () => void; change: (info: StreetInfo) => void; miss: () => void; photo: () => void },
) {
  let active = false,
    photos = false,
    stand: Stand = { p: [0, 0], yaw: 0, pitch: 0, road: '', note: '' },
    wantYaw = 0;
  const eye = new T.Vector3();
  type Glide = { from: T.Vector3; way: T.Vector3[]; start: number; ms: number };
  type Drop = { from: T.Vector3; turn: T.Quaternion; fov: number; start: number };
  let glide: Glide | undefined, drop: Drop | undefined;
  const ray = new T.Raycaster(),
    floor = new T.Plane(new T.Vector3(0, 1, 0), 0);
  const at = ([x, y]: Point) => new T.Vector3(x, EYE, -y);
  const lens = () => (camera.aspect < 1 ? 76 : 62);

  function tell() {
    const turn = ((Math.round((wantYaw * 4) / Math.PI) % 8) + 8) % 8;
    hooks.change({
      road: stand.road,
      note: stand.note,
      facing: 'Facing ' + winds[turn],
      photo: photoURL(stand.p, wantYaw, stand.pitch),
      p: stand.p,
    });
  }
  function place(next: Stand) {
    const first = !active;
    const from = eye.clone();
    stand = next;
    wantYaw = next.yaw;
    if (first) {
      active = true;
      eye.copy(at(next.p));
      const turn = camera.quaternion.clone(),
        start = camera.position.clone();
      hooks.enter();
      drop = calm() ? undefined : { from: start, turn, fov: camera.fov, start: performance.now() };
    } else if (!calm() && from.distanceTo(at(next.p)) < 34)
      glide = { from, way: [at(next.p)], start: performance.now(), ms: 260 + from.distanceTo(at(next.p)) * 70 };
    else eye.copy(at(next.p));
    if (first || calm()) yaw = wantYaw;
    tell();
  }
  let yaw = 0;

  /** Swoop in from the map, glide between steps, then hold the camera at eye height. */
  function update(now: number) {
    let moving = false;
    if (glide) {
      const t = Math.min(1, (now - glide.start) / glide.ms) * glide.way.length;
      const i = Math.min(glide.way.length - 1, Math.floor(t));
      eye.lerpVectors(i ? glide.way[i - 1] : glide.from, glide.way[i], Math.min(1, t - i));
      if (t >= glide.way.length) glide = undefined;
      moving = true;
    }
    const left = turnTo(yaw, wantYaw);
    if (Math.abs(left) > 0.002) {
      yaw += left * (calm() || held ? 1 : 0.16);
      moving = true;
    } else yaw = wantYaw;
    camera.position.copy(eye);
    camera.rotation.set(stand.pitch, -yaw, 0, 'YXZ');
    let fov = lens();
    if (drop) {
      const t = Math.min(1, (now - drop.start) / 1500);
      const across = ease(Math.min(1, t / 0.8)),
        down = ease(t);
      const turned = camera.quaternion.clone();
      camera.position.set(
        T.MathUtils.lerp(drop.from.x, eye.x, across),
        T.MathUtils.lerp(drop.from.y, eye.y, down),
        T.MathUtils.lerp(drop.from.z, eye.z, across),
      );
      camera.quaternion.slerpQuaternions(drop.turn, turned, down);
      fov = T.MathUtils.lerp(drop.fov, fov, down);
      if (t === 1) drop = undefined;
      moving = true;
    }
    if (camera.fov !== fov) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld();
    return moving;
  }

  function tap(x: number, y: number) {
    const box = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    ray.setFromCamera(
      new T.Vector2(((x - box.left) / box.width) * 2 - 1, 1 - ((y - box.top) / box.height) * 2),
      camera,
    );
    const hit = ray.intersectObject(cityMesh, false)[0];
    const ground = ray.ray.intersectPlane(floor, new T.Vector3());
    let next: Stand | undefined;
    if (hit && (!ground || hit.distance < camera.position.distanceTo(ground)))
      next = standAt([hit.point.x, -hit.point.z], camera, triangleBuilding[hit.faceIndex!]);
    else if (ground && dist([ground.x, -ground.z]) < 1000) {
      next = standAt([ground.x, -ground.z], camera);
      // Walking on: keep facing the way you were.
      if (next && active) Object.assign(next, { yaw: wantYaw, pitch: stand.pitch });
    }
    if (!next) return hooks.miss();
    if (photos && !active) {
      window.open(photoURL(next.p, next.yaw, next.pitch), '_blank', 'noopener');
      return hooks.photo();
    }
    place(next);
  }

  /** Walk about five metres along the mapped way, turning with its bends. */
  function step(sign: number) {
    if (!active) return false;
    let [x, y] = stand.p,
      hx = Math.sin(wantYaw) * sign,
      hy = Math.cos(wantYaw) * sign,
      left = 5,
      road = stand.road;
    const facing = Math.atan2(hx, hy);
    let first: number | undefined, last = 0;
    const way: T.Vector3[] = [];
    for (let n = 0; n < 12 && left > 0.15; n++) {
      let best = n ? 0.3 : -1,
        move: { p: Point; d: number; dir: Point; name: string } | undefined;
      for (const r of roads)
        for (let i = 1; i < r.p.length; i++) {
          const [a, b] = r.p[i - 1],
            dx = r.p[i][0] - a,
            dy = r.p[i][1] - b,
            len = Math.hypot(dx, dy);
          if (len < 0.1) continue;
          const f = T.MathUtils.clamp(((x - a) * dx + (y - b) * dy) / (len * len), 0, 1);
          if (Math.hypot(a + dx * f - x, b + dy * f - y) > (n ? 0.3 : 1.2)) continue;
          const dot = (hx * dx + hy * dy) / len,
            s = Math.sign(dot) || 1;
          const g = T.MathUtils.clamp(f + (s * left) / len, 0, 1),
            d = Math.abs(g - f) * len;
          if (d < 0.1 || Math.abs(dot) <= best) continue;
          best = Math.abs(dot);
          move = { p: [a + dx * g, b + dy * g], d, dir: [(dx / len) * s, (dy / len) * s], name: r.name || '' };
        }
      if (!move || dist(move.p) > 996) break;
      [x, y] = move.p;
      [hx, hy] = move.dir;
      last = Math.atan2(hx, hy);
      first ??= last;
      left -= move.d;
      road = move.name || (inside(move.p, park) ? 'Swabhiman Park' : 'HSR Layout');
      way.push(at(move.p));
    }
    if (!way.length) return false;
    stand = { ...stand, p: [x, y], road, note: '' };
    // Facing across the path: turn to walk along it.
    if (Math.abs(turnTo(facing, first!)) > 1.1) first = facing;
    wantYaw += turnTo(first!, last);
    if (calm()) eye.copy(way[way.length - 1]);
    else glide = { from: eye.clone(), way, start: performance.now(), ms: 430 };
    tell();
    return true;
  }
  function turn(by: number) {
    wantYaw += by;
    tell();
  }

  let held: { id: number; x: number; y: number; yaw: number; pitch: number } | undefined;
  const fingers = new Set<number>();
  canvas.addEventListener('pointerdown', (e) => {
    fingers.add(e.pointerId);
    held = undefined;
    if (e.button || fingers.size > 1) return;
    held = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw: wantYaw, pitch: stand.pitch };
    if (active) canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!active || drop || held?.id !== e.pointerId) return;
    wantYaw = held.yaw - (e.clientX - held.x) * 0.0046;
    stand.pitch = T.MathUtils.clamp(held.pitch + (e.clientY - held.y) * 0.0046, -1.2, 1.3);
    tell();
  });
  const up = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    const h = held;
    held = undefined;
    if (e.type === 'pointerup' && h?.id === e.pointerId && !drop && Math.hypot(e.clientX - h.x, e.clientY - h.y) < 6)
      if (active || hooks.tappable()) tap(e.clientX, e.clientY);
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);

  return {
    get active() {
      return active;
    },
    eye,
    update,
    step,
    turn,
    setPhotos: (on: boolean) => (photos = on),
    /** Stand at the road or path nearest to a point, facing it. */
    enter(p: Point) {
      const next = standAt(p, camera);
      if (next) place(next);
    },
    leave() {
      active = false;
      glide = drop = undefined;
    },
  };
}
