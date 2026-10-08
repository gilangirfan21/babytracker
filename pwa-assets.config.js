import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

// Generates the PWA icons next to the logo: `npx pwa-assets-generator`
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    maskable: { ...minimal2023Preset.maskable, resizeOptions: { background: '#f59e0b' } },
    apple: { ...minimal2023Preset.apple, resizeOptions: { background: '#f59e0b' } },
  },
  images: ['public/assets/logo.svg'],
})
