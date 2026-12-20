import { resolve } from 'path'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  base: '/babytracker/',
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'script-defer',
      includeAssets: ['assets/logo.svg', 'assets/apple-touch-icon-180x180.png'],
      manifest: {
        // Explicit app identity; changing it makes Chrome treat this as a fresh install.
        id: '/babytracker/app',
        name: 'BabyTracker',
        short_name: 'BabyTracker',
        description: 'Catat dan pantau pertumbuhan bayi',
        lang: 'id',
        start_url: '/babytracker/',
        scope: '/babytracker/',
        display: 'standalone',
        theme_color: '#0a0a0a',
        background_color: '#f59e0b',
        icons: [
          { src: 'assets/pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: 'assets/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'assets/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'assets/maskable-icon-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Push + notification-click handlers (public/push-sw.js) for feeding reminders.
        importScripts: ['push-sw.js'],
        // Tailwind is loaded from its CDN at runtime, so cache it for offline use.
        // Supabase requests are deliberately left uncached.
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.origin === 'https://cdn.tailwindcss.com',
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'tailwind-cdn',
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        login: resolve(import.meta.dirname, 'login.html'),
        tracker: resolve(import.meta.dirname, 'tracker.html'),
        profile: resolve(import.meta.dirname, 'profile.html'),
        grafik: resolve(import.meta.dirname, 'grafik.html'),
        pertumbuhan: resolve(import.meta.dirname, 'pertumbuhan.html'),
        grafikAnak: resolve(import.meta.dirname, 'grafik-anak.html'),
        menyusu: resolve(import.meta.dirname, 'menyusu.html'),
        pumping: resolve(import.meta.dirname, 'pumping.html'),
      },
    },
  },
})
