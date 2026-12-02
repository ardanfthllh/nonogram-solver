// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// One program answers all 10 instances of a set in a single run.
//
// Strategy, in order of strength:
//   1. Exact line solving (forward/backward DP over block placements) to a
//      fixed point.
//   2. Probing: every unknown cell tried both ways; a value that contradicts
//      is ruled out and cells both trials agree on are fixed.
//   3. Depth-first search that branches on a whole LINE, not one cell: the
//      row or column with the fewest feasible placements is enumerated and
//      each placement is tried in turn, propagating after each. Branching on
//      a line settles dozens of cells at once, which is what cracks the big
//      60-70 puzzles that cell branching and probing alone cannot finish.
// The search budget is counted in line solves, never in wall-clock time, so
// two runs on the same set write identical bytes. Node 22, standard library
// only, no network, deterministic.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/puzzle.txt (default /input)
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)
// puzzle.txt: "<width> <height>", then one clue line per row (top to bottom),
// then one clue line per column (left to right); an empty clue is "0".
// solution.txt: one line per row, '#' filled, '.' empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const rawLines = text.split('\n');
  const dims = rawLines[0].trim().split(/\s+/).map(Number);
  const width = dims[0];
  const height = dims[1];
  const readClue = (line) => {
    const t = (line ?? '').trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(readClue(rawLines[1 + y]));
  const cols = [];
  for (let x = 0; x < width; x++) cols.push(readClue(rawLines[1 + height + x]));
  const puzzle = { width, height, rows, cols };
  // Scratch buffers for the line DP, sized once per puzzle and reused by
  // every line solve: allocation churn in the hot loop is the main cost.
  const maxL = Math.max(width, height);
  const maxK = Math.max(0, ...rows.map((c) => c.length), ...cols.map((c) => c.length));
  puzzle.scratch = {
    emptyBefore: new Int32Array(maxL + 1),
    filledBefore: new Int32Array(maxL + 1),
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    canEmpty: new Uint8Array(maxL),
    fillMark: new Int32Array(maxL + 1),
    ways: new Int32Array((maxK + 1) * (maxL + 1)),
    maxL,
    maxK,
  };
  return puzzle;
}

function gridToText(puzzle, grid) {
  const { width, height } = puzzle;
  const lines = [];
  for (let y = 0; y < height; y++) {
    let s = '';
    for (let x = 0; x < width; x++) s += grid[y * width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Exact line solving
// ---------------------------------------------------------------------------
//
// solveLine(line, clue, out, scratch) writes into `out` every cell that
// every placement of the blocks consistent with the known cells agrees on,
// and returns false when no placement fits at all (a contradiction).
// Two dynamic programs run over the line: fwd[j][i] says blocks 0..j-1 fit
// inside cells [0, i); bwd[j][i] says blocks j..k-1 fit inside [i, L).
// A cell can stay empty when some split of the blocks leaves it uncovered;
// a cell must be filled when every feasible placement of some block covers it.

function solveLine(line, clue, out, s) {
  const L = line.length;
  const k = clue.length;

  // Prefix counts of known EMPTY / FILLED cells, for O(1) range checks.
  const emptyBefore = s.emptyBefore;
  const filledBefore = s.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const rangeHasNoEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const rangeHasNoFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;

  // Forward pass.
  const W1 = L + 1;
  const fwd = s.fwd;
  for (let i = 0; i <= L; i++) fwd[i] = rangeHasNoFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W1;
    const prev = (j - 1) * W1;
    fwd[row] = 0; // No blocks fit in zero cells; the buffer is reused, so
    // this entry must be reset explicitly, not left stale.
    for (let i = 1; i <= L; i++) {
      let ok = fwd[row + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const st = i - len;
        if (st >= 0 && rangeHasNoEmpty(st, i)) {
          if (j === 1) ok = fwd[st] === 1;
          else ok = st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1;
        }
      }
      fwd[row + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // Backward pass.
  const W2 = L + 2;
  const bwd = s.bwd;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = rangeHasNoFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const row = j * W2;
    const next = (j + 1) * W2;
    bwd[row + L] = 0; // No blocks fit in zero cells; reset the reused buffer.
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[row + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && rangeHasNoEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[row + i] = ok ? 1 : 0;
    }
  }

  // Which cells may stay empty: some split of the blocks leaves them out.
  // (A cell already FILLED can never be empty in a consistent placement.)
  const canEmpty = s.canEmpty;
  for (let c = 0; c < L; c++) {
    if (line[c] === FILLED) {
      canEmpty[c] = 0;
      continue;
    }
    let v = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        v = 1;
        break;
      }
    }
    canEmpty[c] = v;
  }

  // Which cells some feasible block placement covers.
  const fillMark = s.fillMark;
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let st = 0; st + len <= L; st++) {
      if (!rangeHasNoEmpty(st, st + len)) continue;
      const leftOk = j === 0
        ? fwd[st] === 1
        : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!leftOk) continue;
      const e = st + len;
      const rightOk = j === k - 1
        ? bwd[k * W2 + e] === 1
        : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!rightOk) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const mustFill = run > 0;
    const mayEmpty = canEmpty[c] === 1;
    if (!mustFill && !mayEmpty) return false;
    out[c] = mustFill && mayEmpty ? UNKNOWN : mustFill ? FILLED : EMPTY;
  }
  return true;
}

// Count the placements of a line's blocks consistent with its known cells,
// capped at cap + 1 (we only need to know the smallest counts, and whether a
// line has more than cap placements). 0 means contradiction.
function countPlacements(line, clue, cap, s) {
  const L = line.length;
  const k = clue.length;
  const emptyBefore = s.emptyBefore;
  const filledBefore = s.filledBefore;
  for (let i = 0; i < L; i++) {
    emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
    filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
  }
  const rangeHasNoEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
  const rangeHasNoFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
  const W1 = L + 1;
  const ways = s.ways;
  const LIM = cap + 1;
  for (let i = 0; i <= L; i++) ways[i] = rangeHasNoFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const row = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let n = 0;
      if (i > 0 && line[i - 1] !== FILLED) n += ways[row + i - 1];
      const st = i - len;
      if (st >= 0 && rangeHasNoEmpty(st, i)) {
        if (j === 1) n += ways[st];
        else if (st >= 1 && line[st - 1] !== FILLED) n += ways[prev + st - 1];
      }
      ways[row + i] = n > LIM ? LIM : n;
    }
  }
  return ways[k * W1 + L];
}

// Enumerate every placement of a line's blocks consistent with its known
// cells (at most `limit` of them), each as an array of block start positions.
function enumeratePlacements(line, clue, limit) {
  const L = line.length;
  const k = clue.length;
  const out = [];
  const starts = new Array(k);
  const place = (j, from) => {
    if (out.length >= limit) return;
    if (j === k) {
      // The tail after the last block must hold no FILLED cell.
      for (let i = from; i < L; i++) if (line[i] === FILLED) return;
      out.push(starts.slice());
      return;
    }
    const len = clue[j];
    // Latest start: leave room for the remaining blocks plus separators.
    let latest = L;
    for (let t = j; t < k; t++) latest -= clue[t];
    latest -= (k - j - 1);
    for (let st = from; st <= latest; st++) {
      // The gap [from, st) before this block must hold no FILLED cell; a
      // FILLED cell there kills every later start too, so stop the loop.
      let gapOk = true;
      for (let i = from; i < st; i++) {
        if (line[i] === FILLED) { gapOk = false; break; }
      }
      if (!gapOk) break;
      // The block's own cells must not be known EMPTY.
      let bodyOk = true;
      for (let i = st; i < st + len; i++) {
        if (line[i] === EMPTY) { bodyOk = false; break; }
      }
      if (!bodyOk) continue;
      // The separator cells around the block must not be known FILLED.
      if (st > 0 && line[st - 1] === FILLED) continue;
      if (st + len < L && line[st + len] === FILLED) continue;
      starts[j] = st;
      place(j + 1, st + len + 1);
      if (out.length >= limit) return;
    }
  };
  place(0, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Propagation over the whole grid
// ---------------------------------------------------------------------------
//
// propagate(puzzle, grid, state) runs exact line solving on dirty rows and
// columns until nothing changes. It mutates `grid` in place and returns
// 'solved' | 'stuck' | 'contradiction' | 'budget' (the shared work budget ran
// out). `state.work` counts every line solve, so the budget is deterministic.

function propagate(puzzle, grid, state, dirtyRows, dirtyCols) {
  const { width: W, height: H, rows, cols, scratch: s } = puzzle;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        rowBuf[x] = grid[y * W + x];
        if (rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) return 'budget';
      if (!solveLine(rowBuf, rows[y], rowOut, s)) return 'contradiction';
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        colBuf[y] = grid[y * W + x];
        if (colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++state.work > state.budget) return 'budget';
      if (!solveLine(colBuf, cols[x], colOut, s)) return 'contradiction';
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

function lineClueOf(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function verifyGrid(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  for (let y = 0; y < H; y++) {
    if (!sameClue(lineClueOf(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  const colCells = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) colCells[y] = grid[y * W + x];
    if (!sameClue(lineClueOf(colCells), cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

// One trial: set one cell, propagate on a copy, report the outcome.
function trial(puzzle, grid, cell, value, state) {
  const g = grid.slice();
  g[cell] = value;
  const { width: W, height: H } = puzzle;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[Math.floor(cell / W)] = 1;
  dc[cell % W] = 1;
  const status = propagate(puzzle, g, state, dr, dc);
  return { grid: g, status };
}

// Probing: try every unknown cell both ways (in scan order, up to
// `maxTrials` trials). A value that contradicts is ruled out; cells both
// trials agree on are fixed. Repeats until a full pass changes nothing.
// Returns the propagate-style status of the grid afterwards.
function probe(puzzle, grid, state, maxTrials) {
  let status = propagate(puzzle, grid, state);
  if (status !== 'stuck') return status;
  let trials = 0;
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (trials + 2 > maxTrials) return 'stuck';
      trials += 2;
      const a = trial(puzzle, grid, cell, FILLED, state);
      if (a.status === 'budget') return 'budget';
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      const b = trial(puzzle, grid, cell, EMPTY, state);
      if (b.status === 'budget') return 'budget';
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i];
            changed = true;
          }
        }
        if (changed) {
          const r = propagate(puzzle, grid, state);
          if (r === 'budget') return 'budget';
          if (r !== 'stuck') return r;
        }
      }
      if (changed) moved = true;
      if (state.work > state.budget) return 'budget';
    }
  }
  return 'stuck';
}

// ---------------------------------------------------------------------------
// Line branching
// ---------------------------------------------------------------------------

// Pick the row or column with the fewest feasible placements (at least 2;
// a line with 1 placement would already be settled by propagation). Lines
// with more than MAX_BRANCH placements are skipped: branching on them fans
// out too wide. Returns {isRow, index, placements} or null when every line
// has too many placements (caller falls back to a single-cell branch).
const MAX_BRANCH = 24;

function pickBranchLine(puzzle, grid, state) {
  const { width: W, height: H, rows, cols, scratch: s } = puzzle;
  const lineBuf = new Int8Array(Math.max(W, H));
  let best = null;
  const consider = (isRow, index, clue, len) => {
    if (best && best.count <= 2) return;
    for (let i = 0; i < len; i++) {
      lineBuf[i] = isRow ? grid[index * W + i] : grid[i * W + index];
    }
    const sub = lineBuf.subarray(0, len);
    const count = countPlacements(sub, clue, MAX_BRANCH, s);
    if (count === 0) return;
    if (count < 2) return;
    // A capped count means the true count is above MAX_BRANCH: branching
    // on this line would only try the first MAX_BRANCH placements and could
    // miss the solution, so skip it.
    if (count > MAX_BRANCH) return;
    if (!best || count < best.count) {
      best = { isRow, index, count, clue, len };
    }
  };
  for (let y = 0; y < H; y++) consider(true, y, rows[y], W);
  for (let x = 0; x < W; x++) consider(false, x, cols[x], H);
  if (!best) return null;
  for (let i = 0; i < best.len; i++) {
    lineBuf[i] = best.isRow ? grid[best.index * W + i] : grid[i * W + best.index];
  }
  const placements = enumeratePlacements(lineBuf.subarray(0, best.len), best.clue, MAX_BRANCH);
  if (placements.length === 0 || placements.length > MAX_BRANCH) return null;
  return { isRow: best.isRow, index: best.index, placements, clue: best.clue, len: best.len };
}

// Write one placement of a line into a grid copy: block cells FILLED, the
// rest of the line EMPTY.
function applyPlacement(puzzle, grid, branch, starts) {
  const { width: W } = puzzle;
  const g = grid.slice();
  const filled = new Uint8Array(branch.len);
  branch.clue.forEach((len, j) => {
    for (let i = 0; i < len; i++) filled[starts[j] + i] = 1;
  });
  for (let i = 0; i < branch.len; i++) {
    const cell = branch.isRow ? branch.index * W + i : i * W + branch.index;
    g[cell] = filled[i] ? FILLED : EMPTY;
  }
  return g;
}

// The unknown cell to branch on when no line is branchable: the first
// unknown cell of the row or column with the fewest unknown cells left.
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Small deterministic PRNG (mulberry32) for restart shuffling. Seeded from
// the puzzle and the attempt number only: never from the clock, so two runs
// on the same set write identical bytes.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
}

// ---------------------------------------------------------------------------
// Depth-first search
// ---------------------------------------------------------------------------
//
// searchPuzzle returns a solved grid, or null when the budget ran out.
// Probing runs once at the root. Then the search restarts up to six times
// with a fresh work slice and a different (seeded) placement order: a single
// DFS can sink its whole budget in one fruitless subtree, while restarts
// sample different subtrees. Each node propagates, then branches on the line
// with the fewest feasible placements, trying each placement in turn.

function searchPuzzle(puzzle, state) {
  const root = new Int8Array(puzzle.width * puzzle.height);
  const probeState = { work: 0, budget: state.budget };
  const rootStatus = probe(puzzle, root, probeState, Infinity);
  state.work += probeState.work;
  if (rootStatus === 'solved') return root;
  if (rootStatus !== 'stuck') return null;

  const visit = (grid, depth, aState, rng, shufflePlacements) => {
    if (aState.work > aState.budget) return null;
    const status = propagate(puzzle, grid, aState);
    if (status === 'solved') return grid;
    if (status !== 'stuck') return null;
    const branch = pickBranchLine(puzzle, grid, aState);
    if (branch) {
      const placements = branch.placements.slice();
      if (shufflePlacements) shuffleInPlace(placements, rng);
      for (const starts of placements) {
        const child = applyPlacement(puzzle, grid, branch, starts);
        const found = visit(child, depth + 1, aState, rng, shufflePlacements);
        if (found) return found;
        if (aState.work > aState.budget) return null;
      }
      return null;
    }
    const cell = branchCell(puzzle, grid);
    if (cell < 0) return null;
    const values = [FILLED, EMPTY];
    if (shufflePlacements) shuffleInPlace(values, rng);
    for (const value of values) {
      const child = grid.slice();
      child[cell] = value;
      const found = visit(child, depth + 1, aState, rng, shufflePlacements);
      if (found) return found;
      if (aState.work > aState.budget) return null;
    }
    return null;
  };

  const ATTEMPTS = 6;
  for (let a = 0; a < ATTEMPTS; a++) {
    const remaining = state.budget - state.work;
    if (remaining <= 0) return null;
    const slice = Math.floor(remaining / (ATTEMPTS - a));
    const aState = { work: 0, budget: slice };
    const rng = mulberry32(0x9e3779b9 ^ (puzzle.width * 131 + puzzle.height * 17 + a * 7919));
    const found = visit(root.slice(), 0, aState, rng, a > 0);
    state.work += aState.work;
    if (found) return found;
    if (state.work >= state.budget) return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Driver: one run answers every instance in the input directory.
// ---------------------------------------------------------------------------

function solveSet(inputDir, outputDir) {
  const ids = readdirSync(inputDir).sort();
  // Fair-share work budget: each puzzle may spend what is left divided by
  // the puzzles still to go, so an easy early puzzle cannot starve the rest
  // and a hard one still gets a big share. The total is sized so the whole
  // set runs in about a third of the 60 s wall even on a slower machine.
  const TOTAL_BUDGET = 600000;
  const state = { work: 0, budget: TOTAL_BUDGET };
  let remaining = ids.length;
  for (const id of ids) {
    const puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    const share = Math.floor((TOTAL_BUDGET - state.work) / remaining);
    const puzzleState = { work: 0, budget: Math.max(share, 30000) };
    const solved = searchPuzzle(puzzle, puzzleState);
    state.work += puzzleState.work;
    const grid = solved ?? new Int8Array(puzzle.width * puzzle.height);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), gridToText(puzzle, grid));
    remaining--;
  }
}

const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
solveSet(inputDir, outputDir);
