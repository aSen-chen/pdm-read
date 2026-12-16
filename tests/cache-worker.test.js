'use strict';
// Isolated cache-worker failure tests: mock Electron app + worker_threads.Worker.
// Set PDM_CACHE_TIMEOUT_MS before loading pdm_cache.js; each test uses a fresh module instance.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

process.env.PDM_CACHE_TIMEOUT_MS = '30';
const workers = [];
class FakeWorker extends EventEmitter {
    constructor() { super(); this.posts = 0; this.terminated = false; workers.push(this); }
    postMessage(task) { this.posts++; this.lastTask = task; }
    terminate() { this.terminated = true; return Promise.resolve(); }
}
const originalLoad = Module._load;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdm-cache-worker-test-'));
Module._load = function (request, parent, isMain) {
    if (request === 'electron') return { app: { getPath: () => tmp } };
    if (request === 'worker_threads') return { Worker: FakeWorker };
    return originalLoad.apply(this, arguments);
};
function freshCache() {
    delete require.cache[require.resolve('../pdm_cache.js')];
    return require('../pdm_cache.js');
}
async function waitFor(predicate) {
    for (let i = 0; i < 200; i++) {
        if (predicate()) return;
        await new Promise(r => setImmediate(r));
    }
    throw new Error('waitFor timeout');
}
const sample = path.join(tmp, 'sample.pdm');
fs.writeFileSync(sample, '<Model/>');

test('超时后回收旧线程，下一次调用使用新线程', async () => {
    workers.length = 0;
    const cache = freshCache();
    assert.equal(await cache.loadCachedTables(sample), null);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].terminated, true);
    const p2 = cache.loadCachedTables(sample);
    await waitFor(() => workers.length === 2);
    workers[1].emit('message', { jobId: workers[1].lastTask.jobId, ok: true, tables: [{ name: 'from-gen2' }] });
    const hit = await p2;
    assert.equal(hit.tables[0].name, 'from-gen2');
});

test('error 后旧线程 exit 不会清掉新线程，也不会误伤新任务', async () => {
    workers.length = 0;
    const cache = freshCache();
    const p1 = cache.loadCachedTables(sample);
    await waitFor(() => workers.length === 1 && workers[0].posts === 1);
    workers[0].emit('error', new Error('boom'));
    assert.equal(await p1, null);
    const p2 = cache.loadCachedTables(sample);
    await waitFor(() => workers.length === 2 && workers[1].posts === 1);
    workers[0].emit('exit', 1);
    workers[1].emit('message', { jobId: workers[1].lastTask.jobId, ok: true, tables: [] });
    const hit = await p2;
    assert.equal(hit.cached, true);
    assert.equal(workers.length, 2);
});

test('过期线程的迟到消息被忽略', async () => {
    workers.length = 0;
    const cache = freshCache();
    const p1 = cache.loadCachedTables(sample);
    await waitFor(() => workers.length === 1 && workers[0].posts === 1);
    const oldJob = workers[0].lastTask.jobId;
    workers[0].emit('error', new Error('boom'));
    assert.equal(await p1, null);
    const p2 = cache.loadCachedTables(sample);
    await waitFor(() => workers.length === 2 && workers[1].posts === 1);
    workers[0].emit('message', { jobId: oldJob, ok: true, tables: [{ name: 'stale' }] });
    let resolved = false;
    p2.then(() => { resolved = true; });
    await new Promise(r => setImmediate(r));
    assert.equal(resolved, false);
    workers[1].emit('message', { jobId: workers[1].lastTask.jobId, ok: true, tables: [] });
    await p2;
});

test('源文件 stat 已变化时不写缓存', async () => {
    workers.length = 0;
    const cache = freshCache();
    const file = path.join(tmp, 'changed.pdm');
    fs.writeFileSync(file, '<Model/>');
    const oldStat = fs.statSync(file);
    fs.writeFileSync(file, '<Model><o:Table Id="T"/></Model>');
    cache.saveCachedTables(file, [], { size: oldStat.size, mtimeMs: oldStat.mtimeMs });
    await new Promise(r => setImmediate(r));
    await new Promise(r => setImmediate(r));
    assert.equal(workers.length, 0);
});

test.after(() => { Module._load = originalLoad; });
