import { BOT_CHECK_ACTION } from '../shared/sign-in.ts'

type Turnstile = {
  render(container: HTMLElement, options: Record<string, unknown>): string | undefined
  remove(widgetId: string): void
}
declare global {
  interface Window {
    turnstile?: Turnstile
  }
}

// Cloudflare requires loading it from this address, without a copy of our own.
const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
const BLOCKED = 'The bot check could not load. Turn off your ad blocker for this page if you use one, then try again.'
const FAILED = 'The bot check did not succeed. Please try again, or use another browser.'

let loading: Promise<Turnstile> | null = null

function load(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT_URL
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error(BLOCKED)))
    script.onerror = () => {
      script.remove()
      reject(new Error(BLOCKED))
    }
    document.head.append(script)
  }).catch((error) => {
    loading = null // The next attempt loads it again.
    throw error
  })
  return loading
}

/** Runs the bot check and answers with a token, which works once. Most people see nothing; others get a box to tick. */
export async function getBotToken(container: HTMLElement, siteKey: string): Promise<string> {
  const turnstile = await load()
  let widget: string | undefined
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => {
        reject(new Error(FAILED))
        return true // Handled here, so Turnstile does not report it as well.
      }
      widget = turnstile.render(container, {
        sitekey: siteKey,
        action: BOT_CHECK_ACTION,
        appearance: 'interaction-only',
        size: 'flexible',
        retry: 'never',
        'response-field': false,
        callback: resolve,
        'error-callback': fail,
        'timeout-callback': fail,
        'unsupported-callback': fail,
      })
      if (widget === undefined) fail()
    })
  } finally {
    if (widget !== undefined) turnstile.remove(widget)
  }
}
