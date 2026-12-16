/**
 * pdm_worker.js — worker_threads 解析工作线程入口（一次性任务线程）
 *
 * 职责：解析 PDM 文件（CPU 密集：fast-xml-parser 占链路 90%+ 耗时）。
 * 缓存读写已迁至常驻线程 pdm_cache_worker.js。
 *
 * 协议：工作线程 → { type:'result', jobId, ok, ... }
 */
'use strict';

const { workerData, parentPort } = require('worker_threads');
const { parsePDMWithMeta } = require('./pdm_parser');

const job = workerData || {};
const t0 = Date.now();

function done(msg) {
    parentPort.postMessage(Object.assign({ type: 'result', jobId: job.jobId, durationMs: Date.now() - t0 }, msg));
}

try {
    const { tables, sourceStat } = parsePDMWithMeta(job.filePath);
    done({ ok: true, tables, count: tables.length, sourceStat });
} catch (err) {
    const msg = err && err.code === 'ENOENT'
        ? '文件不存在或路径不可访问: ' + job.filePath
        : (err && err.message) || '未知解析错误';
    done({ ok: false, error: msg });
}
