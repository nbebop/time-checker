import { join } from 'node:path'
import { cloudflare } from '@cloudflare/vite-plugin'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  server: { host: '127.0.0.1' },
  plugins: [
    svelte(),
    cloudflare({
      configPath: join(import.meta.dirname, 'wrangler.jsonc'),
      // The same local database as `npm run db:migrate`, instead of one inside web/.
      persistState: { path: join(import.meta.dirname, '.wrangler/state') },
    }),
  ],
})
