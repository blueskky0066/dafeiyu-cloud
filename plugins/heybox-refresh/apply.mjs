import {realpathSync, lstatSync, readFileSync, openSync, writeFileSync, fchmodSync, fsyncSync, closeSync, chownSync, renameSync, unlinkSync} from 'node:fs';
import {createHash, randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const ORIGINAL_SHA = 'bd420d5df33a1a4dda9edadaed330bb44ed2d41f92b0c8c211df7d80f92e7826';
export const PATCHED_SHA = '4d42ee29ce2926dae66097c8db3ce85d091ac94a59b23bf6dc8cd7153e29dea2';
const hash = value => createHash('sha256').update(value).digest('hex');
const before = '    let count = 0;\n    for (let page=0; page<5';
const after = '    // Refresh the current feed head each round; retain seen IDs for deduplication.\n    a.offset = 0;\n' + before;

// This edits one known source file, never data, credentials, configuration or services.
export function patchAutomation(filename, {checkOnly = false} = {}) {
  const path = resolve(filename), stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('automation source must be a regular non-symlink file');
  const bytes = readFileSync(path), sha256 = hash(bytes);
  if (sha256 === PATCHED_SHA) return {path, status: 'already-patched', sha256};
  if (sha256 !== ORIGINAL_SHA) throw Error('automation source changed; review and merge before applying this patch');
  const source = bytes.toString('utf8');
  if (source.split(before).length !== 2) throw Error('automation patch anchor is not unique');
  const changed = source.replace(before, after);
  if (hash(changed) !== PATCHED_SHA) throw Error('automation patch output does not match reviewed source');
  if (checkOnly) return {path, status: 'needs-patch', sha256, candidateSha256: PATCHED_SHA};
  const temp = path + '.refresh-' + randomUUID();
  let fd;
  try {
    fd = openSync(temp, 'wx', stat.mode & 0o777);
    writeFileSync(fd, changed); fchmodSync(fd, stat.mode & 0o777); fsyncSync(fd); closeSync(fd); fd = undefined;
    chownSync(temp, stat.uid, stat.gid);
    const current = lstatSync(path);
    if (current.ino !== stat.ino || current.dev !== stat.dev || hash(readFileSync(path)) !== sha256) throw Error('automation source changed during patch');
    renameSync(temp, path);
  } finally {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temp); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return {path, status: 'patched', sha256: PATCHED_SHA};
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), checkOnly = args.includes('--check');
    const files = args.filter(arg => arg !== '--check');
    if (files.length !== 1 || files[0].startsWith('--')) throw Error('usage: node apply.mjs [--check] <lib/automation.js>');
    console.log(JSON.stringify(patchAutomation(files[0], {checkOnly})));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
