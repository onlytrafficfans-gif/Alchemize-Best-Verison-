/**
 * 12-hour time helpers shared by the habit alarm picker and its tests.
 *
 * Alarms are stored as 24-hour "HH:mm" strings; these helpers only convert between
 * that internal value and the 12-hour display the user chooses.
 */

export type DayPeriod = 'AM' | 'PM';

export function parseTime(
  value?: string | null
): { hour12: number; minute: number; period: DayPeriod } | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  const period: DayPeriod = hours >= 12 ? 'PM' : 'AM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return { hour12, minute: minutes, period };
}

/** 12:00 AM → "00:00" (midnight), 12:00 PM → "12:00" (noon), 8:30 PM → "20:30". */
export function to24Hour(hour12: number, minute: number, period: DayPeriod): string {
  const base = hour12 === 12 ? 0 : hour12;
  const hours = period === 'PM' ? base + 12 : base;
  return `${String(hours).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export function formatTime12(value?: string | null): string {
  const parsed = parseTime(value);
  if (!parsed) return '';
  return `${parsed.hour12}:${String(parsed.minute).padStart(2, '0')} ${parsed.period}`;
}
