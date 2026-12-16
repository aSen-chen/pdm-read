/**
 * pdm_pool.js — 一次性 worker_threads 解析调度（带并发上限）
 *
 * 每个任务 spawn 一个专用 worker（pdm_worker.js），解析完成/失败后立即回收。
 * 并发上限保护：恢复会话可能同时提交几十个文件，无限制地同时拉起几十个
 * worker 会瞬间打满 CPU/内存，造成整机卡死（用户实测复现）。
 * 这里用信号量限流为 min(4, CPU-1)，其余任务排队，先完成先腾位。
 *
 * 返回 Promise<{ tables, count, durationMs }>，reject 带中文错误信息。
 */
'use strict';

const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');

const WORKER_PATH = path.join(__dirname, 'pdm_worker.js');
const WORKER_TIMEOUT_MS = 120000; // 单文件解析超时上限，防止异常文件挂死
const MAX_CONCURRENT = Math.max(2, Math.min(4, (os.cpus().length || 4) - 1));

let running = 0;
const queue = [];

function schedule(job) {
    return new Promise((resolve, reject) => {
        queue.push({ job, resolve, reject });
        drain();
    });
}

function drain() {
    while (running < MAX_CONCURRENT && queue.length > 0) {
        const { job, resolve, reject } = queue.shift();
        running++;
        job().then(resolve, reject).finally(() => {
            running--;
            drain();
        });
    }
}

let jobSeq = 0;

function runWorkerOnce(filePath) {
    return new Promise((resolve, reject) => {
        const jobId = ++jobSeq;
        let settled = false;
        const worker = new Worker(WORKER_PATH, {
            workerData: { filePath, jobId },
        });

        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            worker.terminate().catch(() => { });
            reject(new Error('解析超时（超过 ' + Math.round(WORKER_TIMEOUT_MS / 1000) + ' 秒）'));
        }, WORKER_TIMEOUT_MS);

        worker.on('message', (msg) => {
            if (settled || !msg || msg.type !== 'result' || msg.jobId !== jobId) return;
            settled = true;
            clearTimeout(timer);
            if (msg.ok) {
                resolve({
                    tables: msg.tables,
                    count: msg.count,
                    durationMs: msg.durationMs,
                    sourceStat: msg.sourceStat,
                });
            } else {
                reject(new Error(msg.error || '未知解析错误'));
            }
        });

        worker.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error('解析线程异常: ' + err.message));
        });

        worker.on('exit', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error('解析线程提前退出（code ' + code + '）'));
        });
    });
}

function parseInWorker(filePath) {
    return schedule(() => runWorkerOnce(filePath));
}

// 缓存读写不走本队列：它们由 pdm_cache.js 的常驻线程处理，
// 避免与解析任务争抢并发槽位（解析是主路径，优先保它）。

module.exports = { parseInWorker, MAX_CONCURRENT };
