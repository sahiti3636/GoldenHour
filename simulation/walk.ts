import * as T from 'three';
import { roads, buildings, park, dist, width } from './district.ts';
import { inside, geo, type Point } from './solar.ts';
import { cityMesh, triangleBuilding } from './scenery.ts';

const $ = (id: string) => document.getElementById(id)!;
const segments = roads
  .flatMap((road) =>
    road.p.slice(1).map(([u, v], i) => {
      const [x, y] = road.p[i],
        dx = u - x,
        dy = v - y;
      return { x, y, dx, dy, road, len: Math.hypot(dx, dy) };
    }),
  )
  .filter((s) => s.len > 0.02);
const extent = buildings.map((b) => {
  const xs = b.p.map((v) => v[0]),
    ys = b.p.map((v) => v[1]);
  return {
    b,
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.max(...ys),
    bottom: Math.min(...ys),
  };
});
const blocked = ([x, y]: Point) =>
  extent.some(
    (r) => x >= r.left && x <= r.right && y <= r.top && y >= r.bottom && inside([x, y], r.b.p),
  );
export function closestStreet([u, v]: Point, car = false) {
  let best = Infinity,
    nearest: { p: Point; seg: (typeof segments)[number] } | undefined;
  for (const seg of segments) {
    const { x, y, dx, dy, len, road } = seg;
    if (car && width(road.type) < 4) continue;
    const f = Math.max(0, Math.min(1, ((u - x) * dx + (v - y) * dy) / (len * len)));
    const p: Point = [x + dx * f, y + dy * f];
    const d = Math.hypot(p[0] - u, p[1] - v);
    if (d >= best || dist(p) > 997 || blocked(p)) continue;
    nearest = { p, seg };
    best = d;
  }
  return nearest;
}
export function photoURL(p: Point, yaw: number, tilt: number) {
  const [lon, lat] = geo(p);
  const q = new URLSearchParams({
    api: '1',
    map_action: 'pano',
    viewpoint: lat.toFixed(7) + ',' + lon.toFixed(7),
    heading: String(((Math.round((yaw * 180) / Math.PI) % 360) + 360) % 360),
    pitch: String(Math.round((tilt * 180) / Math.PI)),
    fov: '90',
  });
  return 'https://www.google.com/maps/@?' + q;
}
export function walking(
  camera: T.PerspectiveCamera,
  canvas: HTMLCanvasElement,
  toggle: (on: boolean) => void,
  change: () => void,
) {
  let photoPick = false;
  let active = false,
    picking = false,
    heading = 0,
    pitch = 0.06,
    eye: Point = [0, 0],
    seg = segments[0];
  const ray = new T.Raycaster(),
    floor = new T.Plane(new T.Vector3(0, 1, 0), 0);
  const arrow = $('north').querySelector('svg')!;
  function orient() {
    camera.position.set(eye[0], 1.68, -eye[1]);
    camera.rotation.set(pitch, -heading, 0, 'YXZ');
    camera.updateMatrixWorld();
    arrow.style.transform = 'rotate(' + -heading + 'rad)';
    ($('photos') as HTMLAnchorElement).href = photoURL(eye, heading, pitch);
    change();
  }
  function place(target: Point, index?: number, keep = false) {
    const b = index === undefined ? null : buildings[index];
    let point = target;
    if (b)
      point = b.p.reduce<Point>(
        (sum, v) => [sum[0] + v[0] / b.p.length, sum[1] + v[1] / b.p.length],
        [0, 0],
      );
    const near = closestStreet(point, !!b && !inside(point, park));
    if (!near) return;
    if (photoPick) {
      const dx = point[0] - near.p[0],
        dy = point[1] - near.p[1];
      const bearing = Math.hypot(dx, dy) > 2 ? Math.atan2(dx, dy) : Math.atan2(near.seg.dx, near.seg.dy);
      const pano = photoURL(
        near.p,
        bearing,
        b ? Math.min(0.5, Math.atan2(b.heightM * 0.42, Math.hypot(dx, dy))) : 0,
      );
      window.open(pano, '_blank', 'noopener');
      pick(false);
      return;
    }
    if (!active) {
      active = true;
      pick(false);
      toggle(true);
      camera.near = 0.12;
      camera.fov = innerWidth < 650 ? 82 : 68;
      camera.updateProjectionMatrix();
      document.body.classList.add('walking');
      $('streetPanel').hidden = $('steps').hidden = false;
    }
    eye = near.p;
    seg = near.seg;
    const [lon, lat] = geo(eye);
    $('roadName').textContent = seg.road.name || (inside(eye, park) ? 'Swabhiman Park' : 'HSR Layout');
    const source =
      b?.heightSource === 'ob-2023'
        ? 'Satellite estimate · 2023'
        : b?.heightSource === 'assumed'
          ? 'Assumed height'
          : b?.heightSource === 'osm-levels'
            ? 'From mapped floors'
            : 'Mapped height';
    $('address').textContent = b
      ? b.heightM.toFixed(1) + ' m · ' + source
      : lat.toFixed(5) + '° N  ·  ' + lon.toFixed(5) + '° E';
    if (!keep) {
      const dx = point[0] - eye[0],
        dy = point[1] - eye[1],
        d = Math.hypot(dx, dy);
      heading = d > 2.4 ? Math.atan2(dx, dy) : Math.atan2(seg.dx, seg.dy);
      if (d <= 2.4 && dist(eye) > 945 && Math.sin(heading) * eye[0] + Math.cos(heading) * eye[1] > 0)
        heading += Math.PI;
      pitch = b ? Math.min(0.65, Math.atan2(0.55 * b.heightM - 1.68, d)) : 0.065;
      if (b) {
        const tangent = Math.sign(near.seg.dx * dy - near.seg.dy * dx) || 1;
        const slide = (Math.min(d * 0.47, 5) * tangent) / near.seg.len;
        const shifted: Point = [eye[0] + near.seg.dx * slide, eye[1] + near.seg.dy * slide];
        if (dist(shifted) < 997 && !blocked(shifted)) {
          const s = closestStreet(shifted, true);
          if (s && Math.hypot(s.p[0] - shifted[0], s.p[1] - shifted[1]) < 1.5) {
            eye = s.p;
            seg = s.seg;
            heading = Math.atan2(point[0] - eye[0], point[1] - eye[1]);
            $('roadName').textContent = seg.road.name || 'HSR Layout';
          }
        }
      }
    }
    orient();
  }
  function pick(enable: boolean) {
    if (!enable) photoPick = false;
    $('hintText').textContent = photoPick
      ? 'Pick a location for Google Street View'
      : 'Pick a building, road or park path';
    $('photoMode').textContent = photoPick ? 'Use 3D walk' : 'Open photos instead';
    picking = enable;
    document.body.classList.toggle('picking', enable);
    $('street').classList.toggle('on', enable || active);
    $('hint').hidden = !enable;
    $('street').setAttribute('aria-pressed', String(enable || active));
  }
  $('photoMode').onclick = () => {
    photoPick = !photoPick;
    pick(true);
  };
  function leave() {
    const was = active;
    active = false;
    pick(false);
    if (!was) return;
    document.body.classList.remove('walking');
    $('streetPanel').hidden = $('steps').hidden = true;
    camera.near = 1;
    camera.fov = 41;
    camera.updateProjectionMatrix();
    toggle(false);
  }
  function click(x: number, y: number) {
    camera.updateMatrixWorld();
    ray.setFromCamera(new T.Vector2((2 * x) / innerWidth - 1, 1 - (2 * y) / innerHeight), camera);
    const hit = ray.intersectObject(cityMesh, false)[0];
    const ground = ray.ray.intersectPlane(floor, new T.Vector3());
    if (hit && (!ground || hit.distance < camera.position.distanceTo(ground))) {
      place([hit.point.x, -hit.point.z], triangleBuilding[hit.faceIndex!]);
      return;
    }
    if (ground && Math.hypot(ground.x, ground.z) <= 1002)
      place([ground.x, -ground.z], undefined, active);
  }
  let down: { id: number; x: number; y: number; h: number; p: number } | undefined;
  const fingers = new Set<number>();
  canvas.addEventListener('pointerdown', (e) => {
    fingers.add(e.pointerId);
    if (e.button !== 0 || fingers.size > 1) {
      down = undefined;
      return;
    }
    down = { id: e.pointerId, x: e.clientX, y: e.clientY, h: heading, p: pitch };
    if (active) canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!down || e.pointerId !== down.id || !active) return;
    heading = down.h - (e.clientX - down.x) * 0.0045;
    pitch = Math.max(-1.3, Math.min(1.3, down.p + (e.clientY - down.y) * 0.0045));
    orient();
  });
  canvas.addEventListener('pointerup', (e) => {
    fingers.delete(e.pointerId);
    if (down?.id === e.pointerId && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5)
      click(e.clientX, e.clientY);
    down = undefined;
  });
  canvas.addEventListener('pointercancel', (e) => {
    fingers.delete(e.pointerId);
    down = undefined;
  });
  function step(sign: number) {
    if (!active) return;
    const x = Math.sin(heading) * sign,
      y = Math.cos(heading) * sign;
    let best = 0,
      dest: Point | undefined;
    for (const s of segments) {
      const f = Math.max(0, Math.min(1, ((eye[0] - s.x) * s.dx + (eye[1] - s.y) * s.dy) / s.len ** 2));
      const a = s.x + s.dx * f,
        b = s.y + s.dy * f;
      if (Math.hypot(a - eye[0], b - eye[1]) > 1.2) continue;
      const dot = (s.dx * x + s.dy * y) / s.len;
      const amount = Math.min(1, Math.max(0, f + (Math.sign(dot) * 5) / s.len)) - f;
      const p: Point = [a + s.dx * amount, b + s.dy * amount];
      const score = Math.abs(dot) + Math.min(1, (Math.abs(amount) * s.len) / 5) * 0.2;
      if (Math.abs(amount) * s.len < 0.12 || score <= best || dist(p) > 997 || blocked(p)) continue;
      dest = p;
      best = score;
    }
    if (dest) place(dest, undefined, true);
  }
  $('prev').onclick = () => step(-1);
  $('next').onclick = () => step(1);
  $('back').onclick = leave;
  $('street').onclick = () => (active ? leave() : pick(!picking));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') leave();
    if (!active || e.target instanceof HTMLInputElement) return;
    if (['w', 'ArrowUp', 's', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      step(['w', 'ArrowUp'].includes(e.key) ? 1 : -1);
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      heading += e.key === 'ArrowLeft' ? -0.18 : 0.18;
      orient();
    }
  });
  return {
    get active() {
      return active;
    },
    get eye() {
      return eye;
    },
    leave,
    orient,
    place,
  };
}
