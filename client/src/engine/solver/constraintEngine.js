// GÉNÉRÉ depuis server/ — ne pas éditer
// Source : server/solver/constraintEngine.js — modifier la source puis lancer : node scripts/sync-engine.mjs
const UNKNOWN = -1;
const SAFE = 0;
const MINE = 1;

function normalizeAllowed(allowed) {
  if (allowed == null) return null;
  if (typeof allowed === 'number') return allowed >>> 0;

  let mask = 0;
  for (const total of allowed) {
    if (Number.isInteger(total) && total >= 0 && total <= 30) mask |= 1 << total;
  }
  return mask;
}

function rangeMask(min, max) {
  return 2 ** (max + 1) - 2 ** min;
}

function setStates(states, cells, value) {
  for (const cell of cells) states[cell] = value;
}

function reduceConstraints(constraints, states) {
  const reduced = [];
  let changed = false;

  for (const constraint of constraints) {
    if (constraint.owner != null && states[constraint.owner] !== SAFE) continue;

    const cells = [];
    let knownMines = 0;
    for (const cell of constraint.cells) {
      if (states[cell] === UNKNOWN) cells.push(cell);
      if (states[cell] === MINE) knownMines++;
    }

    let min = Math.max(0, Math.ceil(constraint.min) - knownMines);
    let max = Math.min(cells.length, Math.floor(constraint.max) - knownMines);
    if (min > max) return null;

    let allowed = constraint.allowed;
    if (allowed !== null) {
      allowed = (allowed >>> knownMines) & rangeMask(min, max);
      if (allowed === 0) return null;
      min = 31 - Math.clz32(allowed & -allowed);
      max = 31 - Math.clz32(allowed);
    }

    if (cells.length === 0) continue;
    if (max === 0 || min === cells.length) {
      setStates(states, cells, max === 0 ? SAFE : MINE);
      changed = true;
    } else if (min > 0 || max < cells.length ||
               (allowed !== null && allowed !== rangeMask(0, cells.length))) {
      reduced.push({ cells, min, max, allowed });
    }
  }

  return { reduced, changed };
}

function indexConstraints(constraints) {
  const byCell = new Map();
  constraints.forEach(({ cells }, index) => {
    for (const cell of cells) {
      if (!byCell.has(cell)) byCell.set(cell, []);
      byCell.get(cell).push(index);
    }
  });
  return byCell;
}

function applyPairDeductions(constraints, byCell, states) {
  for (let i = 0; i < constraints.length; i++) {
    const a = constraints[i];
    if (a.cells.length > 14) continue;

    const checked = new Set();
    for (const cell of a.cells) {
      for (const j of byCell.get(cell)) {
        const b = constraints[j];
        if (j <= i || b.cells.length > 14 || checked.has(j)) continue;
        checked.add(j);

        const onlyA = a.cells.filter((index) => !b.cells.includes(index));
        const onlyB = b.cells.filter((index) => !a.cells.includes(index));
        const shared = a.cells.length - onlyA.length;
        const minShared = Math.max(0, a.min - onlyA.length, b.min - onlyB.length);
        const maxShared = Math.min(shared, a.max, b.max);
        if (minShared > maxShared) return 'contradiction';

        let changed = false;
        for (const [constraint, exclusive] of [[a, onlyA], [b, onlyB]]) {
          if (exclusive.length === 0) continue;
          if (constraint.max <= minShared) {
            setStates(states, exclusive, SAFE);
            changed = true;
          } else if (constraint.min - maxShared >= exclusive.length) {
            setStates(states, exclusive, MINE);
            changed = true;
          }
        }
        if (changed) return 'progress';
      }
    }
  }
  return 'unchanged';
}

function* getComponents(constraints, byCell) {
  const visited = new Set();
  for (const first of byCell.keys()) {
    if (visited.has(first)) continue;

    const cells = [first];
    const constraintIds = new Set();
    visited.add(first);
    for (let i = 0; i < cells.length; i++) {
      for (const id of byCell.get(cells[i])) {
        if (constraintIds.has(id)) continue;
        constraintIds.add(id);
        for (const neighbor of constraints[id].cells) {
          if (visited.has(neighbor)) continue;
          visited.add(neighbor);
          cells.push(neighbor);
        }
      }
    }
    yield { cells, constraintIds };
  }
}

function enumerateComponent(component, constraints, byCell, stats, maxCspNodes, deadline) {
  if (stats.nodes >= maxCspNodes || (deadline != null && Date.now() >= deadline)) return null;

  const trackers = new Map();
  for (const id of component.constraintIds) {
    const { cells, min, max, allowed } = constraints[id];
    trackers.set(id, { min, max, allowed, mines: 0, remaining: cells.length });
  }

  const { cells } = component;
  const links = cells.map((cell) => byCell.get(cell).map((id) => trackers.get(id)));
  const possibilities = new Array(cells.length + 1);
  const nextValues = new Uint8Array(cells.length);
  let depth = 0;
  let mines = 0;
  stats.nodes++;

  // An ancestor's chosen value is one less than its next candidate.
  for (;;) {
    if (depth === cells.length) {
      const byCellValue = possibilities[mines] ??= new Uint8Array(cells.length);
      for (let i = 0; i < cells.length; i++) byCellValue[i] |= 1 << (nextValues[i] - 1);
    } else if (nextValues[depth] < 2) {
      const value = nextValues[depth]++;
      const related = links[depth];
      const feasible = related.every((tracker) => {
        const count = tracker.mines + value;
        const remaining = tracker.remaining - 1;
        return count <= tracker.max && count + remaining >= tracker.min &&
          (remaining > 0 || tracker.allowed === null || (tracker.allowed & (1 << count)) !== 0);
      });
      if (!feasible) continue;

      if (stats.nodes >= maxCspNodes ||
          ((stats.nodes & 1023) === 0 && deadline != null && Date.now() >= deadline)) return null;
      stats.nodes++;
      for (const tracker of related) {
        tracker.mines += value;
        tracker.remaining--;
      }
      mines += value;
      depth++;
      continue;
    } else {
      nextValues[depth] = 0;
    }

    if (depth === 0) break;
    depth--;
    const value = nextValues[depth] - 1;
    for (const tracker of links[depth]) {
      tracker.mines -= value;
      tracker.remaining++;
    }
    mines -= value;
  }

  const totals = [];
  possibilities.forEach((_, total) => totals.push(total));
  return { cells, totals, possibilities };
}

function combineTotals(components, remainingMines, interiorCount) {
  const maxFrontierMines = Math.min(remainingMines, components.reduce(
    (sum, { totals }) => sum + totals[totals.length - 1], 0));
  const minFrontierMines = Math.max(0, remainingMines - interiorCount);
  if (minFrontierMines > maxFrontierMines) return null;

  // A set bit represents a reachable sum of mines in the frontier.
  const limit = (1n << BigInt(maxFrontierMines + 1)) - 1n;
  const interiorSums = limit ^ ((1n << BigInt(minFrontierMines)) - 1n);
  const prefix = [1n];
  for (const { totals } of components) {
    const sums = totals.reduce((bits, total) => bits | (prefix[prefix.length - 1] << BigInt(total)), 0n);
    prefix.push(sums & limit);
  }

  const validSums = prefix[components.length] & interiorSums;
  if (validSums === 0n) return null;

  let interiorState = UNKNOWN;
  if (interiorCount > 0 && (validSums & (validSums - 1n)) === 0n) {
    if (maxFrontierMines === remainingMines && validSums === (1n << BigInt(remainingMines))) {
      interiorState = SAFE;
    } else if (remainingMines >= interiorCount && validSums === (1n << BigInt(minFrontierMines))) {
      interiorState = MINE;
    }
  }

  // Moving right to left, keep the sums still needed from the prefix.
  const compatible = new Array(components.length);
  let needed = interiorSums;
  for (let i = components.length - 1; i >= 0; i--) {
    const totals = [];
    let nextNeeded = 0n;
    for (const total of components[i].totals) {
      const before = needed >> BigInt(total);
      if ((prefix[i] & before) !== 0n) totals.push(total);
      nextNeeded |= before;
    }
    compatible[i] = totals;
    needed = nextNeeded;
  }
  return { compatible, interiorState };
}

function applyComponentDeductions(component, totals, states) {
  let changed = false;
  for (let i = 0; i < component.cells.length; i++) {
    let possible = 0;
    for (const total of totals) {
      possible |= component.possibilities[total][i];
      if (possible === 3) break;
    }
    if (possible === 1 || possible === 2) {
      states[component.cells[i]] = possible === 1 ? SAFE : MINE;
      changed = true;
    }
  }
  return changed;
}

function solveConstraints({
  cellCount, initialStates, constraints, totalMines = null,
  maxCspNodes = 250000, maxComponentSize = 48, deadline = null,
}) {
  const states = new Int8Array(initialStates);
  const normalized = constraints.map((constraint) => ({
    ...constraint, allowed: normalizeAllowed(constraint.allowed),
  }));
  const stats = { passes: 0, nodes: 0, cspCalls: 0 };
  let budgetExceeded = false;

  function result(ok) {
    const stuckCount = states.reduce((count, state) => count + (state === UNKNOWN), 0);
    return { states, ok, solvedAllSafe: ok && stuckCount === 0, stuckCount, budgetExceeded, stats };
  }

  for (;;) {
    stats.passes++;
    const reduction = reduceConstraints(normalized, states);
    if (reduction === null) return result(false);
    if (reduction.changed) continue;

    const { reduced } = reduction;
    const byCell = indexConstraints(reduced);
    const pairs = applyPairDeductions(reduced, byCell, states);
    if (pairs === 'contradiction') return result(false);
    if (pairs === 'progress') continue;

    let remainingMines = totalMines;
    const unknown = [];
    if (totalMines != null) {
      for (let i = 0; i < cellCount; i++) {
        if (states[i] === MINE) remainingMines--;
        if (states[i] === UNKNOWN) unknown.push(i);
      }
      if (!Number.isInteger(remainingMines) || remainingMines < 0 || remainingMines > unknown.length) {
        return result(false);
      }
      if (remainingMines === 0 || remainingMines === unknown.length) {
        if (unknown.length === 0) return result(true);
        setStates(states, unknown, remainingMines === 0 ? SAFE : MINE);
        continue;
      }
    }

    if (byCell.size === 0) return result(true);
    stats.cspCalls++;
    const solved = [];
    let skipped = false;
    for (const component of getComponents(reduced, byCell)) {
      const enumeration = component.cells.length > maxComponentSize ? null :
        enumerateComponent(component, reduced, byCell, stats, maxCspNodes, deadline);
      if (enumeration === null) {
        budgetExceeded = true;
        skipped = true;
        continue;
      }
      if (enumeration.totals.length === 0) return result(false);
      solved.push(enumeration);
    }

    let global = null;
    let changed = false;
    if (totalMines != null && !skipped) {
      global = combineTotals(solved, remainingMines, unknown.length - byCell.size);
      if (global === null) return result(false);
      if (global.interiorState !== UNKNOWN) {
        setStates(states, unknown.filter((cell) => !byCell.has(cell)), global.interiorState);
        changed = true;
      }
    }

    for (let i = 0; i < solved.length; i++) {
      const totals = global === null ? solved[i].totals : global.compatible[i];
      if (applyComponentDeductions(solved[i], totals, states)) changed = true;
    }
    if (!changed) return result(true);
  }
}

module.exports = { solveConstraints };
