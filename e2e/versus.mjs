import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hexSettings } from './coop.mjs';
import {
  Client, assertPrivateGrid, at, cells, clue, key, opened, position, versusEvents, visibleGrid,
} from './protocol.mjs';

const progressEvent = 'versus:opponent_progress';
const startEvent = 'versus:match_start';
const goEvent = 'versus:start_sync_go';
const readyEvent = 'versus:start_ready';
const advanceEvent = 'versus:board_advance';
const endEvent = 'versus:match_end';
const lobbyEvent = 'versus:lobby_state';

function assertProgress(summary, player, boardIndex) {
  assert(summary, 'Résumé adverse absent');
  assert.equal(summary.pseudo, player.identity.pseudo);
  assert.equal(summary.tag, player.identity.tag);
  assert.equal(summary.boardIndex, boardIndex);
  assert.equal(summary.boardsCleared, boardIndex);
  assert.equal(summary.alive, true);
  assert.equal(summary.connected, true);
  assert(Number.isFinite(summary.hp) && summary.hp > 0 && summary.hp <= summary.maxHp);
  assert(Number.isFinite(summary.progressPct) && summary.progressPct >= 0 && summary.progressPct <= 100);
  assert(!/"[^"]*(?:grid|grille|seed)[^"]*"\s*:/i.test(JSON.stringify(summary)),
    'La progression adverse expose une grille ou une seed');
}

async function setup(t, gameType, style) {
  const players = [new Client(t, 'P1'), new Client(t, 'P2', { deltas: false })];
  const [p1, p2] = players;
  await Promise.all(players.map((player) => player.connect()));
  const { data: lobby } = await p1.exchange('versus:create_room', {
    ...p1.identity, gameType, style, format: 'infinite',
    minesweeperConfig: {
      difficulty: 'custom', hp: 10, rows: 8, cols: 8, mines: 8, scansAvailable: 4, allowLying: false,
    },
    hexSettings,
  }, lobbyEvent);
  const { roomId } = lobby;
  await p2.exchange('versus:join_room', { roomId, ...p2.identity }, lobbyEvent,
    (data) => data.players.length === 2);
  const marks = players.map((player) => player.mark());
  await p1.send('versus:start', { roomId });
  const starts = await Promise.all(players.map((player, index) =>
    player.wait(marks[index], startEvent)));
  return { players, roomId, starts };
}

const clickable = (cell) => (cell.active ?? true) && !opened(cell) && !cell.flag && !cell.flagged;

function pickCell(state) {
  const candidates = cells(state).filter(clickable);
  if (state.gameType === 'hexcells') return candidates[0];

  // Privilégier les cases sûres selon les nombres visibles. Les cases touchées
  // et les mines déjà signalées sont écartées des prochains clics.
  const neighbors = (cell) => cells(state).filter((other) =>
    key(other) !== key(cell) && Math.abs(cell.x - other.x) <= 1 && Math.abs(cell.y - other.y) <= 1);
  const scores = new Map();
  for (const cell of cells(state).filter((cell) => Number.isInteger(cell.neighborCount))) {
    const around = neighbors(cell);
    const unknown = around.filter(clickable);
    if (!unknown.length) continue;
    const knownMines = around.filter((other) => other.flag === 1 || other.isMine).length;
    const risk = (cell.neighborCount - knownMines) / unknown.length;
    for (const item of unknown) {
      const current = scores.get(key(item));
      scores.set(key(item), current === undefined ? risk : Math.max(current, risk));
    }
  }
  const score = (cell) => scores.get(key(cell)) ?? 0.25;
  return candidates.sort((a, b) => score(a) - score(b))[0];
}

function assertCarry(previous, next) {
  const last = previous.grid.at(-1);
  const first = next.grid[0];
  assert.equal(first.length, last.length);
  assert(last.some(opened), 'Aucun indice visible sur la dernière ligne à comparer');
  assert(first.every((cell) => opened(cell)), 'La ligne 0 doit être révélée');
  for (const [index, cell] of last.entries()) {
    // Le coup qui valide la victoire peut quitter le plateau en un seul message.
    // Les indices de l'ancienne ligne sont comparés là où ils étaient visibles.
    if (opened(cell)) assert.deepEqual(clue(first[index]), clue(cell), 'Colonne ' + index);
  }
}

for (const gameType of ['minesweeper', 'hexcells']) {
  for (const style of ['full', 'flash']) {
    const hex = gameType === 'hexcells';
    const name = 'Versus ' + (hex ? 'Hexcells' : 'Démineur') + ' ' + (style === 'flash' ? 'Flash' : 'Full');
    test(name, async (t) => {
      const { players, roomId, starts } = await setup(t, gameType, style);
      const [p1, p2] = players;
      const click = hex ? 'versus:hex_reveal' : 'versus:ms_click';
      const flag = hex ? 'versus:hex_flag' : 'versus:ms_flag';
      const tool = hex ? 'versus:hex_hint' : 'versus:ms_scan';
      const clickAt = (cell) => ({ roomId, ...position(cell) });

      await t.test('plateau 0 et résumé adverse disponibles à l’ouverture du match', () => {
        for (const [index, { data }] of starts.entries()) {
          assert.equal(data.boardIndex, 0);
          assert.equal(data.myRole, 'P' + (index + 1));
          assertProgress(data.opponent, players[1 - index], 0);
          assertPrivateGrid(data.state);
        }
        assert.deepEqual(p1.state.startCell, p2.state.startCell);
        if (style === 'full') assert(clickable(at(p1.state, p1.state.startCell)));
        else assert.equal(p1.state.startCell, null);
        assert.deepEqual(visibleGrid(p1.state), visibleGrid(p2.state));
      });

      const wrongCell = cells(p1.state).find((cell) => clickable(cell) &&
        (!p1.state.startCell || key(cell) !== key(p1.state.startCell)));
      assert(wrongCell, 'Une case verrouillée est nécessaire');
      await t.test('clic hors départ ignoré (START_LOCKED)', async () => {
        // Le moteur refuse le coup, le transport peut rester silencieux.
        const marks = players.map((player) => player.mark());
        await p1.send(click, clickAt(wrongCell));
        await Promise.all(players.map((player, index) =>
          player.quiet(marks[index], [...versusEvents, readyEvent, goEvent, progressEvent])));
        for (const { event, data } of p1.events.slice(marks[0])) {
          if (event === 'versus:error') assert.equal(data.reason, 'START_LOCKED');
        }
        assert.equal(opened(at(p1.state, wrongCell)), false);
      });

      await t.test('marques, scans et aides refusés avant le go', async () => {
        const before = p1.state;
        const after = p1.mark();
        await p1.send(flag, { ...clickAt(wrongCell), mark: 1 });
        await p1.send(tool, hex ? { roomId } : clickAt(wrongCell));
        await p1.quiet(after, [...versusEvents, readyEvent, goEvent]);
        assert.deepEqual(p1.state, before);
      });

      const readyAction = style === 'flash' ? readyEvent : click;
      const readyPayload = (player) => style === 'flash' ? { roomId } : clickAt(player.state.startCell);
      await t.test('le premier prêt ne révèle rien', async () => {
        const before = players.map((player) => visibleGrid(player.state));
        const marks = players.map((player) => player.mark());
        await p1.send(readyAction, readyPayload(p1));
        const ready = await Promise.all(players.map((player, index) => player.wait(marks[index], readyEvent)));
        assert.equal(ready[0].data.startSync.myReady, true);
        assert.equal(ready[1].data.startSync.opponentReady, true);
        await Promise.all(players.map((player, index) =>
          player.quiet(marks[index], [...versusEvents, goEvent])));
        assert.deepEqual(players.map((player) => visibleGrid(player.state)), before);
      });

      let go;
      await t.test('le second prêt donne le go aux deux joueurs avec le même plateau', async () => {
        const marks = players.map((player) => player.mark());
        const firstReady = p1.events.findLast(({ event }) => event === readyEvent);
        if (!firstReady) await p1.send(readyAction, readyPayload(p1));
        const second = p2.action(readyAction, readyPayload(p2), goEvent, undefined, name + ' · go');
        go = await Promise.all([p1.wait(marks[0], goEvent), second]);
        assert(Math.abs(go[1].time - go[0].time) < 500, 'Go reçu à des instants différents');
        for (const [index, { data }] of go.entries()) {
          assert.equal(data.boardIndex, 0);
          assert.equal(data.state.startSync.done, true);
          assert(cells(data.state).some(opened), 'Aucune case révélée au go');
          if (style === 'full') {
            assert(opened(at(data.state, data.state.startCell)), 'La case de départ reste masquée');
          }
          assertProgress(data.opponent, players[1 - index], 0);
        }
        assert.deepEqual(visibleGrid(go[0].state), visibleGrid(go[1].state));
      });

      let lastBoardZero;
      if (go) {
        await t.test('chacun reçoit la progression adverse pendant le jeu et au plateau suivant', async () => {
          const marks = players.map((player) => player.mark());
          for (let turn = 0; turn < cells(go[0].state).length && p1.state.boardIndex === 0; turn++) {
            const cell = pickCell(p1.state);
            assert(cell, 'Aucune case jouable sur le plateau 0');
            lastBoardZero = p1.state;
            const updates = await Promise.all(players.map((player) => player.action(
              click, clickAt(cell), versusEvents, undefined, turn === 0 ? name + ' · clic' : undefined)));
            assert.equal(updates[0].state.boardIndex, updates[1].state.boardIndex);
            assert.deepEqual(visibleGrid(updates[0].state), visibleGrid(updates[1].state));
            if (turn === 0 && updates[0].state.boardIndex === 0) {
              for (const [index, player] of players.entries()) {
                const { data } = await player.wait(marks[index], progressEvent,
                  (data) => data.opponent?.boardIndex === 0);
                assertProgress(data.opponent, players[1 - index], 0);
                assert.equal(data.opponent.progressPct, updates[1 - index].state.progressPct);
              }
            }
          }
          for (const [index, player] of players.entries()) {
            const next = await player.wait(marks[index], advanceEvent);
            assert.equal(next.state.boardIndex, 1);
            const { data } = await player.wait(marks[index], progressEvent,
              (data) => data.opponent?.boardIndex === 1);
            assertProgress(data.opponent, players[1 - index], 1);
          }
        });

        if (p1.state.boardIndex === 1 && p2.state.boardIndex === 1) {
          // La couture n'existe qu'en Full : en Flash chaque plateau est une grille Flash indépendante.
          if (!hex && style === 'full') {
            await t.test('plateau 1 · reprise révélée de la ligne du bas', () => {
              assertCarry(lastBoardZero, p1.state);
              assertCarry(lastBoardZero, p2.state);
            });
          } else if (!hex) {
            await t.test('plateau 1 · Flash affiché directement, identique pour les deux', () => {
              assert(cells(p1.state).some(opened), 'Aucune case révélée sur le plateau 1');
              assert.deepEqual(visibleGrid(p1.state), visibleGrid(p2.state));
            });
          }

          await t.test('plateau 1 · mêmes cases et indices après un clic identique', async () => {
            const cell = pickCell(p1.state);
            assert(cell, 'Aucune case jouable sur le plateau 1');
            const updates = await Promise.all(players.map((player) =>
              player.action(click, clickAt(cell), versusEvents, undefined, name + ' · plateau 1')));
            assert.deepEqual(visibleGrid(updates[0].state), visibleGrid(updates[1].state));
            assertPrivateGrid(updates[0].state);
            assertPrivateGrid(updates[1].state);
          });
        }
      }

      let ended;
      await t.test('abandon · victoire adverse et mines révélées par match_end', async () => {
        const marks = players.map((player) => player.mark());
        await p1.send('versus:forfeit', { roomId });
        ended = await Promise.all(players.map((player, index) => player.wait(marks[index], endEvent)));
        for (const [index, { data }] of ended.entries()) {
          assert.equal(data.myResult, index === 0 ? 'loss' : 'win');
          const reveal = data.myRevealState;
          const mines = cells(reveal).filter((cell) => cell.isMine);
          assert.equal(mines.length, hex ? reveal.view.totalMines : reveal.mines);
          assert(mines.length > 0 && mines.every(opened));
        }
        assert.deepEqual(visibleGrid(ended[0].data.myRevealState), visibleGrid(ended[1].data.myRevealState));
      });

      if (ended) {
        await t.test('revanche · deux demandes ouvrent une nouvelle partie', async () => {
          const marks = players.map((player) => player.mark());
          await p2.exchange('versus:rematch', { roomId }, lobbyEvent,
            (data) => data.players.some((player) => player.pseudo === p2.identity.pseudo && player.rematchWanted));
          await Promise.all(players.map((player, index) => player.quiet(marks[index], [startEvent])));
          await p1.send('versus:rematch', { roomId });
          for (const [index, player] of players.entries()) {
            const { data } = await player.wait(marks[index], startEvent);
            assert.equal(data.roomId, roomId);
            assert.equal(data.boardIndex, 0);
            assert.equal(data.state.boardsCleared, 0);
            assert.equal(data.state.startSync.done, false);
            assert.equal(data.state.startSync.myReady, false);
            assertProgress(data.opponent, players[1 - index], 0);
          }
        });
      }
    });
  }
}
