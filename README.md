# TickMyPay

Track the hours you work for each job, see what you should be paid, and tick each amount off once it has arrived in your bank account.

TickMyPay is for people with several sources of hourly income, such as freelancers, teachers and shift workers. It runs on your own computer, and your data stays there.

![December 2026 in TickMyPay: totals for expected, checked and still open pay, above one card per job](docs/screenshot.png)

## Features

- **Monthly overview:** see the expected, checked and still open amounts for all jobs.
- **Hours or sessions:** type the hours, or enter a number of sessions and let the app work out the hours.
- **Deductions:** subtract costs such as room rent, as a fixed price or per hour worked, with VAT.
- **Payment check:** tick off a job when its money arrives. You compare it with your bank account yourself; the app does not connect to your bank.
- **Reliable history:** each month keeps its own hours and rate, so a new rate never changes past months.

All amounts are in euros.

## Getting started

You need [Node.js](https://nodejs.org/) 24 or newer.

```
git clone https://github.com/nbebop/time-checker.git
cd time-checker
npm install
npm run build
npm start
```

Then open http://localhost:3000.

The app has no login, so it only accepts connections from your own computer. Do not expose it to the internet.

To update, stop the app, back up your data, then run `git pull`, `npm install`, `npm run build` and `npm start`.

## Good to know

- To enter sessions on a job's card, first give the job a value for "Hours per session". Clear the sessions to type hours instead.
- Changing the hours, rate or deductions of a month clears its payment check.
- Deductions belong to one month and are not copied to the next. "Apply to previous months…" copies them to the earlier months you select and replaces the deductions those months had.
- Jobs with saved months can be archived, but not deleted.

## Data and backup

Everything is stored in `data/time-checker.db`, a SQLite file. To back it up, stop the app and copy that file. An update can upgrade the file, after which older versions of the app cannot open it.

## Development

The interface is built with [Svelte](https://svelte.dev/) and [Vite](https://vite.dev/). The API uses [Hono](https://hono.dev/) and Node's built-in SQLite.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app and API with live reload at http://localhost:5173, using the same data file |
| `npm test` | Runs the tests |
| `npm run check` | Checks the types |

| Folder | Contents |
|---|---|
| `web/` | The interface |
| `server/` | The API, database and email sending |
| `shared/` | Pay calculations used by both |
| `test/` | The tests |
| `homepage/` | The static homepage for tickmypay.com |

### Email

The app can send email through [Mailtrap](https://mailtrap.io/), but no feature uses it yet, so you can skip this. To try it:

1. Verify a sender domain in Mailtrap.
2. Copy `.env.example` to `.env`. Set `MAILTRAP_API_TOKEN` to your Email Sending API token, and `MAIL_FROM` to an address on your domain.
3. Run `npm run email:test -- someone@example.com`.

Git ignores `.env`, so keep the token there.

## Plans

Neither of these has started:

- [An online version on Cloudflare](CLOUDFLARE_DEPLOYMENT.md), with sign-in, at time.tickmypay.com
- [An Android app](ANDROID_RELEASE.md)

## Contributing

Bug reports and ideas are welcome in the [issues](https://github.com/nbebop/time-checker/issues). For a larger change, please open an issue before you start. Before you send a pull request, run `npm test` and `npm run check`.

<!-- Donations: replace DONATION_URL with the real donation page, then remove this comment's markers.
## Support the project

TickMyPay is free. If it helps you, you can [buy me a coffee](DONATION_URL).
-->

## License

No license has been chosen yet. The font in `homepage/fonts/` has [its own license](homepage/fonts/LICENSE.txt).
