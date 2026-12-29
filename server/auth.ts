import type { D1Database } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { encryptOldData, isOldEmail } from './encrypt-old-data.ts'
import { emailContext, hashEmail, type Vault } from './vault.ts'

/*
 * Sign-in with a code sent by email. There are no passwords.
 * The database only holds hashes of codes, session tokens, and the addresses and IPs that are counted.
 */

export const CODE_MINUTES = 10
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const CODE_ATTEMPTS = 3
const SESSION_DAYS = 30
/** Chosen to stay within the free plans: every sign-in needs an email, and Mailtrap sends 150 a day. */
export const MAX_USERS = 100
const COOKIE = 'session'
// Strict: other websites can never make the browser send it. The __Host- prefix keeps other subdomains from setting it.
const COOKIE_OPTIONS = { path: '/', secure: true, httpOnly: true, sameSite: 'Strict', prefix: 'host' } as const

/** The email address is encrypted. Read it with userEmail. */
export type User = { id: number; email_hash: string; email: string }

const encoder = new TextEncoder()

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

/** Keyed, because short values such as a six-digit code could be guessed from a plain hash. */
async function hash(secret: string, purpose: string, ...values: string[]): Promise<string> {
  if (secret.length < 32) throw new Error('AUTH_SECRET is missing or too short.')
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify([purpose, ...values])))
  return base64url(new Uint8Array(signature))
}

/** Six digits, all equally likely. */
function randomCode(): string {
  const limit = 4_294_000_000 // The highest multiple of a million that fits in 32 bits.
  let number: number
  do number = crypto.getRandomValues(new Uint32Array(1))[0]
  while (number >= limit)
  return String(number % 1_000_000).padStart(6, '0')
}

/** Lowercased, so one person cannot end up with two accounts. Null when it is not an address. */
export function parseEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  return email.length <= 254 && /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(email) ? email : null
}

/** One IPv6 user controls a whole /64 network, so its addresses count together. */
export function networkOf(ip: string): string {
  if (!ip.includes(':')) return ip
  const [head, tail] = ip.split('::')
  const groups = head ? head.split(':') : []
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : []
    while (groups.length + rest.length < 8) groups.push('0')
    groups.push(...rest)
  }
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, '')).join(':')
}

/** Counts this request and answers whether it is still within the limit. */
export async function withinLimit(
  db: D1Database,
  secret: string,
  { name, who, max, minutes }: { name: string; who: string; max: number; minutes: number },
): Promise<boolean> {
  const now = Date.now()
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key_hash, count, expires_at) VALUES (?1, 1, ?3)
       ON CONFLICT (key_hash) DO UPDATE SET
         count = CASE WHEN expires_at <= ?2 THEN 1 ELSE count + 1 END,
         expires_at = CASE WHEN expires_at <= ?2 THEN ?3 ELSE expires_at END
       RETURNING count`,
    )
    .bind(await hash(secret, 'limit', name, who), now, now + minutes * MINUTE)
    .first<{ count: number }>()
  return row!.count <= max
}

/** Stores a new code for the address, which replaces an earlier one. */
export async function createCode(db: D1Database, secret: string, email: string): Promise<string> {
  const code = randomCode()
  await db
    .prepare(
      `INSERT INTO sign_in_codes (email_hash, code_hash, expires_at) VALUES (?1, ?2, ?3)
       ON CONFLICT (email_hash) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    )
    .bind(await hash(secret, 'email', email), await hash(secret, 'code', email, code), Date.now() + CODE_MINUTES * MINUTE)
    .run()
  return code
}

/** Answers whether the code is right. A code works once, and stops working after a few wrong attempts. */
export async function useCode(db: D1Database, secret: string, email: string, code: string): Promise<boolean> {
  const emailHash = await hash(secret, 'email', email)
  // Counting before comparing means that simultaneous guesses cannot get extra attempts.
  const row = await db
    .prepare(
      `UPDATE sign_in_codes SET attempts = attempts + 1
       WHERE email_hash = ? AND expires_at > ? AND attempts < ? RETURNING code_hash`,
    )
    .bind(emailHash, Date.now(), CODE_ATTEMPTS)
    .first<{ code_hash: string }>()
  const codeHash = await hash(secret, 'code', email, code)
  if (row?.code_hash !== codeHash) return false
  const used = await db
    .prepare('DELETE FROM sign_in_codes WHERE email_hash = ? AND code_hash = ? RETURNING 1')
    .bind(emailHash, codeHash)
    .first()
  return used !== null
}

/** Whether every place is taken, so no new accounts can be made. */
export async function isFull(db: D1Database): Promise<boolean> {
  return (await db.prepare('SELECT COUNT(*) AS count FROM users').first<{ count: number }>())!.count >= MAX_USERS
}

export async function hasAccount(db: D1Database, vault: Vault, email: string): Promise<boolean> {
  // An account from before encryption still has the address itself in this column.
  const user = await db.prepare('SELECT 1 FROM users WHERE email_hash IN (?, ?)').bind(await hashEmail(vault, email), email).first()
  return user !== null
}

/** Signs the browser in, and creates the account the first time. False when that needs a new account and none are left. */
export async function startSession(c: Context, db: D1Database, vault: Vault, secret: string, email: string): Promise<boolean> {
  // An account from before encryption still has the address itself in this column, and must not get a second account.
  if (await db.prepare('SELECT 1 FROM users WHERE email_hash = ?').bind(email).first()) await encryptOldData(db, vault)
  const emailHash = await hashEmail(vault, email)
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const now = Date.now()
  const [, session] = await db.batch([
    // Counting and adding in one statement means that simultaneous sign-ups cannot go over the limit.
    db
      .prepare(
        `INSERT INTO users (email_hash, email, created_at) SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM users) < ?
         ON CONFLICT (email_hash) DO NOTHING`,
      )
      .bind(emailHash, await vault.encrypt(email, ...emailContext(emailHash)), now, MAX_USERS),
    db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) SELECT ?, id, ? FROM users WHERE email_hash = ?')
      .bind(await hash(secret, 'session', token), now + SESSION_DAYS * DAY, emailHash),
  ])
  if (!session.meta.changes) return false
  setCookie(c, COOKIE, token, { ...COOKIE_OPTIONS, maxAge: (SESSION_DAYS * DAY) / 1000 })
  return true
}

export async function sessionUser(c: Context, db: D1Database, vault: Vault, secret: string): Promise<User | null> {
  const token = getCookie(c, COOKIE, 'host')
  if (!token) return null
  const tokenHash = await hash(secret, 'session', token)
  const find = () =>
    db
      .prepare(
        `SELECT u.id, u.email_hash, u.email FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .bind(tokenHash, Date.now())
      .first<User>()
  const user = await find()
  if (!user || !isOldEmail(user.email)) return user
  await encryptOldData(db, vault)
  return find()
}

export const userEmail = (vault: Vault, user: User) => vault.decrypt<string>(user.email, ...emailContext(user.email_hash))

export async function endSession(c: Context, db: D1Database, secret: string): Promise<void> {
  const token = getCookie(c, COOKIE, 'host')
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hash(secret, 'session', token)).run()
  deleteCookie(c, COOKIE, COOKIE_OPTIONS)
}

/** Deletes the user and everything they saved, on every device. All of it goes, or nothing. */
export async function deleteUser(c: Context, db: D1Database, userId: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM months WHERE job_id IN (SELECT id FROM jobs WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM jobs WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ])
  deleteCookie(c, COOKIE, COOKIE_OPTIONS)
}

export async function deleteExpired(db: D1Database): Promise<void> {
  const now = Date.now()
  await db.batch(
    ['sign_in_codes', 'rate_limits', 'sessions'].map((table) => db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).bind(now)),
  )
}
