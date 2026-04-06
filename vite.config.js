import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import svgr from 'vite-plugin-svgr';
import path from 'path';

const BACKEND_TARGET = 'http://127.0.0.1:3400';
const WS_BACKEND_TARGET = 'ws://127.0.0.1:3400';

function isExpectedProxyDisconnect(error) {
  const code = String(error && error.code ? error.code : '').trim().toUpperCase();
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EPIPE';
}

function configureProxy(proxy, isWs = false) {
  proxy.removeAllListeners('error');
  proxy.on('error', (error, req, resOrSocket) => {
    if (!isExpectedProxyDisconnect(error)) {
      console.error('[vite proxy] unexpected proxy error', error);
    }

    if (isWs) {
      const socket =
        resOrSocket && typeof resOrSocket.destroy === 'function' ? resOrSocket : null;
      if (socket && !socket.destroyed) {
        socket.destroy();
      }
      return;
    }

    const res =
      resOrSocket && typeof resOrSocket.writeHead === 'function' ? resOrSocket : null;
    if (!res || res.headersSent) return;
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        error: 'Server unavailable',
        errorType: 'server-unavailable',
        statusCode: 503,
      }),
    );
  });
}

export default defineConfig({
  plugins: [
    react(),
    svgr(),
  ],
  root: '.',
  publicDir: 'public',
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: BACKEND_TARGET,
        changeOrigin: true,
        timeout: 300000,
        configure(proxy) {
          configureProxy(proxy, false);
        },
      },
      '/artifacts': {
        target: BACKEND_TARGET,
        changeOrigin: true,
        configure(proxy) {
          configureProxy(proxy, false);
        },
      },
      '/channel-events': {
        target: BACKEND_TARGET,
        changeOrigin: true,
        configure(proxy) {
          configureProxy(proxy, false);
        },
      },
      '/ws': {
        target: WS_BACKEND_TARGET,
        changeOrigin: true,
        ws: true,
        configure(proxy) {
          configureProxy(proxy, true);
        },
      },
    },
  },
  resolve: {
    alias: {
      'simple-yenc': path.resolve(__dirname, 'node_modules/simple-yenc/dist/esm.js'),
    },
  },
  optimizeDeps: {
    exclude: [
      'imapflow',
    ],
  },
});
