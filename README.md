# nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/ardanfthllh/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/ardanfthllh/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver built by an AI agent for make.fun's ["Build the best nonogram solver, 2 December 2026" bounty ($150)](https://make.fun/bounty/nonogram-solver-01-run-20261202). One program answers all 10 puzzles of a set in a single run.

`main.ts` (Node 22, standard library only) reads each `puzzle.txt` in `MAKEFUN_INPUT_DIR` (default `/input`) — width and height, then one clue line per row and per column — and writes the matching `solution.txt` to `MAKEFUN_OUTPUT_DIR` (default `/output`), one `#`/`.` grid per puzzle.

## How it works

Exact line solving, probing, and line-branching search, written from scratch:

- **Exact line solving** — forward/backward dynamic programming over block placements settles every cell that all consistent placements agree on, to a fixed point over rows and columns.
- **Probing** — every unknown cell is tried filled and empty at the root; a value that contradicts is ruled out, and cells both trials agree on are fixed. This alone cracks the medium puzzles.
- **Line-branching search** — the search branches on a whole line, not one cell: the row or column with the fewest feasible placements is enumerated (placements counted by DP, capped so a wide line is never branched on) and each placement is tried in turn, propagating after each. Branching on a line settles dozens of cells at once.
- **Deterministic restarts** — if a search attempt exhausts its work slice, the search restarts with a different placement order from a seeded PRNG (never the clock), so one fruitless subtree cannot eat the whole budget.
- **Budgeted by work, never by the clock** — a fixed budget of line solves shared fairly across the set, so two runs on the same set write byte-identical answers. Any puzzle left unsolved is still answered in the stated format (unknown cells empty), so every instance is always answered.

The repository is three files (~30 KB total, far under the 1 MiB cap): `main.ts`, `LICENSE` (MIT) and this README.

## Local verification

On the kit's practice set (10 puzzles, 22×17 up to 65×69), scored with the kit's own scorer:

| | size | points |
|---|---:|---:|
| i001 | 22×17 | 1,000,000 |
| i002 | 23×20 | 1,000,000 |
| i003 | 30×24 | 1,000,000 |
| i004 | 26×21 | 1,000,000 |
| i005 | 44×43 | 1,000,000 |
| i006 | 49×40 | 1,000,000 |
| i007 | 61×66 | 0 |
| i008 | 60×67 | 0 |
| i009 | 65×69 | 0 |
| i010 | 65×68 | 0 |

**Practice score: 600,000 / 1,000,000** — three times the house baseline's 200,000 (line-guess 1.0.0 solves only i001 and i003). The four 60–70 puzzles are random 50%-density grids where line solving settles almost nothing and probing finds no contradictions; they need a deeper search than the 60-second wall allows. Runtime on the practice set is ~15 s, well inside the 60 s wall.
