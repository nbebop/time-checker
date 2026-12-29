import type { D1Database } from '@cloudflare/workers-types'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import {
  MAX_DEDUCTIONS,
  MAX_HOURS,
  MAX_RATE,
  MAX_SESSIONS,
  MAX_VAT,
  sessionHours,
  type Deduction,
  type Entry,
  type JobInput,
} from '../shared/money.ts'
import type { SignInForm } from '../shared/sign-in.ts'
import * as auth from './auth.ts'
import * as store from './db.ts'
import { openVault, type Vault } from './vault.ts'

export type Env = {
  DB: D1Database
  /** At least 32 random characters. Changing it signs everyone out. */
  AUTH_SECRET?: string
  /** Encrypts the database: 32 random bytes in base64. If it changes or gets lost, all saved data is unreadable. */
  DATA_KEY?: string
  /** The two keys of the bot check, Cloudflare Turnstile. The site key is public. */
  TURNSTILE_SITE_KEY?: string
  TURNSTILE_SECRET_KEY?: string
  MAILTRAP_API_TOKEN?: string
  MAIL_FROM?: string
}
export type AppOptions = {
  sendCode: (env: Env, email: string, code: string) => Promise<void>
  /** Answers whether the bot check on the page with this hostname was passed. */
  checkBot: (env: Env, token: unknown, hostname: string) => Promise<boolean>
}

class InputError extends Error {}

const MAX_BODY_BYTES = 32 * 1024

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InputError('Expected a JSON object.')
  }
  return value as Record<string, unknown>
}

async function readBody(c: Context): Promise<Record<string, unknown>> {
  return record(await c.req.json().catch(() => null))
}

function integer(value: unknown, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new InputError(`${label} must be between 0 and ${max / 100}, with at most two decimals.`)
  }
  return value
}

function sessionLength(value: unknown): number {
  const length = integer(value, MAX_HOURS, 'Hours per session')
  if (length === 0) throw new InputError('Hours per session must be more than 0.')
  return length
}

function text(value: unknown, min: number, max: number, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : null
  if (trimmed === null || trimmed.length < min || trimmed.length > max) {
    throw new InputError(`${label} must have ${min ? `${min} to` : 'at most'} ${max} characters.`)
  }
  return trimmed
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') throw new InputError(`${label} must be true or false.`)
  return value
}

function jobInput(body: Record<string, unknown>): JobInput {
  const code = text(body.code, 1, 20, 'ID')
  if (!/^[A-Za-z0-9_-]+$/.test(code)) {
    throw new InputError('ID can only use letters, digits, hyphens and underscores.')
  }
  return {
    code,
    name: text(body.name, 1, 100, 'Name'),
    description: text(body.description, 0, 1000, 'Description'),
    rateCents: integer(body.rateCents, MAX_RATE, 'Hourly rate'),
    sessionLength: body.sessionLength === null ? null : sessionLength(body.sessionLength),
  }
}

// The list is required, so a page from before deductions existed cannot erase them.
function deductionList(value: unknown): Deduction[] {
  if (!Array.isArray(value)) throw new InputError('Deductions are missing. Reload the page and try again.')
  if (value.length > MAX_DEDUCTIONS) throw new InputError(`A month can have at most ${MAX_DEDUCTIONS} deductions.`)
  return value.map(record).map((item) => ({
    name: text(item.name, 1, 100, 'Deduction name'),
    priceCents: integer(item.priceCents, MAX_RATE, 'Deduction amount'),
    hourly: boolean(item.hourly, 'Per hour'),
    vat: integer(item.vat, MAX_VAT, 'VAT'),
  }))
}

/** A month is entered as hours, or as sessions from which the hours follow. */
function monthInput(body: Record<string, unknown>): Omit<Entry, 'checked'> {
  const rateCents = integer(body.rateCents, MAX_RATE, 'Hourly rate')
  const deductions = deductionList(body.deductions)
  if (body.sessions === undefined && body.sessionLength === undefined) {
    return { hours: integer(body.hours, MAX_HOURS, 'Hours'), sessions: null, sessionLength: null, rateCents, deductions }
  }
  if (body.hours !== undefined) throw new InputError('Enter either hours or sessions, not both.')
  const sessions = integer(body.sessions, MAX_SESSIONS, 'Sessions')
  const length = sessionLength(body.sessionLength)
  const hours = integer(sessionHours(sessions, length), MAX_HOURS, 'Hours')
  return { hours, sessions, sessionLength: length, rateCents, deductions }
}

function idParam(c: Context): number {
  const id = Number(c.req.param('id'))
  if (!Number.isSafeInteger(id) || id < 1) throw new InputError('Invalid job.')
  return id
}

function month(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) throw new InputError('Invalid month.')
  return value
}

const monthParam = (c: Context) => month(c.req.param('month'))

function monthList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length) throw new InputError('Select at least one month.')
  return value.map(month)
}

/** Error messages of other services can quote an address, which must stay out of the logs. */
function withoutAddresses(error: unknown): string {
  return (error instanceof Error ? error.message : 'unknown error').replace(/\S+@\S+/g, '[address]')
}

export function createApp({ sendCode, checkBot }: AppOptions) {
  const app = new Hono<{ Bindings: Env; Variables: { user: auth.User; vault: Vault } }>()

  // Cloudflare serves the interface without running this code, so web/public/_headers has the same headers.
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://challenges.cloudflare.com'],
        frameSrc: ['https://challenges.cloudflare.com'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      strictTransportSecurity: 'max-age=31536000',
    }),
  )

  app.use(async (c, next) => {
    c.header('cache-control', 'no-store')
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      // Browsers always send the origin with a write, so other websites cannot make one in the user's name.
      if (c.req.header('origin') !== new URL(c.req.url).origin) return c.json({ error: 'Unknown origin.' }, 403)
    }
    if (c.req.method === 'POST' || c.req.method === 'PUT') {
      const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (type !== 'application/json') return c.json({ error: 'Expected JSON.' }, 415)
    }
    await next()
  })
  app.use(bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => c.json({ error: 'This is too much data to save at once.' }, 413) }))

  app.onError((error, c) => {
    if (error instanceof InputError) return c.json({ error: error.message }, 400)
    if (error instanceof store.NotFoundError) return c.json({ error: error.message }, 404)
    if (error instanceof store.ConflictError) return c.json({ error: error.message }, 409)
    console.error(error)
    return c.json({ error: 'Something went wrong on our side. Please try again.' }, 500)
  })

  const secretOf = (c: { env: Env }) => c.env.AUTH_SECRET ?? ''
  const network = (c: Context) => auth.networkOf(c.req.header('cf-connecting-ip') ?? 'unknown')

  /** When every place is taken, a code is only useful to someone who has an account. */
  async function sendIfUseful(env: Env, email: string, code: string, full: boolean): Promise<void> {
    if (full && !(await auth.hasAccount(env.DB, await openVault(env.DATA_KEY), email))) return
    await sendCode(env, email, code)
  }

  app.get('/api/auth/form', async (c) => {
    return c.json({ siteKey: c.env.TURNSTILE_SITE_KEY || null, full: await auth.isFull(c.env.DB) } satisfies SignInForm)
  })

  // Every address gets the same answer, so nobody can find out who has an account.
  app.post('/api/auth/code', async (c) => {
    const body = await readBody(c)
    const email = auth.parseEmail(body.email)
    if (!email) throw new InputError('Enter a valid email address.')
    const { DB: db } = c.env
    const secret = secretOf(c)
    const tooMany = () => c.json({ error: 'Too many codes were requested. Please try again later.' }, 429)
    if (!(await auth.withinLimit(db, secret, { name: 'code by network', who: network(c), max: 20, minutes: 60 }))) return tooMany()
    // Before counting the address, so a bot cannot use up the codes of someone else.
    if (!(await checkBot(c.env, body.botToken, new URL(c.req.url).hostname))) {
      return c.json({ error: 'The bot check did not succeed. Please try again.' }, 403)
    }
    if (!(await auth.withinLimit(db, secret, { name: 'code by email', who: email, max: 10, minutes: 24 * 60 }))) return tooMany()

    const full = await auth.isFull(db)
    const code = await auth.createCode(db, secret, email)
    c.executionCtx.waitUntil(
      Promise.all([
        sendIfUseful(c.env, email, code, full).catch((error) => console.error(`Code not sent: ${withoutAddresses(error)}`)),
        auth.deleteExpired(db),
      ]),
    )
    return c.json({ full })
  })

  app.post('/api/auth/session', async (c) => {
    const body = await readBody(c)
    const email = auth.parseEmail(body.email)
    const code = typeof body.code === 'string' ? body.code.replace(/\s/g, '') : ''
    if (!email || !/^\d{6}$/.test(code)) throw new InputError('Enter the six digits from the email.')
    const { DB: db } = c.env
    const secret = secretOf(c)
    if (!(await auth.withinLimit(db, secret, { name: 'sign-in by network', who: network(c), max: 30, minutes: 60 }))) {
      return c.json({ error: 'Too many attempts. Please try again later.' }, 429)
    }
    if (!(await auth.useCode(db, secret, email, code))) {
      throw new InputError('This code is wrong or has expired. Check it, or ask for a new one.')
    }
    // The code proves that the address is theirs, so this tells nobody else whether it has an account.
    if (!(await auth.startSession(c, db, await openVault(c.env.DATA_KEY), secret, email))) {
      return c.json({ error: 'Sign-ups are full at the moment, so no account was made.' }, 403)
    }
    return c.json({ email })
  })

  app.delete('/api/auth/session', async (c) => {
    await auth.endSession(c, c.env.DB, secretOf(c))
    return c.body(null, 204)
  })

  // Every route below needs a signed-in user, and only ever uses the ID from the session.
  app.use('/api/*', async (c, next) => {
    const vault = await openVault(c.env.DATA_KEY)
    const user = await auth.sessionUser(c, c.env.DB, vault, secretOf(c))
    if (!user) return c.json({ error: 'Sign in to continue.' }, 401)
    c.set('user', user)
    c.set('vault', vault)
    await next()
  })

  app.get('/api/account', async (c) => c.json({ email: await auth.userEmail(c.get('vault'), c.get('user')) }))

  app.delete('/api/account', async (c) => {
    await auth.deleteUser(c, c.env.DB, c.get('user').id)
    return c.body(null, 204)
  })

  app.get('/api/export', async (c) => c.json(await store.exportJobs(c.env.DB, c.get('vault'), c.get('user').id)))

  app.get('/api/months/:month', async (c) => c.json(await store.listJobs(c.env.DB, c.get('vault'), c.get('user').id, monthParam(c))))

  app.post('/api/jobs', async (c) => {
    return c.json({ id: await store.createJob(c.env.DB, c.get('vault'), c.get('user').id, jobInput(await readBody(c))) }, 201)
  })

  app.put('/api/jobs/:id', async (c) => {
    await store.updateJob(c.env.DB, c.get('vault'), c.get('user').id, idParam(c), jobInput(await readBody(c)))
    return c.body(null, 204)
  })

  app.delete('/api/jobs/:id', async (c) => {
    await store.deleteJob(c.env.DB, c.get('user').id, idParam(c))
    return c.body(null, 204)
  })

  app.put('/api/jobs/:id/archived', async (c) => {
    const body = await readBody(c)
    await store.setArchived(c.env.DB, c.get('user').id, idParam(c), boolean(body.archived, 'Archived'))
    return c.body(null, 204)
  })

  app.put('/api/jobs/:id/months/:month', async (c) => {
    const body = await readBody(c)
    return c.json(await store.saveMonth(c.env.DB, c.get('vault'), c.get('user').id, idParam(c), monthParam(c), monthInput(body)))
  })

  app.put('/api/jobs/:id/months/:month/check', async (c) => {
    const checked = boolean((await readBody(c)).checked, 'Checked')
    return c.json(await store.setChecked(c.env.DB, c.get('vault'), c.get('user').id, idParam(c), monthParam(c), checked))
  })

  app.get('/api/jobs/:id/months/:month/previous', async (c) => {
    return c.json(await store.listPreviousMonths(c.env.DB, c.get('vault'), c.get('user').id, idParam(c), monthParam(c)))
  })

  app.put('/api/jobs/:id/months/:month/previous/deductions', async (c) => {
    const body = await readBody(c)
    await store.copyDeductions(c.env.DB, c.get('vault'), c.get('user').id, idParam(c), monthParam(c), monthList(body.months))
    return c.body(null, 204)
  })

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))

  return app
}
