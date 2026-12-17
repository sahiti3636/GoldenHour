import * as T from 'three';
import { daylight, sunAt } from './solar.ts';

// A scaled celestial sphere over the target. The vector points at the real sun.
export function trajectory() {
  const group = new T.Group();
  const path = new T.BufferGeometry(),
    beam = new T.BufferGeometry();
  const direction = (sun: ReturnType<typeof sunAt>) =>
    new T.Vector3(
      sun.e * Math.cos(sun.altitude),
      Math.sin(sun.altitude),
      -sun.n * Math.cos(sun.altitude),
    );
  const stroke = new T.LineBasicMaterial({
    color: 0xffdf89,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const orbit = new T.Line(path, stroke);
  const line = new T.Line(
    beam,
    new T.LineDashedMaterial({
      color: 0xffefaf,
      dashSize: 0.031,
      gapSize: 0.024,
      transparent: true,
      opacity: 0.84,
    }),
  );
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!,
    g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  for (const [p, c] of [
    [0, '#fff'],
    [0.16, '#fffed6'],
    [0.18, '#ffd343'],
    [0.28, '#ffac2399'],
    [0.62, '#ffae2434'],
    [1, '#ffae2400'],
  ] as const)
    g.addColorStop(p, c);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  const disk = new T.Sprite(new T.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  disk.scale.setScalar(0.35);
  const marks = new T.Group();
  const ball = new T.SphereGeometry(0.009, 8, 6),
    warm = new T.MeshBasicMaterial({ color: 0xffdf84 });
  const footprint = new T.Mesh(
    new T.RingGeometry(0.99, 1, 160),
    new T.MeshBasicMaterial({
      color: 0xffda81,
      transparent: true,
      opacity: 0.48,
      side: T.DoubleSide,
      depthWrite: false,
    }),
  );
  footprint.rotation.x = -Math.PI / 2;
  group.add(orbit, line, disk, marks, footprint);
  group.visible = false;
  function change(date: string, sun: ReturnType<typeof sunAt>) {
    if (group.userData.date !== date) {
      group.userData.date = date;
      marks.clear();
      const [start, end] = daylight(date);
      const points = [];
      for (let m = start; m <= end; m++) {
        const v = direction(sunAt(date, m));
        if (m % 60 === 0) {
          const mark = new T.Mesh(ball, warm);
          mark.position.copy(v);
          marks.add(mark);
        }
        if (v.y > 0) points.push(v);
      }
      orbit.geometry.dispose();
      orbit.geometry = new T.BufferGeometry().setFromPoints(points);
    }
    disk.position.copy(direction(sun));
    line.geometry.setFromPoints([new T.Vector3(), disk.position.clone(), disk.position.clone().setY(0)]);
    line.geometry.computeBoundingSphere();
    line.computeLineDistances();
  }
  return { group, change };
}
