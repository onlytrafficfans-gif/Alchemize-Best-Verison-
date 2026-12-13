import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';

import { TouchableOpacity } from '@/components/HapticTouchable';
import { adminCall } from '@/lib/admin';
import { useAuth } from '@/contexts/auth-context';

const usd = (n: unknown, d = 2) => `$${Number(n ?? 0).toFixed(d)}`;
const limitFields = [
  { key: 'per_user_hourly_limit', label: 'Scans per user / hour', integer: true },
  { key: 'per_user_daily_limit', label: 'Scans per user / day', integer: true },
  { key: 'burst_limit_10min', label: 'Scans per user / 10 minutes', integer: true },
  { key: 'per_user_concurrent', label: 'Concurrent scans per user', integer: true },
  { key: 'max_concurrent', label: 'Concurrent scans across app', integer: true },
  { key: 'daily_budget_usd', label: 'Daily AI budget ($)', integer: false },
  { key: 'monthly_budget_usd', label: 'Monthly AI budget ($)', integer: false },
] as const;

export default function AdminScreen() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const who = useQuery({ queryKey: ['admin-who', user?.id], queryFn: () => adminCall<{ admin: boolean }>('whoami'), enabled: !!user, retry: false });
  const overview = useQuery({ queryKey: ['admin-overview', user?.id], queryFn: () => adminCall<any>('overview'), enabled: who.data?.admin === true, refetchInterval: 60_000 });
  const [search, setSearch] = useState('');
  const [users, setUsers] = useState<any[] | null>(null);
  const [adj, setAdj] = useState<{ id: string; amount: string; reason: string } | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [savingLimits, setSavingLimits] = useState(false);
  const loadedSettings = useRef<string | null>(null);
  useEffect(() => {
    const settings = overview.data?.settings;
    const version = settings ? `${user?.id}:${settings.updated_at}` : null;
    if (settings && version !== loadedSettings.current) {
      loadedSettings.current = version;
      setLimits(Object.fromEntries(limitFields.map(({ key }) => [key, String(settings[key])])));
    }
  }, [overview.data?.settings, user?.id]);

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: ['admin-overview'] }), [qc]);
  const find = async () => { try { setUsers(await adminCall('list_users', { search: search.trim() || null })); } catch (e: any) { Alert.alert('Error', e.message); } };
  const toggleScanner = async (enabled: boolean) => {
    try { await adminCall('set_scanner', { enabled, reason: 'Disabled by administrator' }); await refresh(); } catch (e: any) { Alert.alert('Error', e.message); }
  };
  const saveLimits = async () => {
    const patch: Record<string, number> = {};
    for (const field of limitFields) {
      const raw = limits[field.key]?.trim() ?? '';
      const value = Number(raw);
      if (!raw || !Number.isFinite(value) || value < 0 || (field.integer && (!Number.isSafeInteger(value) || value < 1))) {
        Alert.alert('Check limits', `${field.label} must be ${field.integer ? 'a positive whole number' : 'zero or greater'}.`);
        return;
      }
      patch[field.key] = value;
    }
    setSavingLimits(true);
    try { await adminCall('update_settings', { patch }); await refresh(); Alert.alert('Saved', 'AI limits have been updated.'); }
    catch (e: any) { Alert.alert('Could not save limits', e.message); }
    finally { setSavingLimits(false); }
  };
  const applyAdjust = async () => {
    if (!adj) return;
    const raw = adj.amount.trim();
    const amount = Number(raw);
    if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(amount) || amount === 0 || adj.reason.trim().length < 3) return Alert.alert('Check input', 'Enter a non-zero whole number and a reason.');
    try { await adminCall('adjust_credits', { user_id: adj.id, amount, reason: adj.reason.trim(), kind: amount > 0 ? 'promo' : 'adjustment' }); setAdj(null); await find(); await refresh(); }
    catch (e: any) { Alert.alert('Error', e.message); }
  };
  const disable = (u: any) => Alert.alert(u.disabled ? 'Enable account?' : 'Disable AI for this account?', u.email ?? u.user_id, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Confirm', style: 'destructive', onPress: async () => { try { await adminCall('set_user_disabled', { user_id: u.user_id, disabled: !u.disabled, reason: 'Admin action' }); await find(); } catch (e: any) { Alert.alert('Error', e.message); } } },
  ]);

  if (who.isLoading) return <View style={s.center}><ActivityIndicator color="#a78bfa" /></View>;
  if (who.isError) return <View style={s.center}><Text style={s.dim}>Could not verify admin access. Please try again.</Text><TouchableOpacity style={s.btn} onPress={() => void who.refetch()}><Text style={s.btnT}>Retry</Text></TouchableOpacity></View>;
  if (!who.data?.admin) return <View style={s.center}><Text style={s.dim}>You do not have access to this page.</Text></View>;
  const st = overview.data?.stats;

  return (
    <ScrollView style={s.root} contentContainerStyle={{ padding: 20, paddingBottom: 60 }}>
      <View style={s.rowBetween}>
        <Text style={s.h1}>AI control center</Text>
        <View style={s.rowC}><Text style={s.dim}>Scanner</Text><Switch value={!!st?.scanner_enabled} onValueChange={toggleScanner} trackColor={{ true: '#a78bfa', false: '#3a3a3a' }} /></View>
      </View>
      {overview.isLoading || !st ? <ActivityIndicator color="#a78bfa" /> : (
        <View style={s.grid}>
          <Tile l="Users" v={st.registered_users} /><Tile l="Subscribers" v={st.active_subscribers} />
          <Tile l="Revenue (month)" v={usd(st.subscription_revenue_month_usd)} /><Tile l="Total scans" v={st.total_ai_scans} />
          <Tile l="OpenAI today" v={usd(st.openai_spend_today_usd, 4)} /><Tile l="OpenAI month" v={usd(st.openai_spend_month_usd, 4)} />
          <Tile l="Avg cost / scan" v={usd(st.avg_cost_per_scan_usd, 5)} /><Tile l="Credits outstanding" v={st.available_credits_total} />
          <Tile l="Daily budget left" v={usd(st.remaining_daily_budget_usd)} /><Tile l="Monthly budget left" v={usd(st.remaining_monthly_budget_usd)} />
          <Tile l="Renewals (30d)" v={st.renewals_next_30d} /><Tile l="Failed payments" v={st.failed_payments} />
          <Tile l="Refunds" v={st.refunds} /><Tile l="Suspicious (7d)" v={st.suspicious_events_7d} />
          <Tile l={`Est. margin (${st.platform_fee_pct_assumed}% fee)`} v={usd(st.est_contribution_margin_month_usd)} />
        </View>
      )}

      <Text style={s.h2}>AI LIMITS & BUDGETS</Text>
      {overview.isError ? <Text style={s.dim}>Could not load limits. Please try again.</Text> : limitFields.map((field) => (
        <View key={field.key} style={s.limitRow}>
          <Text style={s.limitLabel}>{field.label}</Text>
          <TextInput accessibilityLabel={field.label} style={s.limitInput} keyboardType={field.integer ? 'number-pad' : 'decimal-pad'} value={limits[field.key] ?? ''} onChangeText={(value) => setLimits((previous) => ({ ...previous, [field.key]: value }))} />
        </View>
      ))}
      <TouchableOpacity style={[s.btn, { marginTop: 10 }]} disabled={savingLimits || !overview.data?.settings} onPress={saveLimits}><Text style={s.btnT}>{savingLimits ? 'Saving…' : 'Save limits'}</Text></TouchableOpacity>

      <Text style={s.h2}>USERS</Text>
      <View style={s.rowC}>
        <TextInput style={s.input} placeholder="Email or user id" placeholderTextColor="#6b7280" value={search} onChangeText={setSearch} autoCapitalize="none" onSubmitEditing={find} />
        <TouchableOpacity style={s.btn} onPress={find}><Text style={s.btnT}>Search</Text></TouchableOpacity>
      </View>
      {(users ?? []).map((u) => (
        <View key={u.user_id} style={s.card}>
          <Text style={s.cardT}>{u.email ?? u.user_id}</Text>
          <Text style={s.dim}>{u.plan_id ?? 'free'} · {u.status ?? 'none'} · {u.available_credits ?? 0} credits · {u.scans} scans · {usd(u.ai_cost_usd, 4)} cost{u.disabled ? ' · DISABLED' : ''}</Text>
          <View style={[s.rowC, { marginTop: 8 }]}>
            <TouchableOpacity style={s.btnS} onPress={() => setAdj({ id: u.user_id, amount: '', reason: '' })}><Text style={s.btnT}>Adjust credits</Text></TouchableOpacity>
            <TouchableOpacity style={s.btnS} onPress={() => disable(u)}><Text style={s.btnT}>{u.disabled ? 'Enable' : 'Disable'}</Text></TouchableOpacity>
          </View>
          {adj?.id === u.user_id ? (
            <View style={{ marginTop: 8 }}>
              <TextInput style={s.input} placeholder="Amount (e.g. 10 or -5)" placeholderTextColor="#6b7280" keyboardType="numbers-and-punctuation" value={adj?.amount ?? ""} onChangeText={(t) => setAdj((p) => (p ? { ...p, amount: t } : p))} />
              <TextInput style={[s.input, { marginTop: 6 }]} placeholder="Reason (audited)" placeholderTextColor="#6b7280" value={adj?.reason ?? ""} onChangeText={(t) => setAdj((p) => (p ? { ...p, reason: t } : p))} />
              <TouchableOpacity style={[s.btn, { marginTop: 6 }]} onPress={applyAdjust}><Text style={s.btnT}>Apply</Text></TouchableOpacity>
            </View>
          ) : null}
        </View>
      ))}

      <Text style={s.h2}>PLANS & PACKAGES (edit via admin-api or DB)</Text>
      {(overview.data?.plans ?? []).map((p: any) => <Text key={p.id} style={s.dim}>{p.name}: {usd(p.price_cents / 100)} · {p.monthly_credits || p.one_time_credits} scans · {p.apple_product_id ?? 'no product id'}{p.is_available ? '' : ' (hidden)'}</Text>)}
      {(overview.data?.packages ?? []).map((p: any) => <Text key={p.id} style={s.dim}>{p.name}: {usd(p.price_cents / 100)} · {p.credits} credits · {p.apple_product_id ?? 'no product id'}</Text>)}

      <Text style={s.h2}>ALERTS</Text>
      {(overview.data?.alerts ?? []).length === 0 ? <Text style={s.dim}>No budget alerts.</Text> : overview.data.alerts.map((a: any) => <Text key={a.id} style={s.dim}>{a.period} {a.threshold}% · {new Date(a.created_at).toLocaleString()}</Text>)}
      <Text style={s.h2}>RECENT ADMIN ACTIONS</Text>
      {(overview.data?.audit ?? []).map((a: any, i: number) => <Text key={i} style={s.dim}>{new Date(a.created_at).toLocaleString()} · {a.action}</Text>)}
    </ScrollView>
  );
}

const Tile = ({ l, v }: { l: string; v: React.ReactNode }) => (<View style={s.tile}><Text style={s.tileV}>{v}</Text><Text style={s.tileL}>{l}</Text></View>);
const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0c0520' }, center: { flex: 1, backgroundColor: '#0c0520', alignItems: 'center', justifyContent: 'center' },
  h1: { color: '#fff', fontSize: 22, fontWeight: '800' }, h2: { color: '#a78bfa', fontSize: 12, letterSpacing: 2, fontWeight: '700', marginTop: 26, marginBottom: 8 },
  dim: { color: '#9ca3af', fontSize: 13, marginTop: 3 }, rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  rowC: { flexDirection: 'row', alignItems: 'center', gap: 8 }, grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { width: '48.5%', backgroundColor: 'rgba(167,139,250,0.08)', borderRadius: 14, padding: 12, borderWidth: 1, borderColor: 'rgba(167,139,250,0.2)' },
  tileV: { color: '#fff', fontSize: 20, fontWeight: '800' }, tileL: { color: '#9ca3af', fontSize: 11, marginTop: 2 },
  input: { flex: 1, backgroundColor: 'rgba(255,255,255,0.06)', color: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  btn: { backgroundColor: '#7c3aed', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, alignItems: 'center' },
  btnS: { backgroundColor: 'rgba(167,139,250,0.2)', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 }, btnT: { color: '#fff', fontWeight: '700' },
  card: { backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 14, padding: 12, marginTop: 8 }, cardT: { color: '#fff', fontWeight: '700' },
  limitRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 8 },
  limitLabel: { color: '#d1d5db', flex: 1 },
  limitInput: { width: 100, backgroundColor: 'rgba(255,255,255,0.06)', color: '#fff', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
});
