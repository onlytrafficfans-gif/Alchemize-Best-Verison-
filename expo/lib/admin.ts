import { getSupabase } from '@/lib/supabase';

/** All admin operations go through the `admin-api` Edge Function; the server decides who is an admin. */
export async function adminCall<T = any>(action: string, params: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getSupabase().functions.invoke('admin-api', { body: { action, ...params } });
  if (error) throw new Error(error.message ?? 'Admin request failed');
  return data as T;
}
