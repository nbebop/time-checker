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
- Changing the hours or rate of a month clears its bank check.
- Jobs with saved months can be archived, but not deleted.
- All amounts are in euros.

## Data and backup

Everything is stored in `data/time-checker.db`. To back it up, stop the app and copy that file.

## Development

- `npm run dev`: app and API with live reload at http://localhost:5173 (uses the same data file)
- `npm test`: tests
- `npm run check`: type checks
