// Branchement de la réplique sur la socket (engine/versusSession.ts), contre le vrai match et le vrai protocole
// (versus/match.js, versus/localPlay.js) : départ, reprise, « prêt » réémis, autre onglet, sursis.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VersusSession } from '../src/engine/versusSession.ts';

const require = createRequire(import.meta.url);
const SERVER = fileURLToPath(new URL('../../server/', import.meta.url));
// Déploiement « client/ seul » (Vercel) : pas de serveur à qui parler.
const skip = existsSync(SERVER) ? false : 'dépôt partiel (server/ absent)';
const { VersusMatch } = skip ? {} : require(`${SERVER}versus/match`);
const { playBatch, localState, pendingBoards } = skip ? {} : require(`${SERVER}versus/localPlay`);

const copy = value => JSON.parse(JSON.stringify(value));
const visible = state => copy({ ...state, startSync: undefined });

const CONFIG = {
    gameType: 'minesweeper', format: 'rounds', rounds: 3,
    minesweeperConfig: { difficulty: 'easy', hp: 3 },
};
const HEX = { gameType: 'hexcells', format: 'rounds', rounds: 3, hexSettings: { preset: 'easy', mistakesAllowed: 3 } };

/** Serveur réduit : le match, le pilote 's' et ce que les handlers envoient à ce joueur. */
function setup({ config = CONFIG, seed = 'session' } = {}) {
    const match = new VersusMatch({ roomId: 'R', hostKey: 'a', config, masterSeed: seed, runTask: null });
    match.addPlayer({ accountKey: 'a', pseudo: 'a', tag: '1111' });
    match.addPlayer({ accountKey: 'b', pseudo: 'b', tag: '2222' });
    match.start('a');
    const player = match.players.get('a');
    player.pilot = 's';
    const emitted = [];
    const socket = {
        connected: true,
        emit(event, payload, ack) { emitted.push({ event, payload: copy(payload), ack }); },
    };
    const seen = { view: null, advanced: [], superseded: false, warnings: [] };
    const session = new VersusSession(socket, {
        show: view => { seen.view = view; },
        advanced: info => seen.advanced.push(info),
        superseded: value => { seen.superseded = value; },
        warn: message => seen.warnings.push(message),
    });
    const state = () => ({ roomId: 'R', config: match.config, state: copy(match.getPlayerState('a')) });
    const matchStart = () => session.matchStart(
        { ...state(), ...(match.startSyncDone ? { local: copy(localState(match, 'a')) } : {}) }, 'a');
    const press = (key) => {
        const { startCell } = match.players.get(key);
        if (match.config.style === 'flash') match.markFlashReady(key);
        else if (match.gameType === 'minesweeper') match.msClick(key, startCell.x, startCell.y);
        else match.hexReveal(key, startCell.col, startCell.row);
    };
    const go = () => {
        press('a'); press('b');
        session.startGo({ roomId: 'R', local: copy(localState(match, 'a')) });
    };
    const start = () => { matchStart(); go(); };
    /** Le serveur traite les versus:play reçus, comme handlers/versus.js. */
    const serve = () => {
        for (const { event, payload, ack } of emitted.splice(0)) {
            if (event !== 'versus:play') continue;
            const reply = playBatch(match, 'a', 's', payload);
            if (reply.ok) for (const board of pendingBoards(match, player)) session.board(copy(board));
            ack(copy(reply));
        }
    };
    const safe = () => {
        const grid = session.replicaState.grid;
        const own = player.game.grid;
        return grid.flat().find(c => !c.isOpen && !own[c.y][c.x].isMine);
    };
    const open = () => { const c = safe(); return session.play({ k: 'o', x: c.x, y: c.y }); };
    const same = () => assert.deepEqual(visible(seen.view.state), visible(match.getPlayerState('a')));
    return { match, player, socket, emitted, seen, session, matchStart, press, go, start, serve, open, safe, same };
}

test('avant le go : rien de local ; au go la réplique prend l’écran, les gestes partent numérotés', { skip }, () => {
    const t = setup();
    assert.equal(t.matchStart(), false);
    assert.equal(t.seen.view, null);
    assert.equal(t.session.play({ k: 'o', x: 0, y: 0 }).ok, false);
    t.go();
    assert.equal(t.seen.view.blocked, null);
    assert.equal(t.seen.view.boardIndex, 0);
    t.same();
    assert.equal(t.open().ok, true);
    assert.deepEqual(t.emitted.map(e => [e.event, e.payload.roomId, e.payload.m, e.payload.actions[0].n]),
        [['versus:play', 'R', 1, 1]]);
    t.serve();
    t.same();
    assert.equal(t.session.unconfirmed, 0);
});

test('coupure avec 5 coups : envoyés une fois au retour, sans changement visible', { skip }, () => {
    const t = setup();
    t.start();
    t.socket.connected = false;
    t.session.disconnected();
    for (let i = 0; i < 5; i += 1) t.open();
    assert.equal(t.emitted.length, 0, 'rien n’est mis en tampon');
    const before = visible(t.seen.view.state);
    t.socket.connected = true;
    assert.equal(t.matchStart(), true);
    assert.deepEqual(visible(t.seen.view.state), before);
    assert.deepEqual(t.emitted.flatMap(e => e.payload.actions.map(a => a.n)), [1, 2, 3, 4, 5]);
    t.serve();
    assert.equal(t.session.unconfirmed, 0);
    assert.deepEqual(visible(t.seen.view.state), before);
    t.same();
    assert.deepEqual(t.seen.warnings, []);
});

test('plateau suivant : annoncé une fois, avec l’état d’avant et d’après', { skip }, () => {
    const t = setup();
    t.start();
    while (t.session.local && t.seen.view.boardIndex === 0) {
        t.open();
        t.serve();
    }
    assert.equal(t.seen.advanced.length, 1);
    assert.equal(t.seen.view.boardIndex, 1);
    assert.equal(t.seen.view.boardsCleared, 1);
    t.same();
});

test('match_start sans `local` (serveur d’un autre moteur) : la réplique rend l’écran', { skip }, () => {
    const t = setup();
    t.start();
    assert.equal(t.session.matchStart({ roomId: 'R', config: t.match.config, state: {} }, 'a'), false);
    assert.equal(t.seen.view, null);
    assert.equal(t.session.local, false);
});

for (const [label, config, expected] of [
    ['Démineur Full', CONFIG, cell => ['versus:ms_click', { roomId: 'R', x: cell.x, y: cell.y }]],
    ['Hexcells Full', HEX, cell => ['versus:hex_reveal', { roomId: 'R', col: cell.col, row: cell.row }]],
    ['Démineur Flash', { ...CONFIG, style: 'flash' }, () => ['versus:start_ready', { roomId: 'R' }]],
]) {
    test(`${label} : « prêt » pendant une coupure, réémis au retour si le joueur n’est pas marqué prêt`, { skip }, () => {
        const t = setup({ config });
        t.matchStart();
        const cell = t.match.players.get('a').startCell;
        t.socket.connected = false;
        t.session.ready('R', cell);
        assert.equal(t.emitted.length, 0);
        t.socket.connected = true;
        t.matchStart();
        assert.deepEqual(t.emitted.splice(0).map(e => [e.event, e.payload]), [expected(cell)]);
        // Reçu cette fois : plus rien à redire.
        t.press('a');
        t.matchStart();
        assert.equal(t.emitted.length, 0);
    });
}

test('« prêt » en ligne : émis tout de suite ; oublié après le go', { skip }, () => {
    const t = setup();
    t.matchStart();
    t.session.ready('R', t.match.players.get('a').startCell);
    assert.equal(t.emitted.splice(0).length, 1);
    t.go();
    t.match.startSyncDone = false;
    t.player.startReady = false;
    t.matchStart();
    assert.equal(t.emitted.length, 0);
});

test('autre onglet : verrou et écran dédié, puis « Reprendre ici » adopte l’état du serveur', { skip }, () => {
    const t = setup();
    t.start();
    t.open();
    t.serve();
    t.session.superseded();
    assert.equal(t.seen.superseded, true);
    assert.equal(t.session.elsewhere, true);
    assert.equal(t.seen.view.blocked, 'superseded');
    assert.equal(t.open().ok, false);
    // L'autre onglet joue pendant ce temps.
    const other = t.match.players.get('a').game.grid.flat().find(c => !c.isOpen && !c.isMine);
    t.match.msFlag('a', other.x, other.y, 1);
    t.session.reclaim('R');
    assert.equal(t.seen.superseded, false);
    assert.equal(t.session.elsewhere, false);
    assert.deepEqual(t.emitted.splice(0).map(e => [e.event, e.payload]), [['versus:join_room', { roomId: 'R' }]]);
    t.matchStart();
    assert.equal(t.seen.view.blocked, null);
    t.same();
    t.open();
    t.serve();
    t.same();
});

test('accusé « NOT_PILOT » : écran « autre onglet »', { skip }, () => {
    const t = setup();
    t.start();
    t.player.pilot = 'autre';
    t.open();
    t.serve();
    assert.equal(t.seen.superseded, true);
});

test('sursis : décompte ramené à l’horloge locale, verrou à zéro, victoire attendue en le dépassant', { skip }, (ctx) => {
    ctx.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const t = setup({ config: { ...CONFIG, format: 'infinite' } });
    t.start();
    // Serveur en avance de 50 s sur l'appareil.
    const corrected = t.session.overtime({
        roomId: 'R', fallenKey: 'b', survivorKey: 'a', targetBoardsCleared: 4,
        startedAt: 1_050_000, endsAt: 1_080_000, durationMs: 30_000, now: 1_050_000,
    }, 'a');
    assert.deepEqual([corrected.startedAt, corrected.endsAt], [1_000_000, 1_030_000]);
    ctx.mock.timers.tick(29_000);
    assert.equal(t.seen.view.blocked, null);
    ctx.mock.timers.tick(1_000);
    assert.equal(t.seen.view.blocked, 'overtime');
});

test('sursis : le survivant qui dépasse la cible attend le résultat', { skip }, () => {
    const t = setup({ config: { ...CONFIG, format: 'infinite' } });
    t.start();
    t.session.overtime({ fallenKey: 'b', survivorKey: 'a', targetBoardsCleared: 0, endsAt: Date.now() + 60_000 }, 'a');
    while (t.seen.view.blocked === null) t.open();
    assert.equal(t.seen.view.blocked, 'result');
    assert.equal(t.seen.view.boardsCleared, 1);
    t.session.end();
});

test('fin : la réplique, le minuteur et le « prêt » sont oubliés', { skip }, () => {
    const t = setup();
    t.start();
    t.session.end();
    assert.equal(t.seen.view, null);
    assert.equal(t.session.local, false);
    assert.equal(t.session.play({ k: 'o', x: 0, y: 0 }).ok, false);
});
