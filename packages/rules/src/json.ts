import { assert } from './types.ts';

/** Reject duplicate members (including escaped aliases), invalid UTF-8 and deep JSON.
 * JSON.parse alone silently accepts duplicate security-sensitive members.
 */
export function strictJSON(bytes: Uint8Array, maxBytes = 1_048_576, maxDepth = 24): unknown {
  assert(bytes.byteLength > 0 && bytes.byteLength <= maxBytes, 'JSON size is outside the allowed bounds');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  let pos = 0;
  const fail = (why: string): never => { throw new Error(`Invalid JSON at offset ${pos}: ${why}`); };
  const ws = () => { while (/[\x20\x09\x0a\x0d]/.test(text[pos] ?? '\0')) pos++; };
  const string = (): string => {
    if (text[pos] !== '"') fail('expected string');
    const start = pos++;
    while (pos < text.length) {
      const c = text[pos++];
      if (c === '"') {
        const value: string = JSON.parse(text.slice(start, pos));
        // JSON permits lone UTF-16 surrogates; different consumers may replace them differently.
        if (!value.isWellFormed()) fail('unpaired surrogate');
        return value;
      }
      if (c === '\\') pos++;
    }
    return fail('unterminated string');
  };
  const value = (depth: number): unknown => {
    if (depth > maxDepth) fail('maximum depth exceeded');
    ws();
    const c = text[pos];
    if (c === '"') return string();
    if (c === '{') {
      pos++; ws();
      const result: Record<string, unknown> = Object.create(null);
      if (text[pos] === '}') { pos++; return result; }
      while (pos < text.length) {
        ws(); const key = string(); ws();
        if (Object.hasOwn(result, key)) fail(`duplicate member ${key}`);
        if (text[pos++] !== ':') fail('expected colon');
        result[key] = value(depth + 1); ws();
        if (text[pos] === '}') { pos++; return result; }
        if (text[pos++] !== ',') fail('expected comma');
      }
      return fail('unterminated object');
    }
    if (c === '[') {
      pos++; ws(); const result: unknown[] = [];
      if (text[pos] === ']') { pos++; return result; }
      while (pos < text.length) {
        result.push(value(depth + 1)); ws();
        if (text[pos] === ']') { pos++; return result; }
        if (text[pos++] !== ',') fail('expected comma');
      }
      return fail('unterminated array');
    }
    for (const [literal, result] of [['true', true], ['false', false], ['null', null]] as const) {
      if (text.startsWith(literal, pos)) { pos += literal.length; return result; }
    }
    const number = text.slice(pos).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (!number) return fail('expected value');
    pos += number[0].length;
    const result = Number(number[0]);
    if (!Number.isFinite(result)) fail('non-finite number');
    return result;
  };
  const result = value(0); ws();
  if (pos !== text.length) fail('trailing input');
  return result;
}

export function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value)}\n`, 'utf8');
}

export function object(value: unknown, label: string): Record<string, unknown> {
  assert(value !== null && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`);
  return value as Record<string, unknown>;
}

export function exactKeys(value: Record<string, unknown>, keys: string[], label: string): void {
  assert(Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)), `${label} has missing or unknown fields`);
}
