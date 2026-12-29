# Deploying TickMyPay on Cloudflare

Status: stages 1 to 7 are done. The app runs at time.tickmypay.com since 2026-12-28. Stage 10 opens it to the first 100 people. Cloudflare facts researched on 2026-12-26, Mailtrap facts checked on 2026-12-27. Limits and prices change, so check the linked pages again before acting.

## Summary

- Cloudflare Workers serves the interface and the API. D1, Cloudflare's hosted SQLite, stores the data.
- Users sign up and sign in with a code sent by email. There are no passwords, because hashing them safely is unlikely to fit the free plan's 10 ms of CPU time per request.
- The app handles sign-in itself, in `server/auth.ts`, and Mailtrap sends the emails. Nothing needs a container.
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

- [x] Set `DONATION_URL` near the end of `homepage/index.html` to your donation page. The donation section stays hidden while it is empty.
- [ ] Look at it locally with `npx vite homepage`.
- [ ] Deploy it. Wrangler asks you to sign in the first time:

```
npm run deploy:homepage
```

Do not run plain `npx wrangler deploy` for the homepage. It reads `wrangler.jsonc`, which is the app's configuration.

- [x] In the Cloudflare dashboard, open `tickmypay.com`, then **SSL/TLS > Edge Certificates**, and turn on [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/). Without it, `http://tickmypay.com` answers unencrypted.

`homepage/_headers` sets the [security headers](https://developers.cloudflare.com/workers/static-assets/headers/). Its Content-Security-Policy blocks scripts, frames and images from other sites, so a donation widget would need a change there. A plain link works as it is.

**Check:** https://tickmypay.com shows the homepage, `curl -I https://tickmypay.com` lists `content-security-policy`, and `curl -I http://tickmypay.com` redirects to HTTPS.

## 1. Create the accounts

- [ ] Create a [Cloudflare account](https://dash.cloudflare.com/sign-up) on the free plan, and turn on two-factor authentication.
- [ ] Create a [Mailtrap account](https://mailtrap.io/). Mailtrap [only sends from verified domains](https://docs.mailtrap.io/email-api-smtp/setup/sending-domain). Its Demo domain is limited to your account's own address, but whether the API accepts it is unconfirmed. Stage 6 sets up `tickmypay.com`, which is needed before codes can reach other people.
- [ ] Run `npm install`, then `npx wrangler login`.

**Check:** `npx wrangler whoami` shows your account.

## 2. Test the CPU limit first

Done on 2026-12-28, with 40 sign-ins for each setup on a real deployment. Cloudflare measured these times per request:

| Setup | Median | Slowest | Over 10 ms |
|---|---|---|---|
| Better Auth, created per request | 13 ms | 51 ms | 77 of 102 |
| Better Auth, created once | 9 ms | 51 ms | 27 of 93 |
| Sign-in written for this app | 2 ms | 5 ms | 0 of 63 |

So the app has its own small sign-in. Cloudflare stopped none of the requests, but it [may stop a Worker that goes over the limit consistently](https://developers.cloudflare.com/workers/platform/limits/). If sign-in later needs more, such as passkeys or Google accounts, compare Better Auth on the [$5/month Workers plan](https://developers.cloudflare.com/workers/platform/pricing/) first.

## 3. Create the database

- [x] Create it in the EU. The [location cannot be changed later](https://developers.cloudflare.com/d1/configuration/data-location/).

```
npx wrangler d1 create time-checker --jurisdiction=eu
```

- [x] Put the database ID that command prints in `wrangler.jsonc`. It is not a secret, so commit it.

**Check:** `npx wrangler d1 info time-checker` shows the database.

## 4. Move the code to D1

Done. `migrations/` holds the tables, and `server/db.ts` the queries. When changing them:

- Every function in `server/db.ts` takes the ID of the signed-in user, and every query filters by it. Someone else's job answers 404, like a missing one. `test/auth.test.ts` checks this on every route, so add new routes to its list.
- Migrations cannot contain `BEGIN`, `COMMIT` or `PRAGMA user_version`. D1 [rejects transaction statements](https://developers.cloudflare.com/d1/sql-api/sql-statements/), and Wrangler tracks which migrations ran.
- `MAX_JOBS`, `MAX_SAVED_MONTHS` and the request size limit keep one account from using up the free database for everyone.
- Personal data only goes into the encrypted columns, so SQL cannot search, sort or compare it. `server/db.ts` does that after decrypting. See "Encryption" below.
- The Vite plugin stays on version 1. Version 2 no longer reads `wrangler.jsonc`, and needs Cloudflare's new `cf` tool instead.

## 5. Add sign-in

Done, in `server/auth.ts` and the first routes of `server/app.ts`:

- **Codes** have six digits, work once, and stop working after 10 minutes or 3 wrong attempts. A new code replaces the earlier one.
- **Sessions** last 30 days. The cookie cannot be read by scripts or sent by other websites.
- **Bot check:** asking for a code needs a token from [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/), in `server/turnstile.ts` and `web/turnstile.ts`. Most people do not see it. If Turnstile or its keys do not work, nobody can sign in, but existing sessions keep working.
- **Limits:** 10 codes a day per email address, and 20 codes and 30 sign-in attempts an hour per network. Someone who knows an address and passes the bot check can use up its 10 codes, which keeps that person from signing in again that day. Existing sessions keep working.
- **Hashes:** the database only stores codes, session tokens and counted addresses as hashes keyed with `AUTH_SECRET`.
- **Places:** there are at most `MAX_USERS` accounts, set in `server/auth.ts`. When they are taken, the form says so, and only people with an account get a code. The answer is the same for every address, so it does not tell who has one. A deleted account frees its place.
- **Logs** contain no email addresses, codes, request bodies or amounts. Request logs are off in `wrangler.jsonc`, because they would contain IP addresses. Keep it that way: the privacy page depends on it.
- **Security headers** are set twice, because Cloudflare serves the interface without running the Worker: in `server/app.ts` for `/api/*`, and in `web/public/_headers` for the rest.

## 6. Set up the domain and email

- [x] Buy a domain. Done: `tickmypay.com` is bought on Cloudflare Registrar. A domain bought elsewhere would have to be [managed by Cloudflare](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) first.
- [x] Verify `tickmypay.com` in Mailtrap and create an API token. Done: a test email arrived on 2026-12-27.

The address `time.tickmypay.com` is already in `wrangler.jsonc`, and the public `workers.dev` address is off.

**Check:** Mailtrap shows `tickmypay.com` as Verified with compliance passed, and `npm run email:test -- <an address that is not yours>` delivers a test email outside the spam folder.

## 7. Deploy

- [x] Create the tables, then deploy:

```
npx wrangler d1 migrations apply time-checker --remote
npm run deploy
```

- [x] Set the secrets. The first command generates a new `AUTH_SECRET`, different from the local one. Stage 10 adds the two keys of the bot check:

```
openssl rand -base64 32 | npx wrangler secret put AUTH_SECRET
openssl rand -base64 32 | tee data-key.txt | npx wrangler secret put DATA_KEY
npx wrangler secret put MAILTRAP_API_TOKEN
```

`DATA_KEY` encrypts the saved data. Copy it from `data-key.txt` to your password manager, then delete that file. The last command asks for the value. Git Bash on Windows does not show the question, so use PowerShell there, or pipe the value in like the first command. If a command warns that no value was provided, the secret is now empty: set it again. With an empty `AUTH_SECRET`, every sign-in fails with a server error.

**Check:** you can sign in on your domain, add a job and still see it after reloading. In the Worker's metrics in the Cloudflare dashboard, the CPU time stays well below 10 ms.

## 8. Bring over your existing data

Done on 2026-12-28. The current import only works for an address that has no account yet. [README.md](README.md#data-and-backup) has the steps.

## 9. Deploy automatically

- [ ] Create a [Cloudflare API token](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) from the "Edit Cloudflare Workers" template, for this account only. Make sure it includes D1 edit access, which migrations need.
- [ ] Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub repository secrets.
- [ ] Add a workflow for pushes to `main` that runs, in order: `npm ci`, `npm test`, `npm run check`, the remote migrations and `npm run deploy`, which also builds the app.
- [ ] Only write migrations that the previous version of the app can still work with. They run shortly before the new version is live.

**Check:** a small change merged to `main` appears online, and a failing test stops the deployment.

## 10. Open it to others

The app has the bot check, "Export my data" and the limit of 100 accounts, and `homepage/privacy.html` is the privacy page. Do these in order. Without the two keys, nobody can sign in.

- [ ] Make privacy@tickmypay.com work, because the privacy page names it: in the Cloudflare dashboard, open `tickmypay.com`, then [Email Routing](https://developers.cloudflare.com/email-service/get-started/route-emails/), and forward that address to your own.
- [ ] In the Cloudflare dashboard, open **Turnstile** and [add a widget](https://developers.cloudflare.com/turnstile/get-started/widget-management/dashboard/) with the hostname `time.tickmypay.com` and the mode Managed.
- [ ] Set its site key and secret key:

```
printf '%s' 'the site key' | npx wrangler secret put TURNSTILE_SITE_KEY
printf '%s' 'the secret key' | npx wrangler secret put TURNSTILE_SECRET_KEY
```

- [ ] Get the merged version and publish the homepage first, so the privacy page is there when the app links to it:

```
git switch main && git pull && npm install
npm run deploy:homepage
npm run deploy
```

- [ ] Remove the invite list, which is no longer used: `npx wrangler secret delete ALLOWED_EMAILS`.

**Check:** someone without an account can sign up, use the app, export their data and delete their account. `npx wrangler tail` shows no Turnstile errors, and in the Worker's metrics the CPU time stays below 10 ms.

This shows how many places are taken:

```
npx wrangler d1 execute time-checker --remote --command "SELECT COUNT(*) FROM users"
```

Before raising `MAX_USERS`, look at the emails per day in Mailtrap. Each sign-in needs one, and the free plan stops at 150 a day.

## Encryption

The app encrypts personal data with the `DATA_KEY` secret before it goes into the database, in `server/vault.ts`. A copy of the database alone does not reveal it.

- **Encrypted:** email addresses, and the IDs, names, descriptions, rates, sessions, hours and deductions of jobs and months.
- **Still readable:** how many users, jobs and months there are and which belong together, which months were saved, when a payment was checked, which jobs are archived, and when accounts were made and sessions end.
- **Not covered:** someone who controls the Cloudflare account can change the app so that it hands over the data. Keep two-factor authentication on. This is not end-to-end encryption, so do not call it that.
- **The key cannot be replaced.** With a different or lost `DATA_KEY`, all saved data is unreadable. Cloudflare does not show it again, so keep a copy in a password manager.

### Turning it on for the existing database

- [ ] Get the merged version: `git switch main && git pull && npm install`.
- [ ] Create the key, save the content of `data-key.txt` in your password manager, then delete the file:

```
openssl rand -base64 32 | tee data-key.txt | npx wrangler secret put DATA_KEY
```

- [ ] Run these right after each other. The app shows errors in between, because the old version cannot read the new tables:

```
npx wrangler d1 migrations apply time-checker --remote
npm run deploy
```

- [ ] Open the app. The first visit encrypts what was already saved, for all users. Check a few months.
- [ ] Publish the homepage, which now says that the data is encrypted: `npm run deploy:homepage`.

**Check:** this shows 0 users that are not encrypted yet:

```
npx wrangler d1 execute time-checker --remote --command "SELECT COUNT(*) FROM users WHERE email = email_hash"
```

Cloudflare's 7-day history still holds the readable data for a week. Until then it is also the way back: restore the database to a time before the migration, then roll the app back (see below). Older exports and copies of the database stay readable, so delete those you no longer need.

## Backups and problems

- **Backup:** D1 can go back [7 days on the free plan](https://developers.cloudflare.com/d1/platform/limits/). For anything longer, regularly run the command below and keep the file somewhere private. Delete each file within 30 days, because the privacy page promises that. The personal data in it is encrypted, so a backup is only useful together with `DATA_KEY`. Keep the two in different places, and neither in GitHub.

```
npx wrangler d1 export time-checker --remote --output=backup.sql
```

- **Bad release:** `npx wrangler rollback` restores the previous version of the app, but not the database.
- **Damaged data:** `npx wrangler d1 time-travel restore time-checker --timestamp=<time>` restores the whole database, for all users.
- **Errors:** `npx wrangler tail` shows them live.
- **Limits:** requests fail when a daily limit is reached, until midnight UTC. Mailtrap's free plan rejects emails over 150 a day and 4,000 a month, so codes stop until the limit resets. Neither charges you.
- **Everyone signed out:** setting a new `AUTH_SECRET` ends all sessions, which helps if a secret has leaked.
- **README:** once live, link to the app at the top, and describe running it yourself as the second option.
