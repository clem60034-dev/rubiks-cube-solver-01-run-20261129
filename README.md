# Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Kociemba two-phase solver for make.fun's
[Build the best Rubik's Cube solver](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
bounty ($175 in USDC).
Referral: https://make.fun/r/ztv1pq6w

## How it works

One program, `main.ts` (Node 22, no dependencies), answers all 10 cubes
of a set in a single run: it reads `/input/<id>/cube.txt` (the 54-letter
Kociemba facelet string) and writes `/output/<id>/solution.txt` (moves
separated by spaces, half-turn metric).

The solver is my own implementation of Kociemba's two-phase algorithm:

- Cubie model (corner/edge permutation and orientation) with the
  competition's own 18 face moves.
- Phase 1 (orientation + slice): twist (3^7), flip (2^11), slice (495),
  with three pruning tables — slice×twist, slice×flip and twist×flip —
  built by BFS at start-up.
- Phase 2 (permutation, U/D quarter turns and R/L/F/B half turns):
  corner permutation (40320), U/D edge permutation (40320) and slice-edge
  permutation (24), with slice-perm×corner-perm and
  slice-perm×edge-perm pruning tables, also built at start-up.
- A deterministic two-phase IDA* search: total-length targets are tried
  in increasing order (18, 19, 20, …), so the first solution found is a
  short one. Every budget is a node count, never the wall clock, so two
  runs write identical bytes. The tables are built once per run and
  shared by all 10 cubes; nothing is read from anywhere but the
  repository, `/input` and `/output`.

## Measured results

- Practice set (kit): **10/10 solved, mean 19.6 moves**, ~15 s for the
  whole set (limit 60 s). The house baseline (make.fun's two-phase 1.0.0)
  scores mean 21.8 moves on the same set.
- 50 random 16–18-move scrambles drawn with the kit's own generator:
  **50/50 solved, mean 19.54 moves, min 17, max 21**.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

(without the environment variables it reads `/input` and writes
`/output`, as the grader does).

## Screenshots

Real output of this program, not mockups:

- `screenshots/1-terminal-run.png` — a run on practice cube i001:
  scramble, the 16-move solution, and the kit checker's verified-solved.
- `screenshots/2-cube-net-scrambled.png` — the scrambled cube net.
- `screenshots/3-cube-net-solved.png` — the same cube after the solution.
- `screenshots/4-move-count-distribution.png` — solution lengths over
  the 50 random scrambles.

## License

MIT.
