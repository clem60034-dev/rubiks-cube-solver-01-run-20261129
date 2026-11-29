// Rubik's Cube solver — my own implementation of Kociemba's two-phase
// algorithm, written from scratch for make.fun's "Build the best Rubik's
// Cube solver" bounty. Plain TypeScript, Node 22, no dependencies.
//
// How it works
// -----------
// A cube is kept as cubies (corner permutation/orientation, edge
// permutation/orientation). The six quarter-turn face moves are the
// competition's own move definitions (generator/subject/cube.mjs in the
// kit: the facelet order and the 18 moves). From those I derive, at
// start-up, the coordinate move tables and four pruning tables:
//
//   phase 1 (orientation + slice): twist (3^7), flip (2^11), slice (495)
//     pruning: slice x twist (495*2187) and slice x flip (495*2048)
//   phase 2 (permutation, moves U/D quarter turns and R/L/F/B halves):
//     corner permutation (40320), U/D edge permutation (40320),
//     slice-edge permutation (24)
//     pruning: slice-perm x corner-perm and slice-perm x edge-perm
//
// The search is a deterministic two-phase IDA*: phase 1 is searched at
// increasing depth, and for each phase-1 solution phase 2 is searched
// for the shortest completion. Total-length targets are tried in
// increasing order (19, 20, 21, 22, then looser), so the first solution
// found is close to the shortest the search can reach. Every budget is
// a node count, never the wall clock, so two runs write identical bytes.
//
// The whole set (10 cubes) shares one set of tables built once at
// start-up; the 60-second wall budget is spent on search, not on
// rebuilding tables per cube.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- moves
const FACES = 'URFDLB';
const MOVE_NAME = (m: number): string =>
  FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// The six clockwise quarter turns, as cubie permutations / orientation
// deltas. Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR
// DF DL DB FR FL BL BR. This is the competition's move definition.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Phase-2 moves: U, U2, U', D, D2, D', R2, L2, F2, B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// ------------------------------------------------------- cubie helpers
type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

function identityCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one basic quarter turn (face 0..5) to a cubie cube, in place.
function applyBasic(c: Cubie, face: number): void {
  const b = BASIC[face];
  const cp = new Array(8);
  const co = new Array(8);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + b.co[to]) % 3;
  }
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + b.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Apply move number m (face*3 + power) to a cubie cube, in place.
function applyMove(c: Cubie, m: number): void {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyBasic(c, face);
}

function applyMoves(c: Cubie, moves: number[]): void {
  for (const m of moves) applyMove(c, m);
}

// ------------------------------------------------- facelet <-> cubie
// Kociemba's facelet order: faces U R F D L B, nine facelets each.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCubie();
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
  return c;
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------- combinatorics
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CHOOSE: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CHOOSE.push([]);
  for (let k = 0; k <= 4; k++) {
    if (k === 0 || k === n) CHOOSE[n][k] = 1;
    else if (k > n) CHOOSE[n][k] = 0;
    else CHOOSE[n][k] = CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
  }
}

// Permutation index (Lehmer code) of a permutation of 0..n-1.
function permIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

function permFromIndex(idx: number, n: number): number[] {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (rest / f) | 0;
    rest -= q * f;
    out[i] = pool.splice(q, 1)[0];
  }
  return out;
}

// Coordinates of a cubie cube.
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + co[i];
  return t;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + eo[i];
  return f;
}
// Colex rank of the 4 slice-edge positions among 12.
function sliceOf(ep: number[]): number {
  let rank = 0;
  let k = 0;
  for (let i = 0; i < 12; i++) {
    if (ep[i] >= 8) {
      rank += CHOOSE[i][k + 1];
      k++;
    }
  }
  return rank;
}
function slicePositions(rank: number): number[] {
  const pos: number[] = [];
  let r = rank;
  let k = 4;
  for (let i = 11; i >= 0 && k > 0; i--) {
    if (CHOOSE[i][k] <= r) {
      r -= CHOOSE[i][k];
      pos.unshift(i);
      k--;
    }
  }
  return pos;
}

// The solved slice combination (slice edges in positions 8..11) ranks
// 494 in the colex order, not 0: the solved state is slice 494.
const SLICE_SOLVED = 494;

function twistDecode(t: number): number[] {
  const co = new Array(8).fill(0);
  let sum = 0;
  let rest = t;
  for (let i = 0; i < 7; i++) {
    co[i] = rest % 3;
    sum += co[i];
    rest = (rest / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function flipDecode(f: number): number[] {
  const eo = new Array(12).fill(0);
  let sum = 0;
  let rest = f;
  for (let i = 0; i < 11; i++) {
    eo[i] = rest % 2;
    sum += eo[i];
    rest = (rest / 2) | 0;
  }
  eo[11] = (2 - (sum % 2)) % 2;
  return eo;
}

// ------------------------------------------------------- move tables
let TWIST_MOVE: Uint16Array;
let FLIP_MOVE: Uint16Array;
let SLICE_MOVE: Uint16Array;
let CP_MOVE: Uint16Array; // 40320 x 10 (phase-2 moves)
let EP_MOVE: Uint16Array; // 40320 x 10
let SP_MOVE: Uint8Array; // 24 x 10

function buildMoveTables(): void {
  TWIST_MOVE = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const c = identityCubie();
    c.co = twistDecode(t);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      TWIST_MOVE[t * 18 + m] = twistOf(d.co);
    }
  }
  FLIP_MOVE = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const c = identityCubie();
    c.eo = flipDecode(f);
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      FLIP_MOVE[f * 18 + m] = flipOf(d.eo);
    }
  }
  SLICE_MOVE = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const c = identityCubie();
    const pos = slicePositions(s);
    const posSet = new Set(pos);
    let si = 0;
    let ni = 0;
    for (let i = 0; i < 12; i++) c.ep[i] = posSet.has(i) ? 8 + si++ : ni++;
    for (let m = 0; m < 18; m++) {
      const d = cloneCubie(c);
      applyMove(d, m);
      SLICE_MOVE[s * 18 + m] = sliceOf(d.ep);
    }
  }
  CP_MOVE = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const c = identityCubie();
    c.cp = permFromIndex(p, 8);
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2[k]);
      CP_MOVE[p * 10 + k] = permIndex(d.cp);
    }
  }
  EP_MOVE = new Uint16Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const c = identityCubie();
    const perm = permFromIndex(p, 8);
    for (let i = 0; i < 8; i++) c.ep[i] = perm[i];
    for (let i = 8; i < 12; i++) c.ep[i] = i;
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2[k]);
      EP_MOVE[p * 10 + k] = permIndex(d.ep.slice(0, 8));
    }
  }
  SP_MOVE = new Uint8Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    const c = identityCubie();
    const perm = permFromIndex(p, 4);
    for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + perm[i];
    for (let k = 0; k < 10; k++) {
      const d = cloneCubie(c);
      applyMove(d, P2[k]);
      SP_MOVE[p * 10 + k] = permIndex(d.ep.slice(8, 12).map((v) => v - 8));
    }
  }
}

// ----------------------------------------------------- pruning tables
// BFS over a combined coordinate; trans(state, move) -> next state.
// `start` is the solved combined state (0 for most coordinates).
function buildPrune(size: number, nMoves: number, trans: (s: number, m: number) => number, start = 0): Uint8Array {
  const prun = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  prun[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = prun[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const ns = trans(s, m);
      if (prun[ns] === 255) {
        prun[ns] = d;
        queue[tail++] = ns;
      }
    }
  }
  return prun;
}

let ST_PRUN: Uint8Array; // slice(495) x twist(2187)
let SF_PRUN: Uint8Array; // slice(495) x flip(2048)
let TF_PRUN: Uint8Array; // twist(2187) x flip(2048)
let SC_PRUN: Uint8Array; // slicePerm(24) x cornerPerm(40320)
let SE_PRUN: Uint8Array; // slicePerm(24) x edgePerm(40320)

function buildPruneTables(): void {
  ST_PRUN = buildPrune(495 * 2187, 18, (s, m) => {
    const sl = (s / 2187) | 0;
    const tw = s % 2187;
    return SLICE_MOVE[sl * 18 + m] * 2187 + TWIST_MOVE[tw * 18 + m];
  }, SLICE_SOLVED * 2187);
  SF_PRUN = buildPrune(495 * 2048, 18, (s, m) => {
    const sl = (s / 2048) | 0;
    const fl = s % 2048;
    return SLICE_MOVE[sl * 18 + m] * 2048 + FLIP_MOVE[fl * 18 + m];
  }, SLICE_SOLVED * 2048);
  TF_PRUN = buildPrune(2187 * 2048, 18, (s, m) => {
    const tw = (s / 2048) | 0;
    const fl = s % 2048;
    return TWIST_MOVE[tw * 18 + m] * 2048 + FLIP_MOVE[fl * 18 + m];
  });
  SC_PRUN = buildPrune(24 * 40320, 10, (s, m) => {
    const sp = (s / 40320) | 0;
    const cp = s % 40320;
    return SP_MOVE[sp * 10 + m] * 40320 + CP_MOVE[cp * 10 + m];
  });
  SE_PRUN = buildPrune(24 * 40320, 10, (s, m) => {
    const sp = (s / 40320) | 0;
    const ep = s % 40320;
    return SP_MOVE[sp * 10 + m] * 40320 + EP_MOVE[ep * 10 + m];
  });
}

// ------------------------------------------------------------- search
// Move-order pruning: never the same face twice in a row; for opposite
// faces (U/D, R/L, F/B) only allow the pair in increasing face order.
function faceOf(m: number): number {
  return (m / 3) | 0;
}
function opposite(a: number, b: number): boolean {
  return Math.abs(a - b) === 3;
}

class Budget {
  nodes = 0;
  limit: number;
  constructor(limit: number) {
    this.limit = limit;
  }
  get exceeded(): boolean {
    return this.nodes > this.limit;
  }
}

// Work budget for one cube, shared by every search inside solveCube.
// It is a node count, never the clock, so runs stay deterministic.
let gNodes = 0;
let gEnabled = true;
const G_NODE_LIMIT = 60000000;
function gExceeded(): boolean {
  return gEnabled && gNodes > G_NODE_LIMIT;
}

interface SearchCtx {
  p1Budget: Budget;
  p2Limit: number; // node budget for one phase-2 search (fresh per solution)
  p1Solutions: number; // cap on phase-1 solutions tried per depth
  found: number[] | null;
}

// Phase-2 IDA* from (cp, ep, sp) with at most `limit` moves.
// Returns the move list (phase-2 move numbers) or null.
function searchPhase2(cp0: number, ep0: number, sp0: number, limit: number, budget: Budget): number[] | null {
  const h0 = Math.max(SC_PRUN[sp0 * 40320 + cp0], SE_PRUN[sp0 * 40320 + ep0]);
  if (h0 > limit) return null;
  const path: number[] = [];
  for (let depth = h0; depth <= limit; depth++) {
    path.length = 0;
    if (dfsPhase2(cp0, ep0, sp0, depth, -1, path, budget)) return path.slice();
    if (budget.exceeded) return null;
  }
  return null;
}

function dfsPhase2(cp: number, ep: number, sp: number, depth: number, prevFace: number, path: number[], budget: Budget): boolean {
  budget.nodes++;
  gNodes++;
  if (budget.exceeded || gExceeded()) return false;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  const h = Math.max(SC_PRUN[sp * 40320 + cp], SE_PRUN[sp * 40320 + ep]);
  if (h > depth) return false;
  for (let k = 0; k < 10; k++) {
    const m = P2[k];
    const f = faceOf(m);
    if (f === prevFace) continue;
    if (prevFace >= 0 && opposite(f, prevFace) && f < prevFace) continue;
    path.push(m);
    if (dfsPhase2(CP_MOVE[cp * 10 + k], EP_MOVE[ep * 10 + k], SP_MOVE[sp * 10 + k], depth - 1, f, path, budget)) return true;
    path.pop();
    if (budget.exceeded) return false;
  }
  return false;
}

// Phase-1 DFS to exact `depth`, calling `onSolution` for every phase-1
// solution found (path holds the moves). Returns true when the outer
// search should stop (a full solution was found).
function dfsPhase1(
  tw: number, fl: number, sl: number, depth: number, prevFace: number,
  path: number[], ctx: SearchCtx, start: Cubie, totalLimit: number,
): boolean {
  ctx.p1Budget.nodes++;
  gNodes++;
  if (ctx.p1Budget.exceeded || gExceeded()) return false;
  if (depth === 0) {
    if (tw !== 0 || fl !== 0 || sl !== SLICE_SOLVED) return false;
    ctx.p1Solutions--;
    // Phase 2 from the cube reached by this phase-1 path.
    const c = cloneCubie(start);
    applyMoves(c, path);
    const cp = permIndex(c.cp);
    const ep = permIndex(c.ep.slice(0, 8));
    const sp = permIndex(c.ep.slice(8, 12).map((v) => v - 8));
    const rest = totalLimit - path.length;
    const p2 = searchPhase2(cp, ep, sp, rest, new Budget(ctx.p2Limit));
    if (p2 !== null) {
      ctx.found = path.concat(p2);
      return true;
    }
    return false;
  }
  const h = Math.max(ST_PRUN[sl * 2187 + tw], SF_PRUN[sl * 2048 + fl], TF_PRUN[tw * 2048 + fl]);
  if (h > depth) return false;
  for (let m = 0; m < 18; m++) {
    const f = faceOf(m);
    if (f === prevFace) continue;
    if (prevFace >= 0 && opposite(f, prevFace) && f < prevFace) continue;
    path.push(m);
    if (
      dfsPhase1(
        TWIST_MOVE[tw * 18 + m], FLIP_MOVE[fl * 18 + m], SLICE_MOVE[sl * 18 + m],
        depth - 1, f, path, ctx, start, totalLimit,
      )
    ) return true;
    path.pop();
    if (ctx.p1Budget.exceeded || ctx.p1Solutions <= 0) return false;
  }
  return false;
}

function solveCube(start: Cubie): number[] {
  gNodes = 0;
  gEnabled = true;
  if (isSolved(start)) return [];
  const tw0 = twistOf(start.co);
  const fl0 = flipOf(start.eo);
  const sl0 = sliceOf(start.ep);
  const h1 = Math.max(ST_PRUN[sl0 * 2187 + tw0], SF_PRUN[sl0 * 2048 + fl0], TF_PRUN[tw0 * 2048 + fl0]);
  // Total-length targets, easiest first is NOT what we want: try short
  // targets first so the first solution found is a short one. Budgets
  // grow with the target so a hard cube still gets solved.
  const attempts = [
    { total: 18, p1: 8000000, p2: 1200000, sols: 4000 },
    { total: 19, p1: 15000000, p2: 2000000, sols: 6000 },
    { total: 20, p1: 15000000, p2: 2000000, sols: 6000 },
    { total: 21, p1: 20000000, p2: 2500000, sols: 8000 },
    { total: 22, p1: 20000000, p2: 2500000, sols: 8000 },
    { total: 24, p1: 30000000, p2: 5000000, sols: 12000 },
    { total: 26, p1: 40000000, p2: 8000000, sols: 20000 },
  ];
  for (const att of attempts) {
    const ctx: SearchCtx = {
      p1Budget: new Budget(att.p1),
      p2Limit: att.p2,
      p1Solutions: att.sols,
      found: null,
    };
    const maxD1 = Math.min(13, att.total);
    for (let d1 = h1; d1 <= maxD1; d1++) {
      ctx.p1Solutions = att.sols;
      ctx.p1Budget = new Budget(att.p1);
      const path: number[] = [];
      if (dfsPhase1(tw0, fl0, sl0, d1, -1, path, ctx, start, att.total)) {
        return ctx.found as number[];
      }
      if (ctx.found !== null) return ctx.found;
    }
  }
  // Last resort: a long two-phase search. The per-cube work budget is
  // lifted here so that a cube that burned it on short targets still
  // gets a solving answer; this search itself is node-budgeted.
  gEnabled = false;
  gNodes = 0;
  const ctx: SearchCtx = { p1Budget: new Budget(40000000), p2Limit: 8000000, p1Solutions: 5000, found: null };
  for (let d1 = h1; d1 <= 14; d1++) {
    const path: number[] = [];
    if (dfsPhase1(tw0, fl0, sl0, d1, -1, path, ctx, start, 30)) return ctx.found as number[];
  }
  throw new Error('no solution found');
}

// ---------------------------------------------------------------- main
function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruneTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(MOVE_NAME).join(' ') + '\n');
  }
}

main();
