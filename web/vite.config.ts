import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // `make dev` runs the Go API on :8080; the proxy lets the app and its WebSocket reach it (VITE_USE_MSW=true bypasses it)
    proxy: { '/api': { target: 'http://127.0.0.1:8080', ws: true } },
    // the contract test reads ../api/openapi.yaml
    fs: { allow: ['..'] },
  },
  preview: {
    host: '127.0.0.1',
    port: 4173,
  },
  test: {
    environment: 'jsdom',
    environmentOptions: {
      jsdom: {
        url: 'http://127.0.0.1:5173/',
      },
    },
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    css: true,
    // a test that waits 5 s for an element (see src/test/setup.ts) must not be cut off by the 5 s default of the test itself
    testTimeout: 20000,
    hookTimeout: 20000,
  },
})
