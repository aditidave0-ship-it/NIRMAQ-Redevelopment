import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';


const rawPort = process.env.PORT ?? '5173';

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH ?? '/';

// Dev/preview servers bind to localhost by default and only answer
// known hosts (DNS-rebinding protection). Hosted dev environments
// that must expose the server — Replit preview, Vercel dev — opt in
// explicitly: the package `dev`/`serve` scripts pass `--host 0.0.0.0`,
// or set HOST=0.0.0.0. Production builds (Vercel) never run this
// server, so the localhost default cannot break deployment.
const devHost = process.env.HOST ?? '127.0.0.1';
const allowedHosts = [
  'localhost',
  '127.0.0.1',
  '::1',
  'nirmaq.in',
  'www.nirmaq.in',
  '.vercel.app',
  '.replit.dev',
  '.replit.app',
];

export default defineConfig(async ({ command, isSsrBuild }) => ({
  base: basePath,
  plugins: [
    react(),
    tailwindcss(),
    // Dev-only: the runtime error overlay must never ship in a
    // production bundle.
    ...(command === 'serve'
      ? [
          await import('@replit/vite-plugin-runtime-error-modal').then(
            (m) => m.default(),
          ),
        ]
      : []),
    ...(process.env.NODE_ENV !== 'production' &&
    process.env.REPL_ID !== undefined
      ? [
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
    // Never ship source maps to production: they hand visitors the
    // original source. Explicit false (the Vite default) so a future
    // config change cannot silently start exposing them.
    sourcemap: false,
    // The SSR build (src/entry-server.tsx -> dist/server) exists only so
    // scripts/prerender-meta.mjs can bake real page content into the
    // static HTML. It is never deployed (Vercel outputDirectory is
    // dist/public), so don't copy public/ assets into it.
    copyPublicDir: !isSsrBuild,
  },
  server: {
    port,
    strictPort: true,
    host: devHost,
    allowedHosts,
    proxy: {
      '/api': {
        target: process.env.API_PROXY_TARGET ?? 'http://127.0.0.1:5000',
        changeOrigin: true,
      },
    },
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: devHost,
    allowedHosts,
  },
}));
