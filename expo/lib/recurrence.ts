import type { ExpenseRecurrence, FinancialExpense } from '@/types';

/**
 * Recurring expense occurrences.
 *
 * Expenses are stored once with a repeat rule; occurrences are calculated for the
 * range being shown. Nothing is written to the database per occurrence, so an
 * open-ended series never creates unlimited rows.
 *
 * Monthly rule: an expense anchored on the 29th, 30th or 31st occurs on the last
 * day of shorter months (e.g. a Jan 31 mortgage appears on Feb 28/29), then returns
 * to the anchored day in longer months.
 */

export const RECURRENCE_OPTIONS: { value: ExpenseRecurrence; label: string }[] = [
  { value: 'none', label: 'One-time' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'quarterly', label: 'Quarterly' },
  { value: 'yearly', label: 'Yearly' },
];

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_OCCURRENCES = 500;

export function dateKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function isRecurring(expense: FinancialExpense): boolean {
  return Boolean(expense.recurrence) && expense.recurrence !== 'none';
}

/** Adds months while clamping to the last day of shorter months. */
function addMonthsClamped(anchor: Date, months: number): Date {
  const year = anchor.getFullYear();
  const month = anchor.getMonth() + months;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(anchor.getDate(), daysInMonth));
}

/** Adds years, mapping Feb 29 to Feb 28 in non-leap years. */
function addYearsClamped(anchor: Date, years: number): Date {
  const year = anchor.getFullYear() + years;
  const daysInMonth = new Date(year, anchor.getMonth() + 1, 0).getDate();
  return new Date(year, anchor.getMonth(), Math.min(anchor.getDate(), daysInMonth));
}

/**
 * All occurrence timestamps for an expense inside [rangeStart, rangeEnd], sorted
 * ascending. One-time expenses return their single date when it falls in range.
 */
export function getOccurrenceDates(
  expense: FinancialExpense,
  rangeStart: number,
  rangeEnd: number
): number[] {
  const exceptions = new Set(expense.recurrenceExceptions ?? []);
  const anchor = new Date(expense.expenseDate);
  const recurrence = expense.recurrence ?? 'none';
  const seriesEnd = expense.recurrenceEndDate ?? Number.POSITIVE_INFINITY;
  const limit = Math.min(rangeEnd, seriesEnd);

  const inRange = (date: Date) =>
    date.getTime() >= rangeStart && date.getTime() <= limit && !exceptions.has(dateKey(date));

  if (recurrence === 'none') {
    return inRange(anchor) ? [anchor.getTime()] : [];
  }

  const dates: number[] = [];

  if (recurrence === 'daily' || recurrence === 'weekly' || recurrence === 'biweekly') {
    const stepDays = recurrence === 'daily' ? 1 : recurrence === 'weekly' ? 7 : 14;
    // Jump straight to the first occurrence inside the range instead of walking
    // every day since the anchor.
    const skippedSteps =
      rangeStart > anchor.getTime()
        ? Math.floor((rangeStart - anchor.getTime()) / (stepDays * DAY_MS))
        : 0;
    // Calendar arithmetic (not fixed milliseconds) keeps the time of day stable
    // across daylight-saving changes.
    for (let i = 0; i < MAX_OCCURRENCES; i++) {
      const cursor = new Date(
        anchor.getFullYear(),
        anchor.getMonth(),
        anchor.getDate() + (skippedSteps + i) * stepDays,
        anchor.getHours(),
        anchor.getMinutes()
      );
      if (cursor.getTime() > limit) break;
      if (inRange(cursor)) dates.push(cursor.getTime());
    }
    return dates;
  }

  const stepMonths = recurrence === 'monthly' ? 1 : recurrence === 'quarterly' ? 3 : 12;
  for (let i = 0; i < MAX_OCCURRENCES; i++) {
    const occurrence =
      recurrence === 'yearly' ? addYearsClamped(anchor, i) : addMonthsClamped(anchor, i * stepMonths);
    if (occurrence.getTime() > limit) break;
    if (inRange(occurrence)) dates.push(occurrence.getTime());
  }
  return dates;
}

/** True when the expense has an occurrence on the given calendar day. */
export function occursOnDay(expense: FinancialExpense, date: Date): boolean {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const end = start + DAY_MS - 1;
  return getOccurrenceDates(expense, start, end).length > 0;
}

export interface ExpenseOccurrence {
  expense: FinancialExpense;
  date: number;
  /** True for calculated future occurrences rather than the stored first date. */
  projected: boolean;
}

/** Expands a list of expenses into occurrences inside a range. */
export function expandExpenseOccurrences(
  expenses: FinancialExpense[],
  rangeStart: number,
  rangeEnd: number
): ExpenseOccurrence[] {
  const occurrences: ExpenseOccurrence[] = [];
  for (const expense of expenses) {
    for (const date of getOccurrenceDates(expense, rangeStart, rangeEnd)) {
      occurrences.push({ expense, date, projected: date !== expense.expenseDate });
    }
  }
  return occurrences.sort((a, b) => a.date - b.date);
}

/** Monthly equivalent of one occurrence, used for projections. */
export function monthlyAmount(expense: FinancialExpense): number {
  switch (expense.recurrence ?? 'none') {
    case 'daily':
      return expense.expenseAmount * 30;
    case 'weekly':
      return expense.expenseAmount * 4.345;
    case 'biweekly':
      return expense.expenseAmount * 2.17;
    case 'quarterly':
      return expense.expenseAmount / 3;
    case 'yearly':
      return expense.expenseAmount / 12;
    default:
      return expense.expenseAmount;
  }
}
