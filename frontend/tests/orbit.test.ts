import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { slide, targetAtModel, turnAround, wheelFactor, zoomBy, type View } from '../src/lib/orbit';

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const bounds = { center: V(0, 1, 0), radius: 4 };
const start = (): View => ({ position: V(8, 6, 9), target: V(0, 1, 0) });
/** Where a point is on the screen (-1..1). */
const screen = (v: View, p: THREE.Vector3) => {
  const cam = new THREE.PerspectiveCamera(45, 1.5, 0.05, 500);
  cam.position.copy(v.position);
  cam.lookAt(v.target);
  cam.updateMatrixWorld();
  return p.clone().project(cam);
};
const rayTo = (v: View, p: THREE.Vector3) => p.clone().sub(v.position).normalize();

describe('3D view: turning and zooming', () => {
  it('keeps the grabbed point under the mouse while turning, also after zooming in', () => {
    const v = start();
    const corner = V(2, 2, 1.5);
    for (let i = 0; i < 12; i++) zoomBy(v, bounds, wheelFactor({ deltaY: -100, deltaMode: 0, ctrlKey: false }), rayTo(v, corner), corner.distanceTo(v.position));
    const before = screen(v, corner);
    for (let i = 0; i < 40; i++) turnAround(v, corner, 0.04, i % 2 ? 0.01 : -0.02);
    const after = screen(v, corner);
    expect(after.x).toBeCloseTo(before.x, 3);
    expect(after.y).toBeCloseTo(before.y, 3);
  });

  it('never turns over the top or under the bottom', () => {
    for (const pitch of [-10, 10]) {
      const v = start();
      turnAround(v, bounds.center, 0, pitch);
      const back = v.position.clone().sub(v.target).normalize();
      expect(Math.abs(back.y)).toBeLessThan(1);
      expect(Number.isFinite(back.x)).toBe(true);
    }
  });

  it('zooming closer keeps the point under the mouse in place and goes on through a wall', () => {
    const v = start();
    const p = V(2, 2, 1.5);
    const before = screen(v, p);
    zoomBy(v, bounds, 0.87, rayTo(v, p), p.distanceTo(v.position));
    expect(screen(v, p).x).toBeCloseTo(before.x, 3);
    const ray = rayTo(v, p);
    for (let i = 0; i < 60; i++) zoomBy(v, bounds, 0.87, ray, Math.max(p.clone().sub(v.position).dot(ray), 0));
    expect(p.clone().sub(v.position).dot(ray)).toBeLessThan(0); // the camera is behind the wall now
  });

  it('zooming away brings the model back to the middle and stops before it is lost', () => {
    const v = start();
    for (let i = 0; i < 15; i++) zoomBy(v, bounds, 0.87, rayTo(v, V(3, 0, 3)), 3);
    for (let i = 0; i < 80; i++) zoomBy(v, bounds, 1.15, V(0, 0, -1), null);
    const c = screen(v, bounds.center);
    expect(Math.abs(c.x)).toBeLessThan(0.02);
    expect(Math.abs(c.y)).toBeLessThan(0.02);
    expect(v.position.distanceTo(bounds.center)).toBeLessThanOrEqual(bounds.radius * 10 + 1e-6);
  });

  it('slides the model by as many pixels as the fingers', () => {
    const v = start();
    slide(v, 60, -45, 600, 45);
    const c = screen(v, bounds.center);
    expect(c.x * 450).toBeCloseTo(60, 0); // 900 x 600 px
    expect(c.y * 300).toBeCloseTo(45, 0);
  });

  it('puts the target back at the model without moving the picture', () => {
    const v = { position: V(8, 6, 9), target: V(8, 6, 9).add(V(-8, -5, -9).normalize().multiplyScalar(0.1)) };
    targetAtModel(v, bounds);
    expect(v.target.distanceTo(bounds.center)).toBeLessThan(0.01);
  });
});
