# Deploying TickMyPay on Cloudflare

Status: not started. Cloudflare facts researched on 2026-12-26, Mailtrap facts checked on 2026-12-27. Limits and prices change, so check the linked pages again before acting.

## Summary

- Cloudflare Workers serves the interface and the API. D1, Cloudflare's hosted SQLite, stores the data.
- Users sign up and sign in with a code sent by email. There are no passwords, because hashing them safely is unlikely to fit the free plan's 10 ms of CPU time per request.
- Better Auth handles sign-in inside the app, and Mailtrap sends the emails. Nothing needs a container.
- Everything fits a free plan except the domain, roughly €10 a year.
- The online version replaces the local one. Keeping both would mean maintaining two storage versions.

| Service | Free plan |
|---|---|
| [Workers](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 requests a day, 10 ms CPU per request; [static files are unlimited](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) | 5 million rows read and 100,000 written a day, [500 MB per database](https://developers.cloudflare.com/d1/platform/limits/) |
| [Mailtrap](https://mailtrap.io/pricing) | 150 emails a day, 4,000 a month, 1 sending domain |

Do the stages in order. Each ends with a check to pass before moving on.

## Homepage

The homepage in `homepage/` is a set of static files for `tickmypay.com`, separate from the app at `time.tickmypay.com`. It needs no build and can go online before the app. It only needs the Cloudflare account from stage 1.

- [ ] Set `DONATION_URL` near the end of `homepage/index.html` to your donation page. The donation section stays hidden while it is empty.
- [ ] Look at it locally with `npx vite homepage`.
- [ ] Deploy it. Wrangler asks you to sign in the first time:

```
npx wrangler deploy --name tickmypay-homepage --assets homepage --compatibility-date 2026-12-01 --domain tickmypay.com
```

- [ ] In the Cloudflare dashboard, open `tickmypay.com`, then **SSL/TLS > Edge Certificates**, and turn on [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/). Without it, `http://tickmypay.com` answers unencrypted.
- [ ] Once the app is online, change "Run it on your computer" and "Your data stays with you" on the homepage. They describe the local version.

`homepage/_headers` sets the [security headers](https://developers.cloudflare.com/workers/static-assets/headers/). Its Content-Security-Policy blocks scripts, frames and images from other sites, so a donation widget would need a change there. A plain link works as it is.

**Check:** https://tickmypay.com shows the homepage, `curl -I https://tickmypay.com` lists `content-security-policy`, and `curl -I http://tickmypay.com` redirects to HTTPS.

## 1. Create the accounts

- [ ] Create a [Cloudflare account](https://dash.cloudflare.com/sign-up) on the free plan, and turn on two-factor authentication.
- [ ] Create a [Mailtrap account](https://mailtrap.io/). Mailtrap [only sends from verified domains](https://docs.mailtrap.io/email-api-smtp/setup/sending-domain). Its Demo domain is limited to your account's own address, but whether the API accepts it is unconfirmed. Stage 6 sets up `tickmypay.com`, which is needed before codes can reach other people.
- [ ] Install the tools and sign in:

```
npm install better-auth
npm install -D wrangler @cloudflare/vite-plugin
npx wrangler login
```

**Check:** `npx wrangler whoami` shows your account.

## 2. Test the CPU limit first

This is the main risk, and only a real deployment can answer it. Use a throwaway branch.

- [ ] Create a small Worker with only Better Auth, a test D1 database and the [email code plugin](https://better-auth.com/docs/plugins/email-otp).
- [ ] Deploy it, then request a code, sign in and load the session about 20 times.
- [ ] In the Cloudflare dashboard, open the Worker's [Metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) and look at CPU time and "Exceeded CPU limit" errors.
- [ ] Delete the test Worker and database.

**Check:** P99 CPU time is comfortably below 10 ms, with no CPU limit errors. If not, stop and choose between the [$5/month Workers plan](https://developers.cloudflare.com/workers/platform/pricing/) and running the app on a server.

## 3. Create the database

- [ ] Create it in the EU. The [location cannot be changed later](https://developers.cloudflare.com/d1/configuration/data-location/).

```
npx wrangler d1 create time-checker --jurisdiction=eu
```

- [ ] Add `wrangler.jsonc`, using the database ID that command prints:

```jsonc
{
  "name": "time-checker",
  "main": "server/index.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"],
  "observability": { "enabled": true },
  "assets": {
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]
  },
  "d1_databases": [
    { "binding": "DB", "database_name": "time-checker", "database_id": "<database ID>" }
  ]
}
```

- [ ] Add `.wrangler/`, `.dev.vars*` and `.env*` to `.gitignore`.
- [ ] Write the Better Auth configuration from stage 5, then generate its tables. The command cannot reach D1, so give it a small config file that passes an in-memory `node:sqlite` database instead:

```
npx auth@latest generate --config <config file> --output migrations/0001_auth.sql
```

- [ ] Write `migrations/0002_jobs.sql` with the final `jobs` and `months` tables from `server/db.ts`, with two changes to `jobs`:
  - Add `user_id TEXT NOT NULL REFERENCES user (id) ON DELETE RESTRICT`.
  - Replace the unique `code` with `UNIQUE (user_id, code)`, so two users can use the same ID. Keep `COLLATE NOCASE`.
- [ ] Leave out `BEGIN`, `COMMIT` and `PRAGMA user_version`. D1 [rejects transaction statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/), and Wrangler tracks which migrations ran.

**Check:** `npx wrangler d1 migrations apply time-checker --local` succeeds.

## 4. Move the code to D1

- [ ] **`server/db.ts`:** remove `openDb` and make every function async, using `prepare().bind()` with `first()`, `all()` or `run()`. Things that differ from `node:sqlite`:
  - `result.changes` becomes `result.meta.changes`, and `lastInsertRowid` becomes `meta.last_row_id`.
  - [Named parameters are not supported](https://developers.cloudflare.com/d1/worker-api/prepared-statements/). `copyDeductions` uses them, so change it to `?1`, `?2`, `?3`.
  - The duplicate ID error now reads `UNIQUE constraint failed: jobs.user_id, jobs.code`. Update `explainDuplicate` to match.
- [ ] **Separate the users:** give every function a `userId` and use it in every query. Queries on `months` must check that the job belongs to that user. Someone else's job answers 404, like a missing one.
- [ ] **Limit what one user can store:** cap the jobs per user, and the request size with Hono's `bodyLimit`. Otherwise one account can use up the free database for everyone.
- [ ] **`server/index.ts`:** export the Hono app instead of starting a Node server.
- [ ] **`vite.config.ts`:** replace the custom `api` plugin with [`@cloudflare/vite-plugin`](https://developers.cloudflare.com/workers/vite-plugin/). Vite's root is `web`, so point the plugin at `wrangler.jsonc` explicitly. `npm run dev` then uses a local D1.
- [ ] **`package.json`:** remove the `start` script and `@hono/node-server`.
- [ ] **Tests:** run them against a local D1 through Wrangler's `getPlatformProxy()`. Drop the three that cover opening and upgrading a database file.

**Check:** `npm test`, `npm run check` and `npx wrangler deploy --dry-run` (after `npm run build`) pass.

## 5. Add sign-in

- [ ] **Configure Better Auth**, creating it per request because the database arrives with the request:

```ts
betterAuth({
  database: env.DB,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  rateLimit: { enabled: true, storage: 'database' },
  advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
  user: { deleteUser: { enabled: true, beforeDelete: /* see below */ } },
  plugins: [emailOTP({ storeOTP: 'hashed', sendVerificationOTP: /* call sendEmail in server/email.ts */ })],
})
```

- [ ] **Mount it** at `/api/auth/*`, before the final `/api/*` route that answers 404.
- [ ] **Require a session** on every other `/api/*` route. Answer 401 without one, and take `userId` only from the session, never from the request.
- [ ] **Replace the localhost check** in `server/app.ts`: writes must come from the app's own origin. Keep the JSON content type check.
- [ ] **Security headers:** `secureHeaders` in `server/app.ts` will only cover `/api/*`, because Cloudflare serves the interface without running the Worker. Add the same headers in `web/public/_headers`, and turn on `Strict-Transport-Security` in both.
- [ ] **Keep personal data out of the logs:** no email addresses, codes, request bodies or amounts.
- [ ] **Send the code** with `sendEmail` in `server/email.ts`, which calls [Mailtrap's Email Sending API](https://docs.mailtrap.io/developers) inside `waitUntil`, so the response time does not reveal anything. Log failures, but never the code.
- [ ] **Delete jobs before the account.** In `beforeDelete`, delete the user's `months` and then `jobs` in one `DB.batch()`. Without this, deletion fails but still signs the user out.
- [ ] **Limit who can sign up for now.** Only send codes to a list of invited addresses, and give everyone else the same response.
- [ ] **Interface:** add screens for the email and the code, a sign-out button, and a return to sign-in on a 401. Change the "TickMyPay is not running" message in `web/api.ts`.
- [ ] **Local secrets:** put `BETTER_AUTH_URL="http://localhost:5173"`, `BETTER_AUTH_SECRET` and `MAILTRAP_API_TOKEN` in `.dev.vars`. Generate the secret with:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

- [ ] **Tests:** every data route answers 401 without a session, and user A cannot read or change user B's jobs on any route. Also cover the same ID used by two users, and deleting an account that has saved months.

**Check:** the tests pass, and you can sign in locally with a code sent to your own address.

## 6. Set up the domain and email

- [x] Buy a domain. Done: `tickmypay.com` is bought on Cloudflare Registrar. A domain bought elsewhere would have to be [managed by Cloudflare](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) first.
- [ ] In Mailtrap, [add `tickmypay.com` under Domains](https://docs.mailtrap.io/email-api-smtp/setup/sending-domain) with **Add Your Domain** (needs account admin access). Fill in the sender information form once per account, then pass the compliance check, which may need a form or a manual review.
- [ ] Copy the four CNAME records and the DMARC TXT record that Mailtrap shows into Cloudflare DNS. In Cloudflare, a CNAME's Value goes in Target and a TXT's Value goes in Content. Turn the proxy off for these records and keep the default TTL. Mailtrap checks every hour, or click **Verify DNS records**. Verification can take 15 minutes to a few hours, and up to 24 hours in rare cases.
- [ ] Create a Mailtrap API token for sending. Follow Mailtrap's current screens for the menu and permission names, which were not confirmed.
- [ ] Add the address to `wrangler.jsonc`, and turn off the public `workers.dev` address:

```jsonc
"routes": [{ "pattern": "time.tickmypay.com", "custom_domain": true }],
"workers_dev": false,
"vars": { "BETTER_AUTH_URL": "https://time.tickmypay.com" }
```

**Check:** Mailtrap shows `tickmypay.com` as Verified with compliance passed, and `npm run email:test -- <an address that is not yours>` delivers a test email outside the spam folder.

## 7. Deploy

- [ ] Create the tables, then deploy:

```
npx wrangler d1 migrations apply time-checker --remote
npm run build
npx wrangler deploy
```

- [ ] Set the secrets. Use a new `BETTER_AUTH_SECRET`, not the local one:

```
npx wrangler secret put BETTER_AUTH_SECRET
npx wrangler secret put MAILTRAP_API_TOKEN
```

**Check:** you can sign in on your domain, add a job and still see it after reloading.

## 8. Bring over your existing data

Do this before inviting anyone, while the online tables are empty, so the job numbers can stay the same.

- [ ] Stop the local app and copy `data/time-checker.db`. Work only on the copy. Open it once with the last local version, so it has the latest format.
- [ ] Sign in online once, delete any test jobs, then look up your user ID:

```
npx wrangler d1 execute time-checker --remote --command "SELECT id, email FROM user"
```

- [ ] Write a small script that reads the copy and writes `INSERT` statements to `import.sql`: first `jobs` with your user ID, then `months`. Escape quotes in text by doubling them.
- [ ] Try the file with `--local` first, against a local user with the same ID. Then import it:

```
npx wrangler d1 execute time-checker --remote --file=import.sql
```

- [ ] Delete `import.sql`, and never commit it.

**Check:** the number of jobs and months matches, and the totals of a few months are the same as before.

## 9. Deploy automatically

- [ ] Create a [Cloudflare API token](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) from the "Edit Cloudflare Workers" template, for this account only. Make sure it includes D1 edit access, which migrations need.
- [ ] Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub repository secrets.
- [ ] Add a workflow for pushes to `main` that runs, in order: `npm ci`, `npm test`, `npm run check`, `npm run build`, the remote migrations and `npx wrangler deploy`.
- [ ] Only write migrations that the previous version of the app can still work with. They run shortly before the new version is live.

**Check:** a small change merged to `main` appears online, and a failing test stops the deployment.

## 10. Open it to others

- [ ] Add "Delete account" and "Export my data" to the interface.
- [ ] Publish a privacy page: what is stored, why, that Cloudflare and Mailtrap process it, how to delete it, and how to contact you. GDPR applies to users in the EU.
- [ ] Invite a few people through the list from stage 5, and fix what they run into.
- [ ] Before removing the list, add [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/), a free bot check, to the email form, and a limit per email address. The built-in limit is per IP address, so a bot could otherwise use up the 150 emails a day and lock everyone out.
- [ ] Remove the invite list.

**Check:** someone you did not invite can sign up, use the app, export their data and delete their account.

## Backups and problems

- **Backup:** D1 can go back [7 days on the free plan](https://developers.cloudflare.com/d1/platform/limits/). For anything longer, regularly run the command below and keep the file somewhere private. It holds everyone's data, so never store it in GitHub.

```
npx wrangler d1 export time-checker --remote --output=backup.sql
```

- **Bad release:** `npx wrangler rollback` restores the previous version of the app, but not the database.
- **Damaged data:** `npx wrangler d1 time-travel restore time-checker --timestamp=<time>` restores the whole database, for all users.
- **Errors:** `npx wrangler tail` shows them live.
- **Limits:** requests fail when a daily limit is reached, until midnight UTC. Mailtrap's free plan rejects emails over 150 a day and 4,000 a month, so codes stop until the limit resets. Neither charges you.
- **README:** once live, update "Run" and "Data and backup", which describe the local version.
