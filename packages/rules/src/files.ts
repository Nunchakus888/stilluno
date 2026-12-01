import { constants } from 'node:fs';
import { open, realpath, mkdir, lstat, writeFile, readdir } from 'node:fs/promises';
import { resolve, relative, dirname, isAbsolute, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { assert } from './types.ts';

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export function safeRelative(value: string): string {
  assert(value.length > 0 && !isAbsolute(value) && !value.includes('\\') && !value.includes('%') && /^[a-zA-Z0-9._/-]+$/.test(value), `Unsafe relative path: ${value}`);
  assert(value.split('/').every(part => part !== '' && part !== '.' && part !== '..'), `Path traversal or empty component: ${value}`);
  return value;
}

export async function readBounded(path: string, maxBytes: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await file.stat();
    assert(stat.isFile() && stat.size > 0 && stat.size <= maxBytes, `Invalid size or file type: ${path}`);
    // Limit reads even if a file grows after the stat; never read an unbounded stream.
    const bytes = Buffer.alloc(stat.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await file.read(bytes, total, bytes.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    assert(total === stat.size, `File changed while being read: ${path}`);
    return bytes.subarray(0, total);
  } finally { await file.close(); }
}

export async function readInside(root: string, name: string, maxBytes: number): Promise<Buffer> {
  safeRelative(name);
  const realRoot = await realpath(root);
  let current = realRoot;
  for (const part of name.split('/')) {
    current = resolve(current, part);
    assert(!(await lstat(current)).isSymbolicLink(), `Symlinks are not accepted: ${name}`);
  }
  const actual = await realpath(current);
  const rel = relative(realRoot, actual);
  assert(rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel), `File escaped root: ${name}`);
  return readBounded(actual, maxBytes);
}

export async function makeNewDirectory(path: string): Promise<void> {
  await mkdir(dirname(resolve(path)), { recursive: true });
  // A release/build is immutable after creation. Refuse existing paths, even if empty.
  await mkdir(path);
}

export async function writeNew(root: string, name: string, bytes: Uint8Array, mode = 0o644): Promise<void> {
  safeRelative(name);
  const target = resolve(root, name);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx', mode });
}

export async function rulePaths(path: string): Promise<string[]> {
  const stat = await lstat(path);
  assert(!stat.isSymbolicLink(), 'Rule input cannot be a symlink');
  if (stat.isFile()) return [path];
  assert(stat.isDirectory(), 'Rules input must be a file or directory');
  const entries = await readdir(path, { withFileTypes: true });
  assert(!entries.some(e => e.isSymbolicLink()), 'Rule directory contains a symlink');
  const files = entries.filter(e => e.isFile() && e.name.endsWith('.json')).map(e => resolve(path, e.name)).sort();
  assert(files.length > 0 && files.length <= 10_000, 'Expected 1–10000 top-level rule JSON files');
  return files;
}
