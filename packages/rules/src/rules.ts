import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { parse as parseDomain } from 'tldts';
import { assert, ENGINE_PROFILE } from './types.ts';
import type { RuleRecord, Channel } from './types.ts';
import { assertRuleSchema } from './schema.ts';
import { jsonBytes, strictJSON } from './json.ts';
import { readBounded, rulePaths, sha256 } from './files.ts';
import { isReservedHost } from './hosts.ts';

export interface RuleInput { bytes: Buffer; rule: RuleRecord }

/** A deliberately conservative authoring subset, not an Apple URL normalizer.
 * Reject uncertain syntax rather than stripping rule modifiers or widening a rule.
 */
export function normalizeKey(key: string, allowInvalid = false): string {
  assert(key.length > 0 && key.length <= 2048 && /^[!-~]+$/.test(key), 'Keys must be printable ASCII (Punycode the host first)');
  assert(!key.includes('://') && !/[|*^$\[\]{}()\\"<>#%]/.test(key), `Scheme, wildcard, regex or ambiguous encoding is unsupported: ${key}`);
  const separator = key.search(/[/?]/);
  const hostPart = separator < 0 ? key : key.slice(0, separator);
  const suffix = separator < 0 ? '' : key.slice(separator);
  assert(!hostPart.includes('@') && !hostPart.includes(':') && !hostPart.endsWith('.'), `Credentials, ports, IPs or trailing-dot hosts are unsupported: ${key}`);
  const host = domainToASCII(hostPart).toLowerCase();
  assert(host && host.length <= 253 && host.includes('.') && !isIP(host), `Expected a DNS hostname: ${key}`);
  assert(host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)), `Invalid DNS label: ${key}`);
  assert(host === hostPart.toLowerCase(), 'Host normalization changed more than case; author the Punycode hostname explicitly');
  const parsed = parseDomain(host, { allowPrivateDomains: true });
  const invalidExample = allowInvalid && host.endsWith('.invalid') && host.split('.').length >= 3;
  assert(invalidExample || ((parsed.isIcann || parsed.isPrivate) && parsed.domain !== null), `Unknown or public/private suffix is too broad: ${host}`);
  assert(!suffix || suffix.startsWith('/'), 'A query key must include an explicit path');
  const path = suffix.split('?')[0];
  assert(!path.includes('//') && !path.split('/').some(part => part === '.' || part === '..'), 'Ambiguous path segments are unsupported');
  const bareHost = suffix === '' || suffix === '/';
  assert(!bareHost || (invalidExample ? host.split('.').length >= 4 : parsed.subdomain !== '' && parsed.subdomain !== null), `A bare registrable domain is too broad: ${host}`);
  return host + suffix;
}

function fixtureURL(value: string): URL {
  const url = new URL(value);
  assert((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password && !url.port && !url.hash, `Unsupported fixture URL: ${value}`);
  return url;
}

export function validateRule(value: unknown, channel: Channel): RuleRecord {
  assertRuleSchema(value);
  assert(value.status !== 'retired', `Retired rule cannot be compiled: ${value.ruleId}`);
  assert(value.authorization.status !== 'rejected' && value.evidence.status !== 'failed', `Rejected/failed rule cannot be compiled: ${value.ruleId}`);
  if (channel !== 'development') {
    assert(!value.exampleOnly && value.status === 'verified' && value.authorization.status === 'approved' && value.evidence.status === 'passed', `${channel} requires verified rules with approved authorization and passed evidence`);
  }
  const allowInvalid = channel === 'development' && value.exampleOnly;
  for (const key of value.match.keys) normalizeKey(key, allowInvalid);
  for (const input of [...value.fixtures.mustDeny, ...value.fixtures.mustAllow]) {
    const url = fixtureURL(input);
    assert(allowInvalid || !/\.(?:invalid|test|localhost)$/.test(url.hostname), 'Reserved fixture host is only allowed in a development example');
  }
  for (const source of value.provenance) {
    const url = new URL(source.sourceUrl);
    assert(url.protocol === 'https:' && !url.username && !url.password && !url.hash, 'Source URL must be HTTPS without credentials or fragment');
  }
  if (channel !== 'development') {
    const allHosts = [...value.match.keys.map(k => k.split(/[/?]/)[0].toLowerCase()), ...value.provenance.map(p => new URL(p.sourceUrl).hostname), ...value.fixtures.mustDeny.map(f => new URL(f).hostname), ...value.fixtures.mustAllow.map(f => new URL(f).hostname)];
    assert(!allHosts.some(isReservedHost), 'Reserved example hosts cannot be released');
  }
  return value;
}

export async function loadRules(path: string, channel: Channel): Promise<RuleInput[]> {
  const paths = await rulePaths(path);
  const inputs: RuleInput[] = [];
  for (const file of paths) {
    const bytes = await readBounded(file, 1_048_576);
    inputs.push({ bytes, rule: validateRule(strictJSON(bytes), channel) });
  }
  return inputs;
}

/** Catch obvious global allow-fixture conflicts. This is a conservative static check,
 * not a simulation of Apple's candidate-sub-URL generation and never a fixture pass.
 */
export function assertNoObviousAllowConflict(inputs: RuleInput[], keys: string[]): void {
  for (const { rule } of inputs) for (const request of rule.fixtures.mustAllow) {
    const url = fixtureURL(request);
    for (const key of keys) {
      const separator = key.search(/[/?]/);
      const host = separator < 0 ? key : key.slice(0, separator);
      if (url.hostname !== host && !url.hostname.endsWith(`.${host}`)) continue;
      const suffix = separator < 0 ? '' : key.slice(separator);
      const requested = url.pathname + url.search;
      const obvious = suffix === '' || suffix === '/' || requested === suffix || (!suffix.includes('?') && (url.pathname === suffix || url.pathname.startsWith(suffix.endsWith('/') ? suffix : `${suffix}/`)));
      assert(!obvious, `Global mustAllow conflict: ${rule.ruleId} fixture ${request} overlaps key ${key}`);
    }
  }
}

export function canonicalDataset(inputs: RuleInput[]): { keys: string[]; bytes: Buffer; datasetHash: string } {
  assert(inputs.length > 0, 'No rules supplied');
  const ids = inputs.map(input => input.rule.ruleId);
  assert(new Set(ids).size === ids.length, 'Duplicate ruleId');
  const keys = [...new Set(inputs.flatMap(input => input.rule.match.keys.map(key => normalizeKey(key, input.rule.exampleOnly))))].sort();
  assertNoObviousAllowConflict(inputs, keys);
  const bytes = jsonBytes({ engineProfile: ENGINE_PROFILE, keys });
  return { keys, bytes, datasetHash: sha256(bytes) };
}

export function pirInput(keys: string[]): Buffer {
  // Keys are restricted ASCII; JSON escaping is a subset of protobuf text escaping.
  // Apple's sample uses bytes containing ASCII "1", not byte 0x01.
  return Buffer.from(keys.map(key => `rows { keyword: ${JSON.stringify(key)} value: "1" }\n`).join(''), 'utf8');
}
