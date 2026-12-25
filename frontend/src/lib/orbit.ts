import * as THREE from 'three';

/**
 * Mouse movements of the 3D view, as changes of the camera position and the point it looks at.
 * (OrbitControls alone turns around a point on the view axis that comes closer with every zoom
 * towards the mouse, so after zooming the building swung out of the picture.)
 */
export interface View {
  position: THREE.Vector3;
  target: THREE.Vector3;
}
export interface Bounds {
  center: THREE.Vector3;
  radius: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const MIN_POLAR = 0.02;
const forward = (v: View) => v.target.clone().sub(v.position).normalize();

/** Turn the view around a fixed point: that point stays where it is on the screen. Angles in radians. */
export function turnAround(v: View, pivot: THREE.Vector3, yaw: number, pitch: number) {
  const back = v.position.clone().sub(v.target);
  const polar = Math.acos(THREE.MathUtils.clamp(back.y / back.length(), -1, 1));
  const next = THREE.MathUtils.clamp(polar + pitch, MIN_POLAR, Math.PI - MIN_POLAR); // never over the top
  const right = new THREE.Vector3().crossVectors(UP, back);
  const q = new THREE.Quaternion();
  if (right.lengthSq() > 1e-12) q.setFromAxisAngle(right.normalize(), next - polar);
  q.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, yaw));
  for (const p of [v.position, v.target]) p.sub(pivot).applyQuaternion(q).add(pivot);
}

/** Look in the same direction, with the target at the depth of the model: keeps panning and pinching at the model's scale. */
export function targetAtModel(v: View, b: Bounds) {
  const f = forward(v);
  const depth = b.center.clone().sub(v.position).dot(f);
  v.target.copy(v.position).addScaledVector(f, Math.max(depth, b.radius * 0.25, 0.2));
}

/**
 * Zoom by a factor (< 1 = closer). Closer: towards the point under the mouse (ray, at hitDistance), also
 * on through a wall into the room behind it. Away: straight back while the model returns to the middle.
 */
export function zoomBy(v: View, b: Bounds, factor: number, ray: THREE.Vector3, hitDistance: number | null) {
  const f = forward(v);
  const toCenter = b.center.clone().sub(v.position);
  const depth = Math.max(toCenter.dot(f), b.radius * 0.25);
  if (factor < 1) {
    const d = Math.max(hitDistance ?? depth, b.radius * 0.15);
    v.position.addScaledVector(ray, d * (1 - factor));
  } else {
    const aside = toCenter.addScaledVector(f, -toCenter.dot(f)); // how far the model is off the middle
    v.position.addScaledVector(f, -depth * (factor - 1)).addScaledVector(aside, Math.min((factor - 1) * 1.5, 1));
    const max = b.radius * 10;
    const off = v.position.clone().sub(b.center);
    if (off.length() > max) v.position.copy(b.center).add(off.setLength(max));
  }
  v.target.copy(v.position).add(f);
  targetAtModel(v, b);
}

/** Slide the picture by a distance on the screen (px); height and fov of the view in px and degrees. */
export function slide(v: View, dx: number, dy: number, height: number, fov: number) {
  const f = forward(v);
  const perPx = (2 * v.target.distanceTo(v.position) * Math.tan(THREE.MathUtils.degToRad(fov / 2))) / height;
  const right = new THREE.Vector3().crossVectors(f, UP).normalize();
  const up = new THREE.Vector3().crossVectors(right, f);
  const by = right.multiplyScalar(-dx * perPx).addScaledVector(up, dy * perPx);
  v.position.add(by);
  v.target.add(by);
}

/** Zoom factor of a wheel event: a mouse notch (100 px or 3 lines), a trackpad swipe, or a trackpad pinch (ctrlKey). */
export function wheelFactor(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }) {
  const px = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 6 : 1);
  return Math.exp(THREE.MathUtils.clamp(px, -150, 150) * 0.0014);
}
