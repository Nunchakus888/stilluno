#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { assert, channelOf } from './types.ts';
import { loadRules, canonicalDataset } from './rules.ts';
import { build } from './build.ts';
import { keygen, release, verifyRelease, publicKeyFromBytes } from './release.ts';
import { readBounded } from './files.ts';

const help = `Stilluno rule tooling — Node 24 native TypeScript

Commands (paths resolve from the current working directory):
  validate --rules FILE_OR_DIR --channel development|beta|production
  build --rules FILE_OR_DIR --out NEW_DIR --channel CHANNEL [--seed UINT32] [--evidence-root DIR]
  keygen --out NEW_DIR
  release --build DIR --out PUBLISH_ROOT --channel CHANNEL --release-id ID --sequence N
    --artifact-origin HTTPS_ORIGIN --pir-origin HTTPS_ORIGIN --issuer-origin HTTPS_ORIGIN
    --signing-key-id ID --private-key PEM --compiler-revision GIT_SHA40
    --pir-deployment-ref ID --min-client-build N [--issued-at RFC3339]
  verify --release RELEASE_DIR --public-key RAW_OR_PEM --signing-key-id ID --channel CHANNEL
    --artifact-origin HTTPS_ORIGIN --pir-origin HTTPS_ORIGIN --issuer-origin HTTPS_ORIGIN
    --client-build N --minimum-sequence N

Build output: dataset.json, urls.txt, pir-input.txtpb, bloom.plist, build.json,
source-snapshot.json, inputs/, and evidence/ when supplied. Release reconstructs
and checks every build artifact before signing. Beta/production require verified
non-example rules and local source/evidence snapshots. Static validation is not
a device test or a license opinion. Development examples cannot be promoted.

Keygen produces private-key.pem (mode 0600), public-key.pem, public-key.raw
(32 bytes, CryptoKit format), and public-key.base64. Keep private keys out of git.
Release writes releases/ID/{manifest.payload.json,manifest.sig,bloom.plist,catalog.json}
and channels/CHANNEL.json. Signature is 64 raw Ed25519 bytes over the exact
manifest file bytes. Channel pointers are untrusted discovery metadata.

No command downloads inputs, uploads releases, or contacts a PIR service.
`;

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help' || args.includes('--help')) {
    process.stdout.write(help); return;
  }
  const optionsByCommand: Record<string, string[]> = {
    validate: ['rules', 'channel'],
    build: ['rules', 'out', 'channel', 'seed', 'evidence-root'],
    keygen: ['out'],
    release: ['build', 'out', 'channel', 'release-id', 'sequence', 'artifact-origin', 'pir-origin', 'issuer-origin', 'signing-key-id', 'private-key', 'compiler-revision', 'pir-deployment-ref', 'min-client-build', 'issued-at'],
    verify: ['release', 'public-key', 'signing-key-id', 'channel', 'artifact-origin', 'pir-origin', 'issuer-origin', 'client-build', 'minimum-sequence'],
  };
  assert(Object.hasOwn(optionsByCommand, command), `Unknown command: ${command}`);
  const { values, tokens } = parseArgs({ args, options: Object.fromEntries(optionsByCommand[command].map(name => [name, { type: 'string' as const }])), strict: true, allowPositionals: false, tokens: true });
  const seen = new Set<string>();
  for (const token of tokens) if (token.kind === 'option') {
    assert(!seen.has(token.name), `Repeated option --${token.name}`); seen.add(token.name);
  }
  const required = (name: string): string => {
    const value = values[name]; assert(typeof value === 'string' && value.length > 0, `Missing --${name}`); return value;
  };
  const optional = (name: string): string | undefined => values[name] as string | undefined;
  const number = (name: string, fallback?: number): number => {
    const value = optional(name);
    if (value === undefined && fallback !== undefined) return fallback;
    assert(value !== undefined && /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)), `--${name} must be a nonnegative safe integer`);
    return Number(value);
  };
  let output: unknown;
  switch (command) {
    case 'validate': {
      const channel = channelOf(required('channel'));
      const inputs = await loadRules(required('rules'), channel);
      const dataset = canonicalDataset(inputs);
      output = { valid: true, channel, ruleCount: inputs.length, keyCount: dataset.keys.length, datasetHash: dataset.datasetHash, evidenceFilesChecked: false, fixturesExecuted: false };
      break;
    }
    case 'build': {
      const result = await build({ rules: required('rules'), out: required('out'), channel: channelOf(required('channel')), murmurSeed: number('seed', 0), evidenceRoot: optional('evidence-root') });
      output = { ...result.metadata, outputDirectory: resolve(required('out')) };
      break;
    }
    case 'keygen': output = { ...(await keygen(required('out'))), outputDirectory: resolve(required('out')) }; break;
    case 'release': output = await release({
      build: required('build'), out: required('out'), channel: channelOf(required('channel')),
      releaseId: required('release-id'), sequence: number('sequence'), artifactOrigin: required('artifact-origin'),
      pirOrigin: required('pir-origin'), issuerOrigin: required('issuer-origin'), signingKeyId: required('signing-key-id'),
      privateKey: required('private-key'), compilerRevision: required('compiler-revision'), pirDeploymentRef: required('pir-deployment-ref'),
      minClientBuild: number('min-client-build'), issuedAt: optional('issued-at'),
    }); break;
    case 'verify': {
      const key = publicKeyFromBytes(await readBounded(required('public-key'), 16_384));
      const manifest = await verifyRelease(required('release'), {
        channel: channelOf(required('channel')), artifactOrigin: required('artifact-origin'), pirOrigin: required('pir-origin'),
        issuerOrigin: required('issuer-origin'), clientBuild: number('client-build'), minimumSequence: number('minimum-sequence'),
        trustedKeys: new Map([[required('signing-key-id'), key]]),
      });
      output = { valid: true, releaseId: manifest.releaseId, channel: manifest.channel, sequence: manifest.sequence, exampleOnly: manifest.exampleOnly, datasetHash: manifest.datasetHash, bloomTag: manifest.artifacts.bloom.sha256 };
      break;
    }
  }
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${JSON.stringify({ error: error instanceof Error ? error.message : String(error) })}\n`);
  process.exitCode = 1;
});
