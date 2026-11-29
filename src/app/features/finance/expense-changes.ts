import { MonthBudget, PlannedExpense } from './allocate';

// A monthly expense as the month was opened (before) and as it is now (after); null: added or removed
export interface ExpenseChange {
  before: PlannedExpense | null;
  after: PlannedExpense | null;
}

const monthly = (e: PlannedExpense | null | undefined): e is PlannedExpense => !!e && !e.oneTime;
const key = (e: PlannedExpense) => e.name.trim().toLowerCase();
const same = (a: PlannedExpense, b: PlannedExpense) => a.name === b.name && a.amountPerUnit === b.amountPerUnit && a.quantity === b.quantity;

// What changed in the monthly expenses since the month was opened. `origins[i]` is the index in
// `opened` that the current expense i started as, or -1 for one added meanwhile.
export function monthlyChanges(opened: PlannedExpense[], origins: number[], current: PlannedExpense[]): ExpenseChange[] {
  const changes: ExpenseChange[] = [];
  current.forEach((after, i) => {
    const before = origins[i] >= 0 ? opened[origins[i]] : null;
    const was = monthly(before) ? before : null;
    const now = monthly(after) && after.name.trim() ? after : null;
    if (!was && !now) return;
    if (was && now && same(was, now)) return;
    changes.push({ before: was, after: now });
  });
  opened.forEach((before, i) => {
    if (monthly(before) && !origins.includes(i)) changes.push({ before, after: null });
  });
  return changes;
}

// The same changes in a later month. An expense is found there by its old name, amount and count,
// so one that month has with its own amount (a planned rent increase) stays as it is, and of two
// with the same name the matching one changes. Returns null when nothing changes in that month.
export function applyChanges(budget: MonthBudget, changes: ExpenseChange[]): MonthBudget | null {
  let expenses = [...budget.expenses];
  let changed = false;
  for (const { before, after } of changes) {
    const index = before
      ? expenses.findIndex((e) => monthly(e) && key(e) === key(before) && e.amountPerUnit === before.amountPerUnit && e.quantity === before.quantity)
      : -1;
    if (before && index < 0) continue; // that month does not have it (any more), or has its own amount
    if (before && after) {
      const updated = { ...expenses[index], name: after.name, amountPerUnit: after.amountPerUnit, quantity: after.quantity };
      if (same(updated, expenses[index])) continue;
      expenses[index] = updated;
    } else if (before) {
      expenses = expenses.filter((_, i) => i !== index);
    } else if (after) {
      if (expenses.some((e) => monthly(e) && key(e) === key(after))) continue;
      const { oneTime: _, ...copy } = after;
      expenses.push(copy);
    }
    changed = true;
  }
  return changed ? { ...budget, expenses } : null;
}
