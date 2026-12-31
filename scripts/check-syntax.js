'use strict';
// Lightweight syntax gate (no extra dependency): node --check on every shipped JS file.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const files = [
    'main.js', 'preload.js', 'update_check_core.js', 'pdm_parser.js', 'pdm_pool.js', 'pdm_worker.js',
    'pdm_cache.js', 'pdm_cache_core.js', 'pdm_cache_worker.js',
    'frontend/js/table-find.js', 'frontend/js/app.js',
    'scripts/run-electron.js', 'scripts/verify-release.js',
];
for (const file of files) {
    const full = path.join(root, file);
    if (!fs.existsSync(full)) continue;
    execFileSync(process.execPath, ['--check', full], { stdio: 'inherit' });
    console.log('ok ' + file);
}
