/**
 * pdm_cache.js — 解析结果磁盘缓存（主进程 API）
 *
 * 基准数据（bench_startup.js 实测）：7.9 MB / 1200 表的 PDM，完整解析约 1.5 s，
 * 而缓存 JSON 反序列化仅约 67 ms（≈30× 提速）。启动恢复会话时优先走缓存。
 *
 * 缓存失效键：绝对路径 + 文件大小 + mtime（毫秒）。任一变化即视为失效并重新解析。
 * 版本号 CACHE_VERSION 变更（解析器结构变化）时全量缓存自动失效。
 *
 * 读写任务全部交给常驻工作线程（pdm_cache_worker.js）：JSON.parse/stringify
 * 都是同步 CPU 操作，放主进程会阻塞事件循环。线程崩溃/超时按"未命中"处理，
 * 自动回退全量解析——缓存永远不能影响主流程。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { app } = require('electron');

const WORKER_PATH = path.join(__dirname, 'pdm_cache_worker.js');
// 测试可用环境变量缩短超时；生产默认 30s。
const TASK_TIMEOUT_MS = Number(process.env.PDM_CACHE_TIMEOUT_MS) || 30000;

let cacheDirPromise = null;
let worker = null;
let workerGeneration = 0;
let jobSeq = 0;
const pending = new Map(); // jobId → { resolve, timer }
const writeChains = new Map(); // filePath → 串行写入 Promise（避免同文件旧结果后写覆盖新结果）

function getCacheDir() {
    if (!cacheDirPromise) {
        cacheDirPromise = new Promise((resolve) => {
            try {
                const dir = path.join(app.getPath('userData'), 'pdm-cache');
                fs.mkdir(dir, { recursive: true }, () => resolve(dir));
            } catch (_e) {
                // app 未就绪等异常场景：退化为临时目录（仍可用，仅不持久）
                resolve(path.join(require('os').tmpdir(), 'pdm-reader-cache'));
            }
        });
    }
    return cacheDirPromise;
}

function failAllPending() {
    for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.resolve(null);
    }
    pending.clear();
}

function retireWorker(gen) {
    if (!worker || worker._pdmGeneration !== gen) return;
    const old = worker;
    worker = null;
    failAllPending();
    old.terminate().catch(() => { });
}

function ensureWorker() {
    if (worker) return worker;
    const gen = ++workerGeneration;
    const w = new Worker(WORKER_PATH);
    w._pdmGeneration = gen;
    worker = w;
    w.on('message', (msg) => {
        if (worker !== w) return;
        if (!msg || !msg.jobId) return;
        const p = pending.get(msg.jobId);
        if (!p) return;
        pending.delete(msg.jobId);
        clearTimeout(p.timer);
        p.resolve(msg);
    });
    w.on('error', () => {
        if (worker !== w) return;
        retireWorker(gen);
    });
    w.on('exit', (code) => {
        if (worker !== w) return;
        // 正常退出（异常路径，正常情况下常驻）；异常退出则让下一代重建。
        if (code !== 0 || pending.size > 0) retireWorker(gen);
        else worker = null;
    });
    return w;
}

/** 投递任务给缓存线程；失败/超时统一 resolve(null)（读=未命中，写=放弃） */
function callWorker(task) {
    return new Promise((resolve) => {
        let jobId = 0;
        let gen = 0;
        const timer = setTimeout(() => {
            pending.delete(jobId);
            // 超时必须回收挂起的线程，否则后续任务会一直排在坏线程后面，
            // 每个都等到 30s 超时；重建后新一代线程可继续服务。
            retireWorker(gen);
            resolve(null);
        }, TASK_TIMEOUT_MS);
        try {
            const w = ensureWorker();
            gen = w._pdmGeneration;
            jobId = ++jobSeq;
            task.jobId = jobId;
            pending.set(jobId, { resolve, timer });
            w.postMessage(task);
        } catch (_e) {
            clearTimeout(timer);
            if (jobId) pending.delete(jobId);
            resolve(null);
        }
    });
}

/**
 * 读取缓存。命中返回 { tables, cached: true }，未命中返回 null。
 * IO 与 JSON.parse 都在缓存线程完成，主进程只等结果。
 */
async function loadCachedTables(filePath, expectedStat) {
    try {
        const stat = expectedStat || await fs.promises.stat(filePath);
        const dir = await getCacheDir();
        const msg = await callWorker({ type: 'read', dir, filePath, size: stat.size, mtimeMs: stat.mtimeMs });
        if (msg && msg.ok && Array.isArray(msg.tables)) {
            // worker 读完后再核对一次源文件，防止读取窗口内被替换。
            const current = await fs.promises.stat(filePath);
            if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) return null;
            return { tables: msg.tables, cached: true, sourceStat: { size: stat.size, mtimeMs: stat.mtimeMs } };
        }
        return null;
    } catch (_e) {
        return null; // 未命中 / 损坏：一律回退全量解析
    }
}

/**
 * 写入缓存：序列化+写盘都在缓存线程（fire-and-forget，失败静默——
 * 缓存永远不能影响主流程）。
 */
function saveCachedTables(filePath, tables, sourceStat) {
    const previous = writeChains.get(filePath) || Promise.resolve();
    const next = previous.catch(() => { }).then(async () => {
        try {
            const stat = sourceStat || await fs.promises.stat(filePath);
            // 写缓存前确认源文件仍是解析时那一版；否则旧结构不能挂到新 mtime 的 key。
            const current = await fs.promises.stat(filePath);
            if (current.size !== stat.size || current.mtimeMs !== stat.mtimeMs) return;
            const dir = await getCacheDir();
            await callWorker({ type: 'write', dir, filePath, size: stat.size, mtimeMs: stat.mtimeMs, tables });
        } catch (_e) {
            // 静默失败：缓存写入失败不影响功能，下次启动重新解析即可
        }
    });
    writeChains.set(filePath, next);
    next.finally(() => {
        if (writeChains.get(filePath) === next) writeChains.delete(filePath);
    });
}

/** 清空全部缓存（设置/调试用） */
async function clearCache() {
    try {
        const dir = await getCacheDir();
        const names = await fs.promises.readdir(dir);
        await Promise.all(names.map(n => fs.promises.unlink(path.join(dir, n)).catch(() => { })));
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

module.exports = { loadCachedTables, saveCachedTables, clearCache };
