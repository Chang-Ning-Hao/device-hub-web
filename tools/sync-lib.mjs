// Copies the driver library (the device-hub repo's src/) into lib/device-hub/
// and records which commit it came from.
//
//     node tools/sync-lib.mjs [path to device-hub, default ../device-hub]

import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const source = resolve(process.argv[2] ?? '../device-hub');
const target = resolve('lib/device-hub');
let commit = 'unknown';
try {
  commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = execFileSync('git', ['-C', source, 'status', '--porcelain', 'src'], { encoding: 'utf8' }).trim();
  if (dirty) commit += ' (with uncommitted changes)';
} catch {
  // Not a git checkout.
}
rmSync(target, { recursive: true, force: true });
cpSync(resolve(source, 'src'), target, { recursive: true });
writeFileSync(resolve(target, 'SOURCE.txt'),
  `Copied from https://github.com/Chang-Ning-Hao/device-hub src/ by tools/sync-lib.mjs.\nCommit: ${commit}\n`);
console.log(`lib/device-hub <- ${source} @ ${commit}`);
