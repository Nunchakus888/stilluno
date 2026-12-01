/** Golden data from Apple's licensed sample; see ../licenses/Apple-Sample-Code.txt. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { bloomMayContain, bloomPlist, createBloom, fnv1a32, murmur3x8632, parseBloomPlist } from '../src/bloom.ts';

test('FNV-1a32 matches independent Apple reference vectors', () => {
  for (const [value, expected] of [['', 0x811c9dc5], ['a', 0xe40c292c], ['test', 0xafd071e5], ['foobar', 0xbf9cf968], ['Hello, world!', 0xed90f094]] as const) {
    assert.equal(fnv1a32(Buffer.from(value)), expected);
  }
});

test('MurmurHash3 x86-32 matches Apple vectors including seed and all tail lengths', () => {
  for (const [value, seed, expected] of [
    ['', 0, 0], ['', 1, 0x514e28b7], ['', 0xffffffff, 0x81f16f39],
    ['test', 0, 0xba6bd213], ['test', 0x9747b28c, 0x704b81dc],
    ['foobar', 0, 0xa4c4d4bd], ['Hello, world!', 0, 0xc0363e43],
    ['The quick brown fox jumps over the lazy dog', 0, 0x2e4ff723],
    ['The quick brown fox jumps over the lazy dog', 0x9747b28c, 0x2fa826cd],
  ] as const) assert.equal(murmur3x8632(Buffer.from(value), seed), expected);
});

test('Bloom bits match the official Apple SwiftBloomFilterTests filter100 golden', () => {
  const keys = ['example.com', ...Array.from({ length: 8 }, (_, i) => `example${i + 2}.com`), 'example10.com/resource?query=bugs'];
  const bloom = createBloom(keys, 1_267_652_889);
  assert.equal(bloom.bitCount, 144);
  assert.equal(bloom.hashCount, 10);
  assert.equal(bloom.byteCount, 18);
  assert.equal(bloom.data.toString('base64'), 'JGguOvZzlBEHYkUWJC5vw/eH');
  assert.equal(bloom.itemCount, 10);
  assert.equal(bloom.falsePositiveTolerance, 0.001);
  assert.equal(bloom.murmurSeed, 1_267_652_889);
  for (const key of keys) assert.equal(bloomMayContain(bloom, key), true);
  assert.deepEqual(parseBloomPlist(bloomPlist(bloom)), bloom);
});

test('single-item sizing follows Apple ceil formulas, with no third-party 64-bit minimum', () => {
  const bloom = createBloom(['ads.example.invalid/splash'], 0);
  assert.equal(bloom.bitCount, 15);
  assert.equal(bloom.hashCount, 11);
  assert.equal(bloom.byteCount, 2);
  assert.deepEqual(parseBloomPlist(bloomPlist(bloom)), bloom);
  assert.throws(() => createBloom([]), /empty/);
  assert.throws(() => createBloom(['a'], -1), /UInt32/);
});

test('Bloom parser rejects duplicated fields, inconsistent byte counts and injected XML', () => {
  const xml = bloomPlist(createBloom(['ads.example.invalid/splash'])).toString();
  assert.throws(() => parseBloomPlist(Buffer.from(xml.replace('<key>byteCount</key><integer>2</integer>', '<key>byteCount</key><integer>99</integer>'))), /byte count/);
  assert.throws(() => parseBloomPlist(Buffer.from(xml.replace('</dict>', '<key>murmurSeed</key><integer>1</integer></dict>'))), /duplicate/);
  assert.throws(() => parseBloomPlist(Buffer.from(xml.replace('<dict>', '<dict><!ENTITY x SYSTEM "file:///etc/passwd">'))), /Malformed/);
});
