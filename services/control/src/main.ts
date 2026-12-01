import { loadConfig } from './config.ts';
import { createControlServer } from './server.ts';

process.umask(0o077);
const config = loadConfig();
const server = createControlServer(config);
server.listen(config.port, config.host, () => {
  console.info(`Stilluno control: http://${config.host}:${config.port} (${config.mode})`);
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => { server.close(); server.closeIdleConnections(); });
}
