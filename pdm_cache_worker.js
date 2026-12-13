/**
 * pdm_cache_worker.js — 常驻缓存工作线程
 *
 * 缓存的读写都涉及大对象 JSON 序列化/解析（同步 CPU 操作），放主进程会阻塞
 * 事件循环（恢复 65 文件会话时尤其明显），因此统一丢到本线程执行：
 *   read  — 读缓存文件 + JSON.parse（IPC handler 同步等待结果）
 *   write — JSON.stringify + 写盘（fire-and-forget）
 *
 * 线程内串行处理任务，读优先于写：恢复会话时读是主路径，
 * 不能被排队中的写任务挡住。进程常驻，避免每任务 spawn 的 V8 启动开销。
 *
 * 协议：主进程 → { jobId, type:'read'|'write', dir, filePath, size, mtimeMs, tables? }
 *       本线程   → { jobId, ok, tables?（read 命中时为数组，未命中为 null）, error? }
 */
'use strict';

const { parentPort } = require('worker_threads');
const core = require('./pdm_cache_core');

const reads = [];
const writes = [];
let busy = false;

async function runTask(task) {
    if (task.type === 'read') {
        const tables = await core.readCacheFile(task.dir, task.filePath, { size: task.size, mtimeMs: task.mtimeMs });
        return { ok: true, tables };
    }
    await core.writeCacheFile(task.dir, task.filePath, { size: task.size, mtimeMs: task.mtimeMs }, task.tables);
    return { ok: true };
}

function pump() {
    if (busy) return;
    const task = reads.length > 0 ? reads.shift() : writes.shift();
    if (!task) return;
    busy = true;
    runTask(task)
        .then((result) => parentPort.postMessage({
            jobId: task.jobId,
            ok: result.ok,
            tables: result.tables !== undefined ? result.tables : undefined,
        }))
        .catch((err) => parentPort.postMessage({
            jobId: task.jobId,
            ok: false,
            error: (err && err.message) || String(err),
        }))
        .finally(() => {
            busy = false;
            pump();
        });
}

parentPort.on('message', (task) => {
    if (!task || !task.jobId) return;
    (task.type === 'read' ? reads : writes).push(task);
    pump();
});
