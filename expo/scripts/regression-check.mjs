/**
 * Feature regression checks.
 *
 * Two layers:
 *  1. Behaviour tests for the pure logic that powers repaired features
 *     (recurring expenses, 12-hour time conversion).
 *  2. Wiring checks that fail the build when a restored feature is deleted or
 *     disconnected again (AI estimator, AI meal description, food photo, barcode
 *     scan, HealthKit sync report, task notes, habit alarm picker).
 *
 * Run with: node --experimental-strip-types scripts/regression-check.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { getOccurrenceDates, expandExpenseOccurrences, dateKey } = await import(
  pathToFileURL(path.join(ROOT, 'lib/recurrence.ts')).href
);
const { parseTime, to24Hour, formatTime12 } = await import(
  pathToFileURL(path.join(ROOT, 'lib/time-format.ts')).href
);

let passed = 0;
const failures = [];

const test = (name, fn) => {
  try {
    fn();
    passed++;
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
  }
};

const read = (relativePath) => {
  const file = path.join(ROOT, relativePath);
  if (!fs.existsSync(file)) throw new Error(`missing file ${relativePath}`);
  return fs.readFileSync(file, 'utf8');
};

const expectWiring = (relativePath, needles) => {
  const source = read(relativePath);
  for (const needle of needles) {
    assert.ok(source.includes(needle), `${relativePath} no longer contains ${needle}`);
  }
};

const expense = (overrides) => ({
  id: 'exp_test',
  expenseName: 'Test expense',
  expenseAmount: 100,
  expenseCategory: 'bills',
  expenseDate: new Date(2026, 0, 1).getTime(),
  notes: '',
  createdAt: new Date(2026, 0, 1).getTime(),
  recurrence: 'none',
  recurrenceEndDate: null,
  recurrenceExceptions: [],
  ...overrides,
});

const dayRange = (year, month) => ({
  start: new Date(year, month, 1).getTime(),
  end: new Date(year, month + 1, 0, 23, 59, 59, 999).getTime(),
});

// ── Recurring expenses ──────────────────────────────────────────────────────
test('one-time expense appears only in its own month', () => {
  const e = expense({ expenseDate: new Date(2026, 0, 15).getTime() });
  const january = dayRange(2026, 0);
  const february = dayRange(2026, 1);
  assert.equal(getOccurrenceDates(e, january.start, january.end).length, 1);
  assert.equal(getOccurrenceDates(e, february.start, february.end).length, 0);
});

test('monthly mortgage appears in every month of the range', () => {
  const e = expense({ recurrence: 'monthly' });
  const january = dayRange(2026, 0);
  const june = dayRange(2026, 5);
  assert.equal(getOccurrenceDates(e, january.start, january.end).length, 1);
  assert.equal(getOccurrenceDates(e, june.start, june.end).length, 1);
  const dates = getOccurrenceDates(e, new Date(2026, 0, 1).getTime(), new Date(2026, 2, 31).getTime());
  assert.deepEqual(dates.map((d) => dateKey(new Date(d))), ['2026-01-01', '2026-02-01', '2026-03-01']);
});

test('monthly on the 31st clamps to the last day of short months', () => {
  const e = expense({
    expenseDate: new Date(2026, 0, 31).getTime(),
    recurrence: 'monthly',
  });
  const dates = getOccurrenceDates(
    e,
    new Date(2026, 0, 1).getTime(),
    new Date(2026, 3, 30).getTime()
  );
  assert.deepEqual(dates.map((d) => dateKey(new Date(d))), [
    '2026-01-31',
    '2026-02-28',
    '2026-03-31',
    '2026-04-30',
  ]);
});

test('yearly on Feb 29 falls back to Feb 28 in non-leap years', () => {
  const e = expense({ expenseDate: new Date(2024, 1, 29).getTime(), recurrence: 'yearly' });
  const dates = getOccurrenceDates(
    e,
    new Date(2024, 0, 1).getTime(),
    new Date(2026, 11, 31).getTime()
  );
  assert.deepEqual(dates.map((d) => dateKey(new Date(d))), ['2024-02-29', '2025-02-28', '2026-02-28']);
});

test('weekly series counts every 7 days and stops at the end date', () => {
  const start = new Date(2026, 0, 1).getTime();
  const end = new Date(2026, 0, 15).getTime();
  const e = expense({ recurrence: 'weekly', recurrenceEndDate: end });
  const dates = getOccurrenceDates(e, start, new Date(2026, 0, 31).getTime());
  assert.deepEqual(dates.map((d) => dateKey(new Date(d))), [
    '2026-01-01',
    '2026-01-08',
    '2026-01-15',
  ]);
});

test('a skipped occurrence is not returned again', () => {
  const e = expense({ recurrence: 'monthly', recurrenceExceptions: ['2026-02-01'] });
  const dates = getOccurrenceDates(
    e,
    new Date(2026, 0, 1).getTime(),
    new Date(2026, 2, 31).getTime()
  );
  assert.deepEqual(dates.map((d) => dateKey(new Date(d))), ['2026-01-01', '2026-03-01']);
});

test('expanding a list returns occurrences sorted and marked projected', () => {
  const oneTime = expense({ id: 'a', expenseDate: new Date(2026, 0, 20).getTime() });
  const monthly = expense({ id: 'b', recurrence: 'monthly' });
  const range = dayRange(2026, 0);
  const occurrences = expandExpenseOccurrences([oneTime, monthly], range.start, range.end);
  assert.equal(occurrences.length, 2);
  assert.equal(occurrences[0].expense.id, 'b');
  assert.equal(occurrences[0].projected, false);
  assert.equal(occurrences[1].expense.id, 'a');
});

// ── 12-hour habit alarm times ───────────────────────────────────────────────
test('12:00 AM converts to midnight', () => {
  assert.equal(to24Hour(12, 0, 'AM'), '00:00');
});

test('12:00 PM converts to noon', () => {
  assert.equal(to24Hour(12, 0, 'PM'), '12:00');
});

test('8:30 PM converts to 20:30 and formats back', () => {
  assert.equal(to24Hour(8, 30, 'PM'), '20:30');
  assert.equal(formatTime12('20:30'), '8:30 PM');
  assert.equal(formatTime12('00:00'), '12:00 AM');
  assert.equal(formatTime12('12:00'), '12:00 PM');
});

test('parseTime rejects invalid values', () => {
  assert.equal(parseTime(''), null);
  assert.equal(parseTime('25:00'), null);
  assert.equal(parseTime('7:5'), null);
  assert.deepEqual(parseTime('07:05'), { hour12: 7, minute: 5, period: 'AM' });
});

// ── Feature wiring ──────────────────────────────────────────────────────────
test('AI workout estimator uses the credit-metered backend and has a local fallback', () => {
  expectWiring('app/fitness/add.tsx', [
    'generateObject',
    'Get AI Calorie Estimate',
    'estimateCaloriesMet',
    'createMutation.isPending',
  ]);
  expectWiring('lib/ai.ts', ['functions/v1/ai-scan', 'AiCreditError', 'idempotency_key']);
  expectWiring('package.json', ['"@rork-ai/toolkit-sdk"']); // still required by metro.config.js
  expectWiring('app/fitness/add.tsx', ["feature: 'workout_estimate'"]);
  assert.doesNotMatch(read('lib/ai.ts'), /EXPO_PUBLIC_AI_API_URL|\/api\/ai\/object|OPENAI_API_KEY|sk-[A-Za-z0-9]{20}/);
  assert.doesNotMatch(read('.env.example'), /EXPO_PUBLIC_AI_API_URL/);
});

test('deployed ai-scan entrypoint uses the tested metered handler', () => {
  expectWiring('../supabase/functions/ai-scan/index.ts', [
    'handleAiScan',
    'getModelPrice',
    'getEstCost',
  ]);
});

test('AI meal description entry exists in the calorie tracker', () => {
  expectWiring('app/calorie/add.tsx', [
    'Describe Food With AI',
    'generateObject',
    'ai-meal-description',
    'fiberGrams',
    'sugarGrams',
  ]);
});

test('food photo recognition sends the captured image through the AI adapter', () => {
  expectWiring('app/calorie/photo.tsx', [
    'CameraView',
    'launchImageLibraryAsync',
    'startAnalysis(photo.base64)',
    'generateObject({',
    "{ type: 'image', image: imageBase64 }",
    'schema: FoodPhotoSchema',
    "sourceType: 'camera'",
    'sendFoodLogToAppleHealth',
  ]);
  expectWiring('app/calorie/photo.tsx', ["feature: 'food_photo'"]);
  expectWiring('lib/ai.ts', ['functions/v1/ai-scan']);
});

test('barcode scanning still works and links to the photo mode', () => {
  expectWiring('app/calorie/scan.tsx', [
    'onBarcodeScanned',
    'lookupBarcodeProduct',
    '/calorie/photo',
  ]);
});

test('HealthKit sync reports per-stream failures without claiming success', () => {
  expectWiring('lib/healthkit.ts', [
    'getLastSyncReport',
    'failedCategories',
    'workouts could not be imported',
    'setLastSyncTime',
  ]);
  expectWiring('app/settings.tsx', ['apple-health-report', 'Retry Sync']);
});

test('task notes modal keeps notes independent from the title', () => {
  const source = read('app/todos/index.tsx');
  assert.ok(source.includes('setNotesText(task.notes'), 'notes modal no longer pre-fills task notes');
  assert.ok(source.includes('value={notesText}'), 'notes input is no longer bound to its own state');
  assert.ok(source.includes('notes: notesText'), 'saving no longer writes the notes field');
  assert.ok(!source.includes('value={selectedTaskForNotes?.title'), 'notes input bound to the title');
});

test('habit alarm uses the 12-hour picker', () => {
  expectWiring('app/habits/add.tsx', ['TimePicker12h', 'habit-alarm-time']);
  expectWiring('components/TimePicker12h.tsx', ['AM', 'PM']);
});

test('financial calendar expands recurring expenses', () => {
  expectWiring('app/financial/index.tsx', [
    'expandExpenseOccurrences',
    'recurrence-',
    'openEditExpense',
    'Skip This Occurrence',
    'End Series After This',
  ]);
  expectWiring('lib/database.ts', ['recurrenceExceptions', 'financial_expenses ADD COLUMN recurrence']);
});

// ── Report ──────────────────────────────────────────────────────────────────
if (failures.length) {
  console.error(`✗ Regression checks failed (${failures.length}):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(`✓ Regression checks passed (${passed})`);

// ── AI credits / subscriptions ──────────────────────────────────────────────
test('AI credit system is wired: screens, IAP verification and no client-side balance writes', () => {
  expectWiring('app/subscription.tsx', ['useWallet', 'Restore purchases', 'useStore']);
  expectWiring('lib/iap.ts', ['iap-verify', 'appAccountToken', 'finishTransaction']);
  expectWiring('app/_layout.tsx', ['name="subscription"', 'name="admin/index"']);
  expectWiring('app/settings.tsx', ['AI Credits & Plans']);
  expectWiring('app/calorie/add.tsx', ["feature: 'meal_text'"]);
  assert.doesNotMatch(read('lib/credits.ts'), /\.(insert|update|upsert|delete)\(/, 'client must never write credit tables');
});
