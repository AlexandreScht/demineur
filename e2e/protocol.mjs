import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { io } from 'socket.io-client';

export const options = { latency: 0 };
export const timings = [];
const url = process.env.SOCKET_URL || 'http://localhost:3005';
const versusFullEvents = [
  'versus:match_start', 'versus:start_sync_go', 'versus:state_update', 'versus:board_advance',
];

export const position = (cell) => 'x' in cell
  ? { x: cell.x, y: cell.y }
  : { col: cell.col, row: cell.row };

export const key = (cell) => Object.values(position(cell)).join(',');
export const cells = (state) => (state.grid ?? state.view.grid).flat();
export const at = (state, cell) => 'x' in cell
  ? state.grid[cell.y][cell.x]
  : (state.view ?? state).grid[cell.col][cell.row];
export const opened = (cell) => cell.isOpen ?? cell.revealed;

function changed(grid, changes, hex) {
  const next = grid.map((group) => group.slice());
  for (const cell of changes) {
    // Une mise à jour de cellule publique remplace son ancienne vue.
    const [group, index] = hex ? [cell.col, cell.row] : [cell.y, cell.x];
    next[group][index] = cell;
  }
  return next;
}

function patch(state, packet, hex) {
  const {
    roomId, changes, view, exploded, lastHint, rev, state: fields, ...summary
  } = packet;
  if (!hex) {
    return { ...state, ...summary, ...fields, grid: changed(state.grid, changes ?? [], false) };
  }
  const { grid, ...viewFields } = view ?? {};
  return {
    ...state,
    ...summary,
    ...fields,
    view: {
      ...state.view,
      ...summary,
      ...viewFields,
      grid: grid ?? changed(state.view.grid, changes ?? [], true),
    },
  };
}

function reduce(state, event, data) {
  if (['init_game', 'level_complete', 'hex:init_game', 'hex:level_complete'].includes(event)) {
    return { ...state, ...data };
  }
  if (event === 'update_grid') return patch(state, { changes: data }, false);
  if (['update_mines', 'update_scans', 'explosion'].includes(event)) return { ...state, ...data };
  if (event === 'hex:update') return { ...state, ...data };
  if (event === 'hex:delta') return patch(state, data, true);
  if (event === 'hex:hint_result') {
    return patch(state, { hintsLeft: data.hintsLeft }, true);
  }
  if (event === 'versus:delta' && (data.boardIndex ?? state.boardIndex) === state.boardIndex) {
    return patch(state, data, state.gameType === 'hexcells');
  }
  if (versusFullEvents.includes(event)) return data.state;
  return state;
}

export class Client {
  constructor(context, name, { deltas = true } = {}) {
    this.name = name;
    this.identity = { pseudo: 'e2e' + randomUUID().slice(0, 8), tag: '0001' };
    this.events = [];
    this.listeners = new Set();
    this.state = null;
    this.closed = false;
    this.socket = io(url, {
      autoConnect: false, forceNew: true, reconnection: false,
      transports: ['websocket'], timeout: 5000, auth: { deltas: Number(deltas) },
    });
    this.socket.onAny((event, data) => {
      if (options.latency) setTimeout(() => this.record(event, data), options.latency / 2);
      else this.record(event, data);
    });
    for (const event of ['connect', 'disconnect', 'connect_error']) {
      this.socket.on(event, (data) => this.record(event, data));
    }
    context.after(() => {
      this.closed = true;
      this.socket.disconnect();
    });
  }

  record(event, data) {
    if (this.closed) return;
    this.state = reduce(this.state, event, data);
    const entry = { event, data, state: this.state, time: performance.now() };
    this.events.push(entry);
    for (const notify of this.listeners) notify(entry);
  }

  mark() {
    return this.events.length;
  }

  wait(after, events, predicate = () => true, timeout = 10000 + options.latency * 2) {
    const names = [events].flat();
    const matches = ({ event, data }) => names.includes(event) && predicate(data, event);
    const old = this.events.slice(after).find(matches);
    if (old) return Promise.resolve(old);
    return new Promise((resolve, reject) => {
      const notify = (entry) => {
        if (!matches(entry)) return;
        clearTimeout(timer);
        this.listeners.delete(notify);
        resolve(entry);
      };
      const timer = setTimeout(() => {
        this.listeners.delete(notify);
        const seen = this.events.slice(after).slice(-8).map(({ event, data }) =>
          data?.reason ? event + '(' + data.reason + ')' : event);
        reject(new Error(this.name + ' attend ' + names.join('/') + ' · reçu ' + (seen.join(', ') || '∅')));
      }, timeout);
      this.listeners.add(notify);
    });
  }

  async connect() {
    const after = this.mark();
    this.socket.connect();
    const result = await this.wait(after, ['connect', 'connect_error'], () => true, 6000);
    assert.equal(result.event, 'connect', url + ' · ' + (result.data?.message ?? ''));
  }

  async send(event, data) {
    if (options.latency) await sleep(options.latency / 2);
    assert(this.socket.connected, this.name + ' est déconnecté');
    this.socket.emit(event, data);
  }

  async exchange(event, data, responses, predicate, timeout) {
    const after = this.mark();
    await this.send(event, data);
    return this.wait(after, responses, predicate, timeout);
  }

  async action(event, data, responses, predicate, sample) {
    const start = performance.now();
    const entry = await this.exchange(event, data, responses, predicate);
    if (sample) {
      const elapsed = entry.time - start;
      timings.push({ scénario: sample, événement: entry.event, ms: Math.round(elapsed) });
      assert(elapsed >= options.latency - 5, 'Le délai artificiel doit précéder la mise à jour');
    }
    return entry;
  }

  async quiet(after, events) {
    await sleep(250 + options.latency);
    assert.deepEqual(this.events.slice(after).filter((entry) => events.includes(entry.event)), [],
      this.name + ' a reçu une modification inattendue');
  }
}

export const msEvents = ['update_grid', 'explosion', 'level_complete', 'game_win', 'game_over'];
export const hexEvents = ['hex:update', 'hex:delta', 'hex:level_complete', 'hex:game_win', 'hex:game_over'];
export const versusEvents = ['versus:state_update', 'versus:delta', 'versus:board_advance', 'versus:match_end'];

export function assertPrivateGrid(state) {
  const forbidden = ['isMine', 'neighborCount', 'lyingNumbers', 'adjacentMines', 'distantMines'];
  for (const cell of cells(state).filter((cell) => !opened(cell))) {
    for (const field of forbidden) {
      assert(!Object.hasOwn(cell, field), key(cell) + ' expose ' + field);
    }
  }
}

export function visibleGrid(state) {
  return cells(state).map((cell) => ({
    ...position(cell),
    active: cell.active ?? true,
    open: Boolean(opened(cell)),
    clue: clue(cell),
  }));
}

export function clue(cell) {
  if (cell.isMine) return 'mine';
  return cell.lyingNumbers ?? cell.neighborCount ??
    (cell.isDistant ? cell.distantMines : cell.adjacentMines) ?? null;
}
