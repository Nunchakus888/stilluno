/**
 * Algorithm and serialization fields adapted from Apple's SwiftBloomFilter sample.
 * Copyright © 2026 Apple Inc. See ../licenses/Apple-Sample-Code.txt.
 * Sample archive SHA256: f77eb013b334790a6e42c44f529170119588d2c90f9cc97a7b44d6519cd310d2
 * This is a TypeScript implementation, not an invocation of Apple's macOS tool.
 */
import { assert, MAX_ARTIFACT_BYTES } from './types.ts';

export interface Bloom {
  itemCount: number;
  falsePositiveTolerance: number;
  murmurSeed: number;
  bitCount: number;
  byteCount: number;
  hashCount: number;
  data: Buffer;
}

export function fnv1a32(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

const rotateLeft = (n: number, count: number): number => ((n << count) | (n >>> (32 - count))) >>> 0;

export function murmur3x8632(bytes: Uint8Array, seed: number): number {
  let hash = seed >>> 0;
  const length = bytes.length;
  const blockedLength = length - (length % 4);
  const mixBlock = (block: number): number => Math.imul(rotateLeft(Math.imul(block, 0xcc9e2d51), 15), 0x1b873593) >>> 0;
  for (let offset = 0; offset < blockedLength; offset += 4) {
    const block = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
    hash ^= mixBlock(block);
    hash = (Math.imul(rotateLeft(hash, 13), 5) + 0xe6546b64) >>> 0;
  }
  let tail = 0;
  switch (length % 4) {
    case 3: tail ^= bytes[blockedLength + 2] << 16; // intentional fallthrough
    case 2: tail ^= bytes[blockedLength + 1] << 8; // intentional fallthrough
    case 1: tail ^= bytes[blockedLength]; hash ^= mixBlock(tail);
  }
  hash ^= length;
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  return (hash ^ (hash >>> 16)) >>> 0;
}

function indexes(value: string, bloom: Pick<Bloom, 'bitCount' | 'hashCount' | 'murmurSeed'>): number[] {
  const bytes = Buffer.from(value, 'utf8');
  const fnv = fnv1a32(bytes);
  const murmur = murmur3x8632(bytes, bloom.murmurSeed);
  return Array.from({ length: bloom.hashCount }, (_, i) => ((fnv + Math.imul(i, murmur)) >>> 0) % bloom.bitCount);
}

export function createBloom(keys: string[], murmurSeed = 0, falsePositiveTolerance = 0.001): Bloom {
  assert(keys.length > 0, 'Bloom input cannot be empty');
  assert(Number.isInteger(murmurSeed) && murmurSeed >= 0 && murmurSeed <= 0xffffffff, 'Murmur seed must be UInt32');
  assert(falsePositiveTolerance > 0 && falsePositiveTolerance < 1, 'Invalid false positive tolerance');
  const bitCount = Math.ceil(-keys.length * Math.log(falsePositiveTolerance) / Math.LN2 ** 2);
  const hashCount = Math.ceil(bitCount / keys.length * Math.LN2);
  const byteCount = Math.ceil(bitCount / 8);
  assert(bitCount > 0 && bitCount <= 0xffffffff && byteCount <= MAX_ARTIFACT_BYTES / 2 && hashCount <= 64, 'Bloom exceeds v1 memory/parameter limits');
  const bloom: Bloom = { itemCount: keys.length, falsePositiveTolerance, murmurSeed, bitCount, byteCount, hashCount, data: Buffer.alloc(byteCount) };
  for (const key of keys) for (const index of indexes(key, bloom)) bloom.data[index >>> 3] |= 1 << (index & 7);
  return bloom;
}

/** A possible match only; a positive result is never a final block decision. */
export function bloomMayContain(bloom: Bloom, key: string): boolean {
  return indexes(key, bloom).every(index => (bloom.data[index >>> 3] & (1 << (index & 7))) !== 0);
}

export function bloomPlist(bloom: Bloom): Buffer {
  // All seven Codable fields in Apple's sample. XML whitespace/order need not equal
  // PropertyListEncoder output. The release tag covers these exact serialized bytes.
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>bitCount</key><integer>${bloom.bitCount}</integer>
  <key>byteCount</key><integer>${bloom.byteCount}</integer>
  <key>data</key><data>${bloom.data.toString('base64')}</data>
  <key>falsePositiveTolerance</key><real>${bloom.falsePositiveTolerance}</real>
  <key>hashCount</key><integer>${bloom.hashCount}</integer>
  <key>itemCount</key><integer>${bloom.itemCount}</integer>
  <key>murmurSeed</key><integer>${bloom.murmurSeed}</integer>
</dict>
</plist>
`, 'utf8');
}

/** Restricted XML reader for the exact seven-field plist emitted by this compiler.
 * Never resolves entities or loads the DTD. Arbitrary/binary plist is deliberately unsupported.
 */
export function parseBloomPlist(bytes: Uint8Array): Bloom {
  assert(bytes.byteLength <= MAX_ARTIFACT_BYTES, 'Bloom plist too large');
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const match = xml.match(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<!DOCTYPE plist PUBLIC "-\/\/Apple\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">\s*<plist version="1\.0">\s*<dict>([\s\S]*)<\/dict>\s*<\/plist>\s*$/);
  assert(match, 'Unsupported Bloom plist envelope');
  const values = new Map<string, { type: string; text: string }>();
  let rest = match[1];
  while (rest.trim()) {
    const field = rest.match(/^\s*<key>([a-zA-Z]+)<\/key>\s*<(integer|real|data)>([^<]*)<\/\2>/);
    assert(field && !values.has(field[1]), 'Malformed or duplicate Bloom field');
    values.set(field[1], { type: field[2], text: field[3].trim() });
    rest = rest.slice(field[0].length);
  }
  const expected = ['bitCount', 'byteCount', 'data', 'falsePositiveTolerance', 'hashCount', 'itemCount', 'murmurSeed'];
  assert(values.size === expected.length && expected.every(k => values.has(k)), 'Missing or extra Bloom field');
  const integer = (key: string): number => {
    const field = values.get(key)!;
    assert(field.type === 'integer' && /^(0|[1-9]\d*)$/.test(field.text), `Invalid Bloom integer ${key}`);
    const n = Number(field.text);
    assert(Number.isSafeInteger(n), `Unsafe Bloom integer ${key}`);
    return n;
  };
  const encoded = values.get('data')!;
  const base64 = encoded.text.replace(/[\r\n\t ]/g, '');
  assert(encoded.type === 'data' && /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64), 'Invalid Bloom data base64');
  const tolerance = values.get('falsePositiveTolerance')!;
  assert(tolerance.type === 'real' && /^(?:\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(tolerance.text), 'Invalid Bloom tolerance');
  const bloom: Bloom = { bitCount: integer('bitCount'), byteCount: integer('byteCount'), hashCount: integer('hashCount'), itemCount: integer('itemCount'), murmurSeed: integer('murmurSeed'), falsePositiveTolerance: Number(tolerance.text), data: Buffer.from(base64, 'base64') };
  assert(bloom.itemCount > 0 && bloom.bitCount > 0 && bloom.bitCount <= 0xffffffff && bloom.hashCount > 0 && bloom.hashCount <= 64 && bloom.murmurSeed <= 0xffffffff, 'Bloom parameter bounds rejected');
  assert(bloom.byteCount === Math.ceil(bloom.bitCount / 8) && bloom.byteCount === bloom.data.length, 'Bloom byte count mismatch');
  assert(bloom.falsePositiveTolerance > 0 && bloom.falsePositiveTolerance < 1, 'Bloom tolerance rejected');
  const unusedBits = bloom.byteCount * 8 - bloom.bitCount;
  assert(unusedBits === 0 || (bloom.data.at(-1)! >>> (8 - unusedBits)) === 0, 'Bloom has nonzero padding bits');
  return bloom;
}
