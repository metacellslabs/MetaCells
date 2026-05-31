import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import svgr from 'vite-plugin-svgr';
import path from 'path';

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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const loopbackHost = String(env.METACELLS_LOOPBACK_HOST || '127.0.0.1').trim() || '127.0.0.1';
  const appPort = Number.parseInt(String(env.PORT || '').trim(), 10);
  const defaultBackendTarget = Number.isFinite(appPort) && appPort > 0
    ? `http://${loopbackHost}:${appPort}`
    : `http://${loopbackHost}:3400`;
  const backendTarget =
    String(
      env.METACELLS_VITE_API_TARGET ||
        env.METACELLS_PUBLIC_APP_URL ||
        env.ROOT_URL ||
        defaultBackendTarget,
    ).trim();
  const wsBackendTarget =
    String(env.METACELLS_VITE_WS_TARGET || '')
      .trim() ||
    backendTarget.replace(/^http/i, (prefix) => (prefix.toLowerCase() === 'https' ? 'wss' : 'ws'));

  return {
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
          target: backendTarget,
          changeOrigin: true,
          timeout: 300000,
          configure(proxy) {
            configureProxy(proxy, false);
          },
        },
        '/artifacts': {
          target: backendTarget,
          changeOrigin: true,
          configure(proxy) {
            configureProxy(proxy, false);
          },
        },
        '/channel-events': {
          target: backendTarget,
          changeOrigin: true,
          configure(proxy) {
            configureProxy(proxy, false);
          },
        },
        '/ws': {
          target: wsBackendTarget,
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
        '@': path.resolve(__dirname, 'imports'),
        '@api': path.resolve(__dirname, 'imports/api'),
        '@engine': path.resolve(__dirname, 'imports/engine'),
        '@lib': path.resolve(__dirname, 'imports/lib'),
        '@root': path.resolve(__dirname),
        '@ui': path.resolve(__dirname, 'imports/ui'),
        'simple-yenc': path.resolve(__dirname, 'node_modules/simple-yenc/dist/esm.js'),
      },
    },
    optimizeDeps: {
      exclude: [
        'imapflow',
      ],
    },
  };
});
