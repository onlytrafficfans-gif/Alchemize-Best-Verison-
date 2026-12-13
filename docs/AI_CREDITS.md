# Alchemize AI credits, subscriptions and OpenAI integration

## Architecture
```
App (expo/lib/ai.ts) --JWT--> Edge Function ai-scan --> Postgres (credit ledger, atomic) --> OpenAI (server-side key)
App (expo/lib/iap.ts, StoreKit 2) --signed JWS--> iap-verify --> verifies Apple chain + appAccountToken == user id --> ledger
Apple --Server Notifications V2--> apple-notifications --> ledger (renewal / cancel / expire / refund)
Admin screen (expo/app/admin) --JWT--> admin-api --> SECURITY DEFINER admin_* functions (role checked in SQL, audited)
```
- Balances live only in `credit_wallets` / `credit_grants`; clients have SELECT on their own rows and nothing else. Every mutation is a SECURITY DEFINER function executable only by `service_role` (single exception: read-only `get_my_wallet`).
- Scan flow (`ai-scan`): authenticate, validate input and image (EXIF/GPS stripped, size and type checked), rate limits, global budget, reserve one credit atomically, call OpenAI (timeout, one controlled retry, key rotation), record real token usage and cost, finalize or release the credit. Idempotency keys make retries and replays free.
- Credits: spend order promo, then subscription (soonest-expiring first), then purchased. Plan, price, allowance, product ids, features and daily limits are rows in `subscription_plans` / `credit_packages`, editable through admin functions.
- Catalog: Free 5 one-time scans; Pro $15.55 / 100 scans per month (owner-confirmed; migration seed is 1555 cents). Premium $19.99 / 300 scans per month and packs of 25 / 50 / 100 remain provisional and are not approved. App Store Connect products and prices still need to be created and verified; the store price controls the amount charged.

## Deploy (needs owner approval; production database)
1. `supabase link --project-ref <ref>` then `supabase db push` (migrations `20261209000100` to `...400`; additive only; rollback in `supabase/rollbacks/`).
2. Secrets: copy `supabase/.env.example` to `supabase/.env`, fill in, `supabase secrets set --env-file supabase/.env`, delete the file. Never commit it.
3. `supabase functions deploy ai-scan iap-verify admin-api` and `supabase functions deploy apple-notifications maintenance --no-verify-jwt`.
4. Schedule `maintenance` hourly (Supabase Cron or external) with header `x-cron-secret: $CRON_SECRET`, or rely on the optional pg_cron job in migration `...300`.
5. First admin: `insert into public.admin_users (user_id, role) values ('<auth user id>', 'owner');` (SQL editor, service role).
6. Apple: create the in-app purchases in App Store Connect with the exact product ids in `subscription_plans.apple_product_id` / `credit_packages.apple_product_id` (or edit those rows to match); put subscriptions in one group ranked Premium > Pro; set the App Store Server Notifications V2 URL (production and sandbox) to `https://<ref>.supabase.co/functions/v1/apple-notifications`; confirm In-App Purchase on the App ID before the next EAS build (EAS reuses stored provisioning profiles).
7. Ship a new native build (react-native-iap is a native module; OTA cannot deliver it, and it does not run in Expo Go).

## OpenAI key rotation (no app update)
Set `OPENAI_API_KEY_NEXT`, redeploy secrets (a 401 on the primary falls through to NEXT), then move it to `OPENAI_API_KEY` and revoke the old key in the OpenAI dashboard. The dedicated service-account key was created without an expiry; set a rotation reminder.

## Kill switch and budgets
`AI_SCANNER_ENABLED=false` (env) or Admin screen toggle stops all scans. `AI_DAILY_BUDGET_USD` / `AI_MONTHLY_BUDGET_USD` are hard ceilings checked before every call (with pending reservations); alerts are recorded at 50/75/90/100 percent and sent to `ADMIN_ALERT_WEBHOOK_URL` if set. Also set the OpenAI project hard limit (currently $25/month on "Alchemize Production").

## Costs (measured)
Model `gpt-6-luna`, $0.10 in / $0.50 out per 1M tokens (platform.openai.com/docs/pricing, verified 2026-12-09). One live photo scan: 477 in / 239 out tokens = $0.000167. Pro (100 scans) is about $0.02 of AI cost, Premium (300) about $0.05, before Apple's 15-30% fee.

## Known limits
- iOS/StoreKit only. Google Play Billing and Stripe are not implemented.
- A refund after credits were spent revokes what remains; no negative balance/debt is tracked.
- `expo/backend/ai/server.mjs` is a legacy unauthenticated proxy; it is no longer used by the app and should not be deployed.
- Not a HIPAA-compliant system; food photos are sent to OpenAI for analysis and are not stored by Alchemize.
