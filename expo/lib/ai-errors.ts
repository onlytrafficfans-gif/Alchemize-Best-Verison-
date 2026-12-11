import { Alert } from 'react-native';

import { AiCreditError } from '@/lib/ai';

/**
 * Shows the right prompt for a credit/limit error. Returns a user-facing message (for inline notices) when the
 * error was an AI credit/limit error, or null when the caller should use its own generic handling.
 */
export function handleAiError(error: unknown, router: { push: (href: any) => void }): string | null {
  if (!(error instanceof AiCreditError)) return null;
  switch (error.code) {
    case 'insufficient_credits':
      Alert.alert('Out of AI scans', 'You have no scan credits left. Upgrade your plan or add credits to keep using AI.', [
        { text: 'Not now', style: 'cancel' },
        { text: 'Get credits', onPress: () => router.push('/subscription') },
      ]);
      return 'You are out of AI scan credits. You can still enter everything manually.';
    case 'rate_limited':
    case 'daily_limit':
    case 'too_many_in_flight':
      return 'You have reached the AI usage limit for now. Please try again a little later.';
    case 'account_disabled':
      return 'AI features are disabled on this account. Please contact support.';
    case 'scanner_disabled':
    case 'budget_exhausted':
    case 'unavailable':
      return 'AI scanning is temporarily unavailable. Please try again later.';
    case 'image_too_large':
      return 'That photo is too large. Try again with a smaller photo.';
    case 'not_authenticated':
      return 'Please sign in again to use AI features.';
    default:
      return null;
  }
}
