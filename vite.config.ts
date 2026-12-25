import { getRequestListener } from '@hono/node-server'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'
import { createApp } from './server/app.ts'
import { DB_PATH, openDb } from './server/db.ts'

export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
  server: { host: '127.0.0.1' },
  plugins: [
    svelte(),
    {
      // Development runs the API inside Vite, so one command starts everything.
      name: 'api',
      configureServer(server) {
        const db = openDb(DB_PATH)
        const api = getRequestListener(createApp(db).fetch)
        server.httpServer?.on('close', () => db.close())
        server.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/api/')) void api(req, res)
          else next()
        })
      },
    },
  ],
})
