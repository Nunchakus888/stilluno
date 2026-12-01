import { resolve } from 'node:path';

export type Config = {
  mode: 'development' | 'production';
  host: string;
  port: number;
  allowedHosts: Set<string>;
  artifacts: string;
  database: string;
  developmentToken?: string;
  issuerSecret?: string;
  apple: {
    environment?: 'Sandbox' | 'Production';
    bundleId?: string;
    appAppleId?: number;
    products: Set<string>;
    rootCAFiles: string[];
    keyFile?: string;
    keyId?: string;
    issuerId?: string;
  };
};

function secret(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;
  if (!/^[a-zA-Z0-9_-]{43,128}$/.test(value)) throw new Error(`${name} must be a random 32-byte or longer base64url token`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, cwd = process.cwd()): Config {
  const mode = env.STILLUNO_MODE ?? 'development';
  if (mode !== 'development' && mode !== 'production') throw new Error('Invalid STILLUNO_MODE');
  const host = env.STILLUNO_HOST ?? '127.0.0.1';
  if (!['127.0.0.1', '::1'].includes(host) && env.STILLUNO_ALLOW_NETWORK !== '1') {
    throw new Error('Network binding requires STILLUNO_ALLOW_NETWORK=1 and explicit STILLUNO_ALLOWED_HOSTS');
  }
  if (!['127.0.0.1', '::1'].includes(host) && !env.STILLUNO_ALLOWED_HOSTS) throw new Error('Missing explicit host allowlist');
  const port = Number(env.STILLUNO_PORT ?? '8787');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid STILLUNO_PORT');
  const allowedHosts = new Set((env.STILLUNO_ALLOWED_HOSTS ?? '127.0.0.1,localhost,[::1]').split(',').map(x => x.trim().toLowerCase()).filter(Boolean));
  if (!allowedHosts.size || [...allowedHosts].some(x => !/^(?:[a-z0-9.-]+|\[::1\])$/.test(x))) throw new Error('Invalid host allowlist (hostnames without ports only)');
  const environment = env.APPLE_ENVIRONMENT || undefined;
  if (environment !== undefined && environment !== 'Sandbox' && environment !== 'Production') {
    // Apple's Xcode/LocalTesting SDK modes intentionally skip signature verification; never allow them here.
    throw new Error('APPLE_ENVIRONMENT must be Sandbox or Production');
  }
  if (mode === 'production' && environment && environment !== 'Production') throw new Error('Production must use Apple Production');
  if (mode === 'production' && env.STILLUNO_DEVELOPMENT_TOKEN) throw new Error('Development authorization is forbidden in production');
  const appAppleId = env.APPLE_APP_ID ? Number(env.APPLE_APP_ID) : undefined;
  if (appAppleId !== undefined && (!Number.isSafeInteger(appAppleId) || appAppleId <= 0)) throw new Error('Invalid APPLE_APP_ID');
  return {
    mode, host, port, allowedHosts,
    artifacts: resolve(cwd, env.STILLUNO_ARTIFACT_ROOT ?? '../../artifacts/public'),
    database: resolve(cwd, env.STILLUNO_DATABASE ?? '.work/control.sqlite'),
    developmentToken: secret(env.STILLUNO_DEVELOPMENT_TOKEN, 'STILLUNO_DEVELOPMENT_TOKEN'),
    issuerSecret: secret(env.STILLUNO_ISSUER_SECRET, 'STILLUNO_ISSUER_SECRET'),
    apple: {
      environment,
      bundleId: env.APPLE_BUNDLE_ID,
      appAppleId,
      products: new Set((env.APPLE_PRODUCT_IDS ?? '').split(',').map(x => x.trim()).filter(Boolean)),
      rootCAFiles: (env.APPLE_ROOT_CA_FILES ?? '').split(',').filter(Boolean).map(x => resolve(cwd, x.trim())),
      keyFile: env.APPLE_API_KEY_FILE ? resolve(cwd, env.APPLE_API_KEY_FILE) : undefined,
      keyId: env.APPLE_API_KEY_ID,
      issuerId: env.APPLE_API_ISSUER_ID,
    },
  };
}
