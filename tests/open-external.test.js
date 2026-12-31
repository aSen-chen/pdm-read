'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const os = require('os');

const PROJECT_URL = 'https://github.com/aSen-chen/pdm-read';

test('open-external IPC：仅白名单地址交给系统浏览器，其余拒绝', async () => {
    const handlers = {};
    const opened = [];
    const fakeElectron = {
        app: {
            // 不进入真实窗口生命周期，只注册 IPC handler
            whenReady: () => new Promise(() => {}),
            on: () => {},
            commandLine: { appendSwitch: () => {} },
            getPath: () => os.tmpdir(),
            quit: () => {},
        },
        BrowserWindow: class { static getAllWindows() { return []; } },
        ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
        dialog: {},
        shell: { openExternal: async (url) => { opened.push(url); } },
    };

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

    assert.equal(typeof handlers['open-external'], 'function');
    assert.deepEqual(
        await handlers['open-external']({}, 'https://example.com/'),
        { success: false, error: '不支持的外部链接' }
    );
    assert.deepEqual(
        await handlers['open-external']({}, PROJECT_URL + '/issues'),
        { success: false, error: '不支持的外部链接' }
    );
    assert.deepEqual(
        await handlers['open-external']({}, PROJECT_URL + '?tab=readme'),
        { success: false, error: '不支持的外部链接' }
    );
    assert.equal(opened.length, 0, '非白名单地址不得调用 shell.openExternal');

    assert.deepEqual(await handlers['open-external']({}, PROJECT_URL), { success: true });
    assert.deepEqual(opened, [PROJECT_URL]);

    fakeElectron.shell.openExternal = async () => { throw new Error('boom'); };
    assert.deepEqual(
        await handlers['open-external']({}, PROJECT_URL),
        { success: false, error: 'boom' }
    );
});
