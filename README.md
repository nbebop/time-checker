# Time Checker

Track the hours worked per job each month, see the expected pay, and tick it off once the amount has arrived in your bank account.

## Run

Needs Node.js 24 or newer.

```
npm install
npm run build
npm start
```

Open http://localhost:3000. The app is only reachable from this computer and has no login. Run `npm run build` again after updating the code.

## How it works

- Each month stores its own hours and hourly rate. Changing a job's rate does not alter months already saved.
- Give a job "Hours per session" to enter sessions on its card. The hours then follow from the sessions. Clear the sessions to type hours instead.
- Each month also stores its own session length.
- Click "Deductions?" on a card to subtract costs such as rent. Each is a fixed price or a price per hour worked that month, plus VAT. The totals show the amount after deductions.
- Deductions belong to one month and are not copied to the next. "Apply to previous months…" copies them to the earlier months you select, replacing the deductions those months had.
- Changing the hours, rate or deductions of a month clears its bank check.
- Jobs with saved months can be archived, but not deleted.
- All amounts are in euros.

## Data and backup

Everything is stored in `data/time-checker.db`. To back it up, stop the app and copy that file. An update can upgrade this file, after which older versions of the app cannot open it.

## Email

The app can send email through [Mailtrap](https://mailtrap.io/) (nothing uses it yet). To try it:

1. Copy `.env.example` to `.env` and set `MAILTRAP_API_TOKEN` to a Mailtrap Email Sending API token. `MAIL_FROM` is optional and defaults to `Time Checker <noreply@tickmypay.com>`.
2. Run `npm run email:test -- someone@example.com`.

The sender domain must be verified in Mailtrap first. `.env` is ignored by git, so keep the token there.

## Development

- `npm run dev`: app and API with live reload at http://localhost:5173 (uses the same data file)
- `npm test`: tests
- `npm run check`: type checks
