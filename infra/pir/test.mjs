import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { configure, validateEnvironment } from './cli.mjs';
import { build } from '../../packages/rules/src/build.ts';

const env = { PIR_BUNDLE_ID: 'com.stilluno.app', PIR_HOST: '127.0.0.1', PIR_PORT: '8080', PIR_DEVELOPMENT_TOKEN: randomBytes(32).toString('base64url') };

test('PIR development requires a unique token, bundle ID and explicit LAN binding', () => {
  assert.equal(validateEnvironment(env).port, 8080);
  for (const change of [{ PIR_DEVELOPMENT_TOKEN: '' }, { PIR_DEVELOPMENT_TOKEN: 'AAAA' }, { PIR_HOST: '0.0.0.0' }, { PIR_HOST: 'untrusted.example' }, { PIR_PORT: '0' }, { PIR_BUNDLE_ID: '../unsafe' }]) {
    assert.throws(() => validateEnvironment({ ...env, ...change }));
  }
  assert.equal(validateEnvironment({ ...env, PIR_HOST: '0.0.0.0', PIR_ALLOW_NETWORK: '1' }).host, '0.0.0.0');
});

test('Apple configuration consumes byte-identical compiler input and rejects modified build artifacts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'stilluno-pir-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const buildPath = join(directory, 'compiled');
  const built = await build({ rules: fileURLToPath(new URL('../../examples/demo-rule.json', import.meta.url)), out: buildPath, channel: 'development' });
  const state = await configure(buildPath, join(directory, 'run-work'), env);
  assert.equal(state.datasetHash, built.metadata.datasetHash);
  assert.equal(state.processed, false);
  assert.equal(state.developmentOnly, true);
  assert.deepEqual(await readFile(join(state.directory, 'input.txtpb')), built.files.get('pir-input.txtpb'));
  const service = JSON.parse(await readFile(join(state.directory, 'service-config.json'), 'utf8'));
  assert.equal(service.usecases[0].name, 'com.stilluno.app.url.filtering');
  assert.equal(service.usecases[0].shardCount, 1);
  assert.deepEqual(service.tokens, [env.PIR_DEVELOPMENT_TOKEN]);
  assert.equal(service.reportDirectory, undefined);
  const process = JSON.parse(await readFile(join(state.directory, 'url-config.json'), 'utf8'));
  assert.equal(process.databaseType, 'keyword');
  assert.equal(process.outputDatabase, 'url-SHARD_ID.bin');
  assert.equal(process.rlweParameters, 'n_4096_logq_27_28_28_logt_5');
  await writeFile(join(buildPath, 'pir-input.txtpb'), 'rows { keyword: "wrong.example" value: "1" }');
  await assert.rejects(configure(buildPath, join(directory, 'tampered'), env));
});
