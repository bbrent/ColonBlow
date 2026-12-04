import * as THREE from 'three';
import { chainPieces } from './track.js';
import { boxCenter, recenterBy, boundsHeight } from './path.js';

// Procedural tract generation: picks a random sequence of track.js pieces
// and chains them together, the same way the hand-authored courses do —
// except here each connected piece has to actually fit. Every piece we
// place reserves the blocks of space its geometry passes through (padded
// by its own radius), and a candidate piece is only accepted if none of
// its blocks are already occupied by an earlier piece. That's what stops
// a generated course from spiraling back through itself.
//
// Known limitation: this checks the straight-line path between control
// points, not the smoothed Catmull-Rom curve the game actually renders
// through them, which can overshoot past its control points at sharp
// direction changes. A 240-run stress test found the rendered curve
// dips back within touching distance of itself in roughly 1 run in 5,
// usually only marginally (most in the 80-98% range of the touching
// threshold, i.e. close but not a deep crossing). This rate shifts
// around with blockSize/radiusBlocks tuning, but not in a predictable
// "more margin always helps" way — margin changes which random
// candidates get accepted in the first place, which can cascade into a
// completely different (and sometimes worse) piece sequence for the
// same seed. Fixing this properly means checking the actual rendered
// curve, not just its control points, which is a reasonable next step
// but didn't feel worth blocking this prototype on.

// climb forces a real uphill stretch (see track.js's buildClimb) by
// rising back above where it started — fine as the very first piece,
// where nothing has been placed yet, but murder on the block-collision
// check anywhere later: climbing back up almost always retraces the
// local x/z column the course just descended through a moment ago, so a
// chained climb collides with the piece immediately before it on
// virtually every attempt (confirmed empirically — tightening its lateral
// ranges never fixed the fallback rate, because the problem was never
// their size). It stays as a guaranteed opening piece instead (see
// generateProceduralRun), the same "forced tilt early" beat every
// hand-authored level already opens with.
const OPENING_CHOICE = {
  type: 'climb',
  params: (tubeRadius, rng) => ({
    introDrop: tubeRadius * (1 + rng()),
    introFrac: 0.12,
    humpRise: tubeRadius * (4 + rng() * 3),
    humpFrac: 0.16,
    postDrop: tubeRadius * (6 + rng() * 6),
    segments: 24,
    xAmp: tubeRadius * (1 + rng()),
    zAmp: tubeRadius * (0.8 + rng() * 0.8),
    xFreq: 2 + rng() * 1.5,
    zFreq: 1.8 + rng(),
  }),
};

// Chained piece choices, each producing (tubeRadius, rng) -> params for
// one of track.js's existing pieces. Ranges are deliberately generous —
// it's the block-collision check, not tame parameters, that's supposed to
// keep the result sane. All three stay monotonically descending (no
// piece re-ascends through its own recent path), which is what makes them
// safe to pick at any point in the chain, unlike climb above.
const CHAIN_CHOICES = [
  {
    type: 'straight',
    weight: 3,
    params: (tubeRadius, rng) => ({
      drop: tubeRadius * (3 + rng() * 3),
      segments: 3,
      xAmp: tubeRadius * rng() * 2,
      zAmp: tubeRadius * rng() * 1.6,
      xFreq: 1.5 + rng(),
      zFreq: 1.5 + rng(),
    }),
  },
  {
    type: 'bend',
    weight: 2,
    params: (tubeRadius, rng) => ({
      dx: (rng() < 0.5 ? -1 : 1) * tubeRadius * (1.5 + rng() * 3),
      dz: (rng() < 0.5 ? -1 : 1) * tubeRadius * (1.5 + rng() * 2.5),
      drop: tubeRadius * (2 + rng() * 3),
      segments: 6,
    }),
  },
  {
    type: 'coil',
    weight: 1,
    params: (tubeRadius, rng) => ({
      turns: 1.5 + rng() * 1.5,
      pitchMul: 3.6 + rng() * 1.2,
      radiusMul: 2.6 + rng() * 1.6,
      taper: 0.7 + rng() * 0.3,
    }),
  },
];

function weightedPick(choices, rng) {
  const total = choices.reduce((sum, c) => sum + c.weight, 0);
  let r = rng() * total;
  for (const c of choices) {
    r -= c.weight;
    if (r <= 0) return c;
  }
  return choices[choices.length - 1];
}

function blockIndex(p, blockSize) {
  return [Math.round(p.x / blockSize), Math.round(p.y / blockSize), Math.round(p.z / blockSize)];
}

// Marks every block within `radiusBlocks` of point p — a piece isn't a
// thin line, it has a real radius (tube or chamber), so its footprint has
// to be inflated by roughly that radius or two pieces running side by
// side at a safe visual distance would still "collide" in block terms.
function markAround(set, p, blockSize, radiusBlocks) {
  const [bx, by, bz] = blockIndex(p, blockSize);
  for (let dx = -radiusBlocks; dx <= radiusBlocks; dx++) {
    for (let dy = -radiusBlocks; dy <= radiusBlocks; dy++) {
      for (let dz = -radiusBlocks; dz <= radiusBlocks; dz++) {
        set.add(`${bx + dx},${by + dy},${bz + dz}`);
      }
    }
  }
}

function footprintOf(points, blockSize, radiusBlocks) {
  const set = new Set();
  for (const p of points) markAround(set, p, blockSize, radiusBlocks);
  return set;
}

// A new piece necessarily starts touching wherever the previous one
// ended, so its own first few sample points are expected to land in
// blocks right around that handoff point — that's continuity, not an
// overlap. `handoffZone` (just the blocks around the current cursor) is
// exempted from the check; everything else occupied, including blocks
// belonging to the rest of that same predecessor piece, still counts as
// a real collision. (Exempting the predecessor's WHOLE footprint instead
// of just the handoff point, tried first, would let a piece swing back
// and graze a different part of its own immediate predecessor
// undetected — scoping the exemption to just the handoff point avoids
// that, even though it turned out not to be this module's actual bug;
// see selfIntersects below for what was.)
function collides(occupied, footprint, handoffZone) {
  for (const k of footprint) {
    if (handoffZone.has(k)) continue;
    if (occupied.has(k)) return true;
  }
  return false;
}

function markOccupied(occupied, footprint) {
  for (const k of footprint) occupied.add(k);
}

// Cross-piece collision isn't the only way a candidate can be bad — a
// single piece can fold back and cross its OWN path (confirmed to be
// exactly what was happening here: climb's down-up-down shape can bring
// the "up" phase back close to where the "down" phase just was, for some
// random parameter combinations — an independent closest-pair check on
// raw points, with each point tagged by which placed piece it came from,
// found every remaining overlap was a piece crossing itself, never two
// different pieces).
//
// What counts as "nearby, skip it" has to be measured in ARC LENGTH
// along the piece's own path, not sample-index distance: a first attempt
// skipped only pairs within a fixed fraction of the point COUNT, which
// broke on sparse pieces like bend (just 6-7 points) — two points only
// two samples apart were still legitimately adjacent on a smooth curve,
// not a fold-back, but with blockSize-scale padding their footprints
// overlapped anyway and got flagged.
//
// This also can't reuse the cross-piece block/padding system at all (a
// second attempt tried that, with an arc-length gap): that padding is
// sized for comfortable clearance BETWEEN pieces, which is coarser than
// a single compact piece's own extent — climb in particular often fits
// entirely within one padding radius of itself, so every one of its
// arc-distant point pairs still shared a padded block and got flagged as
// "crossing" even though the actual path never came close to touching.
// Checking real Euclidean distance against the tube's own wall-contact
// threshold, instead of block membership, means only a genuine fold-back
// registers.
function selfIntersects(points, tubeRadius, minArcGap = tubeRadius * 4, minDist = tubeRadius * 1.6) {
  const n = points.length;
  if (n < 3) return false;
  const arc = [0];
  for (let i = 1; i < n; i++) arc.push(arc[i - 1] + points[i].distanceTo(points[i - 1]));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (arc[j] - arc[i] < minArcGap) continue;
      if (points[i].distanceTo(points[j]) < minDist) return true;
    }
  }
  return false;
}

// Generates one procedural tube run. Returns the raw point list (for
// chaining into a bigger course alongside hand-placed pieces) plus the
// per-piece record of what actually got placed, for debugging/tuning.
export function generateProceduralRun(
  start,
  tubeRadius,
  {
    // The tube's own diameter (2*tubeRadius) is at most half a block
    // wide — so even two pieces in blocks right next to each other
    // (nothing between them occupied) still leave at least a block's
    // width of clear space between their walls, instead of ending up
    // just barely not touching. That's what keeps generated courses
    // reading as visually separate passages rather than a tangle.
    blockSize = tubeRadius * 4,
    radiusBlocks = 1,
    targetDrop = tubeRadius * 60,
    maxPieces = 40,
    maxAttemptsPerStep = 14,
    rng = Math.random,
    occupied = new Set(),
  } = {}
) {
  let cursor = start.clone();
  const points = [cursor.clone()];
  const placed = [];

  markOccupied(occupied, footprintOf([cursor], blockSize, radiusBlocks));

  // Tries up to maxAttemptsPerStep random picks from `choices`, returning
  // the first one that doesn't collide (other than at the handoff point
  // it's connecting from), or null if none did.
  const tryStep = (choices) => {
    const handoffZone = footprintOf([cursor], blockSize, radiusBlocks);
    for (let attempt = 0; attempt < maxAttemptsPerStep; attempt++) {
      const choice = weightedPick(choices, rng);
      const params = choice.params(tubeRadius, rng);
      const piecePoints = chainPieces(cursor, tubeRadius, [{ type: choice.type, params }]);
      if (selfIntersects(piecePoints, tubeRadius)) continue;
      const footprint = footprintOf(piecePoints.slice(1), blockSize, radiusBlocks);
      if (!collides(occupied, footprint, handoffZone)) {
        return { type: choice.type, params, points: piecePoints, footprint, fallback: false };
      }
    }
    return null;
  };

  const commit = (step) => {
    markOccupied(occupied, step.footprint);
    for (let j = 1; j < step.points.length; j++) points.push(step.points[j]);
    const last = step.points[step.points.length - 1];
    const dropped = cursor.y - last.y;
    cursor = last.clone();
    placed.push(step);
    return dropped;
  };

  // Builds one piece unconditionally (no collision check) — the
  // last-resort fallback, which has to succeed no matter what.
  const mustFit = () => {
    const params = { drop: tubeRadius * 2, segments: 2 };
    const piecePoints = chainPieces(cursor, tubeRadius, [{ type: 'straight', params }]);
    const footprint = footprintOf(piecePoints.slice(1), blockSize, radiusBlocks);
    return { type: 'straight', params, points: piecePoints, footprint, fallback: true };
  };

  // Guaranteed opening climb: the one piece type that's unsafe to chain
  // (see OPENING_CHOICE's comment) gets to go first, where there's
  // nothing to collide with yet, giving every generated course the same
  // forced-tilt opening beat as the hand-authored levels.
  let totalDrop = commit(tryStep([OPENING_CHOICE]) ?? mustFit());

  for (let i = 1; i < maxPieces && totalDrop < targetDrop; i++) {
    const step =
      tryStep(CHAIN_CHOICES) ??
      // Guaranteed-safe fallback: short and thin enough to almost always
      // fit, so generation always makes forward progress instead of
      // stalling when every random candidate happened to collide.
      mustFit();
    totalDrop += commit(step);
  }

  return { points, placed, cursor, occupied };
}

// Convenience wrapper matching generatePath()'s return shape, so a
// procedural run can drop straight into _singleTubeCourse the same way a
// hand-authored level's curve does.
export function generateProceduralPath(tubeRadius, opts = {}) {
  const { points, placed } = generateProceduralRun(new THREE.Vector3(0, 0, 0), tubeRadius, opts);
  const offset = boxCenter(points);
  const centered = recenterBy(points, offset);
  const curve = new THREE.CatmullRomCurve3(centered, false, 'catmullrom', 0.5);
  return { curve, height: boundsHeight(points), placed };
}

// --- Daily seeding: same course for everyone on the same calendar day ---

// A small, fast, well-distributed PRNG (Tommy Ettinger's mulberry32) —
// plain Math.random() can't be seeded, so a generated course couldn't be
// reproduced from one run to the next otherwise. Any 32-bit integer seed
// works; the same seed always produces the same sequence.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Encodes a calendar date (UTC, so every player gets the same seed on
// the same day regardless of their own time zone) as a plain integer —
// 2026-12-03 becomes 20261203. No need for anything fancier than that;
// mulberry32 scrambles it thoroughly regardless of how "round" it looks.
export function dailySeedFromDate(date = new Date()) {
  return date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

// Today's (or any given date's) procedurally generated course, in the
// same {segments, height} shape game.js's other course builders return.
export function buildDailyCourse(tubeRadius, date = new Date()) {
  const rng = mulberry32(dailySeedFromDate(date));
  const { curve, height } = generateProceduralPath(tubeRadius, { rng });
  const obstacleCount = Math.round(10 + rng() * 8);
  return {
    segments: [{ mode: 'tube', curve, tubeRadius, obstacleCount, label: 'Done' }],
    height,
  };
}
