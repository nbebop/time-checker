import type { DatabaseSync } from 'node:sqlite'
import { Hono, type Context } from 'hono'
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
import * as store from './db.ts'

class InputError extends Error {}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1'])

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

export function createApp(db: DatabaseSync): Hono {
  const app = new Hono()

  // Other websites cannot show the app in a hidden frame and trick clicks into it.
  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      strictTransportSecurity: false, // Local, over plain HTTP.
    }),
  )

  // There is no login. These checks stop other websites open in the same browser
  // from reaching the app through DNS rebinding or cross-site form posts.
  app.use(async (c, next) => {
    const hostname = (c.req.header('host') ?? '').replace(/:\d+$/, '')
    if (!LOCAL_HOSTS.has(hostname)) return c.json({ error: 'Unknown host.' }, 403)
    if (c.req.method === 'POST' || c.req.method === 'PUT') {
      const type = (c.req.header('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (type !== 'application/json') return c.json({ error: 'Expected JSON.' }, 415)
    }
    await next()
  })

  app.onError((error, c) => {
    if (error instanceof InputError) return c.json({ error: error.message }, 400)
    if (error instanceof store.NotFoundError) return c.json({ error: error.message }, 404)
    if (error instanceof store.ConflictError) return c.json({ error: error.message }, 409)
    console.error(error)
    return c.json({ error: 'The server could not complete this. See its console for details.' }, 500)
  })

  app.get('/api/months/:month', (c) => c.json(store.listJobs(db, monthParam(c))))

  app.post('/api/jobs', async (c) => {
    return c.json({ id: store.createJob(db, jobInput(await readBody(c))) }, 201)
  })

  app.put('/api/jobs/:id', async (c) => {
    store.updateJob(db, idParam(c), jobInput(await readBody(c)))
    return c.body(null, 204)
  })

  app.delete('/api/jobs/:id', (c) => {
    store.deleteJob(db, idParam(c))
    return c.body(null, 204)
  })

  app.put('/api/jobs/:id/archived', async (c) => {
    const body = await readBody(c)
    store.setArchived(db, idParam(c), boolean(body.archived, 'Archived'))
    return c.body(null, 204)
  })

  app.put('/api/jobs/:id/months/:month', async (c) => {
    const body = await readBody(c)
    return c.json(store.saveMonth(db, idParam(c), monthParam(c), monthInput(body)))
  })

  app.put('/api/jobs/:id/months/:month/check', async (c) => {
    const body = await readBody(c)
    return c.json(store.setChecked(db, idParam(c), monthParam(c), boolean(body.checked, 'Checked')))
  })

  app.get('/api/jobs/:id/months/:month/previous', (c) => {
    return c.json(store.listPreviousMonths(db, idParam(c), monthParam(c)))
  })

  app.put('/api/jobs/:id/months/:month/previous/deductions', async (c) => {
    const body = await readBody(c)
    store.copyDeductions(db, idParam(c), monthParam(c), monthList(body.months))
    return c.body(null, 204)
  })

  app.all('/api/*', (c) => c.json({ error: 'Not found.' }, 404))

  return app
}
