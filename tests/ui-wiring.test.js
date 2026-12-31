'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const GITHUB_URL = 'https://github.com/aSen-chen/pdm-read';

test('GitHub 链接：界面、渲染逻辑与主进程白名单三处地址一致', () => {
    const html = read('frontend/index.html');
    const app = read('frontend/js/app.js');
    const main = read('main.js');
    assert.match(html, new RegExp('id="btnGithub"[^>]*href="' + GITHUB_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"'));
    assert.ok(app.includes("const GITHUB_URL = '" + GITHUB_URL + "'"), 'app.js 应声明同一 GitHub 地址');
    assert.ok(main.includes("const PROJECT_GITHUB_URL = '" + GITHUB_URL + "'"), 'main.js 应声明同一白名单地址');
});

test('外链通道：preload 暴露 openExternal → 主进程白名单校验后 shell.openExternal', () => {
    const preload = read('preload.js');
    const main = read('main.js');
    assert.match(preload, /openExternal:\s*\(url\)\s*=>\s*ipcRenderer\.invoke\('open-external',\s*url\)/);
    assert.match(main, /ipcMain\.handle\('open-external'/);
    assert.match(main, /if \(!isAllowedExternalUrl\(url\)\)/);
    assert.match(main, /shell\.openExternal\(url\)/);
    assert.match(main, /const RELEASES_LATEST_URL = PROJECT_GITHUB_URL \+ '\/releases\/latest'/);
    assert.match(main, /const \{[^}]*\bshell\b[^}]*\} = require\('electron'\)/);
});

test('更新提醒：DOM、preload、主进程与渲染逻辑齐全', () => {
    const html = read('frontend/index.html');
    for (const id of ['updateBanner', 'updateBannerText', 'updateBannerView', 'updateBannerClose']) {
        assert.ok(html.includes('id="' + id + '"'), '缺少元素 #' + id);
    }
    const preload = read('preload.js');
    assert.match(preload, /checkUpdate:\s*\(opts\)\s*=>\s*ipcRenderer\.invoke\('check-update',\s*opts\)/);
    const main = read('main.js');
    assert.match(main, /ipcMain\.handle\('check-update'/);
    assert.match(main, /net\.fetch\(LATEST_RELEASE_API_URL/);
    assert.match(main, /isAllowedReleaseUrl/);
    const app = read('frontend/js/app.js');
    assert.match(app, /window\.pdmAPI\.checkUpdate\(\)/);
    assert.match(app, /window\.pdmAPI\.openExternal\(pendingReleaseUrl\)/);
    assert.match(app, /UPDATE_DISMISS_KEY/);
});

test('表内查找：DOM 元素、脚本顺序与 Ctrl+F 入口齐全', () => {
    const html = read('frontend/index.html');
    for (const id of ['btnTableFind', 'tableFindBar', 'tableFindInput', 'tableFindCount',
        'tableFindPrev', 'tableFindNext', 'tableFindClose']) {
        assert.ok(html.includes('id="' + id + '"'), '缺少元素 #' + id);
    }
    const scriptFind = html.indexOf('<script src="js/table-find.js"></script>');
    const scriptApp = html.indexOf('<script src="js/app.js"></script>');
    assert.ok(scriptFind !== -1 && scriptApp !== -1 && scriptFind < scriptApp, 'table-find.js 必须在 app.js 之前加载');

    const app = read('frontend/js/app.js');
    assert.match(app, /document\.addEventListener\('keydown',[\s\S]*?e\.key\.toLowerCase\(\) === 'f'/, '应全局监听 Ctrl/Cmd+F');
    assert.match(app, /TableFind\.normalizeQuery/, '应使用表内查找纯逻辑模块');
    assert.match(app, /window\.pdmAPI\.openExternal\(GITHUB_URL\)/, '点击应通过 IPC 打开 GitHub');
});

test('语法门禁包含新增前端模块', () => {
    const gate = read('scripts/check-syntax.js');
    assert.ok(gate.includes("'frontend/js/table-find.js'"));
    assert.ok(gate.includes("'update_check_core.js'"));
});
