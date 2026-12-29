# TickMyPay

Track the hours you work for each job, see what you should be paid, and tick each amount off once it has arrived in your bank account.

TickMyPay is for people with several sources of hourly income, such as freelancers, teachers and shift workers. Use it online at [time.tickmypay.com](https://time.tickmypay.com), which has room for 100 people for now, or run it on your own computer.

![December 2026 in TickMyPay: totals for expected, checked and still open pay, above one card per job](docs/screenshot.png)

## Features

- **Monthly overview:** see the expected, checked and still open amounts for all jobs.
- **Hours or sessions:** type the hours, or enter a number of sessions and let the app work out the hours.
- **Deductions:** subtract costs such as room rent, as a fixed price or per hour worked, with VAT.
- **Payment check:** tick off a job when its money arrives. You compare it with your bank account yourself; the app does not connect to your bank.
- **Encrypted data:** your email address, jobs, hours and amounts are encrypted before they reach the database.
- **Your data stays yours:** export it to a spreadsheet file, or delete your account with everything in it.
- **Reliable history:** each month keeps its own hours and rate, so a new rate never changes past months.

All amounts are in euros.

## Getting started

You need [Node.js](https://nodejs.org/) 24 or newer.

```
git clone https://github.com/nbebop/time-checker.git
cd time-checker
npm install
```

Copy `.env.example` to `.env`. Set `AUTH_SECRET` and `DATA_KEY` to two different values, each made with the command shown in that file. Then start the app:

```
npm run db:migrate
npm run dev
```

Open http://localhost:5173 and enter your email address. Without a Mailtrap token, the sign-in code appears in the terminal instead of your inbox.

To update, stop the app, back up your data, then run `git pull`, `npm install`, `npm run db:migrate` and `npm run dev`. If your `.env` has no `DATA_KEY` yet, add it first: see `.env.example`.

## Good to know

- To enter sessions on a job's card, first give the job a value for "Hours per session". Clear the sessions to type hours instead.
- Changing the hours, rate or deductions of a month clears its payment check.
- Deductions belong to one month and are not copied to the next. "Apply to previous months…" copies them to the earlier months you select and replaces the deductions those months had.
- Jobs with saved months can be archived, but not deleted.

## Data and backup

When you run the app yourself, everything is stored in the `.wrangler/state` folder. To back it up, stop the app and copy that folder. Also keep a copy of `DATA_KEY` from `.env`, in a different place. The data is encrypted with it, so a backup without the key cannot be read, and nobody can recover a lost key.

Versions before sign-in kept the data in `data/time-checker.db`. This version does not open that file. To bring your data over, run these commands after `npm run db:migrate`, but before you sign in for the first time. Use the address you will sign in with:

```
npm run data:export -- data/time-checker.db you@example.com
npx wrangler d1 execute time-checker --local --file=import.sql
```

Start the app and sign in, which also encrypts the imported data. Check that everything is there, then delete `import.sql`. Keep `data/time-checker.db` as a backup.

## Development

The interface is built with [Svelte](https://svelte.dev/) and [Vite](https://vite.dev/). The API uses [Hono](https://hono.dev/), and runs on Cloudflare Workers with a D1 database. Both also run locally, without a Cloudflare account.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app and API with live reload at http://localhost:5173 |
| `npm run db:migrate` | Creates or updates the tables of the local database |
| `npm test` | Runs the tests |
| `npm run check` | Checks the types |

| Folder | Contents |
|---|---|
| `web/` | The interface |
| `server/` | The API, sign-in, database and email sending |
| `migrations/` | The database tables |
| `shared/` | Pay calculations used by both |
| `test/` | The tests |
| `homepage/` | The static homepage for tickmypay.com |

### Email

Sign-in codes are sent through [Mailtrap](https://mailtrap.io/). To send real emails from your own copy:

1. Verify a sender domain in Mailtrap.
2. In `.env`, set `MAILTRAP_API_TOKEN` to your Email Sending API token, and `MAIL_FROM` to an address on your domain.
3. Run `npm run email:test -- someone@example.com`.

Git ignores `.env`, so keep the token there. The app uses Mailtrap's EU server, so the account must be in the EU region.

## Plans

- [An online version on Cloudflare](CLOUDFLARE_DEPLOYMENT.md) at time.tickmypay.com. It is open to the first 100 people.
- [An Android app](ANDROID_RELEASE.md). This has not started.

## Contributing

Bug reports and ideas are welcome in the [issues](https://github.com/nbebop/time-checker/issues). For a larger change, please open an issue before you start. Before you send a pull request, run `npm test` and `npm run check`.

## Support the project

TickMyPay is free. If it helps you, you can [leave a tip on Ko-fi](https://ko-fi.com/nbebop).

## License

TickMyPay is available under the [MIT License](LICENSE). The font in `homepage/fonts/` has [its own license](homepage/fonts/LICENSE.txt).
