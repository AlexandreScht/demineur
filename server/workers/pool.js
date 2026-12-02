'use strict';
const { Worker } = require('node:worker_threads');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_WORKER_PATH = path.join(__dirname, 'generator.worker.js');

function defaultSize() {
  const cpus = os.availableParallelism ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(2, cpus - 1));
}

class WorkerPool {
  constructor({ size, timeoutMs = 4000, workerPath } = {}) {
    this.size = size || defaultSize();
    this.timeoutMs = timeoutMs;
    this.workerPath = workerPath || DEFAULT_WORKER_PATH;
    this.workers = new Set(); // entries: { worker, task }
    this.queue = [];
    this.nextId = 1;
    this.closed = false;
  }

  runTask(type, payload, { timeoutMs } = {}) {
    if (this.closed) return Promise.reject(new Error('Worker pool is shut down'));
    return new Promise((resolve, reject) => {
      this.queue.push({
        id: this.nextId++, type, payload, resolve, reject,
        timeoutMs: timeoutMs ?? this.timeoutMs,
      });
      this._dispatch();
    });
  }

  _spawn() {
    const worker = new Worker(this.workerPath);
    const entry = { worker, task: null, timer: null };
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
    clearTimeout(entry.timer);
    entry.timer = null;
    entry.task = null;
    entry.worker.unref();
  }

  // Removes the worker from the pool, rejecting its current task (if any).
  _drop(entry, err) {
    if (!this.workers.has(entry)) return;
    this.workers.delete(entry);
    const task = entry.task;
    clearTimeout(entry.timer);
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

      const task = this.queue.shift();
      entry.task = task;
      entry.worker.ref();
      entry.timer = setTimeout(() => {
        const err = new Error('Worker task timeout');
        this._drop(entry, err);
        entry.worker.terminate().catch(() => {});
      }, task.timeoutMs);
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
      clearTimeout(e.timer);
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
