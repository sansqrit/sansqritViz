// Build the Rust engine offline and put the binary at rust/bin.
// CARGO_TARGET_DIR may point somewhere short if Windows path limits bite.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rust = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../rust');
const target = process.env.CARGO_TARGET_DIR || path.join(rust, 'target');
execFileSync('cargo', ['build', '--release', '--offline'], { cwd: rust, stdio: 'inherit', env: { ...process.env, CARGO_TARGET_DIR: target } });
const exe = process.platform === 'win32' ? 'sqv-engine.exe' : 'sqv-engine';
fs.mkdirSync(path.join(rust, 'bin'), { recursive: true });
fs.copyFileSync(path.join(target, 'release', exe), path.join(rust, 'bin', exe));
console.log(`engine → rust/bin/${exe}`);
