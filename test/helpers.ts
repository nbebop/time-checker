import type { D1Database } from '@cloudflare/workers-types'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after } from 'node:test'
import { getPlatformProxy } from 'wrangler'
import { createApp, type AppOptions, type Env } from '../server/app.ts'
import type { Job } from '../shared/money.ts'

export const ORIGIN = 'https://time.example'
export const ANN = 'ann@example.com'
export const BOB = 'bob@example.com'
export const DATA_KEY = btoa('test-data-key-32-bytes-long-0123')

const root = join(import.meta.dirname, '..')
const proxy = await getPlatformProxy<{ DB: D1Database }>({
  configPath: join(root, 'wrangler.jsonc'),
  persist: false,
  envFiles: [],
})
export const db = proxy.env.DB
after(() => proxy.dispose())

const migrations = join(root, 'migrations')
export async function migrate(file: string): Promise<void> {
  const sql = readFileSync(join(migrations, file), 'utf8').replace(/^--.*$/gm, '')
  await db.batch(sql.split(';').filter((statement) => statement.trim()).map((statement) => db.prepare(statement)))
}
for (const file of readdirSync(migrations).sort()) await migrate(file)

type Headers = Record<string, string | undefined>
export type Send = (method: string, path: string, body?: unknown, headers?: Headers) => Promise<Response>

/** An app with an empty database, and the emails it sent. */
export async function setup(changes: Partial<Env> = {}, options: Partial<AppOptions> = {}) {
  // In this order, because of the foreign keys.
  const tables = ['months', 'jobs', 'sessions', 'users', 'sign_in_codes', 'rate_limits']
  await db.batch(tables.map((table) => db.prepare(`DELETE FROM ${table}`)))
  const env: Env = { DB: db, AUTH_SECRET: 'test-secret-'.repeat(4), DATA_KEY, ...changes }
  const sent: { email: string; code: string }[] = []
  const app = createApp({
    sendCode: async (_, email, code) => void sent.push({ email, code }),
    checkBot: async () => true,
    ...options,
  })

  const send: Send = async (method, path, body, headers = {}) => {
    const background: Promise<unknown>[] = []
    const context = { waitUntil: (promise: Promise<unknown>) => void background.push(promise), passThroughOnException() {}, props: {} }
    const all: Headers = { origin: ORIGIN, 'content-type': 'application/json', ...headers }
    const init = {
      method,
      headers: Object.entries(all).filter((header): header is [string, string] => header[1] !== undefined),
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    }
    const response = await app.request(ORIGIN + path, init, env, context as never)
    await Promise.all(background)
    return response
  }

  /** Signs in with a real code, and returns the cookie the browser would keep. */
  const signIn = async (email: string): Promise<string> => {
    await send('POST', '/api/auth/code', { email })
    const response = await send('POST', '/api/auth/session', { email, code: sent.at(-1)!.code })
    if (response.status !== 200) throw new Error(`Sign-in failed with ${response.status}`)
    return response.headers.getSetCookie()[0].split(';')[0]
  }

  /** A signed-in user. */
  const as = async (email: string) => {
    const cookie = await signIn(email)
    const sendAs: Send = (method, path, body, headers) => send(method, path, body, { cookie, ...headers })
    const jobs = async (month: string) => (await (await sendAs('GET', `/api/months/${month}`)).json()) as Job[]
    return { send: sendAs, jobs, cookie }
  }

  return { env, sent, send, signIn, as }
}
