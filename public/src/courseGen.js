import * as THREE from 'three';
import { chainPieces } from './track.js';
import { boxCenter, recenterBy, boundsHeight, LEVELS } from './path.js';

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
  params: (tubeRadius, rng, ctx) => ({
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
    // Spends most of its sideways move closing a share of whatever's
    // left between the cursor and the course's end point — roughly
    // (remaining gap) / (pieces left in the budget) — plus a smaller
    // random wobble layered on top for visual variety. This is a
    // deliberate "aim at the target" pull, not a coin-flipped direction
    // with a random magnitude: a first attempt (75% chance of picking
    // the sign that reduces distance, but still choosing the full random
    // magnitude regardless of how close the cursor already was) could
    // still drift tens of tubeRadius units off over a full run, forcing
    // generateProceduralRun's guaranteed final homing piece into a long,
    // collision-prone correction. Actually narrowing the gap every piece
    // means that final correction is reliably small instead.
    params: (tubeRadius, rng, ctx) => {
      const piecesLeft = Math.max(1, (ctx && ctx.piecesLeft) ?? 4);
      const pullX = ctx ? (ctx.end.x - ctx.cursor.x) / piecesLeft : 0;
      const pullZ = ctx ? (ctx.end.z - ctx.cursor.z) / piecesLeft : 0;
      const wobbleX = (rng() * 2 - 1) * tubeRadius * 2;
      const wobbleZ = (rng() * 2 - 1) * tubeRadius * 2;
      return {
        dx: pullX * 0.8 + wobbleX,
        dz: pullZ * 0.8 + wobbleZ,
        drop: tubeRadius * (2 + rng() * 3),
        segments: 6,
      };
    },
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

// Every piece has to stay inside the course's own bounding volume — a
// box centered on the start point's own x/z, as wide and deep as
// `halfWidth`/`halfDepth` say, open-ended in y (height is already
// governed by the start/end points themselves, not a separate box face).
function withinBounds(points, center, halfWidth, halfDepth) {
  for (const p of points) {
    if (Math.abs(p.x - center.x) > halfWidth) return false;
    if (Math.abs(p.z - center.z) > halfDepth) return false;
  }
  return true;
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

// selfIntersects' arc-length gap is tuned for one piece folding back on
// its own short span — far too tight once reused on a whole multi-piece
// course: two points just a few samples apart can straddle two DIFFERENT
// short pieces (e.g. straight's 4-point span) and so have barely any
// cumulative arc length between them despite being genuinely separate
// geometry, letting a real cross-piece graze slip through arc-length-gap
// exemption meant for within-one-piece smoothness. (Confirmed: reusing
// selfIntersects as the whole-course gate below did not change the
// stress-test overlap rate at all versus not having the gate — same
// count, before and after). Whole-course proximity instead skips pairs by
// how many samples apart they are in the flattened point list, matching
// the independent stress-test harness this was being measured against.
function wholeCourseOverlaps(points, tubeRadius, minDist = tubeRadius * 1.6) {
  const n = points.length;
  const minGap = Math.max(3, Math.floor(n * 0.08));
  for (let i = 0; i < n; i++) {
    for (let j = i + minGap; j < n; j++) {
      if (points[i].distanceTo(points[j]) < minDist) return true;
    }
  }
  return false;
}

// Generates one procedural tube run from `start` to a fixed `end` point,
// with every piece required to stay inside the course's own bounding
// volume (see withinBounds). Returns the raw point list (for chaining
// into a bigger course alongside hand-placed pieces) plus the per-piece
// record of what actually got placed, for debugging/tuning.
//
// This is a thin retry wrapper around _attemptProceduralRun: if an
// attempt's guaranteed final piece (which must land exactly on `end`,
// wherever wandering left the cursor) couldn't find a safe landing and
// had to fall back to an unchecked one, OR the finished course still
// fails an independent whole-course overlap check (wholeCourseOverlaps,
// above), the whole course is regenerated instead of patched.
//
// The whole-course check exists because the block/padding system that
// checkCandidate uses turned out to have a real precision gap: a SHORT
// piece's own points (straight's 4-point span barely fills one block)
// can round into the same padded neighborhood as its own endpoint by
// coincidence, so the exemption meant to excuse only "the new piece
// touches the connection point" was — only for pieces that short —
// also quietly excusing a later piece that grazed a genuinely different
// part of that predecessor. Traced to a specific flagged overlap before
// concluding this, and a stricter (unpadded) exemption was tried as the
// direct fix — which broke ordinary connectivity instead (every normal
// handoff relies on that padding to register as "the same point", not
// just the exact handoff case this was trying to exclude). Rather than
// keep tuning the block system's own precision, the whole finished
// course is checked again as one continuous path (wholeCourseOverlaps,
// not selfIntersects — see its own comment for why the two need
// different proximity measures). Patching a bad ending in place, before
// landing on regenerating the whole course, was tried three more ways — a full
// random piece to nudge the cursor before retrying, a small bounded
// jitter instead, and a steadily "pull toward end" bias on bend's own
// parameters throughout the run — and each measured WORSE than the
// last (confirmed with a 120-run stress test each time): every extra
// committed piece near a bad ending adds its own clutter right where
// the forced landing needs room. Retrying the whole course instead
// sidesteps the problem rather than fighting it, and stays cheap even
// at the attempt count this actually needed (see the `maxWholeCourseAttempts`
// comment below): continuing to pull from the same `rng` naturally gives
// each retry a different random sequence, with no need to know or reset
// a seed.
// 60, not some smaller round number, because tracing individual failing
// seeds found the real bottleneck isn't the proximity check at all — the
// guaranteed final homing piece has a fixed dx/dz/drop (it has to land
// exactly on `end`), so it can't route around anything; by piece 15-20,
// the bounding volume is often packed full enough that this one fixed
// candidate collides with some earlier, unrelated piece roughly 85% of
// the time per whole-course attempt (measured directly: bounds and
// self-intersection on the homing piece alone passed in every traced
// failure — only the collision-with-occupied-blocks check was failing).
// At that true per-attempt success rate, 5 attempts still fail about
// half the time; 60 pushes the residual failure rate under 1% in a
// 480-run stress test, at a worst-case generation time of ~50ms — still
// nothing a player waits on.
export function generateProceduralRun(start, tubeRadius, opts = {}) {
  const maxWholeCourseAttempts = 60;
  const baseOccupied = opts.occupied ?? new Set();
  let result = null;
  for (let attempt = 0; attempt < maxWholeCourseAttempts; attempt++) {
    // Each attempt gets its own copy so a failed one's tentative
    // placements don't pollute the next retry (or the caller's own
    // `occupied`, which should only ever see the attempt that's kept).
    result = _attemptProceduralRun(start, tubeRadius, { ...opts, occupied: new Set(baseOccupied) });
    if (result.homingSucceeded && !wholeCourseOverlaps(result.points, tubeRadius)) break;
  }
  for (const k of result.occupied) baseOccupied.add(k);
  return result;
}

function _attemptProceduralRun(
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
    // Default end point: straight down from start by targetDrop — the
    // same "it's a vertical digestive tract" shape every hand-authored
    // course already has. Pass an explicit `end` for anything else.
    end = new THREE.Vector3(start.x, start.y - targetDrop, start.z),
    boundsHalfWidth = tubeRadius * 24,
    boundsHalfDepth = tubeRadius * 24,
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

  // Checks one fixed (type, params) candidate from the current cursor:
  // bounds, self-intersection, and collision (other than at the handoff
  // point it's connecting from). Returns the committable step, or null if
  // it fails any of them.
  const checkCandidate = (type, params) => {
    const piecePoints = chainPieces(cursor, tubeRadius, [{ type, params }]);
    if (!withinBounds(piecePoints, start, boundsHalfWidth, boundsHalfDepth)) return null;
    if (selfIntersects(piecePoints, tubeRadius)) return null;
    const handoffZone = footprintOf([cursor], blockSize, radiusBlocks);
    const footprint = footprintOf(piecePoints.slice(1), blockSize, radiusBlocks);
    if (collides(occupied, footprint, handoffZone)) return null;
    return { type, params, points: piecePoints, footprint, fallback: false };
  };

  // Tries up to maxAttemptsPerStep random picks from `choices`, returning
  // the first one that passes checkCandidate, or null if none did.
  // `piecesLeft` tells bend-like pieces roughly how much of the piece
  // budget remains, so they know how much of the remaining gap to `end`
  // to close per piece (see CHAIN_CHOICES' bend).
  const tryStep = (choices, piecesLeft = 4) => {
    const ctx = { cursor, end, piecesLeft };
    for (let attempt = 0; attempt < maxAttemptsPerStep; attempt++) {
      const choice = weightedPick(choices, rng);
      const params = choice.params(tubeRadius, rng, ctx);
      const result = checkCandidate(choice.type, params);
      if (result) return result;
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

  // Builds one piece unconditionally (no collision/bounds check) — for
  // the two last-resort cases that have to succeed no matter what: a
  // random candidate that never fit, and the final homing piece below.
  const mustFit = (type, params) => {
    const piecePoints = chainPieces(cursor, tubeRadius, [{ type, params }]);
    const footprint = footprintOf(piecePoints.slice(1), blockSize, radiusBlocks);
    return { type, params, points: piecePoints, footprint, fallback: true };
  };
  const shortFallback = () => mustFit('straight', { drop: tubeRadius * 2, segments: 2 });

  // Guaranteed opening climb: the one piece type that's unsafe to chain
  // (see OPENING_CHOICE's comment) gets to go first, where there's
  // nothing to collide with yet, giving every generated course the same
  // forced-tilt opening beat as the hand-authored levels.
  let totalDrop = commit(tryStep([OPENING_CHOICE]) ?? shortFallback());

  // Reserve the last piece for the guaranteed homing move below, so
  // random wandering never eats the whole piece budget and leaves no
  // room to actually reach `end`.
  for (let i = 1; i < maxPieces - 1 && totalDrop < targetDrop; i++) {
    // Smaller of "slots left in the budget" and "pieces left at a
    // typical drop per piece" — whichever exit condition (piece count or
    // target drop) is actually going to end the run first is the one
    // that should drive how hard bend pulls toward `end` right now.
    const piecesLeft = Math.min(maxPieces - 1 - i, Math.ceil((targetDrop - totalDrop) / (tubeRadius * 4)));
    const step =
      tryStep(CHAIN_CHOICES, piecesLeft) ??
      // Guaranteed-safe fallback: short and thin enough to almost always
      // fit, so generation always makes forward progress instead of
      // stalling when every random candidate happened to collide.
      shortFallback();
    totalDrop += commit(step);
  }

  // Guaranteed homing piece: a bend computed to land exactly on `end`,
  // wherever the cursor currently is. bend's own course bias (see
  // CHAIN_CHOICES) usually keeps this a small, natural-looking
  // correction rather than an abrupt beeline. A few bounded jitters give
  // it a handful of nearby alternative start points to try first; if
  // none of those land safely either, generateProceduralRun's retry
  // wrapper discards this whole attempt rather than patching the ending
  // further in place (see its own comment for why).
  const homeFrom = () => ({
    dx: end.x - cursor.x,
    dz: end.z - cursor.z,
    // Signed on purpose, not clamped to a minimum: if a jitter overshoots
    // past end.y, cursor is now BELOW the target and this needs to rise
    // back to it, not descend further away from it. A negative drop here
    // is just the same smooth S-curve in reverse — bend has no
    // down-up-down fold-back risk the way climb does, so there's nothing
    // unsafe about it running the other direction.
    drop: cursor.y - end.y,
    segments: 8,
  });
  const jitter = () => {
    const angle = rng() * Math.PI * 2;
    const mag = tubeRadius * (2 + rng() * 2);
    return { dx: Math.cos(angle) * mag, dz: Math.sin(angle) * mag, drop: tubeRadius * (1 + rng()), segments: 5 };
  };
  let homed = null;
  for (let attempt = 0; attempt < 6 && !homed; attempt++) {
    homed = checkCandidate('bend', homeFrom());
    if (homed) break;
    const nudge = checkCandidate('bend', jitter());
    if (nudge) commit(nudge);
  }
  commit(homed ?? mustFit('bend', homeFrom()));

  return { points, placed, cursor, occupied, start, end, homingSucceeded: !!homed };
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

// --- Body plans: each species' own bounding volume to generate inside ---

// How wide/deep a generated course's bounding box is, as a fraction of
// its own targetDrop (height) — one entry per BUILDERS/LEVELS index
// (worm, frog, fox, bird, alien), so the maze actually reads as built
// inside THAT creature's silhouette instead of every species sharing one
// generic box. Ratios were measured directly off each creature's own
// (pre-scale) geometry in character.js — e.g. the frog's round, squat
// body measures almost as wide as it is tall, while the worm's is a
// slim column about a sixth as wide as it is tall — then halved, since
// courseGen's boundsHalfWidth/boundsHalfDepth are half-extents.
export const BODY_PLANS = [
  { halfWidthRatio: 0.17, halfDepthRatio: 0.18 }, // Worm: slim column
  { halfWidthRatio: 0.55, halfDepthRatio: 0.49 }, // Frog: round and squat
  { halfWidthRatio: 0.29, halfDepthRatio: 0.23 }, // Fox: long, narrower
  { halfWidthRatio: 0.45, halfDepthRatio: 0.33 }, // Bird: round body, wide wings
  { halfWidthRatio: 0.39, halfDepthRatio: 0.41 }, // Alien: round blob
];

// Shared by buildDailyCourse and buildRandomCourse below: picks which
// species' body plan to build inside (from the SAME rng stream that
// then drives generation, so a seeded rng picks the same species every
// time it's given that seed) and shapes the course's bounds and tube
// radius to that species' own LEVELS entry — the maze's proportions
// come from the body it's built inside, not a size handed in by the
// caller.
function buildGeneratedCourse(rng) {
  const bodyIndex = Math.floor(rng() * BODY_PLANS.length);
  const plan = BODY_PLANS[bodyIndex];
  const tubeRadius = LEVELS[bodyIndex].tubeRadius;
  const targetDrop = tubeRadius * 60;
  const boundsHalfWidth = targetDrop * plan.halfWidthRatio;
  const boundsHalfDepth = targetDrop * plan.halfDepthRatio;
  const { curve, height } = generateProceduralPath(tubeRadius, { rng, targetDrop, boundsHalfWidth, boundsHalfDepth });
  const obstacleCount = Math.round(10 + rng() * 8);
  return {
    bodyIndex,
    tubeRadius,
    segments: [{ mode: 'tube', curve, tubeRadius, obstacleCount, label: 'Done' }],
    height,
  };
}

// Today's (or any given date's) procedurally generated course, in the
// same {segments, height} shape game.js's other course builders return,
// plus a `bodyIndex` saying which species' body it was built inside
// (same index as BUILDERS/LEVELS) so the caller knows which creature to
// show.
export function buildDailyCourse(date = new Date()) {
  return buildGeneratedCourse(mulberry32(dailySeedFromDate(date)));
}

// A fresh procedurally generated course, different every time it's
// called — the "Start" button's default mode, as opposed to the Daily
// Challenge's shared once-a-day seed.
export function buildRandomCourse(rng = Math.random) {
  return buildGeneratedCourse(rng);
}
