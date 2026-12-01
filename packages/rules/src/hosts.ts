/** Reserved/local/example hosts are development-only, even if supplied as trusted config. */
export function isReservedHost(host: string): boolean {
  return /(?:^|\.)(?:invalid|test|example|localhost|local|internal)$/.test(host)
    || /(?:^|\.)example\.(?:com|net|org)$/.test(host)
    || /(?:^|\.)home\.arpa$/.test(host);
}
