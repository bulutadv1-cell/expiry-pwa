import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  // Relative base keeps the build portable for GitHub Pages project sites
  // (https://<user>.github.io/<repo>/) without extra configuration.
  base: './',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: 'Expiry — Trading Expiration Desk',
        short_name: 'Expiry',
        description:
          'Local-first expiration tracker for NDOG, NWOG, 1ST P.FVG and RTH/ORG with optional Google Sheets sync.',
        lang: 'en',
        dir: 'ltr',
        theme_color: '#101113',
        background_color: '#101113',
        display: 'standalone',
        orientation: 'any',
        start_url: './',
        scope: './',
        categories: ['finance', 'productivity', 'utilities'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        navigateFallback: 'index.html',
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
});
