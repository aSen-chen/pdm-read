'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const core = require('../pdm_cache_core');

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'pdm-cache-core-test-')); }

test('cacheKey 绑定 size/mtime，任一变化即不同', () => {
    const a = core.cacheKey('C:\\models\\a.pdm', { size: 10, mtimeMs: 100 });
    assert.notEqual(a, core.cacheKey('C:\\models\\a.pdm', { size: 11, mtimeMs: 100 }));
    assert.notEqual(a, core.cacheKey('C:\\models\\a.pdm', { size: 10, mtimeMs: 101 }));
    assert.equal(a, core.cacheKey('C:\\models\\a.pdm', { size: 10, mtimeMs: 100 }));
});

test('isProbablyValidPayload 校验版本、数组与 count', () => {
    assert.equal(core.isProbablyValidPayload({ version: core.CACHE_VERSION, tables: [] }), true);
    assert.equal(core.isProbablyValidPayload({ version: core.CACHE_VERSION, tables: [], count: 0 }), true);
    assert.equal(core.isProbablyValidPayload({ version: core.CACHE_VERSION, tables: [1], count: 2 }), false);
    assert.equal(core.isProbablyValidPayload({ version: core.CACHE_VERSION - 1, tables: [] }), false);
    assert.equal(core.isProbablyValidPayload(null), false);
});

test('writeCacheFile/readCacheFile 往返并拒绝 stat 已变化的缓存', async () => {
    const dir = tmpDir();
    const file = path.join(dir, 'source.pdm');
    fs.writeFileSync(file, 'abc');
    const stat = fs.statSync(file);
    const tables = [{ name: '00042', columns: [] }];
    await core.writeCacheFile(dir, file, stat, tables);
    assert.deepEqual(await core.readCacheFile(dir, file, stat), tables);
    assert.equal(await core.readCacheFile(dir, file, { size: stat.size, mtimeMs: stat.mtimeMs + 1 }), null);
    assert.equal(await core.readCacheFile(dir, path.join(dir, 'missing.pdm'), stat), null);
});

test('pruneCache 只保留 MAX_FILES 个缓存文件', async () => {
    const dir = tmpDir();
    for (let i = 0; i < core.MAX_FILES + 5; i++) {
        const p = path.join(dir, 'x' + i + '.json');
        fs.writeFileSync(p, '{}');
        const t = new Date(Date.now() - (core.MAX_FILES + 5 - i) * 1000);
        fs.utimesSync(p, t, t);
    }
    await core.pruneCache(dir);
    const left = fs.readdirSync(dir).filter(n => n.endsWith('.json'));
    assert.equal(left.length, core.MAX_FILES);
    assert.equal(left.includes('x0.json'), false);
    assert.equal(left.includes('x' + (core.MAX_FILES + 4) + '.json'), true);
});
