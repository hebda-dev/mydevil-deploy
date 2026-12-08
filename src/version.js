// @ts-check
// The version of this package, from package.json: --version, the lock's metadata, and the exact npx command that
// messages suggest (npx --yes mydevil-deploy@<version> …), so a hint never runs another version than the one that
// gave it.
import fs from 'node:fs';
import path from 'node:path';

/** @type {string} */
const VERSION = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8')).version;

export { VERSION };
