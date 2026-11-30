import * as THREE from 'three';

// A small kit of reusable digestive-tract "track pieces" — straight runs,
// climbs, spirals, chicanes, loops — each taking just a start point and
// returning a point list that picks up exactly where it left off. A course
// is just an ordered list of these, chained end to end, the same way a
// racing game assembles a track from a handful of piece shapes instead of
// hand-placing every point of every level.

// Plain descending run with optional gentle sine wobble — the simple
// connector piece (mouth -> esophagus, chamber exit -> next tube, etc.)
// that doesn't need a forced climb or any real shape of its own.
export function buildStraight(start, { drop = 2, segments = 3, xAmp = 0, zAmp = 0, xFreq = 2, zFreq = 2 } = {}) {
  const points = [];
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const x = start.x + Math.sin(f * Math.PI * xFreq) * xAmp;
    const z = start.z + Math.cos(f * Math.PI * zFreq) * zAmp;
    const y = start.y - drop * f;
    points.push(new THREE.Vector3(x, y, z));
  }
  return points;
}

// A horizontal chicane: eases sideways by (dx, dz) while still dropping,
// race-track style — a lateral weave rather than a forced vertical climb.
export function buildBend(start, { dx = 2, dz = 0, drop = 1, segments = 6 } = {}) {
  const points = [];
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    const ease = 0.5 - 0.5 * Math.cos(f * Math.PI); // smooth S-ease, 0 -> 1
    const x = start.x + dx * ease;
    const z = start.z + dz * ease;
    const y = start.y - drop * f;
    points.push(new THREE.Vector3(x, y, z));
  }
  return points;
}

// A tube shaped as three deliberate zones: a short, gentle intro descent
// (just enough that the player sees the food start moving, without
// building real speed), then a real uphill climb, then the main descent
// to the exit. The climb is what guarantees the level needs a tilt: a
// smooth continuous sine hump was tried first, but a steep-enough intro
// descent builds enough momentum to coast straight over a hump via plain
// energy conservation — a real physics loophole, not a tuning nit. Hitting
// the climb from near-rest (because the intro barely accelerates it)
// closes that loophole while still giving the player a readable "it's
// moving, now it's stuck" beat instead of a dead stop at t=0.
export function buildClimb(
  start,
  { introDrop = 0.7, introFrac = 0.12, humpRise, humpFrac = 0.16, postDrop, segments = 28, xAmp = 1.1, zAmp = 0.9, xFreq = 3.1, zFreq = 2.3 } = {}
) {
  const points = [];
  const humpEnd = introFrac + humpFrac;
  for (let i = 0; i <= segments; i++) {
    const f = i / segments;
    let y;
    if (f <= introFrac) {
      y = start.y - introDrop * (introFrac > 0 ? f / introFrac : 1);
    } else if (f <= humpEnd) {
      y = start.y - introDrop + humpRise * ((f - introFrac) / humpFrac);
    } else {
      y = start.y - introDrop + humpRise - postDrop * ((f - humpEnd) / (1 - humpEnd));
    }
    const x = start.x + Math.sin(f * Math.PI * xFreq) * xAmp;
    const z = start.z + Math.cos(f * Math.PI * zFreq) * zAmp;
    points.push(new THREE.Vector3(x, y, z));
  }
  return points;
}

// A descending spiral, its pitch and radius sized off the tube's own
// radius so consecutive loops stay clearly separated even though the
// tract is rendered translucent from outside — the #1 thing that made
// early tight coils unreadable. `wobble` adds a gentle radius ripple for
// a more organic/exotic look without pulling loops close together.
export function buildCoil(start, tubeRadius, { turns, pointsPerTurn = 6, pitchMul = 4.2, radiusMul = 3.6, wobble = 0, taper = 1 } = {}) {
  const pitch = tubeRadius * pitchMul;
  const coilRadius = tubeRadius * radiusMul;
  const points = [];
  const total = turns * pointsPerTurn;
  for (let i = 0; i <= total; i++) {
    const f = i / total;
    const angle = f * turns * Math.PI * 2;
    const r = coilRadius * THREE.MathUtils.lerp(1, taper, f) * (1 + wobble * Math.sin(f * Math.PI * 3));
    const y = start.y - f * turns * pitch;
    points.push(new THREE.Vector3(start.x + Math.cos(angle) * r, y, start.z + Math.sin(angle) * r));
  }
  return { points, coilRadius, endY: points[points.length - 1].y };
}

// Rises above the start point, swings to the opposite side at the peak,
// then drops back past the start level — a loop-the-loop beat that forces
// a second, opposite tilt. Positions are relative to `start` (not the
// coil's absolute end point it originally grew out of), so this now works
// as a generic piece after any other piece rather than only after one
// specific coil.
export function buildRiseLoop(
  start,
  {
    dipDrop = 1.2,
    dipScale = 0.6,
    rise = 5.5,
    overshootX = -0.4,
    overshootZ = -0.4,
    overshootZOffset = 0.6,
    settleX = 0.4,
    settleRise = 2.5,
    settleZ = -0.3,
    midDrop = 3,
    finalDrop = 7,
  } = {}
) {
  return [
    start.clone(),
    new THREE.Vector3(start.x * dipScale, start.y - dipDrop, start.z * dipScale),
    new THREE.Vector3(start.x * overshootX, start.y + rise, start.z * overshootZ + overshootZOffset),
    new THREE.Vector3(settleX, start.y + settleRise, settleZ),
    new THREE.Vector3(0, start.y - midDrop, 0),
    new THREE.Vector3(0, start.y - finalDrop, 0),
  ];
}

// Every piece is called as (start, tubeRadius, params) here regardless of
// whether its own builder needs tubeRadius, so chainPieces can treat all
// pieces uniformly rather than special-casing the one (coil) that does.
const PIECES = {
  straight: (start, tubeRadius, params) => buildStraight(start, params),
  bend: (start, tubeRadius, params) => buildBend(start, params),
  climb: (start, tubeRadius, params) => buildClimb(start, params),
  riseLoop: (start, tubeRadius, params) => buildRiseLoop(start, params),
  coil: (start, tubeRadius, params) => buildCoil(start, tubeRadius, params).points,
};

// Chains a list of { type, params } piece specs into one continuous point
// list, each piece picking up exactly where the previous one ended. This
// is the "assemble the track from reusable pieces" entry point — a course
// builder just lists which pieces it wants, in what order, instead of
// hand-placing every control point.
export function chainPieces(start, tubeRadius, specs) {
  let cursor = start.clone();
  const points = [cursor.clone()];
  for (const { type, params } of specs) {
    const builder = PIECES[type];
    if (!builder) throw new Error(`Unknown track piece "${type}"`);
    const piecePoints = builder(cursor, tubeRadius, params ?? {});
    for (let i = 1; i < piecePoints.length; i++) points.push(piecePoints[i]);
    cursor = piecePoints[piecePoints.length - 1].clone();
  }
  return points;
}

// Unit tangent at the end of a point list — used to hand a chamber piece
// the direction the tube was already travelling when it arrives.
export function exitDir(points) {
  const a = points[points.length - 2];
  const b = points[points.length - 1];
  return b.clone().sub(a).normalize();
}

// Centers a new chamber directly "below" (along the previous piece's own
// exit direction) the point it connects to, so that point sits ON the new
// sphere's surface regardless of its radius — lets a chamber slot into a
// chain of pieces exactly like any other piece, just with a different
// (free-roam) gameplay mode once inside.
export function chamberLink(prevEnd, prevDir, radius) {
  const center = prevEnd.clone().addScaledVector(prevDir, radius);
  const entryDir = prevEnd.clone().sub(center).normalize();
  return { center, entryDir };
}

export function chamberExitPoint(center, valveDir, radius) {
  return center.clone().addScaledVector(valveDir, radius);
}

// Eight corners of the chamber's bounding cube, folded into whatever point
// list is being used to size/center a whole multi-piece course — a sphere
// has no "points" of its own, so this stands in for its footprint.
export function chamberBoundsProxies(center, radius) {
  return [1, -1].flatMap((s) =>
    [new THREE.Vector3(radius * s, 0, 0), new THREE.Vector3(0, radius * s, 0), new THREE.Vector3(0, 0, radius * s)].map((v) =>
      v.add(center)
    )
  );
}
