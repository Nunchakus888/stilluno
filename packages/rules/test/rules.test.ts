import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { canonicalDataset, normalizeKey, validateRule, pirInput } from '../src/rules.ts';
import { strictJSON, jsonBytes } from '../src/json.ts';
import type { RuleRecord } from '../src/types.ts';

const original = JSON.parse(await readFile(new URL('../../../examples/demo-rule.json', import.meta.url), 'utf8')) as RuleRecord;
const clone = (): RuleRecord => structuredClone(original);
const input = (rule: RuleRecord) => ({ rule, bytes: jsonBytes(rule) });

test('strict JSON refuses duplicate names, escaped aliases, invalid UTF-8 and excessive nesting', () => {
  for (const text of ['{"sequence":1,"sequence":2}', '{"sequence":1,"sequen\\u0063e":2}', '{"a":{"x":1,"x":2}}', '{"s":"\\ud800"}', '[1,]', '1e999']) {
    assert.throws(() => strictJSON(Buffer.from(text)));
  }
  assert.throws(() => strictJSON(Buffer.from([0xff])));
  assert.throws(() => strictJSON(Buffer.from('['.repeat(26) + '0' + ']'.repeat(26))), /depth/);
  assert.throws(() => strictJSON(Buffer.from('{"x":1}'), 2), /size/);
  assert.equal((strictJSON(Buffer.from('{"s":"literal \\\" comma, brace }"}')) as { s: string }).s, 'literal " comma, brace }');
});

test('host casing normalizes; path and query casing remain significant', () => {
  assert.equal(normalizeKey('ADS.example.invalid/Splash?Campaign=X', true), 'ads.example.invalid/Splash?Campaign=X');
  assert.equal(normalizeKey('xn--bcher-kva.de/Ads'), 'xn--bcher-kva.de/Ads');
  assert.throws(() => normalizeKey('bücher.de/Ads'), /ASCII/);
});

test('unsafe or overbroad authoring syntax is rejected, including private public suffixes', () => {
  const rejected = [
    'https://ads.example.com/a', '*.example.com/a', '||example.com^', '/ads.*/', 'ads.example.com/(a|b)',
    'ads.example.com/a[0-9]', 'ads.example.com/a$', 'ads.example.com/a%2fb', 'ads.example.com/a#x',
    'ads.example.com/../a', 'ads.example.com/a//b', 'ads.example.com:443/a', 'user@ads.example.com/a',
    '127.0.0.1/a', '[::1]/a', 'ads.example.com./a', 'com', 'com/a', 'co.uk/a',
    'github.io/a', 's3.amazonaws.com/a', 'example.com', 'example.com/', 'host.localhost/a', 'ads.example.invalid/a',
  ];
  for (const key of rejected) assert.throws(() => normalizeKey(key), key);
  assert.equal(normalizeKey('dedicated-ad-host.example.com'), 'dedicated-ad-host.example.com');
});

test('schema rejects unknown fields, unsupported scope and false verified example claims', () => {
  assert.doesNotThrow(() => validateRule(clone(), 'development'));
  assert.throws(() => validateRule({ ...clone(), bundleId: 'com.fake.app' }, 'development'), /schema/);
  assert.throws(() => validateRule({ ...clone(), scope: 'app' }, 'development'), /schema/);
  assert.throws(() => validateRule({ ...clone(), status: 'verified' }, 'development'), /schema/);
  assert.throws(() => validateRule({ ...clone(), engineProfile: 'regex' }, 'development'), /schema/);
});

test('demo cannot enter beta/production; failed and retired candidates cannot compile', () => {
  for (const channel of ['beta', 'production'] as const) assert.throws(() => validateRule(clone(), channel), /requires verified/);
  const retired = { ...clone(), exampleOnly: false, status: 'retired', retirement: { reason: 'test', retiredAt: '2026-01-01T00:00:00Z' } };
  assert.throws(() => validateRule(retired, 'development'), /Retired/);
  const failed = { ...clone(), exampleOnly: false, evidence: { status: 'failed' } };
  assert.throws(() => validateRule(failed, 'development'), /Rejected\/failed/);
});

test('dataset hash is independent of input/key order and canonical host spelling', () => {
  const a = clone(); const b = clone(); b.ruleId = 'demo.second.001';
  a.match.keys = ['ADS.example.invalid/Splash', 'ads.example.invalid/track'];
  b.match.keys = ['ads.example.invalid/track', 'ads.example.invalid/Z'];
  const one = canonicalDataset([input(a), input(b)]);
  a.match.keys.reverse(); b.match.keys.reverse();
  const two = canonicalDataset([input(b), input(a)]);
  assert.equal(one.datasetHash, two.datasetHash);
  assert.equal(one.bytes.toString(), '{"engineProfile":"apple-ios26-default-v1","keys":["ads.example.invalid/Splash","ads.example.invalid/Z","ads.example.invalid/track"]}\n');
  assert.equal(pirInput(one.keys).toString(), one.keys.map(k => `rows { keyword: "${k}" value: "1" }\n`).join(''));
  const demo = canonicalDataset([input(clone())]);
  assert.equal(demo.datasetHash, 'bc91e06deea56b41db6b1d1716bbec1c81a16c3b03a1d1c81fc851aa91988080');
});

test('global checks catch a second rule overriding another rule mustAllow fixture', () => {
  const a = clone(); const b = clone(); b.ruleId = 'demo.second.001';
  b.match.keys = ['ads.example.invalid/content'];
  b.fixtures = { mustDeny: ['https://ads.example.invalid/content'], mustAllow: ['https://ads.example.invalid/login'] };
  assert.throws(() => canonicalDataset([input(a), input(b)]), /Global mustAllow conflict/);
  assert.throws(() => canonicalDataset([input(a), input(a)]), /Duplicate ruleId/);
});
