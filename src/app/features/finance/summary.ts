// Summaries over one month or one year of a plan: what came in, what went where,
// and how far each debt and savings goal got. A month without saved data counts as carried over
// from the month before, like the month view shows it, up to the current month.

import { MonthBudget, PriorityKind, allocate, budgetFor, expenseTotal } from './allocate';
import { currentMonth, nextMonth } from './month';

export type SummaryPeriod = { kind: 'month'; month: string } | { kind: 'year'; year: number };

export interface SummaryMonth {
  month: string;
  startBalance: number; // "Übertrag": carried in, not part of the income
  income: number;
  plannedTotal: number;
  debtTotal: number;
  savingsTotal: number;
  endBalance: number;
  plannedCovered: boolean;
  carried: boolean; // not saved: carried over from the month before
}

export interface SummaryExpense {
  name: string;
  total: number;
  months: number; // in how many months the position appears
}

export interface SummaryPriority {
  kind: PriorityKind;
  name: string;
  startAmount: number; // open debt / remaining target when it first appears in the period
  paid: number;
  remaining: number; // after its last month in the period
}

export interface Summary {
  period: SummaryPeriod;
  months: SummaryMonth[];
  startBalance: number; // carry-over into the first month: what the period starts with
  income: number;
  plannedTotal: number;
  debtTotal: number;
  savingsTotal: number;
  endBalance: number;
  remainingDebt: number;
  uncoveredMonths: string[];
  expenses: SummaryExpense[];
  priorities: SummaryPriority[];
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

// First and last month (YYYY-MM) the period covers
export function periodRange(period: SummaryPeriod): { from: string; to: string } {
  if (period.kind === 'month') return { from: period.month, to: period.month };
  return { from: `${period.year}-01`, to: `${period.year}-12` };
}

export function periodLabel(period: SummaryPeriod): string {
  if (period.kind === 'year') return String(period.year);
  const [year, m] = period.month.split('-').map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString('de-CH', { month: 'long', year: 'numeric' });
}

export function monthName(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString('de-CH', { month: 'long' });
}

// Positions are matched by name (and kind for priorities), so renaming one starts a new line
const label = (name: string) => name.trim() || 'Ohne Namen';

// The months of the period as the month view shows them. `budgets` are the saved months with
// their carry-over resolved (resolveCarry), including the ones before the period.
function periodMonths(period: SummaryPeriod, budgets: MonthBudget[], today: string): { budget: MonthBudget; carried: boolean }[] {
  const { from, to } = periodRange(period);
  const result: { budget: MonthBudget; carried: boolean }[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) {
    const saved = budgets.find((b) => b.month === month);
    if (saved) {
      result.push({ budget: saved, carried: false });
      continue;
    }
    // Later months of a year have not happened yet; a single month is shown as the month view has it
    if (period.kind === 'year' && month > today) continue;
    const carried = budgetFor(month, budgets);
    if (carried) result.push({ budget: carried, carried: true });
  }
  return result;
}

export function summarize(period: SummaryPeriod, budgets: MonthBudget[], today = currentMonth()): Summary {
  const inPeriod = periodMonths(period, budgets, today);

  const expenses = new Map<string, SummaryExpense>();
  const priorities = new Map<string, SummaryPriority>();

  const months = inPeriod.map(({ budget, carried }) => {
    const result = allocate(budget);
    for (const expense of budget.expenses) {
      const name = label(expense.name);
      const entry = expenses.get(name) ?? { name, total: 0, months: 0 };
      entry.total += expenseTotal(expense);
      entry.months += 1;
      expenses.set(name, entry);
    }
    for (const payment of result.priorities) {
      const name = label(payment.name);
      const key = `${payment.kind}/${name}`;
      const entry = priorities.get(key) ?? { kind: payment.kind, name, startAmount: payment.amount, paid: 0, remaining: 0 };
      entry.paid += payment.payment;
      entry.remaining = payment.remaining;
      priorities.set(key, entry);
    }
    return {
      month: budget.month,
      startBalance: budget.startBalance,
      income: result.incomeTotal,
      plannedTotal: result.plannedTotal,
      debtTotal: result.debtTotal,
      savingsTotal: result.savingsTotal,
      endBalance: result.endBalance,
      plannedCovered: result.plannedCovered,
      carried,
    };
  });

  const summaryPriorities = [...priorities.values()];
  return {
    period,
    months,
    startBalance: months[0]?.startBalance ?? 0,
    income: sum(months.map((m) => m.income)),
    plannedTotal: sum(months.map((m) => m.plannedTotal)),
    debtTotal: sum(months.map((m) => m.debtTotal)),
    savingsTotal: sum(months.map((m) => m.savingsTotal)),
    endBalance: months.at(-1)?.endBalance ?? 0,
    remainingDebt: sum(summaryPriorities.filter((p) => p.kind === 'debt').map((p) => p.remaining)),
    uncoveredMonths: months.filter((m) => !m.plannedCovered).map((m) => m.month),
    expenses: [...expenses.values()].sort((a, b) => b.total - a.total),
    priorities: summaryPriorities,
  };
}
