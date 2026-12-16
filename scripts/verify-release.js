'use strict';
// Release gate: verify installer hash/size and print the exact GitHub release metadata.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const setup = path.join(root, 'dist', 'PDM Reader Setup ' + pkg.version + '.exe');
if (!fs.existsSync(setup)) {
    console.error('missing installer: ' + setup);
    process.exit(1);
}
const bytes = fs.readFileSync(setup);
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
console.log(JSON.stringify({ file: setup, bytes: bytes.length, sha256, version: pkg.version }, null, 2));
