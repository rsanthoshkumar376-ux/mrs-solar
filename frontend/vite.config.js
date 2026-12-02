import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { sentryVitePlugin } from '@sentry/vite-plugin';

const enableSentrySourceMapUpload = Boolean(
  process.env.SENTRY_AUTH_TOKEN &&
  process.env.SENTRY_ORG &&
  process.env.SENTRY_PROJECT
);

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Upload hidden source maps securely to Sentry in CI/production builds and delete .map files afterwards
    ...(enableSentrySourceMapUpload
      ? [
          sentryVitePlugin({
            org: process.env.SENTRY_ORG,
            project: process.env.SENTRY_PROJECT,
            authToken: process.env.SENTRY_AUTH_TOKEN,
            telemetry: false,
            release: {
              name: process.env.VITE_SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || 'mrs-solar-frontend@1.0.0'
            },
            sourcemaps: {
              assets: './dist/**',
              filesToDeleteAfterUpload: ['./dist/**/*.map']
            }
          })
        ]
      : [])
  ],
  base: '/',
  build: {
    target: 'esnext',
    minify: 'esbuild',
    // Always generate hidden source maps (no sourceMappingURL comment in public JS chunks)
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom', 'axios'],
          motion: ['framer-motion'],
          icons: ['lucide-react'],
          sentry: ['@sentry/react'],
          posthog: ['posthog-js']
        }
      }
    }
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: 'http://localhost:5000',
        changeOrigin: true,
        secure: false
      },
      '/uploads': {
        target: 'http://localhost:5000',
        changeOrigin: true
      }
    }
  }
});
