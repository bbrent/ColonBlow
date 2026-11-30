import * as THREE from 'three';
import { chainPieces } from './track.js';

export function recenterBy(points, offset) {
  return points.map((p) => p.clone().sub(offset));
}

export function boxCenter(points) {
  const box = new THREE.Box3().setFromPoints(points);
  const center = new THREE.Vector3();
  box.getCenter(center);
  return center;
}

function recenter(points) {
  const box = new THREE.Box3().setFromPoints(points);
  const center = new THREE.Vector3();
  box.getCenter(center);
  return points.map((p) => p.clone().sub(center));
}

export function boundsHeight(points) {
  const box = new THREE.Box3().setFromPoints(points);
  return box.max.y - box.min.y;
}

// Generates a digestive-tract path whose complexity scales with `level`,
// each one assembled from the reusable pieces in track.js:
//  0 = worm      -> short, mostly straight, one gentle climb
//  1 = frog/fish -> a chicane, then a bigger climb
//  2 = fox       -> full anatomical coil, with a genuine ascending colon (course-built, see course.js)
//  3 = bird      -> esophagus + crop + gizzard chambers + short intestine (course-built, see course.js)
//  4 = alien     -> spiral that loops back uphill before the exit
// Every level guarantees at least one stretch where local Y rises against
// the default orientation, so gravity alone can never solve it — the
// player always has to tilt the creature to get past that stretch.
// `tubeRadius` sizes the coil spacing so loops never crowd each other
// regardless of how tight or thin a given level's tract is.
export function generatePath(level = 0, tubeRadius = 1) {
  let points = [];

  if (level === 0) {
    points = chainPieces(new THREE.Vector3(0, 7, 0), tubeRadius, [
      { type: 'climb', params: { introDrop: 0.6, introFrac: 0.12, humpRise: 3.0, humpFrac: 0.16, postDrop: 6.5, xAmp: 0.4, zAmp: 0.3 } },
    ]);
  } else if (level === 1) {
    points = chainPieces(new THREE.Vector3(0, 7.5, 0), tubeRadius, [
      { type: 'bend', params: { dx: 1.2, dz: -0.8, drop: 0.8, segments: 5 } },
      { type: 'climb', params: { introDrop: 0.7, introFrac: 0.12, humpRise: 3.8, humpFrac: 0.16, postDrop: 8, xAmp: 0.6, zAmp: 0.5 } },
    ]);
  } else if (level === 2) {
    // lead-in: mouth -> esophagus -> stomach
    points.push(new THREE.Vector3(0, 7.5, 0));
    points.push(new THREE.Vector3(0.6, 5.5, -0.6));
    points.push(new THREE.Vector3(-0.6, 3.5, 0.6));
    points.push(new THREE.Vector3(1.2, 1.8, 0.9));
    points.push(new THREE.Vector3(0.8, 0, 0.2));

    const rest = chainPieces(points[points.length - 1], tubeRadius, [
      { type: 'coil', params: { turns: 4, pitchMul: 4.2, radiusMul: 3.4, taper: 0.8 } },
    ]);
    const coilEnd = rest[rest.length - 1];
    points.push(...rest.slice(1));

    // large intestine framed wide of the coil so it never overlaps it.
    // The ascending colon genuinely climbs back up from botY to topY —
    // real anatomy, and it's what forces a second tilt to get past.
    const coilRadius = tubeRadius * 3.4;
    const cx = coilRadius * 2.1;
    const topY = coilEnd.y + coilRadius * 1.1;
    const botY = coilEnd.y - coilRadius * 2.6;
    points.push(new THREE.Vector3(0.8, coilEnd.y - 0.5, 0.2));
    points.push(new THREE.Vector3(cx, botY, 0));
    points.push(new THREE.Vector3(cx, topY, 0));
    points.push(new THREE.Vector3(0, topY + cx * 0.15, 0));
    points.push(new THREE.Vector3(-cx, topY, 0));
    points.push(new THREE.Vector3(-cx, botY, 0));
    points.push(new THREE.Vector3(-cx * 0.5, botY - cx * 0.5, 1.2));
    points.push(new THREE.Vector3(0, botY - cx * 0.85, -0.6));
    points.push(new THREE.Vector3(0, botY - cx * 1.3, 0));
  } else if (level === 4) {
    // Alien: a wide, wobbly spiral that then loops back UP before the
    // final drop to the exit — exotic, impossible-looking anatomy that
    // also guarantees a second required tilt.
    points = chainPieces(new THREE.Vector3(0, 7, 0), tubeRadius, [
      { type: 'straight', params: { drop: 2, segments: 1 } },
      { type: 'coil', params: { turns: 6, pointsPerTurn: 6, pitchMul: 4.4, radiusMul: 4.2, wobble: 0.16, taper: 0.55 } },
      {
        type: 'riseLoop',
        params: {
          dipDrop: tubeRadius * 1.2,
          rise: tubeRadius * 5.5,
          settleRise: tubeRadius * 2.5,
          midDrop: tubeRadius * 3,
          finalDrop: tubeRadius * 7,
        },
      },
    ]);
  } else {
    // Levels 2 (fox) and 3 (bird) are always built as multi-segment
    // courses (see course.js + game.js's COURSE_BUILDERS) and never
    // reach this function in practice. This is just a defensive
    // fallback so an unexpected index still returns a valid path
    // instead of an empty one.
    points = chainPieces(new THREE.Vector3(0, 7, 0), tubeRadius, [
      { type: 'climb', params: { introDrop: 0.6, introFrac: 0.12, humpRise: 3.0, humpFrac: 0.16, postDrop: 6.5, xAmp: 0.4, zAmp: 0.3 } },
    ]);
  }

  const centered = recenter(points);
  const curve = new THREE.CatmullRomCurve3(centered, false, 'catmullrom', 0.5);
  return { curve, height: boundsHeight(points) };
}

export const LEVELS = [
  { name: 'Worm', tubeRadius: 0.5, timeLimit: 40, obstacles: 6, camZoom: 1.6 },
  { name: 'Frog', tubeRadius: 0.4, timeLimit: 55, obstacles: 10, camZoom: 1.5 },
  { name: 'Fox', tubeRadius: 0.34, timeLimit: 80, obstacles: 16, camZoom: 1.35 },
  { name: 'Bird', tubeRadius: 0.32, timeLimit: 100, obstacles: 14, camZoom: 1.3 },
  { name: 'Alien', tubeRadius: 0.3, timeLimit: 90, obstacles: 22, camZoom: 1.25 },
];
