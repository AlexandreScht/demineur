// Versus chez le client (engine/versusLocal.ts) contre le vrai match et le vrai protocole du serveur
// (versus/match.js, versus/localPlay.js) : latence, coupures, trames tardives, doublons, trames perdues,
// rechargements de page. VERSUS_RUNS=n pour fouiller davantage (parties par combinaison).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VersusLocal } from '../src/engine/versusLocal.ts';

const require = createRequire(import.meta.url);
const SERVER = fileURLToPath(new URL('../../server/', import.meta.url));
// Déploiement « client/ seul » (Vercel) : pas de serveur à qui parler.
const skip = existsSync(SERVER) ? false : 'dépôt partiel (server/ absent)';
const { VersusMatch } = skip ? {} : require(`${SERVER}versus/match`);
const { playBatch, localState, pendingBoards } = skip ? {} : require(`${SERVER}versus/localPlay`);
const { createRng, randInt } = skip ? {} : require(`${SERVER}rng`);

const RUNS = Number(process.env.VERSUS_RUNS) || 50;
const copy = value => JSON.parse(JSON.stringify(value));

function createMatch(config, seed) {
    const match = new VersusMatch({ roomId: 'R', hostKey: 'a', config, masterSeed: seed, runTask: null });
    match.addPlayer({ accountKey: 'a', pseudo: 'a', tag: '1111' });
    match.addPlayer({ accountKey: 'b', pseudo: 'b', tag: '2222' });
    match.start('a');
    for (const key of ['a', 'b']) {
        const { startCell } = match.players.get(key);
        if (match.config.style === 'flash') match.markFlashReady(key);
        else if (match.gameType === 'minesweeper') match.msClick(key, startCell.x, startCell.y);
        else match.hexReveal(key, startCell.col, startCell.row);
    }
    return match;
}

/** Vue du serveur sans `startSync` (la réplique le reconstitue) : ce que le joueur doit voir à la fin. */
const visible = state => copy({ ...state, startSync: undefined });

function simulate(config, seed, stats) {
    const rng = createRng(seed);
    const rnd = n => randInt(n, rng);
    let server;
    try {
        server = createMatch(config, seed);
    } catch {
        stats.generationFailures += 1;
        return;
    }
    const player = server.players.get('a');
    const queue = [];
    let now = 0;
    let order = 0;
    const at = (delay, run) => queue.push({ time: now + delay, order: order++, run });
    const rtt = [0, 60, 300, 600][rnd(4)];
    // Un sens d'une connexion : livraison dans l'ordre, après la demi-latence.
    const channel = () => {
        let last = 0;
        const send = (run, alive) => {
            const time = Math.max(last + 0.01, now + rtt / 2 + rnd(20));
            last = time;
            queue.push({ time, order: order++, channel: send, run: () => alive() && run() });
        };
        return send;
    };

    let connection = null;
    let client = null;
    let sockets = 0;
    const warnings = [];
    const sendToClient = (conn, run) => conn.down(run, () => conn.up);
    const sendBoards = (conn) => {
        for (const board of pendingBoards(server, player)) {
            assert.ok(board.b <= player.boardIndex + 1, 'jamais plus d’un plateau d’avance');
            const data = copy(board);
            sendToClient(conn, () => client.board(data));
        }
    };
    // Précalcul du plateau suivant : parfois immédiat, parfois bien plus tard (le client doit alors attendre).
    const prefetch = () => {
        const next = player.boardIndex + 1;
        const ready = () => {
            if (server.status !== 'playing' || !server.hasBoard(next)) return;
            try { server.getOrCreateBoard(next); } catch { return; }
            if (connection && player.pilot === connection.id) sendBoards(connection);
        };
        if (rng() < 0.6) ready();
        else at(rnd(3000), ready);
    };

    const toServer = (conn, message) => conn.toServer(() => {
        const before = player.boardIndex;
        const reply = playBatch(server, 'a', conn.id, message, (result) => {
            if (result.ok) stats.applied += 1;
        });
        if (reply.need) stats.gaps += 1;
        if (reply.error === 'NOT_PILOT') stats.notPilot += 1;
        if (player.boardIndex !== before) {
            stats.boards += 1;
            prefetch();
        }
        if (reply.ok) sendBoards(conn);
        const answer = copy(reply);
        sendToClient(conn, () => client.ack(answer));
    }, () => conn.up || conn.late);

    const io = () => ({
        send(message) {
            const conn = connection;
            const data = copy(message);
            if (rng() < 0.01) { stats.lost += 1; return; }
            toServer(conn, data);
            if (rng() < 0.02) { stats.duplicates += 1; toServer(conn, copy(data)); }
        },
        resync() { stats.resyncs += 1; },
        warn(message) { warnings.push(message); },
    });

    function connect() {
        const conn = { id: `s${sockets++}`, up: true, late: false, toServer: channel(), down: channel() };
        connection = conn;
        conn.toServer(() => {
            player.pilot = conn.id;
            player.sentBoard = -1;
            const local = copy(localState(server, 'a'));
            sendToClient(conn, () => {
                if (!client) {
                    client = new VersusLocal(server.config, io());
                    client.start(local);
                    return;
                }
                const waiting = client.blocked === 'next_board';
                const before = JSON.stringify(client.state());
                client.reconnected(local);
                if (JSON.stringify(client.state()) !== before) {
                    if (waiting) stats.advancedOnReturn += 1;
                    else stats.rollbacks += 1;
                }
            });
            prefetch();
        }, () => conn.up);
    }

    function cut(duration, reload) {
        stats.cuts += 1;
        const old = connection;
        connection = null;
        if (old) {
            old.up = false;
            client?.disconnected();
            if (rng() < 0.5) {
                // Trames déjà parties qui arrivent bien après (bascule wifi/4G).
                old.late = true;
                const delay = rnd(2500);
                for (const event of queue) if (event.channel === old.toServer) event.time += delay;
            }
        }
        if (reload && client) {
            stats.reloads += 1;
            client = null;
        }
        at(duration, connect);
    }

    function play() {
        if (!client || client.blocked || server.status !== 'playing') {
            if (client?.blocked === 'next_board') stats.waits += 1;
            return;
        }
        const ms = config.gameType === 'minesweeper';
        const cells = client.player.game.grid.flat().filter(c => (ms ? !c.isOpen : c.active && !c.revealed));
        if (!cells.length) return;
        const safe = cells.filter(c => !c.isMine);
        const cell = rng() < 0.96 && safe.length ? safe[rnd(safe.length)] : cells[rnd(cells.length)];
        const marked = cell.flag === 1 || cell.flagged || cell.questioned;
        const roll = rng();
        const k = roll < 0.06 ? 'f' : roll < 0.08 ? (ms ? 's' : 'h') : marked ? 'f' : 'o';
        const result = client.play({
            k, x: ms ? cell.x : cell.col, y: ms ? cell.y : cell.row, mark: roll < 0.06 ? rnd(3) : 0,
        });
        if (result.ok) stats.actions += 1;
        stats.ahead = Math.max(stats.ahead, client.boardIndex - player.boardIndex);
    }

    const run = () => {
        while (queue.length) {
            let first = 0;
            for (let i = 1; i < queue.length; i += 1) {
                const delta = queue[i].time - queue[first].time || queue[i].order - queue[first].order;
                if (delta < 0) first = i;
            }
            const [event] = queue.splice(first, 1);
            now = event.time;
            event.run();
        }
    };

    connect();
    for (let t = 700; t < 30000; t += 40 + rnd(160)) at(t, play);
    for (let t = 3000; t < 27000; t += 2500 + rnd(9000)) {
        at(t, () => { if (connection) cut(100 + rnd(4500), rng() < 0.15); });
    }
    run();
    // Une dernière reconnexion rattrape une trame perdue que rien n'a suivie.
    cut(100, false);
    run();

    assert.deepEqual(warnings, [], `${seed} : divergence`);
    assert.equal(client.unconfirmed, 0, `${seed} : tout est confirmé`);
    assert.deepEqual(visible(client.state()), visible(server.getPlayerState('a')), seed);
    if (server.status !== 'playing') stats.finished += 1;
    stats.matches += 1;
    server.cleanup();
}

test('latences, coupures, trames tardives, doublons, pertes, rechargements : mêmes états finaux, aucun retour en arrière', { skip }, () => {
    const stats = {
        matches: 0, actions: 0, applied: 0, boards: 0, waits: 0, cuts: 0, reloads: 0, duplicates: 0, lost: 0,
        gaps: 0, notPilot: 0, resyncs: 0, rollbacks: 0, advancedOnReturn: 0, ahead: 0, finished: 0,
        generationFailures: 0,
    };
    for (const gameType of ['minesweeper', 'hexcells']) {
        for (const style of ['full', 'flash']) {
            for (const format of ['rounds', 'infinite']) {
                for (let i = 0; i < RUNS; i += 1) {
                    simulate({
                        gameType, style, format, rounds: 3, minesweeperConfig: { difficulty: 'easy', hp: 8 },
                        hexSettings: { preset: 'easy', mistakesAllowed: 8 },
                        infiniteOptions: { restoreHeart: true, heartEvery: 3 },
                    }, `local:${gameType}:${style}:${format}:${i}`, stats);
                }
            }
        }
    }
    console.log(`MESURE versusLocal : ${JSON.stringify(stats)}`);
    assert.ok(stats.matches >= 400 || RUNS < 50, `matchs : ${stats.matches}`);
    assert.equal(stats.rollbacks, 0);
    assert.equal(stats.resyncs, 0);
    assert.ok(stats.ahead <= 1);
    assert.ok(stats.duplicates > 0 && stats.gaps > 0 && stats.reloads > 0 && stats.boards > 0 && stats.waits > 0);
});

// --- Cas unitaires ---

const CONFIG = {
    gameType: 'minesweeper', format: 'rounds', rounds: 2,
    minesweeperConfig: { difficulty: 'easy', hp: 3 },
};

function setup(config = CONFIG) {
    const server = createMatch(config, 'unit');
    server.players.get('a').pilot = 's';
    const sent = [];
    const events = { advanced: [], warnings: [], resyncs: 0 };
    const client = new VersusLocal(server.config, {
        send: message => sent.push(copy(message)),
        resync: () => { events.resyncs += 1; },
        warn: message => events.warnings.push(message),
        advanced: info => events.advanced.push(info),
    });
    client.start(copy(localState(server, 'a')));
    const cells = () => client.player.game.grid.flat();
    const safe = () => cells().find(c => !c.isOpen && !c.isMine);
    const open = () => client.play({ k: 'o', x: safe().x, y: safe().y });
    const clear = () => { const board = client.boardIndex; while (!client.blocked && client.boardIndex === board) open(); };
    const flush = () => sent.splice(0).map(m => playBatch(server, 'a', 's', m));
    return { server, client, sent, events, cells, safe, open, clear, flush };
}

test('une action sans effet local n’est pas envoyée', { skip }, () => {
    const { client, sent, cells } = setup();
    const opened = cells().find(c => c.isOpen);
    assert.equal(client.play({ k: 'o', x: opened.x, y: opened.y }).ok, false);
    assert.equal(sent.length, 0);
    assert.equal(client.unconfirmed, 0);
});

test('plateau fini sans le suivant : « Plateau suivant… », puis passage à son arrivée, avec les récompenses', { skip }, () => {
    const { server, client, events, clear, flush } = setup({ ...CONFIG, format: 'infinite' });
    // Le suivant n'était pas prêt au départ : rien n'a été envoyé avec `local`.
    clear();
    assert.equal(client.blocked, 'next_board');
    assert.equal(client.play({ k: 's', x: 0, y: 0 }).ok, false);
    const replies = flush();
    for (const board of pendingBoards(server, server.players.get('a'))) client.board(copy(board));
    for (const reply of replies) client.ack(copy(reply));
    assert.equal(client.blocked, null);
    assert.equal(client.boardIndex, 1);
    assert.equal(events.advanced.length, 1);
    assert.equal(events.advanced[0].boardsCleared, 1);
    assert.equal(events.advanced[0].previous.boardIndex, 0);
    assert.ok(events.advanced[0].rewards);
    assert.deepEqual(events.warnings, []);
    assert.equal(client.unconfirmed, 0);
});

test('dernière manche finie ou sursis dépassé : en attente du résultat', { skip }, () => {
    const rounds = setup({ ...CONFIG, rounds: 1 });
    rounds.clear();
    assert.equal(rounds.client.blocked, 'result');
    assert.equal(rounds.client.state().boardsCleared, 1);

    const overtime = setup({ ...CONFIG, format: 'infinite' });
    overtime.client.survive(0);
    overtime.clear();
    assert.equal(overtime.client.blocked, 'result');
});

test('résumé différent dans l’accusé : avertissement, versus:resync, puis état du serveur et actions en attente', { skip }, () => {
    const { server, client, events, open, flush } = setup();
    open();
    const [reply] = flush();
    client.ack({ ...copy(reply), sum: [9] });
    assert.equal(events.resyncs, 1);
    assert.equal(events.warnings.length, 1);
    open();
    client.resynced(copy(localState(server, 'a')));
    for (const answer of flush()) client.ack(copy(answer));
    assert.equal(client.unconfirmed, 0);
    assert.deepEqual(visible(client.state()), visible(server.getPlayerState('a')));
});

test('trou signalé : renvoi depuis le numéro demandé ; autre onglet : verrou', { skip }, () => {
    const { client, sent, open } = setup();
    open();
    open();
    assert.deepEqual(sent.map(m => m.actions.map(a => a.n)), [[1], [2]]);
    sent.length = 0;
    client.ack({ need: 1 });
    assert.deepEqual(sent[0].actions.map(a => a.n), [1, 2]);
    client.ack({ error: 'NOT_PILOT' });
    assert.equal(client.blocked, 'superseded');
});

test('hors ligne rien ne part ; au retour, tout ce qui n’a pas été reçu part une fois', { skip }, () => {
    const { server, client, sent, open } = setup();
    client.disconnected();
    for (let i = 0; i < 5; i += 1) open();
    assert.equal(sent.length, 0);
    const before = visible(client.state());
    client.reconnected(copy(localState(server, 'a')));
    assert.deepEqual(visible(client.state()), before, 'sans changement visible');
    assert.deepEqual(sent.flatMap(m => m.actions.map(a => a.n)), [1, 2, 3, 4, 5]);
    for (const message of sent.splice(0)) client.ack(copy(playBatch(server, 'a', 's', message)));
    assert.equal(client.unconfirmed, 0);
    assert.deepEqual(visible(client.state()), visible(server.getPlayerState('a')));
});
