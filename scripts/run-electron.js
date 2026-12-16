'use strict';
// Cross-platform launcher so `npm run dev` also works from cmd.exe/PowerShell on Windows.
const { spawn } = require('child_process');
const electron = require('electron');

const dev = process.argv.includes('--dev');
const args = ['.'];
const child = spawn(electron, args, {
    stdio: 'inherit',
    env: Object.assign({}, process.env, dev ? { NODE_ENV: 'development' } : {}),
});
child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code == null ? 1 : code);
});
