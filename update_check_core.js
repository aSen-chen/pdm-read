'use strict';
// 版本比较纯逻辑（主进程与单元测试共用，不依赖 Electron）。
// 支持 `v1.5.0`、`1.5.0`、`1.5.0-beta.1`、`1.5.0+build.1` 形式。

function normalizeVersion(raw) {
    return String(raw == null ? '' : raw).trim().replace(/^v/i, '');
}

function parseVersion(raw) {
    const normalized = normalizeVersion(raw).split('+')[0];
    const m = normalized.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
    if (!m) return null;
    return {
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        prerelease: m[4] ? m[4].split('.') : [],
    };
}

function comparePrerelease(a, b) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        if (i >= a.length) return -1;
        if (i >= b.length) return 1;
        const x = a[i];
        const y = b[i];
        const xNum = /^\d+$/.test(x);
        const yNum = /^\d+$/.test(y);
        if (xNum && yNum) {
            const nx = Number(x);
            const ny = Number(y);
            if (nx !== ny) return nx > ny ? 1 : -1;
        } else if (xNum !== yNum) {
            // 数字标识符优先级低于字母数字标识符
            return xNum ? -1 : 1;
        } else if (x !== y) {
            return x > y ? 1 : -1;
        }
    }
    return 0;
}

/**
 * 比较两个语义化版本号。
 * 返回 1（a 更新）、-1（b 更新）、0（相同）；任一版本号无法解析时返回 null。
 */
function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return null;
    for (const key of ['major', 'minor', 'patch']) {
        if (pa[key] !== pb[key]) return pa[key] > pb[key] ? 1 : -1;
    }
    if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
    if (pa.prerelease.length === 0) return 1;
    if (pb.prerelease.length === 0) return -1;
    return comparePrerelease(pa.prerelease, pb.prerelease);
}

/** latest 是否比 current 新（无法解析的版本号一律视为不更新）。 */
function isNewerVersion(latest, current) {
    return compareVersions(latest, current) === 1;
}

module.exports = { normalizeVersion, parseVersion, compareVersions, isNewerVersion };
