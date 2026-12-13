import * as Crypto from 'expo-crypto';
import { z } from 'zod';

import { getSupabase } from '@/lib/supabase';

/**
 * Structured AI adapter for Alchemize.
 *
 * Every AI request goes through the authenticated `ai-scan` Supabase Edge Function. The server verifies the user,
 * reserves a credit, calls OpenAI with a server-side key, settles the credit and returns the structured result.
 * No provider key and no balance logic lives in the app bundle.
 */
export type AiFeature = 'food_photo' | 'meal_text' | 'workout_estimate';

export interface AiWallet {
  plan_id: string;
  plan_name: string;
  status: string;
  available: number;
  subscription_credits: number;
  purchased_credits: number;
  promo_credits: number;
  reserved_credits: number;
  total_consumed: number;
  monthly_allowance: number;
  current_period_start: string | null;
  current_period_end: string | null;
  next_renewal_date: string | null;
  auto_renew: boolean;
  disabled: boolean;
}

export type AiErrorCode =
  | 'insufficient_credits'
  | 'rate_limited'
  | 'daily_limit'
  | 'too_many_in_flight'
  | 'account_disabled'
  | 'scanner_disabled'
  | 'budget_exhausted'
  | 'not_authenticated'
  | 'image_too_large'
  | 'network'
  | 'invalid_response'
  | 'unavailable'
  | 'unknown';

export class AiCreditError extends Error {
  readonly code: AiErrorCode;
  readonly wallet: AiWallet | null;
  constructor(code: AiErrorCode, message: string, wallet: AiWallet | null = null) {
    super(message);
    this.name = 'AiCreditError';
    this.code = code;
    this.wallet = wallet;
  }
  /** True when the right next step is to send the user to the subscription / top-up screen. */
  get needsCredits() {
    return this.code === 'insufficient_credits';
  }
}

const KNOWN: AiErrorCode[] = [
  'insufficient_credits', 'rate_limited', 'daily_limit', 'too_many_in_flight', 'account_disabled',
  'scanner_disabled', 'budget_exhausted', 'image_too_large',
];

type Messages = { role: 'user' | 'assistant'; content: string | Array<{ type: 'text'; text: string } | { type: 'image'; image: string }> }[];

function endpoint() {
  const base = process.env.EXPO_PUBLIC_SUPABASE_URL;
  if (!base) throw new AiCreditError('unavailable', 'AI is not configured in this build.');
  return `${base.replace(/\/+$/, '')}/functions/v1/ai-scan`;
}

export async function generateObject<T extends z.ZodType>({
  messages,
  schema,
  feature,
}: {
  messages: Messages;
  schema: T;
  feature: AiFeature;
}): Promise<z.infer<T>> {
  const supabase = getSupabase();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new AiCreditError('not_authenticated', 'Please sign in to use AI features.');

  const jsonSchema = z.toJSONSchema(schema) as Record<string, unknown>;
  // One idempotency key per user action. A network retry reuses it, so a lost response can never charge twice.
  const idempotency_key = Crypto.randomUUID();
  const body = JSON.stringify({ feature, idempotency_key, schema: jsonSchema, messages });

  let res: Response | null = null;
  for (let attempt = 0; attempt < 2 && !res; attempt++) {
    try {
      res = await fetch(endpoint(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          apikey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
        },
        body,
      });
    } catch {
      if (attempt === 1) throw new AiCreditError('network', 'Network error. Check your connection and try again.');
    }
  }
  if (!res) throw new AiCreditError('network', 'Network error. Check your connection and try again.');

  const payload: any = await res.json().catch(() => null);
  if (!res.ok) {
    const code: AiErrorCode = KNOWN.includes(payload?.code) ? payload.code : res.status === 401 ? 'not_authenticated' : res.status >= 500 ? 'unavailable' : 'unknown';
    throw new AiCreditError(code, payload?.error ?? 'AI request failed.', payload?.wallet ?? null);
  }
  const parsed = schema.safeParse(payload?.object);
  if (!parsed.success) throw new AiCreditError('invalid_response', 'The AI returned an unexpected result. Check your credit activity before trying again.');
  return parsed.data;
}
