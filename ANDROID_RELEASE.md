# Releasing Time Checker on Android

Status: not started. Researched on 2026-12-25. Google's rules and fees change, so check the linked pages again before acting.

## Summary

- Package the web interface with Capacitor and move data storage onto the phone.
- Google Play registration costs $25, once.
- A new personal account needs a closed test with 12 testers for 14 days before release.
- Suggested route: personal account, free app, phone-only storage. Recruit testers while the app is being built.

## Decide first

- **Keep the desktop version?** Keeping both means sharing the validation and maintaining two database adapters. Phone-only is simpler. Syncing the two would need a hosted server and logins.
- **Publish at all?** For personal use only, install the app from Android Studio for free. That needs the code changes, but no account, testers or store release work.
- **Charge for it?** On a personal account, monetizing makes your full address public.

## Code changes

The Svelte interface can mostly stay. It currently depends on a Node server at `127.0.0.1:3000`, which won't run in an Android app.

- [ ] **Test the SQLite plugin first.** `@capacitor-community/sqlite` is a candidate. Its support for the `STRICT` tables in `server/db.ts` is unconfirmed.
- [ ] **Add Capacitor 8.** It [targets Android 16 (API 36)](https://capacitorjs.com/docs/v8/android/setting-target-sdk), which [Google Play requires for new apps](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en). It needs [Android Studio 2025.2.1 or newer](https://capacitorjs.com/docs/updating/8-0).
- [ ] **Port `server/db.ts`** from `node:sqlite` to the plugin. The SQL can largely stay, but calls become asynchronous.
- [ ] **Move the validation out of `server/app.ts`**, and make `web/api.ts` call the validation and storage code directly instead of using `fetch`. The app does not need the HTTP routes and host checks.
- [ ] **Add export and import.** Users cannot copy the database file off the phone as the README describes. This also allows bringing over existing data.
- [ ] **Adapt the interface to Android.** Keep content clear of the status and navigation bars, make the back button close dialogs, and check the keyboard and the `confirm()` prompt.
- [ ] **Update the tests.** Many currently go through the HTTP server.
- [ ] **Prepare the release.** Choose a permanent app ID (such as `com.yourname.timechecker`), then add an icon, splash screen, version numbers and a signing key, and build a signed `.aab`. Back up the key, and never commit it.

## Registration and publishing

- [ ] **Create a [Play Console account](https://support.google.com/googleplay/android-developer/answer/6112435).** You must be 18 or older and pay by credit or debit card, not prepaid. Google may ask for government ID. The fee is not refunded if your details are invalid.
- [ ] **Choose the [account type](https://support.google.com/googleplay/android-developer/answer/13628312)** (see below).
- [ ] **Verify an Android device** with the Play Console mobile app (personal accounts).
- [ ] **Publish a privacy policy** at a public URL. The Data safety form needs it, [even if the app collects no data](https://support.google.com/googleplay/android-developer/answer/10787469).
- [ ] **Complete the store listing and forms:** descriptions, screenshots, icon, feature graphic, content rating, target audience, Data safety and financial features declaration.
- [ ] **Run a [closed test](https://support.google.com/googleplay/android-developer/answer/14151465)** (personal accounts). At least 12 testers must be opted in for 14 days in a row. Recruit a few extra in case some drop out.
- [ ] **Apply for production access**, then submit the app for review.

| | Personal account | Organization account |
|---|---|---|
| Extra requirement | 12-tester closed test | D-U-N-S number (free, up to 30 days) |
| Shown publicly | Legal name, country, email; full address if you monetize | Legal name, address, email, phone, D-U-N-S number |

## Costs

| Item | Cost |
|---|---|
| Play Console registration | $25 once |
| Development tools and signing key | Free |
| Hosting | None for the app; the privacy policy page can be hosted free, such as on GitHub Pages |
| Google's cut if the app is free | None |
| Google's cut if you charge | [10% on the first $1M per year, plus 5% for Google Play billing](https://support.google.com/googleplay/android-developer/answer/16954621) in the EEA, UK and US |

If you charge, check the current fee table before setting a price, and check your local tax rules.
