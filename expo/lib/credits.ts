import { useQuery, useQueryClient } from '@tanstack/react-query';

import { getSupabase } from '@/lib/supabase';
import type { AiWallet } from '@/lib/ai';
import { useAuth } from '@/contexts/auth-context';

export interface Plan {
  id: string; name: string; price_cents: number; monthly_credits: number; one_time_credits: number; apple_product_id: string | null;
  features: string[]; daily_scan_limit: number | null; rank: number; is_available: boolean;
}
export interface CreditPackage { id: string; name: string; credits: number; price_cents: number; apple_product_id: string | null; sort_order: number; is_available: boolean }
export interface CreditTxn { id: number; created_at: string; type: string; amount: number; reason: string | null }

export const WALLET_KEY = ['ai-wallet'];

export async function fetchWallet(): Promise<AiWallet> {
  const { data, error } = await getSupabase().rpc('get_my_wallet');
  if (error) throw error;
  return data as AiWallet;
}

export function useWallet(enabled = true) {
  const { user } = useAuth();
  return useQuery({ queryKey: [...WALLET_KEY, user?.id], queryFn: fetchWallet, enabled: enabled && !!user, staleTime: 15_000 });
}

export function useCatalog() {
  return useQuery({
    queryKey: ['ai-catalog'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const sb = getSupabase();
      const [plans, packs] = await Promise.all([
        sb.from('subscription_plans').select('*').eq('is_available', true).order('rank'),
        sb.from('credit_packages').select('*').eq('is_available', true).order('sort_order'),
      ]);
      if (plans.error) throw plans.error;
      if (packs.error) throw packs.error;
      return { plans: (plans.data ?? []) as Plan[], packages: (packs.data ?? []) as CreditPackage[] };
    },
  });
}

export function useCreditHistory(limit = 30) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['ai-credit-history', user?.id, limit],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await getSupabase().from('credit_transactions').select('id, created_at, type, amount, reason')
        .order('created_at', { ascending: false }).limit(limit);
      if (error) throw error;
      return (data ?? []) as CreditTxn[];
    },
  });
}

export function useRefreshCredits() {
  const qc = useQueryClient();
  return () => Promise.all([
    qc.invalidateQueries({ queryKey: WALLET_KEY }),
    qc.invalidateQueries({ queryKey: ['ai-credit-history'] }),
  ]);
}
