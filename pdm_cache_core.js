/**
 * pdm_cache_core.js — 缓存纯函数核心（不依赖 electron，主进程与 worker 均可用）
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const CACHE_VERSION = 3; // v3: 文本保真、Mandatory/AllowNull 兼容、解析结果绑定 sourceStat
const MAX_FILES = 64; // 最多保留的缓存条目数，防止目录无限增长

function cacheKey(filePath, stat) {
    const h = crypto.createHash('sha1');
    // Windows 文件系统大小写不敏感；在大小写敏感文件系统上保留原样，
    // 避免 /Models/A.pdm 与 /models/a.pdm 生成同一个缓存 key。
    const resolved = path.resolve(filePath);
    h.update(process.platform === 'win32' ? resolved.toLowerCase() : resolved);
    h.update('|' + stat.size + '|' + stat.mtimeMs);
    return h.digest('hex');
}

function isProbablyValidPayload(payload) {
    return !!payload &&
        typeof payload === 'object' &&
        payload.version === CACHE_VERSION &&
        Array.isArray(payload.tables) &&
        // count 是写入时的冗余校验；缺失或与 tables 长度不符视为损坏缓存。
        (typeof payload.count !== 'number' || payload.count === payload.tables.length);
}

function statMatches(a, b) {
    return !!a && !!b && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/** 读取缓存文件；未命中/损坏返回 null */
async function readCacheFile(dir, filePath, stat) {
    try {
        const file = path.join(dir, cacheKey(filePath, stat) + '.json');
        const raw = await fs.promises.readFile(file, 'utf-8');
        const payload = JSON.parse(raw);
        if (!isProbablyValidPayload(payload)) return null;
        // 命中缓存后再确认源文件未在读取期间发生变化，防止返回已失效的结构。
        try {
            const current = await fs.promises.stat(filePath);
            if (!statMatches(current, stat)) return null;
        } catch (_e) {
            return null;
        }
        // 访问即刷新缓存文件 mtime，使 pruneCache 的 mtime 淘汰近似 LRU。
        fs.promises.utimes(file, new Date(), new Date()).catch(() => { });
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
    const target = path.join(dir, cacheKey(filePath, stat) + '.json');
    const tmp = path.join(dir, '.' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.tmp');
    try {
        await fs.promises.writeFile(tmp, JSON.stringify(payload), 'utf-8');
        await fs.promises.rename(tmp, target);
    } catch (err) {
        await fs.promises.unlink(tmp).catch(() => { });
        throw err;
    }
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
    const entries = (await Promise.all(names
        .filter(name => name.endsWith('.json'))
        .map(async (name) => {
            try {
                const st = await fs.promises.stat(path.join(dir, name));
                return { name, mtime: st.mtimeMs };
            } catch (_e) {
                return null; // 竞态：文件已被删
            }
        }))).filter(Boolean);
    entries.sort((a, b) => a.mtime - b.mtime);
    const excess = entries.length - MAX_FILES;
    await Promise.all(entries.slice(0, Math.max(0, excess)).map(entry =>
        fs.promises.unlink(path.join(dir, entry.name)).catch(() => { })));
}

module.exports = {
    CACHE_VERSION,
    MAX_FILES,
    cacheKey,
    isProbablyValidPayload,
    statMatches,
    readCacheFile,
    writeCacheFile,
    pruneCache,
};
