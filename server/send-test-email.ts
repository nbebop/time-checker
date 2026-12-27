// Sends one test email: npm run email:test -- someone@example.com
import { parseSender, sendEmail } from './email.ts'

const DEFAULT_FROM = 'Time Checker <noreply@tickmypay.com>'

const to = process.argv[2]?.trim()
if (!to || !to.includes('@')) {
  console.error('Usage: npm run email:test -- someone@example.com')
  process.exit(1)
}

const apiToken = process.env.MAILTRAP_API_TOKEN?.trim()
if (!apiToken) {
  console.error('Set MAILTRAP_API_TOKEN in the environment or in a .env file (see .env.example).')
  process.exit(1)
}

const from = parseSender(process.env.MAIL_FROM?.trim() || DEFAULT_FROM)

try {
  const ids = await sendEmail(
    { apiToken, from },
    {
      to,
      subject: 'Time Checker test email',
      text: 'This is a test email from Time Checker. If you can read it, Mailtrap sending works.',
      category: 'test',
    },
  )
  console.log(`Sent to ${to} (Mailtrap message ID: ${ids.join(', ')})`)
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Sending failed')
  process.exit(1)
}
