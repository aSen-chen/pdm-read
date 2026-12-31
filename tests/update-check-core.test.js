'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeVersion, parseVersion, compareVersions, isNewerVersion } = require('../update_check_core');

test('normalizeVersion / parseVersion：支持 v 前缀、预发布与构建元数据', () => {
    assert.equal(normalizeVersion('  v1.5.0 '), '1.5.0');
    assert.equal(normalizeVersion(null), '');
    assert.deepEqual(parseVersion('v1.5.0'), { major: 1, minor: 5, patch: 0, prerelease: [] });
    assert.deepEqual(parseVersion('1.5.0-beta.1'), { major: 1, minor: 5, patch: 0, prerelease: ['beta', '1'] });
    assert.deepEqual(parseVersion('1.5.0+build.7'), { major: 1, minor: 5, patch: 0, prerelease: [] });
    assert.equal(parseVersion('1.5'), null);
    assert.equal(parseVersion('latest'), null);
    assert.equal(parseVersion(''), null);
});

test('compareVersions：按数值比较主/次/修订号，不按字符串比较', () => {
    assert.equal(compareVersions('1.5.0', '1.4.0'), 1);
    assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
    assert.equal(compareVersions('v1.4.0', '1.4.0'), 0);
    assert.equal(compareVersions('1.4.0', '1.4.1'), -1);
    assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
});

test('compareVersions：预发布版本低于正式版，预发布之间按 semver 规则比较', () => {
    assert.equal(compareVersions('1.4.0', '1.4.0-beta.1'), 1);
    assert.equal(compareVersions('1.4.0-beta.1', '1.4.0'), -1);
    assert.equal(compareVersions('1.4.0-beta.2', '1.4.0-beta.1'), 1);
    assert.equal(compareVersions('1.4.0-beta.1', '1.4.0-alpha.9'), 1);
    assert.equal(compareVersions('1.4.0-alpha.1', '1.4.0-alpha.beta'), -1);
    assert.equal(compareVersions('1.4.0-beta', '1.4.0-beta.1'), -1);
    assert.equal(compareVersions('1.4.0-1', '1.4.0-alpha'), -1);
});

test('isNewerVersion：只有远端更新才返回 true，非法版本号不提示更新', () => {
    assert.equal(isNewerVersion('v1.5.0', '1.4.0'), true);
    assert.equal(isNewerVersion('1.4.0', 'v1.4.0'), false);
    assert.equal(isNewerVersion('1.4.0', '1.4.0'), false);
    assert.equal(isNewerVersion('1.3.9', '1.4.0'), false);
    assert.equal(isNewerVersion('not-a-version', '1.4.0'), false);
    assert.equal(isNewerVersion('1.5.0', 'bad'), false);
});
