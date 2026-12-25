import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createApp } from './app.ts'
import { DB_PATH, openDb } from './db.ts'

const app = createApp(openDb(DB_PATH))
app.use(serveStatic({ root: './dist' }))

serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 3000 }, () => {
  console.log('Time Checker is running at http://localhost:3000')
})
