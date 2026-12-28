/** Sends email through Mailtrap's Email Sending API with plain fetch, so it also runs in a Cloudflare Worker. */

// The Mailtrap account is in the EU region, so the global send.api.mailtrap.io host answers 401.
export const MAILTRAP_SEND_URL = 'https://send.api.eu.mailtrap.io/api/send'
export const DEFAULT_FROM = 'TickMyPay <noreply@tickmypay.com>'
const DEFAULT_TIMEOUT_MS = 10_000

export type Address = { email: string; name?: string }

export type MailtrapConfig = {
  /** Sending API token. Passed in by the caller, never read from the environment here. */
  apiToken: string
  from: Address
  timeoutMs?: number
}

export type EmailMessage = {
  to: string
  subject: string
  text: string
  html?: string
  category?: string
}

/**
 * Sends one email and returns Mailtrap's message IDs.
 * Throws an Error on any failure. Messages never include the token or the email body.
 */
export async function sendEmail(
  config: MailtrapConfig,
  message: EmailMessage,
  fetchFn: typeof fetch = fetch,
): Promise<string[]> {
  if (!config.apiToken) throw new Error('Mailtrap API token is missing')
  if (!config.from.email) throw new Error('Sender address is missing')
  if (!message.to.includes('@')) throw new Error('Recipient address is not valid')

  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let response: Response
  try {
    response = await fetchFn(MAILTRAP_SEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: config.from,
        to: [{ email: message.to }],
        subject: message.subject,
        text: message.text,
        html: message.html,
        category: message.category,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new Error(`Mailtrap did not respond within ${timeoutMs} ms`)
    }
    throw new Error(`Could not reach Mailtrap: ${error instanceof Error ? error.message : 'unknown error'}`)
  }

  const body = await response.text()
  const parsed = parseJson(body)

  if (!response.ok) {
    throw new Error(`Mailtrap rejected the email (HTTP ${response.status}): ${describeErrors(parsed, config.apiToken)}`)
  }
  if (parsed?.success !== true || !Array.isArray(parsed.message_ids)) {
    throw new Error(`Mailtrap returned an unexpected response (HTTP ${response.status})`)
  }
  return parsed.message_ids.map(String)
}

/** Parses "Name <address>" or a bare address, as used in MAIL_FROM. */
export function parseSender(text: string): Address {
  const match = /^\s*(?:(.*?)\s*)?<([^<>\s]+)>\s*$/.exec(text)
  if (match) {
    const name = match[1]?.trim()
    return name ? { name, email: match[2] } : { email: match[2] }
  }
  const email = text.trim()
  if (!email.includes('@')) throw new Error(`Sender must be an address, optionally as "Name <address>": ${text}`)
  return { email }
}

type ApiBody = { success?: unknown; message_ids?: unknown; errors?: unknown } | null

function parseJson(text: string): ApiBody {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' ? (value as ApiBody) : null
  } catch {
    return null
  }
}

/** Only the API's own error strings, never the request or the token. */
function describeErrors(body: ApiBody, token: string): string {
  const raw = body?.errors
  const errors = typeof raw === 'string' ? [raw] : Array.isArray(raw) ? raw.filter((e): e is string => typeof e === 'string') : []
  if (errors.length === 0) return 'no error details returned'
  return errors.join('; ').split(token).join('[redacted]').slice(0, 300)
}
