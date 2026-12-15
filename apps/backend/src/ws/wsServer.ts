import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import type { MarketService } from '../services/marketService.js';
import { logger } from '../utils/logger.js';

export interface WsHub {
  broadcast(event: string, payload: unknown): void;
  close(): void;
}

export function attachWebSocketServer(server: Server, marketService: MarketService): WsHub {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Set<WebSocket>();

  wss.on('connection', (socket) => {
    clients.add(socket);
    socket.send(
      JSON.stringify({
        event: 'connected',
        ts: new Date().toISOString(),
        message: 'ELIX real-time stream connected',
      })
    );

    socket.on('message', async (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; coinIds?: string[] };
        if (msg.type === 'subscribe_prices' && Array.isArray(msg.coinIds)) {
          const prices = await marketService.getSimplePrices(msg.coinIds.slice(0, 25));
          socket.send(JSON.stringify({ event: 'prices', data: prices }));
        }
      } catch {
        // Ignore malformed client WS messages
      }
    });

    socket.on('close', () => {
      clients.delete(socket);
    });
  });

  // Periodic live price pulse every 45 seconds when clients are connected
  const timer = setInterval(async () => {
    if (clients.size === 0) return;
    try {
      const prices = await marketService.getSimplePrices([
        'bitcoin',
        'ethereum',
        'solana',
        'binancecoin',
        'polygon-ecosystem-token',
        'avalanche-2',
      ]);
      const payload = JSON.stringify({ event: 'prices', data: prices });
      for (const client of clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(payload);
        }
      }
    } catch (err) {
      logger.warn('WS periodic market broadcast failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }, 45_000);
  timer.unref();

  return {
    broadcast(event: string, payload: unknown) {
      const msg = JSON.stringify({ event, data: payload, ts: new Date().toISOString() });
      for (const client of clients) {
        if (client.readyState === WebSocket.OPEN) {
          client.send(msg);
        }
      }
    },
    close() {
      clearInterval(timer);
      wss.close();
    },
  };
}
