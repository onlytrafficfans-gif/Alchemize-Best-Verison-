# Feature Inventory & Regression Matrix

Living record of what Alchemize does, how each feature is implemented, and how it
is protected against silently disappearing. Update this file whenever a feature is
added, repaired or intentionally removed.

Verification status uses:

- **VERIFIED (automated)** — covered by `npm run test:regression` and/or checked in
  the running app during the repair pass.
- **DEVICE REQUIRED** — needs a physical iPhone (HealthKit, camera, notifications).
- **BLOCKED** — needs a value or account only the owner can supply (e.g. Rork AI
  Cloud access or available project credits).

| Feature | Expected behaviour | Implementation | Test coverage | Verification status | Known limitations |
| --- | --- | --- | --- | --- | --- |
| Sign-in / Apple sign-in | Email + Apple sign-in, persistent session | `app/auth.tsx`, `contexts/auth-context.tsx`, `lib/supabase.ts` | regression wiring, manual | Not re-verified this pass (auth-gated) | Apple provider must be enabled in Supabase |
| AI workout calorie estimate | Describe a workout, get a calorie estimate, edit it, save the workout | `app/fitness/add.tsx`, `lib/ai.ts`, `@rork-ai/toolkit-sdk` | `test:regression` (Rork SDK wiring + fallback) | Automated wiring verified; live AI round-trip not exercised from the sandbox | Uses Rork AI Cloud; no custom URL or provider key is required; calls consume Rork credits; falls back to a MET estimate when AI is unavailable |
| Manual calorie burn entry | Type calories for a workout | `app/fitness/add.tsx` | regression wiring | Automated wiring verified | — |
| AI food description | Describe a meal in words, review items, edit values, save | `app/calorie/add.tsx` | `test:regression` | Automated wiring verified; live AI round-trip not exercised | Estimates are labelled as estimates; item list is read-only, values editable below |
| AI food photo | Take or choose a photo, review recognised foods, edit, save | `app/calorie/photo.tsx` | `test:regression` | Automated wiring verified; camera path needs a device | Requires camera permission; web preview shows the permission prompt |
| Barcode scan | Scan any supported barcode, look up Open Food Facts, edit, save | `app/calorie/scan.tsx`, `services/barcodeLookupService.ts` | `test:regression` | Automated wiring verified | Product coverage depends on Open Food Facts |
| Manual food entry | Enter nutrition by hand | `app/calorie/add.tsx` | regression wiring | Automated wiring verified | — |
| Daily nutrition totals | Totals update immediately after logging | `app/calorie/index.tsx`, `services/queryInvalidationService.ts` | manual | Not re-verified this pass (auth-gated) | — |
| Apple Health sync | Two-way sync of workouts, active energy and nutrition with a status report | `lib/healthkit.ts`, `app/settings.tsx` | `test:regression` (report + failure handling) | DEVICE REQUIRED — HealthKit is iOS-only and needs real health data | Read permission cannot be confirmed by HealthKit; empty results are reported as empty, never as success |
| Task notes | Notes independent from the task title, saved per task | `app/todos/index.tsx`, `lib/database.ts` | `test:regression` (binding checks) | Automated wiring verified | — |
| Habit reminders | 12-hour picker, stored as 24-hour, daily local notification | `components/TimePicker12h.tsx`, `lib/time-format.ts`, `lib/habitAlarms.ts` | `test:regression` (time conversion) | Automated logic verified; notification delivery DEVICE REQUIRED | Existing habits can be created but not edited in place yet |
| Recurring expenses | Repeat rules expand across calendar months and totals without extra rows | `lib/recurrence.ts`, `app/financial/index.tsx`, `lib/database.ts` | `test:regression` (month clamp, leap year, exceptions, end date) | Automated logic verified | Single-occurrence edits change the whole series; skipping a date and ending a series are supported |
| Notifications | Task, habit and appointment reminders | `lib/notifications.ts`, `services/notificationLifecycleService.ts` | existing validation scripts | DEVICE REQUIRED | — |
| Settings | Profile, theme, feature visibility, Apple Health, support | `app/settings.tsx` | existing validation scripts | Not re-verified this pass | — |

## Automated protection

`npm run test:regression` (also part of `npm run validate:final`) fails the build if:

- the AI estimator, Rork AI Cloud adapter, or local workout fallback is removed or disconnected,
- the AI meal-description or food-photo entry points disappear,
- barcode scanning loses its scanner or its food lookup,
- the HealthKit sync report or per-stream failure handling is removed,
- the task notes modal is bound to the title again,
- the habit alarm stops using the 12-hour picker,
- the financial calendar stops expanding recurring expenses.

Add a check here whenever a repaired feature is changed.
