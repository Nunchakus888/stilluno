import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { strictJSON } from './json.ts';
import type { RuleRecord, ReleaseManifest } from './types.ts';

// The shared schemas intentionally use conditionals with properties but no local type.
// All unknown keywords/refs remain errors; strictTypes/strictRequired are lint settings.
const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictRequired: false });
// ajv-formats is CommonJS; Node's default import is the exported function.
const addFormats = addFormatsModule as unknown as (instance: Ajv2020) => unknown;
addFormats(ajv);
const compile = (file: string) => ajv.compile(strictJSON(readFileSync(new URL(`../../../schemas/${file}`, import.meta.url))) as object);
const ruleValidator = compile('rule-record.schema.json');
const releaseValidator = compile('release-manifest.schema.json');

export function assertRuleSchema(value: unknown): asserts value is RuleRecord {
  if (!ruleValidator(value)) throw new Error(`Rule schema rejected input: ${ajv.errorsText(ruleValidator.errors).slice(0, 4000)}`);
}

export function assertManifestSchema(value: unknown): asserts value is ReleaseManifest {
  if (!releaseValidator(value)) throw new Error(`Manifest schema rejected input: ${ajv.errorsText(releaseValidator.errors).slice(0, 4000)}`);
}
