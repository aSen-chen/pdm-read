'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const os = require('os');

const PROJECT_URL = 'https://github.com/aSen-chen/pdm-read';
const RELEASES_LATEST_URL = PROJECT_URL + '/releases/latest';
const TAG_URL = PROJECT_URL + '/releases/tag/v1.5.0';

function loadMain(fakeElectron) {
    const originalLoad = Module._load;
    const originalForceGpu = process.env.PDM_FORCE_GPU;
    process.env.PDM_FORCE_GPU = '1'; // 跳过 tasklist 检测
    Module._load = function (request, parent, isMain) {
        if (request === 'electron') return fakeElectron;
        return originalLoad.call(this, request, parent, isMain);
    };
    try {
        delete require.cache[require.resolve('../main.js')];
        require('../main.js');
    } finally {
        Module._load = originalLoad;
        if (originalForceGpu === undefined) delete process.env.PDM_FORCE_GPU;
        else process.env.PDM_FORCE_GPU = originalForceGpu;
    }
}

function createFakeElectron(version) {
    const handlers = {};
    const opened = [];
    const fakeElectron = {
        app: {
            // 不进入真实窗口生命周期，只注册 IPC handler
            whenReady: () => new Promise(() => {}),
            on: () => {},
            commandLine: { appendSwitch: () => {} },
            getPath: () => os.tmpdir(),
            getVersion: () => version,
            quit: () => {},
        },
        BrowserWindow: class { static getAllWindows() { return []; } },
        ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
        dialog: {},
        shell: { openExternal: async (url) => { opened.push(url); } },
        net: { fetch: async () => { throw new Error('fetch not mocked'); } },
    };
    return { fakeElectron, handlers, opened };
}

test('open-external IPC：首页与 Release 页面在白名单内，其余一律拒绝', async () => {
    const { fakeElectron, handlers, opened } = createFakeElectron('1.4.0');
    loadMain(fakeElectron);

    assert.equal(typeof handlers['open-external'], 'function');
    const rejected = [
        'https://example.com/',
        PROJECT_URL + '/issues',
        PROJECT_URL + '?tab=readme',
        PROJECT_URL + '/releases',
        PROJECT_URL + '/releases/tag/not-a-version',
        PROJECT_URL + '/releases/tag/v1.5.0?x=1',
        'http://github.com/aSen-chen/pdm-read',
        'https://github.com/aSen-chen/pdm-read-evil/releases/latest',
        '',
        null,
    ];
    for (const url of rejected) {
        assert.deepEqual(
            await handlers['open-external']({}, url),
            { success: false, error: '不支持的外部链接' },
            '应拒绝: ' + String(url)
        );
    }
    assert.equal(opened.length, 0, '非白名单地址不得调用 shell.openExternal');

    const allowed = [
        PROJECT_URL,
        RELEASES_LATEST_URL,
        TAG_URL,
        PROJECT_URL + '/releases/tag/v1.5.0-beta.1',
        PROJECT_URL + '/releases/tag/2.0.0',
    ];
    for (const url of allowed) {
        assert.deepEqual(await handlers['open-external']({}, url), { success: true });
    }
    assert.deepEqual(opened, allowed, '应原样打开传入的白名单地址，而不是固定首页');

    fakeElectron.shell.openExternal = async () => { throw new Error('boom'); };
    assert.deepEqual(
        await handlers['open-external']({}, PROJECT_URL),
        { success: false, error: 'boom' }
    );
});

test('check-update IPC：返回版本比较结果、Release 链接，并处理失败与缓存', async () => {
    const { fakeElectron, handlers } = createFakeElectron('1.4.0');
    let fetchCount = 0;
    let nextResponse = null;
    fakeElectron.net.fetch = async () => {
        fetchCount++;
        if (typeof nextResponse === 'function') return nextResponse();
        return nextResponse;
    };
    loadMain(fakeElectron);
    assert.equal(typeof handlers['check-update'], 'function');

    // 1) 远端更新：v1.5.0 > 1.4.0
    nextResponse = {
        ok: true,
        json: async () => ({
            tag_name: 'v1.5.0',
            html_url: TAG_URL,
            name: 'PDM Reader 1.5.0',
            published_at: '2026-12-31T00:00:00Z',
            body: '更新说明',
        }),
    };
    let payload = await handlers['check-update']({}, { force: true });
    assert.equal(payload.ok, true);
    assert.equal(payload.currentVersion, '1.4.0');
    assert.equal(payload.latestVersion, '1.5.0');
    assert.equal(payload.hasUpdate, true);
    assert.equal(payload.releaseUrl, TAG_URL);
    assert.equal(payload.releaseName, 'PDM Reader 1.5.0');
    assert.equal(payload.notes, '更新说明');

    // 2) 同一版本：不提示更新
    nextResponse = {
        ok: true,
        json: async () => ({ tag_name: '1.4.0', html_url: PROJECT_URL + '/releases/tag/v1.4.0' }),
    };
    payload = await handlers['check-update']({}, { force: true });
    assert.equal(payload.ok, true);
    assert.equal(payload.hasUpdate, false);
    assert.equal(payload.latestVersion, '1.4.0');

    // 3) API 返回了非白名单 html_url：回退到固定的 releases/latest 地址
    nextResponse = {
        ok: true,
        json: async () => ({ tag_name: 'v1.5.0', html_url: 'https://evil.example/release' }),
    };
    payload = await handlers['check-update']({}, { force: true });
    assert.equal(payload.ok, true);
    assert.equal(payload.releaseUrl, RELEASES_LATEST_URL);

    // 4) HTTP 错误与网络异常：返回 ok:false，不抛出
    nextResponse = { ok: false, status: 403 };
    payload = await handlers['check-update']({}, { force: true });
    assert.equal(payload.ok, false);
    assert.match(payload.error, /403/);

    nextResponse = () => { throw new Error('offline'); };
    payload = await handlers['check-update']({}, { force: true });
    assert.deepEqual(payload, { ok: false, error: 'offline' });

    // 5) 成功结果缓存：force 写入缓存后，非 force 调用复用缓存；再次 force 才重新请求
    nextResponse = {
        ok: true,
        json: async () => ({ tag_name: 'v1.6.0', html_url: PROJECT_URL + '/releases/tag/v1.6.0' }),
    };
    const before = fetchCount;
    const first = await handlers['check-update']({}, { force: true });
    const second = await handlers['check-update']({}, {});
    const third = await handlers['check-update']({}, {});
    assert.equal(fetchCount - before, 1, '未 force 时应复用缓存');
    assert.equal(first.latestVersion, '1.6.0');
    assert.equal(second.latestVersion, '1.6.0');
    assert.equal(third.latestVersion, '1.6.0');
    const fourth = await handlers['check-update']({}, { force: true });
    assert.equal(fetchCount - before, 2, 'force 应跳过缓存重新请求');
    assert.equal(fourth.latestVersion, '1.6.0');
});
