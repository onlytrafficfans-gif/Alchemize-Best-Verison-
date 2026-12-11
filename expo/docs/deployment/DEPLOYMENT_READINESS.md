# Deployment Readiness

## Release Gates

Run from `expo/` before every release:

```bash
npm install --legacy-peer-deps
npx tsc --noEmit
npm run lint
npm run validate:final        # includes the feature regression suite
npm run test:regression       # feature regression suite on its own
```

`docs/qa/FEATURE_INVENTORY.md` records every feature, its test coverage and its
verification status. Keep it current when a feature is added, repaired or removed.

## Required Build-Time Environment

Expo inlines `EXPO_PUBLIC_*` values at build time, so they must be set in the EAS
build environment (never committed). `expo/.env.example` lists them.

| Variable | Purpose | If missing |
| --- | --- | --- |
| `EXPO_PUBLIC_SUPABASE_URL` | Supabase project (auth, journal, image upload) | sign-in and journal screens fall back to their error state |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key | same |

## AI Runtime

`expo/lib/ai.ts` delegates structured text and photo requests to the installed
`@rork-ai/toolkit-sdk`, which uses Rork AI Cloud. The app does not require
`EXPO_PUBLIC_AI_API_URL`, a provider API key, or a separately hosted AI proxy.
Rork documents AI Cloud as requiring no backend setup; usage consumes the Rork
project's available credits. See [Rork AI Cloud documentation](https://docs.rork.com/building-complex-apps/backend/what-is-rork-toolkit).

The standalone `expo/backend/ai/server.mjs` proxy is not used by the current app
adapter. Automated checks verify the SDK wiring and local workout fallback, but
they do not make paid model requests. Verify live text and photo estimates in the
Rork app with AI Cloud enabled and credits available. If an AI request fails, the
workout screen offers a clearly labeled local estimate and food logging remains
available through manual entry.

## Supabase Schema

Tables, RLS policies and the habit-reminder columns live in the Supabase project,
not in this repository. Apply them to the production project before the first
build, otherwise journal and image-upload calls can answer with permission errors.
Capture the schema as migrations in the repo so a fresh project can be built
reproducibly.

## Device Coverage

- iOS simulator or physical iPhone
- Android emulator or physical Android device

Still unverified on device: camera + food photo scan, barcode scan, notification
permissions and reminders, Apple sign-in, HealthKit / pedometer.

## Build & Submit

```bash
cd expo
npx eas build --platform all --profile production
npx eas submit --platform ios --profile production
```

Both need the Expo account credentials and the existing App Store Connect record
(`eas.json` already references app id `6762407627`).

## Release Blockers

Do not release if any are true:

- route crash on launch
- database migration failure
- reminder duplication
- barcode entries save as manual
- persistent blank screen
- Expo build failure
- unresolved permission crash
