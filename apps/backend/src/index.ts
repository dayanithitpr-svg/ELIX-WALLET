import http from 'node:http';
import { createBackendApp } from './app.js';
import { attachWebSocketServer, type WsHub } from './ws/wsServer.js';
import { logger } from './utils/logger.js';

let wsHub: WsHub = {
  broadcast: () => undefined,
  close: () => undefined,
};

const { app, config, stores, marketService } = createBackendApp(undefined, {
  broadcast: (event, payload) => wsHub.broadcast(event, payload),
  close: () => wsHub.close(),
});

const server = http.createServer(app);
wsHub = attachWebSocketServer(server, marketService);

async function start() {
  await stores.cache.connect().catch(() => false);
  server.listen(config.port, () => {
    logger.info(`ELIX WALLET backend listening on port ${config.port}`, {
      env: config.nodeEnv,
      networkEnvironment: config.networkEnvironment,
    });
  });
}

start();

process.on('SIGTERM', async () => {
  wsHub.close();
  await stores.cache.close();
  await stores.db.close();
  server.close();
});
