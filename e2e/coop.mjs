import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Client, assertPrivateGrid, at, cells, clue, hexEvents, key, position,
} from './protocol.mjs';

export const hexSettings = {
  cols: 9, rows: 8, orientation: 'pointy', holeDensity: 0,
  mineDensity: 0.18, mistakesAllowed: 20, hintsCount: 3, distantIndices: false, showConsecutive: false,
};
const msConfig = {
  mode: 'classic', difficulty: 'custom', rows: 7, cols: 7, mines: 9, hp: 2,
  scansAvailable: 49, allowLying: false,
};

async function room(t, hex, config) {
  const player = new Client(t, 'P1');
  await player.connect();
  const prefix = hex ? 'hex:' : '';
  const after = player.mark();
  const { data } = await player.exchange(prefix + 'create_room', {
    ...config, ...player.identity,
  }, prefix + 'room_created');
  const roomId = hex ? data.roomId : data;
  assert.equal(typeof roomId, 'string');
  const { data: init } = await player.wait(after, prefix + 'init_game');
  return { player, roomId, init };
}

const payload = (roomId, cell) => ({ roomId, ...position(cell) });

async function scan(player, roomId, cell) {
  const after = player.mark();
  const stock = player.state.scansAvailable;
  await player.send('scan_cell', payload(roomId, cell));
  const [stockUpdate, gridUpdate] = await Promise.all([
    player.wait(after, 'update_scans'),
    player.wait(after, 'update_grid', (data) => data.some((updated) => key(updated) === key(cell))),
  ]);
  assert.equal(stockUpdate.data.scansAvailable, stock - 1);
  const scanned = at(gridUpdate.state, cell);
  assert.equal(scanned.isOpen, false);
  assert(['safe', 'mine'].includes(scanned.scanned));
  assertPrivateGrid(gridUpdate.state);
  return scanned.scanned;
}

test('Démineur · génération, premier clic sûr et vue des cases fermées', async (t) => {
  const { player, roomId, init } = await room(t, false, msConfig);
  assert(cells(init).every((cell) => !cell.isOpen));
  assertPrivateGrid(init);
  const start = { x: 3, y: 3 };
  const after = player.mark();
  const result = await player.action('click_cell', payload(roomId, start),
    ['update_grid', 'explosion'], (data, event) =>
      event === 'explosion' || data.some((cell) => key(cell) === key(start)), 'Démineur · premier clic');
  assert.equal(result.event, 'update_grid');
  const generating = await player.wait(after, 'board_generating', () => true, 1000);
  assert(generating.time <= result.time);
  assert.equal(result.state.hp, init.hp);
  assert.equal(at(result.state, start).isOpen, true);
  assert.equal(Boolean(at(result.state, start).isMine), false);
  assert(cells(result.state).some((cell) => !cell.isOpen));
  assertPrivateGrid(result.state);
});

test('Démineur · cycle des marques et clic sur drapeau', async (t) => {
  const { player, roomId } = await room(t, false, msConfig);
  const cell = { x: 0, y: 0 };
  for (const expected of [1, 2, 0]) {
    const { state } = await player.exchange('flag_cell', payload(roomId, cell), 'update_grid');
    assert.equal(at(state, cell).flag, expected);
    if (expected !== 1) continue;
    const after = player.mark();
    await player.send('click_cell', payload(roomId, cell));
    await player.quiet(after, ['explosion', 'game_over', 'level_complete']);
    assert.equal(at(player.state, cell).isOpen, false);
    assert.equal(at(player.state, cell).flag, 1);
  }
});

test('Démineur · scan safe/mine, PV et révélation à la défaite', async (t) => {
  const { player, roomId } = await room(t, false, { ...msConfig, noGuess: false });
  await player.exchange('flag_cell', { roomId, x: 3, y: 2, mark: 1 }, 'update_grid');
  await player.action('click_cell', { roomId, x: 3, y: 3 }, 'update_grid');
  const targets = { safe: [], mine: [] };
  for (const cell of cells(player.state).filter((cell) => !cell.isOpen)) {
    const kind = await scan(player, roomId, cell);
    targets[kind].push(cell);
    if (targets.safe.length && targets.mine.length >= 2) break;
  }
  assert(targets.safe.length, 'La partie doit fournir une case sûre à scanner');
  assert(targets.mine.length >= 2, 'La partie doit fournir deux mines à scanner');

  const [first, second] = targets.mine;
  const hp = player.state.hp;
  const { state } = await player.action('click_cell', payload(roomId, first),
    'explosion', undefined, 'Démineur · mine');
  assert.equal(state.hp, hp - 1);
  assert.equal(at(state, first).isOpen, false);
  assertPrivateGrid(state);

  const after = player.mark();
  await player.send('click_cell', payload(roomId, second));
  const explosion = await player.wait(after, 'explosion');
  const { data } = await player.wait(after, 'game_over');
  assert.equal(explosion.data.hp, 0);
  assert.equal(data.mines.length, player.state.mines);
  assert(data.mines.every((cell) => cell.isOpen && cell.isMine));
  const revealed = new Set(data.mines.map(key));
  assert(revealed.has(key(first)) && revealed.has(key(second)));
  assert(!revealed.has(key(targets.safe[0])));
});

test('Démineur · Infini reprend la ligne du bas à la victoire', async (t) => {
  const { player, roomId, init } = await room(t, false, {
    ...msConfig, mode: 'infinite', noGuess: false,
  });
  const after = player.mark();
  await player.exchange('flag_cell', { roomId, x: 3, y: 2, mark: 1 }, 'update_grid');
  await player.action('click_cell', { roomId, x: 3, y: 3 }, 'update_grid');
  await player.exchange('flag_cell', { roomId, x: 3, y: 2, mark: 0 }, 'update_grid');
  for (const cell of player.state.grid.at(-1).filter((cell) => !cell.isOpen)) {
    await scan(player, roomId, cell);
  }
  for (const cell of cells(player.state)) {
    const current = at(player.state, cell);
    if (current.isOpen) continue;
    if ((current.scanned ?? await scan(player, roomId, cell)) === 'mine') continue;
    const { event } = await player.action('click_cell', payload(roomId, cell), ['update_grid', 'explosion']);
    assert.equal(event, 'update_grid', 'Case confirmée sûre par scan');
    const { grid, mines, level } = player.state;
    if (level !== init.level || grid.flat().filter((item) => item.isOpen).length === init.rows * init.cols - mines) break;
  }
  const done = await player.wait(after, 'level_complete');
  const finalUpdate = player.events.slice(after, player.events.indexOf(done))
    .findLast((entry) => entry.event === 'update_grid');
  const previous = finalUpdate.state.grid.at(-1);
  assert.equal(done.data.level, init.level + 1);
  assert(done.data.grid[0].every((cell) => cell.isOpen));
  assert.deepEqual(done.data.grid[0].map(clue),
    previous.map((cell) => cell.scanned === 'mine' ? 'mine' : clue(cell)));
});

test('Démineur · P1/P2, redémarrage avec la config et rejoin après coupure', async (t) => {
  const { player: p1, roomId, init } = await room(t, false, {
    ...msConfig, mode: 'infinite', infiniteOptions: { restoreTool: false, restoreHeart: true },
  });
  const p2 = new Client(t, 'P2');
  await p2.connect();
  const join = await p2.exchange('join_room', { roomId, ...p2.identity }, 'init_game');
  assert.equal(init.role, 'P1');
  assert.equal(join.data.role, 'P2');
  const cell = { x: 0, y: 0 };
  const beforeFlag = p2.mark();
  await p1.exchange('flag_cell', payload(roomId, cell), 'update_grid');
  assert.equal(at((await p2.wait(beforeFlag, 'update_grid')).state, cell).flag, 1);

  const marks = [p1.mark(), p2.mark()];
  await p2.send('restart_game', { roomId, difficulty: 'hard', hp: 9 });
  const configFields = ['rows', 'cols', 'mines', 'hp', 'initialHp', 'scansAvailable', 'initialScans',
    'mode', 'difficulty', 'noGuess', 'infiniteOptions'];
  for (const [index, player] of [p1, p2].entries()) {
    const restart = await player.wait(marks[index], 'init_game');
    for (const field of configFields) {
      assert.deepEqual(restart.data[field], init[field], field);
    }
    assert.equal(restart.data.role, 'P' + (index + 1));
    assert(cells(restart.data).every((cell) => !cell.isOpen && cell.flag === 0));
  }

  for (const [player, other, role] of [[p1, p2, 'P1'], [p2, p1, 'P2']]) {
    const oldId = player.socket.id;
    const disconnect = player.mark();
    const presence = other.mark();
    player.socket.io.engine.close();
    await player.wait(disconnect, 'disconnect');
    await other.wait(presence, 'room_presence', (data) => data.roomId === roomId && data.count === 1);
    await player.connect();
    assert.notEqual(player.socket.id, oldId);
    const rejoin = await player.exchange('join_room', { roomId, ...player.identity }, 'init_game');
    assert.equal(rejoin.data.role, role);
    assert.deepEqual(rejoin.data.grid, other.state.grid);
  }
});

function neighbors(view, { col, row }) {
  // Plateau pointu à lignes décalées, configuré dans nos scénarios Hexcells.
  const shift = row % 2 ? 1 : -1;
  return [[-1, 0], [1, 0], [0, -1], [shift, -1], [0, 1], [shift, 1]]
    .map(([dx, dy]) => view.grid[col + dx]?.[row + dy])
    .filter((cell) => cell?.active);
}

async function startHex(t, mode) {
  const game = await room(t, true, { mode, settings: hexSettings });
  const { player, roomId, init } = game;
  const start = { col: 4, row: 4 };
  const first = await player.action('hex:reveal', payload(roomId, start),
    ['hex:update', 'hex:delta'], undefined, 'Hexcells · premier clic (' + mode + ')');
  return { ...game, init, first, start };
}

test('Hexcells · génération au premier clic, voisinage sûr et indices de ligne', async (t) => {
  const { init, first, start } = await startHex(t, 'classic');
  assert.equal(init.view.minesPlaced, false);
  assert.equal(init.view.lineHints, null);
  assert(cells(init).every((cell) => !cell.revealed));
  const { view } = first.state;
  assert.equal(view.minesPlaced, true);
  assert(Array.isArray(view.lineHints) && view.lineHints.length > 0);
  const surrounding = neighbors(view, start);
  assert.equal(surrounding.length, 6);
  for (const cell of [at(first.state, start), ...surrounding]) {
    assert(cell.revealed && !cell.isMine, key(cell));
  }
  assertPrivateGrid(first.state);
});

function hiddenHex(state) {
  return cells(state).filter((cell) => cell.active && !cell.revealed && !cell.flagged && !cell.questioned);
}

// Cherche une affectation compatible avec les indices affichés. L'existence d'un
// contre-exemple suffit pour invalider une aide. Les indices de contiguïté
// sont facultatifs dans cette fixture et les indices distants sont désactivés.
function possibleHexLayout(view, assumedCell, assumedMine) {
  const unknown = view.grid.flat().filter((cell) => cell.active && !cell.revealed);
  const constraints = [];
  function add(group, mines) {
    const hidden = new Set(group.filter((cell) => !cell.revealed).map(key));
    constraints.push({ hidden, mines: mines - group.filter((cell) => cell.isMine).length });
  }
  for (const cell of view.grid.flat().filter((cell) => cell.revealed && !cell.isMine)) {
    add(neighbors(view, cell), cell.adjacentMines);
  }
  for (const { index, segments } of view.lineHints) {
    for (const { startIdx, length, mineCount } of segments) {
      add(view.grid.slice(startIdx, startIdx + length).map((column) => column[index]), mineCount);
    }
  }
  const assumedKey = key(assumedCell);
  const variables = unknown.sort((a, b) => a.row - b.row || a.col - b.col)
    .map(key).filter((id) => id !== assumedKey);
  const feasible = (rules) => rules.every(({ hidden, mines }) => mines >= 0 && mines <= hidden.size);
  const assign = (rules, id, mine) => rules.map((rule) => {
    if (!rule.hidden.has(id)) return rule;
    const hidden = new Set(rule.hidden);
    hidden.delete(id);
    return { hidden, mines: rule.mines - Number(mine) };
  });
  function search(rules, index) {
    if (!feasible(rules)) return false;
    if (index === variables.length) return true;
    const id = variables[index];
    return search(assign(rules, id, false), index + 1) || search(assign(rules, id, true), index + 1);
  }
  return search(assign(constraints, assumedKey, assumedMine), 0);
}

test('Hexcells · « ? » protège et l’aide désigne une déduction', async (t) => {
  const { player, roomId } = await startHex(t, 'classic');
  const cell = hiddenHex(player.state)[0];
  assert(cell, 'Une case active fermée est nécessaire');
  await player.exchange('hex:flag', { ...payload(roomId, cell), mark: 2 }, ['hex:update', 'hex:delta']);
  assert.equal(at(player.state, cell).questioned, true);
  const after = player.mark();
  await player.send('hex:reveal', payload(roomId, cell));
  await player.quiet(after, hexEvents);
  assert.equal(at(player.state, cell).revealed, false);
  assert.equal(at(player.state, cell).questioned, true);
  await player.exchange('hex:flag', { ...payload(roomId, cell), mark: 0 }, ['hex:update', 'hex:delta']);

  const { view } = player.state;
  const { data: hint } = await player.exchange('hex:hint', { roomId }, 'hex:hint_result');
  assert(!hint.none);
  assert(['reveal', 'flag'].includes(hint.action));
  const target = at(player.state, hint);
  assert(target.active && !target.revealed);
  assert.equal(hint.hintsLeft, view.hintsLeft - 1);
  const isMine = hint.action === 'flag';
  assert(possibleHexLayout(view, target, isMine), 'L’aide contredit les indices visibles');
  assert(!possibleHexLayout(view, target, !isMine), 'Les indices visibles ne déterminent pas cette aide');
});

test('Hexcells · une mine ajoute une erreur et le drapeau auto reste en place', async (t) => {
  const { player, roomId } = await startHex(t, 'classic');
  const { view } = player.state;
  // Réserver une case sûre empêche la victoire pendant la recherche d'une mine.
  const candidates = hiddenHex(player.state);
  const safe = candidates.find((cell) => !possibleHexLayout(view, cell, true));
  if (safe) {
    await player.exchange('hex:flag', { ...payload(roomId, safe), mark: 2 }, ['hex:update', 'hex:delta']);
  }
  const mistakes = player.state.view.mistakes;
  const forcedMine = candidates.find((cell) => !possibleHexLayout(view, cell, false));
  const targets = forcedMine ? [forcedMine] : hiddenHex(player.state);
  for (const cell of targets) {
    if (at(player.state, cell).revealed) continue;
    const { state } = await player.action('hex:reveal', payload(roomId, cell), hexEvents);
    const hit = at(state, cell);
    if (!hit.isMine) continue;
    assert.equal(state.view.mistakes, mistakes + 1);
    assert(hit.autoFlagged && hit.flagged);
    const after = player.mark();
    await player.send('hex:flag', { ...payload(roomId, cell), mark: 0 });
    await player.quiet(after, hexEvents);
    assert(at(player.state, cell).autoFlagged && at(player.state, cell).flagged);
    return;
  }
  assert.fail('Aucune mine déclenchée');
});

test('Hexcells · Infini avance sans reprendre la dernière ligne', async (t) => {
  const { player, roomId, init } = await startHex(t, 'infinite');
  const after = player.mark();
  while (player.state.level === init.level && hiddenHex(player.state).length) {
    const cell = hiddenHex(player.state)[0];
    const step = await player.action('hex:reveal', payload(roomId, cell), hexEvents);
    if (step.state.view.gameState === 'won') break;
  }
  const done = await player.wait(after, 'hex:level_complete');
  const final = player.events.slice(0, player.events.indexOf(done))
    .findLast((entry) => ['hex:update', 'hex:delta'].includes(entry.event));
  const row = (view, index) => view.grid.map((column) => column[index]);
  const bottom = row(final.state.view, init.view.rows - 1);
  const top = row(done.data.view, 0);
  assert.equal(done.data.level, init.level + 1);
  assert(bottom.some((cell, index) => cell.revealed &&
    (!top[index].revealed || clue(cell) !== clue(top[index]))),
  'Les lignes de bord sont identiques dans les vues reçues');
});
