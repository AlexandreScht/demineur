'use strict';
const { Worker } = require('node:worker_threads');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_WORKER_PATH = path.join(__dirname, 'generator.worker.js');

function defaultSize() {
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(2, cpus - 1));
}

// Au-delà, une tâche de fond cède sa place à une tâche plus prioritaire, sinon la nouvelle est refusée :
// la file ne grossit jamais sans borne (précalculs Versus de salons abandonnés, rafales de générations).
const DEFAULT_MAX_QUEUE = 64;

class WorkerPool {
  constructor({ size, timeoutMs = 4000, workerPath, maxQueue = DEFAULT_MAX_QUEUE } = {}) {
    this.size = size || defaultSize();
    this.timeoutMs = timeoutMs;
    this.maxQueue = maxQueue;
    this.workerPath = workerPath || DEFAULT_WORKER_PATH;
    this.workers = new Set(); // entries: { worker, task }
    this.queue = [];
    this.nextId = 1;
    this.closed = false;
  }

  // `priority` (default 0): among queued tasks the highest goes first (FIFO between equals), so that
  // background work (priority < 0, e.g. Versus prefetch) never delays an interactive generation.
  // `timeoutMs` counts from the call, waiting time in the queue included. `signal` (AbortSignal) withdraws
  // a task still queued; a task already running finishes and its result is simply delivered.
  runTask(type, payload, { timeoutMs, priority = 0, signal } = {}) {
    if (this.closed) return Promise.reject(new Error('Worker pool is shut down'));
    if (signal?.aborted) return Promise.reject(new Error('Worker task aborted'));
    return new Promise((resolve, reject) => {
      const task = { id: this.nextId++, type, payload, priority };
      const onAbort = () => {
        if (this._unqueue(task)) task.reject(new Error('Worker task aborted'));
      };
      const settle = (fn) => (value) => {
        clearTimeout(task.deadline);
        signal?.removeEventListener('abort', onAbort);
        fn(value);
      };
      task.resolve = settle(resolve);
      task.reject = settle(reject);
      if (this.queue.length >= this.maxQueue && !this._evictFor(task)) {
        task.reject(new Error('Worker queue full'));
        return;
      }
      task.deadline = setTimeout(() => this._expire(task), timeoutMs ?? this.timeoutMs);
      task.deadline.unref?.(); // a running task already keeps its worker referenced
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(task);
      this._dispatch();
    });
  }

  _unqueue(task) {
    const index = this.queue.indexOf(task);
    if (index < 0) return false;
    this.queue.splice(index, 1);
    return true;
  }

  // Frees a queue slot for `task` by rejecting the newest queued task of strictly lower priority.
  _evictFor(task) {
    let victim = null;
    for (const queued of this.queue) {
      if (queued.priority < task.priority && (!victim || queued.priority <= victim.priority)) victim = queued;
    }
    if (!victim) return false;
    this._unqueue(victim);
    victim.reject(new Error('Worker queue full'));
    return true;
  }

  // Deadline reached: a queued task is withdrawn, a running one takes its worker down with it.
  _expire(task) {
    const err = new Error('Worker task timeout');
    if (this._unqueue(task)) {
      task.reject(err);
      return;
    }
    for (const entry of this.workers) {
      if (entry.task !== task) continue;
      this._drop(entry, err);
      entry.worker.terminate().catch(() => {});
      return;
    }
  }

  _spawn() {
    const worker = new Worker(this.workerPath);
    const entry = { worker, task: null };
    worker.unref();
    worker.on('message', (msg) => {
      const task = entry.task;
      if (!task || !msg || msg.id !== task.id) return;
      this._finish(entry);
      if (msg.ok) task.resolve(msg.result);
      else task.reject(new Error(msg.error || 'Worker task failed'));
      this._dispatch();
    });
    worker.on('error', (err) => this._drop(entry, err));
    worker.on('exit', (code) => this._drop(entry, new Error('Worker exited unexpectedly (code ' + code + ')')));
    this.workers.add(entry);
    return entry;
  }

  _finish(entry) {
    entry.task = null;
    entry.worker.unref();
  }

  // Removes the worker from the pool, rejecting its current task (if any).
  _drop(entry, err) {
    if (!this.workers.has(entry)) return;
    this.workers.delete(entry);
    const task = entry.task;
    entry.task = null;
    if (task) task.reject(err);
    this._dispatch();
  }

  _dispatch() {
    while (this.queue.length && !this.closed) {
      let entry = null;
      for (const e of this.workers) {
        if (!e.task) { entry = e; break; }
      }
      if (!entry && this.workers.size < this.size) entry = this._spawn();
      if (!entry) return;

      let next = 0;
      for (let i = 1; i < this.queue.length; i++) {
        if (this.queue[i].priority > this.queue[next].priority) next = i;
      }
      const [task] = this.queue.splice(next, 1);
      entry.task = task;
      entry.worker.ref();
      entry.worker.postMessage({ id: task.id, type: task.type, payload: task.payload });
    }
  }

  async shutdown() {
    this.closed = true;
    const err = new Error('Worker pool shut down');
    for (const task of this.queue.splice(0)) task.reject(err);
    const entries = [...this.workers];
    this.workers.clear();
    for (const e of entries) {
      if (e.task) e.task.reject(err);
      e.task = null;
    }
    await Promise.all(entries.map((e) => e.worker.terminate()));
    this.closed = false; // pool can be lazily reused
  }
}

let defaultPool = null;
function getDefaultPool() {
  if (!defaultPool) defaultPool = new WorkerPool();
  return defaultPool;
}

module.exports = {
  WorkerPool,
  get defaultPool() { return getDefaultPool(); },
  runTask: (type, payload, opts) => getDefaultPool().runTask(type, payload, opts),
  shutdown: () => (defaultPool ? defaultPool.shutdown() : Promise.resolve()),
};
