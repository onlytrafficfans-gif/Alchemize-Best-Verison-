import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { useIAP, getTransactionJwsIOS, getAvailablePurchases as getOwnedPurchases, type Purchase } from 'react-native-iap';

import { getSupabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/auth-context';
import { useCatalog, useRefreshCredits } from '@/lib/credits';

/**
 * StoreKit 2 purchase flow. The app NEVER grants credits itself: it hands the signed transaction (JWS) to the
 * `iap-verify` Edge Function, which verifies Apple's signature chain, checks the purchase belongs to this account
 * (appAccountToken == user id) and writes the ledger idempotently. A transaction is only finished after the server
 * confirmed it; otherwise StoreKit re-delivers it on the next launch.
 */
export const IAP_SUPPORTED = Platform.OS === 'ios';

async function signedTransaction(p: Purchase): Promise<string | null> {
  const token = (p as any).purchaseToken as string | null | undefined;
  if (token && token.split('.').length === 3) return token;
  try {
    return (await getTransactionJwsIOS(p.productId)) ?? null;
  } catch {
    return null;
  }
}

async function verifyOnServer(jws: string[]): Promise<{ ok: boolean; message?: string }> {
  const { data, error } = await getSupabase().functions.invoke('iap-verify', { body: { signed_transactions: jws } });
  if (error) {
    return { ok: false, message: 'We could not confirm your purchase yet. It will be retried automatically.' };
  }
  const ok = Array.isArray((data as any)?.results) && (data as any).results.some((r: any) => r.ok);
  return { ok, message: ok ? undefined : 'The purchase could not be applied to your account.' };
}

export function useStore() {
  const { user } = useAuth();
  const { data: catalog } = useCatalog();
  const refresh = useRefreshCredits();
  const [busySku, setBusySku] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());

  const consumableSkus = useMemo(() => new Set((catalog?.packages ?? []).map((p) => p.apple_product_id).filter(Boolean) as string[]), [catalog]);

  const handlePurchase = useCallback(async (purchase: Purchase) => {
    const key = String((purchase as any).transactionId ?? purchase.id);
    if (inFlight.current.has(key)) return;
    inFlight.current.add(key);
    try {
      const jws = await signedTransaction(purchase);
      if (!jws) { setMessage('Purchase received but could not be verified yet.'); return; }
      const res = await verifyOnServer([jws]);
      if (res.ok) {
        await finishRef.current?.({ purchase, isConsumable: consumableSkus.has(purchase.productId) });
        setMessage('Purchase confirmed. Your credits are ready.');
        await refresh();
      } else if (res.message) setMessage(res.message);
    } finally {
      inFlight.current.delete(key);
      setBusySku(null);
    }
  }, [consumableSkus, refresh]);

  const finishRef = useRef<ReturnType<typeof useIAP>['finishTransaction'] | null>(null);
  const iap = useIAP({
    onPurchaseSuccess: (p) => { void handlePurchase(p); },
    onPurchaseError: (e) => {
      setBusySku(null);
      if ((e as any)?.code !== 'user-cancelled') setMessage(e?.message ?? 'Purchase failed.');
    },
  });
  finishRef.current = iap.finishTransaction;

  const subSkus = useMemo(() => (catalog?.plans ?? []).map((p) => p.apple_product_id).filter(Boolean) as string[], [catalog]);
  const packSkus = useMemo(() => (catalog?.packages ?? []).map((p) => p.apple_product_id).filter(Boolean) as string[], [catalog]);

  useEffect(() => {
    if (!IAP_SUPPORTED || !iap.connected) return;
    if (subSkus.length) void iap.fetchProducts({ skus: subSkus, type: 'subs' }).catch(() => {});
    if (packSkus.length) void iap.fetchProducts({ skus: packSkus, type: 'in-app' }).catch(() => {});
  }, [iap.connected, subSkus.join(','), packSkus.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const priceOf = useCallback((sku: string | null) => {
    if (!sku) return null;
    const p = [...iap.subscriptions, ...iap.products].find((x: any) => x.id === sku) as any;
    return (p?.displayPrice as string | undefined) ?? null;
  }, [iap.subscriptions, iap.products]);

  const buy = useCallback(async (sku: string, type: 'subs' | 'in-app') => {
    if (!user?.id) { setMessage('Please sign in first.'); return; }
    setMessage(null); setBusySku(sku);
    try {
      await iap.requestPurchase({
        type,
        request: { apple: { sku, appAccountToken: user.id.toLowerCase() } },
      } as any);
    } catch (e: any) {
      setBusySku(null); setMessage(e?.message ?? 'Could not start the purchase.');
    }
  }, [iap, user?.id]);

  const restore = useCallback(async () => {
    setMessage(null); setBusySku('restore');
    try {
      await iap.restorePurchases();
      const owned = await getOwnedPurchases();
      const list = (await Promise.all(owned.map(signedTransaction))).filter(Boolean) as string[];
      if (!list.length) { setMessage('No purchases to restore.'); return; }
      const res = await verifyOnServer(list);
      setMessage(res.ok ? 'Purchases restored.' : res.message ?? 'Nothing to restore.');
      await refresh();
    } catch (e: any) {
      setMessage(e?.message ?? 'Restore failed.');
    } finally { setBusySku(null); }
  }, [iap, refresh]);

  return { supported: IAP_SUPPORTED, connected: iap.connected, priceOf, buy, restore, busySku, message, clearMessage: () => setMessage(null) };
}
