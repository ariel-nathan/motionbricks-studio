import {defineConfig} from 'cf/config'

export default defineConfig({
  worker: {
    name: 'motionbricks-studio',
    compatibilityDate: '2026-11-01',
    domains: ['motionbricks.arielnathan.com'],
    workersDev: false,
    previewUrls: false
  }
})
