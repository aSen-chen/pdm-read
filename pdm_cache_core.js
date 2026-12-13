/**
 * pdm_cache_core.js — 缓存纯函数核心（不依赖 electron，主进程与 worker 均可用）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_VERSION = 2; // v2: 表结构新增 references，键类型语义改为 PK/AK（旧缓存自动失效）
const MAX_FILES = 64; // 最多保留的缓存条目数，防止目录无限增长

function cacheKey(filePath, stat) {
    const h = crypto.createHash('sha1');
    h.update(path.resolve(filePath).toLowerCase());
    h.update('|' + stat.size + '|' + stat.mtimeMs);
    return h.digest('hex');
}

function isProbablyValidPayload(payload) {
    return payload &&
        typeof payload === 'object' &&
        payload.version === CACHE_VERSION &&
        Array.isArray(payload.tables);
}

/** 读取缓存文件；未命中/损坏返回 null */
async function readCacheFile(dir, filePath, stat) {
    try {
        const file = path.join(dir, cacheKey(filePath, stat) + '.json');
        const raw = await fs.promises.readFile(file, 'utf-8');
        const payload = JSON.parse(raw);
        if (!isProbablyValidPayload(payload)) return null;
        return payload.tables;
    } catch (_e) {
        return null;
    }
}

/** 写入缓存文件（幂等 mkdir；含 LRU 清理） */
async function writeCacheFile(dir, filePath, stat, tables) {
    await fs.promises.mkdir(dir, { recursive: true }).catch(() => { });
    const payload = {
        version: CACHE_VERSION,
        source: path.resolve(filePath),
        cachedAt: new Date().toISOString(),
        count: tables.length,
        tables,
    };
    await fs.promises.writeFile(path.join(dir, cacheKey(filePath, stat) + '.json'), JSON.stringify(payload), 'utf-8');
    await pruneCache(dir).catch(() => { });
}

/** 缓存清理：按 mtime 从旧到新删除，保留最新 MAX_FILES 个 */
async function pruneCache(dir) {
    let names;
    try {
        names = await fs.promises.readdir(dir);
    } catch (_e) {
        return;
    }
    if (names.length <= MAX_FILES) return;
    const entries = [];
    for (const name of names) {
        if (!name.endsWith('.json')) continue;
        try {
            const st = await fs.promises.stat(path.join(dir, name));
            entries.push({ name, mtime: st.mtimeMs });
        } catch (_e) { /* 竞态：文件已被删 */ }
    }
    entries.sort((a, b) => a.mtime - b.mtime);
    const excess = entries.length - MAX_FILES;
    for (let i = 0; i < excess; i++) {
        fs.promises.unlink(path.join(dir, entries[i].name)).catch(() => { });
    }
}

module.exports = {
    CACHE_VERSION,
    MAX_FILES,
    cacheKey,
    isProbablyValidPayload,
    readCacheFile,
    writeCacheFile,
    pruneCache,
};
