import { createApp, type Env } from './app.ts'
import { CODE_MINUTES } from './auth.ts'
import { DEFAULT_FROM, parseSender, sendEmail } from './email.ts'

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

export default createApp({ sendCode })
