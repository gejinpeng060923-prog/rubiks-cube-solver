// Rubik's cube solver for make.fun's rubiks-cube-solver-01 (program/v1).
//
// A two-phase (Kociemba) solver written from scratch. It reads every
// <input>/<id>/cube.txt (54 facelets, Kociemba order U R F D L B), and writes
// <output>/<id>/solution.txt with a half-turn-metric move string.
//
// The search is driven by a fixed node budget, never by the clock, so two
// runs on the same input write the same bytes. All tables are generated at
// startup; nothing is read from disk besides the input cubes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie cube. Corners: URF UFL ULB UBR DFR DLF DBL DRB. Edges: UR UF UL UB
// DR DF DL DB FR FL BL BR. A move number is face * 3 + power, faces in the
// order U R F D L B, power 0 = quarter clockwise, 1 = half, 2 = counter.
// ---------------------------------------------------------------------------

type Cubie = {
  cp: Int32Array; // corner permutation
  co: Int32Array; // corner orientation (0..2)
  ep: Int32Array; // edge permutation
  eo: Int32Array; // edge orientation (0..1)
};

function solvedCubie(): Cubie {
  return {
    cp: new Int32Array([0, 1, 2, 3, 4, 5, 6, 7]),
    co: new Int32Array(8),
    ep: new Int32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    eo: new Int32Array(12),
  };
}

// The six clockwise quarter turns as cubie permutations/orientation deltas.
const BASIC: Cubie[] = [
  { // U
    cp: new Int32Array([3, 0, 1, 2, 4, 5, 6, 7]), co: new Int32Array(8),
    ep: new Int32Array([3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11]), eo: new Int32Array(12),
  },
  { // R
    cp: new Int32Array([4, 1, 2, 0, 7, 5, 6, 3]), co: new Int32Array([2, 0, 0, 1, 1, 0, 0, 2]),
    ep: new Int32Array([8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0]), eo: new Int32Array(12),
  },
  { // F
    cp: new Int32Array([1, 5, 2, 3, 0, 4, 6, 7]), co: new Int32Array([1, 2, 0, 0, 2, 1, 0, 0]),
    ep: new Int32Array([0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11]), eo: new Int32Array([0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]),
  },
  { // D
    cp: new Int32Array([0, 1, 2, 3, 5, 6, 7, 4]), co: new Int32Array(8),
    ep: new Int32Array([0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11]), eo: new Int32Array(12),
  },
  { // L
    cp: new Int32Array([0, 2, 6, 3, 4, 1, 5, 7]), co: new Int32Array([0, 1, 2, 0, 0, 2, 1, 0]),
    ep: new Int32Array([0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11]), eo: new Int32Array(12),
  },
  { // B
    cp: new Int32Array([0, 1, 3, 7, 4, 5, 2, 6]), co: new Int32Array([0, 0, 1, 2, 0, 0, 2, 1]),
    ep: new Int32Array([0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7]), eo: new Int32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]),
  },
];

/** c = c followed by m (m applied after c), in place. */
function multiplyInPlace(c: Cubie, m: Cubie): void {
  const cp = new Int32Array(8);
  const co = new Int32Array(8);
  const ep = new Int32Array(12);
  const eo = new Int32Array(12);
  for (let i = 0; i < 8; i++) {
    const f = m.cp[i];
    cp[i] = c.cp[f];
    co[i] = (c.co[f] + m.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    const f = m.ep[i];
    ep[i] = c.ep[f];
    eo[i] = (c.eo[f] + m.eo[i]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// MOVES[m] for m in 0..17 (face * 3 + power).
const MOVES: Cubie[] = [];
for (let f = 0; f < 6; f++) {
  const q = cloneCubie(BASIC[f]);
  const h = cloneCubie(q); multiplyInPlace(h, BASIC[f]);
  const t = cloneCubie(h); multiplyInPlace(t, BASIC[f]);
  MOVES.push(q, h, t);
}

function applyMoveInPlace(c: Cubie, m: number): void {
  multiplyInPlace(c, MOVES[m]);
}

/** The inverse cube: solving it and reversing/inverting the solution solves the original. */
function inverseCubie(c: Cubie): Cubie {
  const r = solvedCubie();
  for (let i = 0; i < 8; i++) {
    r.cp[c.cp[i]] = i;
    r.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    r.ep[c.ep[i]] = i;
    r.eo[c.ep[i]] = c.eo[i];
  }
  return r;
}

function invertMove(m: number): number {
  const p = m % 3;
  return m - p + (p === 1 ? 1 : 2 - p);
}

// ---------------------------------------------------------------------------
// Facelets -> cubie. Facelet index = 9 * face + (n - 1), faces U R F D L B.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const fi = (face: string, n: number): number => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET: number[][] = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubieToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

function faceletsToCubie(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubieToFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates.
// ---------------------------------------------------------------------------

const Cnk: number[][] = [];
for (let n = 0; n <= 12; n++) {
  Cnk.push([]);
  for (let k = 0; k <= 12; k++) Cnk[n].push(k === 0 ? 1 : n === 0 ? 0 : Cnk[n - 1][k - 1] + Cnk[n - 1][k]);
}

function getTwist(c: Cubie): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = 3 * t + c.co[i];
  return t;
}
function setTwist(c: Cubie, t: number): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
}
function getFlip(c: Cubie): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = 2 * f + c.eo[i];
  return f;
}
function setFlip(c: Cubie, f: number): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; sum += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = (2 - (sum % 2)) % 2;
}
/** Position coordinate of the four slice edges (values 8..11): 0..494. Solved = 494. */
function getSlice(c: Cubie): number {
  const pos: number[] = [];
  for (let j = 0; j < 12; j++) if (c.ep[j] >= 8) pos.push(j);
  let s = 0;
  for (let i = 0; i < 4; i++) s += Cnk[pos[i]][i + 1];
  return s;
}
function setSlice(c: Cubie, s: number): void {
  const pos = [0, 0, 0, 0];
  let rem = s;
  for (let i = 3; i >= 0; i--) {
    let p = i;
    while (Cnk[p + 1][i + 1] <= rem) p++;
    pos[i] = p;
    rem -= Cnk[p][i + 1];
  }
  const isSlicePos = new Array<boolean>(12).fill(false);
  for (const p of pos) isSlicePos[p] = true;
  let se = 8;
  let ne = 0;
  for (let j = 0; j < 12; j++) c.ep[j] = isSlicePos[j] ? se++ : ne++;
}
function permRank(p: ArrayLike<number>, n: number): number {
  let rank = 0;
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) cnt++;
    rank = rank * (n - i) + cnt;
  }
  return rank;
}
function permUnrank(rank: number, n: number, offset: number): Int32Array {
  const avail: number[] = [];
  for (let i = 0; i < n; i++) avail.push(offset + i);
  const out = new Int32Array(n);
  let r = rank;
  for (let i = 0; i < n; i++) {
    const f = factorial(n - 1 - i);
    const idx = (r / f) | 0;
    r -= idx * f;
    out[i] = avail.splice(idx, 1)[0];
  }
  return out;
}
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function factorial(n: number): number { return FACT[n]; }

function getCornerPerm(c: Cubie): number { return permRank(c.cp, 8); }
function getUDEdgePerm(c: Cubie): number { return permRank(c.ep.subarray(0, 8), 8); }
function getSlicePerm(c: Cubie): number {
  const q = [c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8];
  return permRank(q, 4);
}

// ---------------------------------------------------------------------------
// Move tables and pruning tables (all generated at startup).
// ---------------------------------------------------------------------------

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_PERM = 40320;
const N_SLICEPERM = 24;
const SLICE_GOAL = 494; // getSlice of the solved cube
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2

let twistMove: Uint16Array;
let flipMove: Uint16Array;
let sliceMove: Uint16Array;
let cornerPermMove: Uint16Array; // [perm * 10 + k]
let edgePermMove: Uint16Array;
let slicePermMove: Uint16Array;
let pruneP1Twist: Uint8Array; // [slice * N_TWIST + twist]
let pruneP1Flip: Uint8Array; // [slice * N_FLIP + flip]
let pruneP1TwistFlip: Uint8Array; // [twist * N_FLIP + flip] — strongest phase-1 table
let pruneP2Corner: Uint8Array; // [cornerPerm * N_SLICEPERM + slicePerm]
let pruneP2Edge: Uint8Array; // [edgePerm * N_SLICEPERM + slicePerm]

function buildMoveTables(): void {
  const tmp = solvedCubie();
  twistMove = new Uint16Array(N_TWIST * 18);
  for (let t = 0; t < N_TWIST; t++) {
    const base = solvedCubie(); setTwist(base, t);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMoveInPlace(c, m);
      twistMove[t * 18 + m] = getTwist(c);
    }
  }
  flipMove = new Uint16Array(N_FLIP * 18);
  for (let f = 0; f < N_FLIP; f++) {
    const base = solvedCubie(); setFlip(base, f);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMoveInPlace(c, m);
      flipMove[f * 18 + m] = getFlip(c);
    }
  }
  sliceMove = new Uint16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) {
    const base = solvedCubie(); setSlice(base, s);
    for (let m = 0; m < 18; m++) {
      const c = cloneCubie(base); applyMoveInPlace(c, m);
      sliceMove[s * 18 + m] = getSlice(c);
    }
  }
  cornerPermMove = new Uint16Array(N_PERM * 10);
  edgePermMove = new Uint16Array(N_PERM * 10);
  slicePermMove = new Uint16Array(N_SLICEPERM * 10);
  for (let p = 0; p < N_PERM; p++) {
    const baseC = solvedCubie(); baseC.cp = permUnrank(p, 8, 0);
    const baseE = solvedCubie(); baseE.ep.set(permUnrank(p, 8, 0)); // UD edges permuted, slice edges home
    for (let k = 0; k < 10; k++) {
      const m = P2_MOVES[k];
      const cc = cloneCubie(baseC); applyMoveInPlace(cc, m);
      cornerPermMove[p * 10 + k] = getCornerPerm(cc);
      const ce = cloneCubie(baseE); applyMoveInPlace(ce, m);
      edgePermMove[p * 10 + k] = getUDEdgePerm(ce);
    }
  }
  for (let p = 0; p < N_SLICEPERM; p++) {
    const base = solvedCubie();
    base.ep.set(permUnrank(p, 4, 8), 8);
    for (let k = 0; k < 10; k++) {
      const c = cloneCubie(base); applyMoveInPlace(c, P2_MOVES[k]);
      slicePermMove[p * 10 + k] = getSlicePerm(c);
    }
  }
  void tmp;
}

/** Breadth-first fill of a pruning table over pairs (a, b). */
function buildPruning(
  nA: number, nB: number,
  moveA: Uint16Array, moveB: Uint16Array,
  moves: number[], strideA: number, strideB: number,
  startA: number, startB: number,
): Uint8Array {
  const table = new Uint8Array(nA * nB).fill(0xff);
  const queue = new Int32Array(nA * nB);
  let head = 0;
  let tail = 0;
  const start = startA * nB + startB;
  table[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / nB) | 0;
    const b = cur - a * nB;
    const d = table[cur] + 1;
    const aBase = a * strideA;
    const bBase = b * strideB;
    for (let k = 0; k < moves.length; k++) {
      const m = moves[k];
      const na = moveA[aBase + m];
      const nb = moveB[bBase + m];
      const nIdx = na * nB + nb;
      if (table[nIdx] === 0xff) {
        table[nIdx] = d;
        queue[tail++] = nIdx;
      }
    }
  }
  return table;
}

function buildPruningTables(): void {
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  pruneP1Twist = buildPruning(N_SLICE, N_TWIST, sliceMove, twistMove, all, 18, 18, SLICE_GOAL, 0);
  pruneP1Flip = buildPruning(N_SLICE, N_FLIP, sliceMove, flipMove, all, 18, 18, SLICE_GOAL, 0);
  pruneP1TwistFlip = buildPruning(N_TWIST, N_FLIP, twistMove, flipMove, all, 18, 18, 0, 0);
  // Phase-2 tables are indexed [perm * 24 + slicePerm]; moves are P2 indices 0..9.
  const p2idx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  pruneP2Corner = buildPruning(N_PERM, N_SLICEPERM, cornerPermMove, slicePermMove, p2idx, 10, 10, 0, 0);
  pruneP2Edge = buildPruning(N_PERM, N_SLICEPERM, edgePermMove, slicePermMove, p2idx, 10, 10, 0, 0);
}

function initTables(): void {
  buildMoveTables();
  buildPruningTables();
}

// ---------------------------------------------------------------------------
// Search. A shared node counter enforces a deterministic work budget:
// `aborted` is set when the budget runs out mid-search.
// ---------------------------------------------------------------------------

let nodeCount = 0;
let nodeBudget = 0;
let aborted = false;

const p1MovesStack = new Int32Array(32);
const p2MovesStack = new Int32Array(32);

/** Phase-2 IDA*: returns the number of phase-2 moves, or -1. Moves land in p2MovesStack from `pos`. */
function phase2Search(cornPerm: number, edgePerm: number, slicePerm: number, depth: number, lastFace: number, pos: number): number {
  if (aborted) return -1;
  if (++nodeCount > nodeBudget) { aborted = true; return -1; }
  if (depth === 0) return cornPerm === 0 && edgePerm === 0 && slicePerm === 0 ? 0 : -1;
  const h = Math.max(
    pruneP2Corner[cornPerm * N_SLICEPERM + slicePerm],
    pruneP2Edge[edgePerm * N_SLICEPERM + slicePerm],
  );
  if (h > depth) return -1;
  if (h === 0) return 0; // both tables are exact distances: h 0 means the goal state
  for (let k = 0; k < 10; k++) {
    const m = P2_MOVES[k];
    const face = (m / 3) | 0;
    if (face === lastFace || face === lastFace - 3) continue;
    const r = phase2Search(
      cornerPermMove[cornPerm * 10 + k],
      edgePermMove[edgePerm * 10 + k],
      slicePermMove[slicePerm * 10 + k],
      depth - 1, face, pos + 1,
    );
    if (r >= 0) {
      p2MovesStack[pos] = m;
      return r + 1;
    }
    if (aborted) return -1;
  }
  return -1;
}

/**
 * Phase-1 DFS to exactly `depth` moves ending in phase-1 goal coordinates.
 * At each goal node, tries to finish with phase 2 within `maxTotal` moves.
 * Returns total solution length, or -1; the solution is in p1MovesStack/p2MovesStack.
 */
function phase1Search(
  orig: Cubie, twist: number, flip: number, slice: number,
  depth: number, maxTotal: number, lastFace: number, used: number,
): number {
  if (aborted) return -1;
  if (++nodeCount > nodeBudget) { aborted = true; return -1; }
  const h = Math.max(
    pruneP1Twist[slice * N_TWIST + twist],
    pruneP1Flip[slice * N_FLIP + flip],
    pruneP1TwistFlip[twist * N_FLIP + flip],
  );
  if (h > depth) return -1;
  if (depth === 0) {
    // h === 0 here, i.e. twist = flip = 0 and slice = SLICE_GOAL: rebuild the
    // cubie state by replaying the move stack (rare, so the cost is fine).
    const cube = cloneCubie(orig);
    for (let i = 0; i < used; i++) applyMoveInPlace(cube, p1MovesStack[i]);
    const cornPerm = getCornerPerm(cube);
    const edgePerm = getUDEdgePerm(cube);
    const slicePerm = getSlicePerm(cube);
    const lb2 = Math.max(
      pruneP2Corner[cornPerm * N_SLICEPERM + slicePerm],
      pruneP2Edge[edgePerm * N_SLICEPERM + slicePerm],
    );
    if (used + lb2 > maxTotal) return -1;
    const r = phase2Search(cornPerm, edgePerm, slicePerm, maxTotal - used, lastFace, 0);
    return r >= 0 ? used + r : -1;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace || face === lastFace - 3) continue;
    p1MovesStack[used] = m;
    const r = phase1Search(
      orig,
      twistMove[twist * 18 + m],
      flipMove[flip * 18 + m],
      sliceMove[slice * 18 + m],
      depth - 1, maxTotal, face, used + 1,
    );
    if (r >= 0) return r;
    if (aborted) return -1;
  }
  return -1;
}

/** One full attempt: a solution of at most maxTotal moves, or null. Sets `aborted` if budget ran out. */
function attempt(cubeIn: Cubie, maxTotal: number): number[] | null {
  const twist0 = getTwist(cubeIn);
  const flip0 = getFlip(cubeIn);
  const slice0 = getSlice(cubeIn);
  for (let d1 = 0; d1 <= maxTotal; d1++) {
    const total = phase1Search(cubeIn, twist0, flip0, slice0, d1, maxTotal, -1, 0);
    if (aborted) return null;
    if (total >= 0) {
      const sol: number[] = [];
      for (let i = 0; i < d1; i++) sol.push(p1MovesStack[i]);
      for (let i = 0; i < total - d1; i++) sol.push(p2MovesStack[i]);
      return sol;
    }
  }
  return null;
}

/**
 * A search frame for one instance: a cubie (possibly a rotated view or the
 * inverse of one) plus the mapping that turns a solution of that cubie back
 * into a solution of the original cube.
 */
type Variant = { cube: Cubie; toOriginal: (sol: number[]) => number[] };

function buildVariants(facelets: string): Variant[] {
  const base = faceletsToCubie(facelets);
  if (base === null) return [];
  const variants: Variant[] = [];
  const views: ({ perm: number[]; faceMap: number[] } | null)[] = [null, ROT_X, ROT_Z];
  for (const rot of views) {
    let cube = base;
    let viewMap = (sol: number[]): number[] => sol;
    if (rot !== null) {
      const rc = faceletsToCubie(rotateFacelets(facelets, rot.perm));
      if (rc === null) continue;
      cube = rc;
      const invFace = new Array<number>(6);
      for (let f = 0; f < 6; f++) invFace[rot.faceMap[f]] = f;
      viewMap = (sol) => sol.map((m) => invFace[(m / 3) | 0] * 3 + (m % 3));
    }
    variants.push({ cube, toOriginal: viewMap });
    variants.push({
      cube: inverseCubie(cube),
      toOriginal: (sol) => viewMap(sol.slice().reverse().map(invertMove)),
    });
  }
  return variants;
}

/** Run attempt() with a node slice; reports the solution (or null) and nodes used. */
function attemptSliced(cube: Cubie, cap: number, slice: number): { sol: number[] | null; used: number; exhausted: boolean } {
  const before = nodeCount;
  nodeBudget = before + slice;
  aborted = false;
  const sol = attempt(cube, cap);
  return { sol, used: nodeCount - before, exhausted: sol === null && !aborted };
}

// Node slices for the solving passes. All limits are node counts, never wall
// time, so runs are byte-identical. Measured costs: attempt(22) ~0.5M nodes,
// attempt(20) ~3-7M, attempt(19) can exceed 100M (hence bounded slices).
const SLICE_FIRST = 2_000_000;
const SLICE_TO_20 = 8_000_000;
const SLICE_IMPROVE = 12_000_000;
const GLOBAL_IMPROVE_POOL = 100_000_000;

/** Passes 1-2 for one instance: a first solution (<= 22), then <= 20 if cheap. */
function solveBasic(variants: Variant[]): number[] {
  if (variants.length === 0) return [];
  let best: number[] | null = null;
  for (const v of [variants[0], variants[1]]) {
    if (v === undefined) continue;
    const { sol } = attemptSliced(v.cube, 22, SLICE_FIRST);
    if (sol !== null) {
      const m = v.toOriginal(sol);
      if (best === null || m.length < best.length) best = m;
    }
    if (best !== null && best.length <= 20) break;
  }
  if (best === null) {
    // Fallback: escalate the cap on the identity view until something is found.
    for (const v of [variants[0], variants[1]]) {
      if (v === undefined || best !== null) continue;
      for (let cap = 23; cap <= 26 && best === null; cap++) {
        const { sol } = attemptSliced(v.cube, cap, SLICE_FIRST * 4);
        if (sol !== null) best = v.toOriginal(sol);
      }
    }
  }
  if (best === null) return [];
  if (best.length > 20) {
    for (const v of [variants[0], variants[1]]) {
      if (v === undefined || best.length <= 20) continue;
      const { sol } = attemptSliced(v.cube, 20, SLICE_TO_20);
      if (sol !== null) {
        const m = v.toOriginal(sol);
        if (m.length < best.length) best = m;
      }
    }
  }
  return best;
}

type ImproveState = { nextVariant: number; exhausted: Set<string> };

/**
 * One bounded improvement step: a single sliced attempt at cap = best-1 on
 * the next variant that has not already exhausted that cap. Returns nodes used.
 */
function improveStep(variants: Variant[], state: ImproveState, best: number[], slice: number): { best: number[]; used: number } {
  const cap = best.length - 1;
  for (let tries = 0; tries < variants.length; tries++) {
    const vi = state.nextVariant % variants.length;
    state.nextVariant++;
    if (state.exhausted.has(vi + ':' + cap)) continue;
    const v = variants[vi];
    const r = attemptSliced(v.cube, cap, slice);
    if (r.sol !== null) {
      const m = v.toOriginal(r.sol);
      if (m.length < best.length) return { best: m, used: r.used };
      return { best, used: r.used };
    }
    if (r.exhausted) state.exhausted.add(vi + ':' + cap);
    return { best, used: r.used };
  }
  return { best, used: 0 }; // every variant exhausted this cap
}

// ---------------------------------------------------------------------------
// Rotated views: solving the cube physically rotated (so another axis pair
// plays the U/D role) and mapping the moves back. The facelet permutation of
// a rotation is derived from 3D coordinates of every facelet.
// ---------------------------------------------------------------------------

type FaceletGeom = { pos: [number, number, number]; nor: [number, number, number] };
function faceletGeom(idx: number): FaceletGeom {
  const face = (idx / 9) | 0;
  const r = ((idx % 9) / 3) | 0;
  const c = idx % 3;
  switch (face) {
    case 0: return { pos: [c - 1, 1, r - 1], nor: [0, 1, 0] }; // U: F at the bottom
    case 1: return { pos: [1, 1 - r, 1 - c], nor: [1, 0, 0] }; // R
    case 2: return { pos: [c - 1, 1 - r, 1], nor: [0, 0, 1] }; // F
    case 3: return { pos: [c - 1, -1, 1 - r], nor: [0, -1, 0] }; // D: F at the top
    case 4: return { pos: [-1, 1 - r, c - 1], nor: [-1, 0, 0] }; // L
    default: return { pos: [1 - c, 1 - r, -1], nor: [0, 0, -1] }; // B
  }
}

const GEOM_KEY = (g: FaceletGeom): string => g.pos.join(',') + '|' + g.nor.join(',');
const geomIndex = new Map<string, number>();
for (let i = 0; i < 54; i++) geomIndex.set(GEOM_KEY(faceletGeom(i)), i);

/** Facelet permutation for a rotation given as a 3x3 signed permutation matrix (rows). */
function rotationPerm(mtx: number[][]): { perm: number[]; faceMap: number[] } {
  const apply = (v: [number, number, number]): [number, number, number] => [
    mtx[0][0] * v[0] + mtx[0][1] * v[1] + mtx[0][2] * v[2],
    mtx[1][0] * v[0] + mtx[1][1] * v[1] + mtx[1][2] * v[2],
    mtx[2][0] * v[0] + mtx[2][1] * v[1] + mtx[2][2] * v[2],
  ];
  const perm = new Array<number>(54);
  for (let i = 0; i < 54; i++) {
    const g = faceletGeom(i);
    const ng: FaceletGeom = { pos: apply(g.pos), nor: apply(g.nor) };
    perm[i] = geomIndex.get(GEOM_KEY(ng))!;
  }
  // faceMap[f] = the face that face f's centre moves to.
  const faceMap = new Array<number>(6);
  for (let f = 0; f < 6; f++) {
    const n = apply(faceletGeom(9 * f + 4).nor);
    for (let g = 0; g < 6; g++) {
      const gn = faceletGeom(9 * g + 4).nor;
      if (gn[0] === n[0] && gn[1] === n[1] && gn[2] === n[2]) faceMap[f] = g;
    }
  }
  return { perm, faceMap };
}

// Rotations taking the R/L axis and the F/B axis to the vertical, respectively.
const ROT_X = rotationPerm([[1, 0, 0], [0, 0, -1], [0, 1, 0]]); // (x,y,z) -> (x,-z,y): U -> F
const ROT_Z = rotationPerm([[0, -1, 0], [1, 0, 0], [0, 0, 1]]); // (x,y,z) -> (-y,x,z): U -> L

function rotateFacelets(s: string, perm: number[]): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Main program (program/v1 harness contract).
// ---------------------------------------------------------------------------

const MOVE_NAME = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function main(): void {
  initTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const variantsList: Variant[][] = [];
  const bests: number[][] = [];
  for (const id of ids) {
    const raw = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const variants = buildVariants(raw);
    variantsList.push(variants);
    bests.push(solveBasic(variants));
  }
  // Improvement pass: round-robin over instances, bounded slices from a
  // shared node pool, until the pool is gone or nothing can improve.
  let pool = GLOBAL_IMPROVE_POOL;
  const states: ImproveState[] = ids.map(() => ({ nextVariant: 0, exhausted: new Set<string>() }));
  let progress = true;
  while (pool > 0 && progress) {
    progress = false;
    for (let i = 0; i < ids.length && pool > 0; i++) {
      if (variantsList[i].length === 0 || bests[i].length <= 15) continue;
      const r = improveStep(variantsList[i], states[i], bests[i], Math.min(SLICE_IMPROVE, pool));
      pool -= r.used;
      if (r.used > 0) progress = true;
      bests[i] = r.best;
    }
  }
  for (let i = 0; i < ids.length; i++) {
    mkdirSync(join(O, ids[i]), { recursive: true });
    writeFileSync(join(O, ids[i], 'solution.txt'), bests[i].map(MOVE_NAME).join(' ') + '\n');
  }
}

main();
