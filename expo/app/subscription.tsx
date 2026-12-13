import React from 'react';
import { ActivityIndicator, Alert, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Sparkles, Zap, RefreshCw, ShieldCheck } from 'lucide-react-native';

import { TouchableOpacity } from '@/components/HapticTouchable';
import { useCatalog, useCreditHistory, useWallet, type Plan } from '@/lib/credits';
import { useStore } from '@/lib/iap';

const fmtDate = (s: string | null) => (s ? new Date(s).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export default function SubscriptionScreen() {
  const wallet = useWallet();
  const catalog = useCatalog();
  const history = useCreditHistory(15);
  const store = useStore();
  const w = wallet.data;

  const onBuy = (sku: string | null, type: 'subs' | 'in-app') => {
    if (!sku) return Alert.alert('Unavailable', 'This option is not available right now.');
    void store.buy(sku, type);
  };

  const planCta = (p: Plan) => {
    if (p.id === 'free') return null;
    if (w?.plan_id === p.id && w.status === 'active') return <Text style={s.current}>Current plan</Text>;
    return (
      <TouchableOpacity style={s.cta} disabled={!store.supported || !store.connected || store.busySku !== null} onPress={() => onBuy(p.apple_product_id, 'subs')}>
        {store.busySku === p.apple_product_id ? <ActivityIndicator color="#fff" /> : <Text style={s.ctaText}>{store.priceOf(p.apple_product_id) ?? money(p.price_cents)} / month</Text>}
      </TouchableOpacity>
    );
  };

  return (
    <ScrollView style={s.root} contentContainerStyle={s.content}>
      <View style={s.hero}>
        <Sparkles color="#a78bfa" size={22} />
        <Text style={s.heroLabel}>AI SCAN CREDITS</Text>
        {wallet.isLoading ? <ActivityIndicator color="#a78bfa" style={{ marginTop: 12 }} /> : wallet.isError ? (
          <TouchableOpacity onPress={() => wallet.refetch()}><Text style={s.err}>Could not load your balance. Tap to retry.</Text></TouchableOpacity>
        ) : (
          <>
            <Text style={s.big}>{w?.available ?? 0}</Text>
            <Text style={s.sub}>{w?.plan_name ?? 'Free'} plan{w?.status === 'active' && w.next_renewal_date ? ` · renews ${fmtDate(w.next_renewal_date)}` : ''}</Text>
            <View style={s.row}>
              <Stat label="Plan" value={w?.subscription_credits ?? 0} />
              <Stat label="Purchased" value={w?.purchased_credits ?? 0} />
              <Stat label="Bonus" value={w?.promo_credits ?? 0} />
              <Stat label="Used" value={w?.total_consumed ?? 0} />
            </View>
            {w?.disabled ? <Text style={s.err}>AI scanning is disabled on this account. Contact support.</Text> : null}
          </>
        )}
      </View>

      {store.message ? <Text style={s.notice} onPress={store.clearMessage}>{store.message}</Text> : null}
      {!store.supported ? <Text style={s.notice}>Purchases are available in the iOS app.</Text> : null}

      <Text style={s.h}>PLANS</Text>
      {catalog.isError ? <TouchableOpacity onPress={() => catalog.refetch()}><Text style={s.err}>Could not load plans. Tap to retry.</Text></TouchableOpacity> : null}
      {catalog.isLoading ? <ActivityIndicator color="#a78bfa" /> : (catalog.data?.plans ?? []).map((p) => (
        <View key={p.id} style={[s.card, w?.plan_id === p.id && s.cardActive]}>
          <View style={s.cardTop}>
            <Text style={s.cardTitle}>{p.name}</Text>
            <Text style={s.cardMeta}>{p.monthly_credits > 0 ? `${p.monthly_credits} scans / month` : `${p.one_time_credits} free scans`}</Text>
          </View>
          {(p.features ?? []).map((f) => <Text key={f} style={s.feat}>• {f}</Text>)}
          {planCta(p)}
        </View>
      ))}

      <Text style={s.h}>TOP UP</Text>
      <View style={s.packRow}>
        {(catalog.data?.packages ?? []).map((p) => (
          <TouchableOpacity key={p.id} style={s.pack} disabled={!store.supported || !store.connected || store.busySku !== null} onPress={() => onBuy(p.apple_product_id, 'in-app')}>
            <Zap color="#a78bfa" size={16} />
            <Text style={s.packN}>{p.credits}</Text>
            <Text style={s.packP}>{store.busySku === p.apple_product_id ? '…' : store.priceOf(p.apple_product_id) ?? money(p.price_cents)}</Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={s.fine}>Purchased credits never expire. Plan credits reset each billing period.</Text>

      <TouchableOpacity style={s.link} disabled={!store.supported || store.busySku !== null} onPress={() => void store.restore()}>
        <RefreshCw color="#a78bfa" size={16} /><Text style={s.linkText}>Restore purchases</Text>
      </TouchableOpacity>
      <TouchableOpacity style={s.link} onPress={() => Linking.openURL('https://apps.apple.com/account/subscriptions')}>
        <ShieldCheck color="#a78bfa" size={16} /><Text style={s.linkText}>Manage or cancel subscription</Text>
      </TouchableOpacity>

      <Text style={s.h}>RECENT ACTIVITY</Text>
      {history.isLoading ? <ActivityIndicator color="#a78bfa" /> : history.isError ? <TouchableOpacity onPress={() => history.refetch()}><Text style={s.err}>Could not load activity. Tap to retry.</Text></TouchableOpacity> : (history.data ?? []).length === 0 ? <Text style={s.fine}>No activity yet.</Text> : history.data!.map((t) => (
        <View key={t.id} style={s.tx}>
          <View style={{ flex: 1 }}>
            <Text style={s.txT}>{t.reason ?? t.type}</Text>
            <Text style={s.txD}>{new Date(t.created_at).toLocaleString()}</Text>
          </View>
          <Text style={[s.txA, t.amount < 0 && { color: '#f87171' }]}>{t.amount > 0 ? `+${t.amount}` : t.amount}</Text>
        </View>
      ))}
    </ScrollView>
  );
}

const Stat = ({ label, value }: { label: string; value: number }) => (
  <View style={s.stat}><Text style={s.statV}>{value}</Text><Text style={s.statL}>{label}</Text></View>
);

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0c0520' },
  content: { padding: 20, paddingBottom: 60 },
  hero: { backgroundColor: 'rgba(167,139,250,0.10)', borderColor: 'rgba(167,139,250,0.35)', borderWidth: 1, borderRadius: 20, padding: 20, alignItems: 'center' },
  heroLabel: { color: '#a78bfa', fontSize: 12, letterSpacing: 2, marginTop: 6, fontWeight: '700' },
  big: { color: '#fff', fontSize: 56, fontWeight: '800', marginTop: 4 },
  sub: { color: '#c4b5fd', fontSize: 14, marginTop: 2 },
  row: { flexDirection: 'row', marginTop: 16, width: '100%' },
  stat: { flex: 1, alignItems: 'center' },
  statV: { color: '#fff', fontSize: 18, fontWeight: '700' },
  statL: { color: '#9ca3af', fontSize: 11, marginTop: 2 },
  h: { color: '#a78bfa', fontSize: 12, letterSpacing: 2, fontWeight: '700', marginTop: 28, marginBottom: 10 },
  card: { backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 16, padding: 16, marginBottom: 10, borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  cardActive: { borderColor: '#a78bfa' },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 },
  cardTitle: { color: '#fff', fontSize: 18, fontWeight: '700' },
  cardMeta: { color: '#c4b5fd', fontSize: 13 },
  feat: { color: '#d1d5db', fontSize: 13, marginTop: 2 },
  cta: { marginTop: 12, backgroundColor: '#7c3aed', borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  ctaText: { color: '#fff', fontWeight: '700' },
  current: { color: '#a78bfa', fontWeight: '700', marginTop: 12 },
  packRow: { flexDirection: 'row', gap: 10 },
  pack: { flex: 1, backgroundColor: 'rgba(255,255,255,0.04)', borderRadius: 14, paddingVertical: 14, alignItems: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  packN: { color: '#fff', fontSize: 20, fontWeight: '800', marginTop: 4 },
  packP: { color: '#c4b5fd', fontSize: 13, marginTop: 2 },
  fine: { color: '#9ca3af', fontSize: 12, marginTop: 8 },
  link: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 12 },
  linkText: { color: '#a78bfa', fontSize: 15 },
  notice: { color: '#fde68a', backgroundColor: 'rgba(251,191,36,0.10)', padding: 12, borderRadius: 12, marginTop: 14, overflow: 'hidden' },
  err: { color: '#f87171', marginTop: 10, textAlign: 'center' },
  tx: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: 'rgba(255,255,255,0.1)' },
  txT: { color: '#fff', fontSize: 14 },
  txD: { color: '#6b7280', fontSize: 11 },
  txA: { color: '#4ade80', fontWeight: '700' },
});
