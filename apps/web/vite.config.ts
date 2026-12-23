import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({
      include: ['buffer', 'crypto', 'stream', 'util', 'process'],
      globals: { Buffer: true, global: true, process: true },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/react/') || norm.includes('/react-dom/') || norm.includes('/scheduler/')) {
            return 'vendor-react';
          }
          if (norm.includes('/@solana/')) {
            return 'vendor-solana';
          }
          if (norm.includes('/bitcoinjs-lib/') || norm.includes('/ecpair/') || norm.includes('/@bitcoinerlab/')) {
            return 'vendor-btc';
          }
          if (norm.includes('/viem/') || norm.includes('/abitype/') || norm.includes('/ox/') || norm.includes('/@noble/') || norm.includes('/@scure/')) {
            return 'vendor-evm';
          }
          if (norm.includes('/lucide-react/') || norm.includes('/qrcode/')) {
            return 'vendor-ui';
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:4000',
      '/ws': {
        target: 'ws://localhost:4000',
        ws: true,
      },
    },
  },
});
