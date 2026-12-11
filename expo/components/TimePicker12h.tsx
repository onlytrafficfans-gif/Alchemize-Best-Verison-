import React from 'react';
import { View, Text, ScrollView, StyleSheet } from 'react-native';
import { TouchableOpacity } from '@/components/HapticTouchable';
import * as Haptics from 'expo-haptics';
import { formatTime12, parseTime, to24Hour, type DayPeriod } from '@/lib/time-format';

/**
 * Apple-style 12-hour time picker.
 *
 * Habits store their alarm as a 24-hour "HH:mm" string; this picker only changes
 * how the time is presented and chosen, so notification scheduling stays on the
 * same internal value it always used.
 */

const HOURS = Array.from({ length: 12 }, (_, index) => index + 1);
const MINUTES = Array.from({ length: 60 }, (_, index) => index);

interface TimePicker12hProps {
  value: string;
  onChange: (value: string) => void;
  testID?: string;
}

export default function TimePicker12h({ value, onChange, testID }: TimePicker12hProps) {
  const parsed = parseTime(value) ?? { hour12: 7, minute: 0, period: 'AM' as DayPeriod };

  const update = (next: { hour12?: number; minute?: number; period?: DayPeriod }) => {
    const merged = { ...parsed, ...next };
    Haptics.selectionAsync().catch(() => undefined);
    onChange(to24Hour(merged.hour12, merged.minute, merged.period));
  };

  return (
    <View style={styles.container} testID={testID}>
      <Text style={styles.summary}>
        Reminder at {formatTime12(to24Hour(parsed.hour12, parsed.minute, parsed.period))}
      </Text>

      <Text style={styles.label}>Hour</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {HOURS.map((hour) => (
          <TouchableOpacity
            key={hour}
            style={[styles.chip, parsed.hour12 === hour && styles.chipActive]}
            onPress={() => update({ hour12: hour })}
            testID={`hour-${hour}`}
          >
            <Text style={[styles.chipText, parsed.hour12 === hour && styles.chipTextActive]}>
              {hour}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <Text style={styles.label}>Minute</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
        {MINUTES.map((minute) => (
          <TouchableOpacity
            key={minute}
            style={[styles.chip, parsed.minute === minute && styles.chipActive]}
            onPress={() => update({ minute })}
            testID={`minute-${minute}`}
          >
            <Text style={[styles.chipText, parsed.minute === minute && styles.chipTextActive]}>
              {String(minute).padStart(2, '0')}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <View style={styles.periodRow}>
        {(['AM', 'PM'] as const).map((period) => (
          <TouchableOpacity
            key={period}
            style={[styles.periodChip, parsed.period === period && styles.periodChipActive]}
            onPress={() => update({ period })}
            testID={`period-${period}`}
          >
            <Text style={[styles.periodText, parsed.period === period && styles.periodTextActive]}>
              {period}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 4 },
  summary: {
    fontSize: 14,
    fontWeight: '600' as const,
    color: '#C9A7FF',
    marginBottom: 8,
  },
  label: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.5)',
    marginBottom: 6,
  },
  row: { gap: 8, paddingRight: 12, paddingBottom: 10 },
  chip: {
    minWidth: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: '#6366f1',
    borderColor: '#6366f1',
  },
  chipText: {
    fontSize: 15,
    fontWeight: '600' as const,
    color: 'rgba(255,255,255,0.6)',
  },
  chipTextActive: { color: '#fff' },
  periodRow: { flexDirection: 'row', gap: 10, marginTop: 4 },
  periodChip: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
  },
  periodChipActive: {
    backgroundColor: '#8b5cf6',
    borderColor: '#8b5cf6',
  },
  periodText: {
    fontSize: 14,
    fontWeight: '700' as const,
    color: 'rgba(255,255,255,0.6)',
  },
  periodTextActive: { color: '#fff' },
});
