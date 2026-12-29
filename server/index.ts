import { BOT_CHECK_ACTION } from '../shared/sign-in.ts'
import { createApp, type Env } from './app.ts'
import { CODE_MINUTES } from './auth.ts'
import { DEFAULT_FROM, parseSender, sendEmail } from './email.ts'
import { verifyToken } from './turnstile.ts'

async function sendCode(env: Env, email: string, code: string): Promise<void> {
  // Only in local development: the build removes this, so the online version can never log a code.
  if (import.meta.env.DEV && !env.MAILTRAP_API_TOKEN) {
    console.log(`Sign-in code: ${code}`)
    return
  }
  await sendEmail(
    { apiToken: env.MAILTRAP_API_TOKEN ?? '', from: parseSender(env.MAIL_FROM || DEFAULT_FROM) },
    {
      to: email,
      subject: 'Your TickMyPay sign-in code',
      text: [
        `Your sign-in code is ${code}`,
        `Enter it on the TickMyPay page where you asked for it. It works once, for ${CODE_MINUTES} minutes.`,
        'Never share this code. If you did not ask for it, you can ignore this email.',
      ].join('\n\n'),
      category: 'sign-in',
    },
  )
}

async function checkBot(env: Env, token: unknown, hostname: string): Promise<boolean> {
  // Only in local development, like above. Online, a missing key stops all sign-ins instead of letting bots in.
  if (import.meta.env.DEV && !env.TURNSTILE_SECRET_KEY) return true
  return verifyToken({ secretKey: env.TURNSTILE_SECRET_KEY ?? '', token, hostname, action: BOT_CHECK_ACTION })
}

export default createApp({ sendCode, checkBot })
