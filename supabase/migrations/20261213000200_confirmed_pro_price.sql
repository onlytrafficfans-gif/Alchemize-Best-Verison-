-- Keep the in-app fallback/catalog display aligned with the owner's chosen Pro price.
-- App Store Connect remains the purchase source of truth; StoreKit localized prices override this value.
update public.subscription_plans
set price_cents = 1555, updated_at = now()
where id = 'pro';
