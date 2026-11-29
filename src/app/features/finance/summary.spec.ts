import { MonthBudget, carryOver } from './allocate';
import { summarize } from './summary';
import { summarySheets, summaryTables } from './summary-export';

const OCTOBER: MonthBudget = {
  month: '2026-10',
  startBalance: 200,
  carryOverride: 200,
  incomes: [{ name: 'Lohn', amount: 3000 }],
  expenses: [
    { name: 'Miete', amountPerUnit: 1400, quantity: 1 },
    { name: 'Einkauf', amountPerUnit: 100, quantity: 4 },
  ],
  priorities: [
    { kind: 'debt', name: 'Kreditkarte', amount: 1500, desiredRate: 1000 },
    { kind: 'saving', name: 'Ferien', amount: 2000, desiredRate: 300 },
  ],
};
const NOVEMBER: MonthBudget = carryOver(OCTOBER);

describe('summarize', () => {
  it('sums up a single month like the month view', () => {
    const summary = summarize({ kind: 'month', month: '2026-10' }, [OCTOBER, NOVEMBER]);

    expect(summary.months.map((m) => m.month)).toEqual(['2026-10']);
    expect(summary.income).toBe(3000);
    expect(summary.plannedTotal).toBe(1800);
    expect(summary.debtTotal).toBe(1000);
    expect(summary.savingsTotal).toBe(300);
    expect(summary.endBalance).toBe(100);
    expect(summary.remainingDebt).toBe(500);
  });

  it('follows debts and savings across the months of a year', () => {
    const summary = summarize({ kind: 'year', year: 2026 }, [NOVEMBER, OCTOBER], '2026-11');

    expect(summary.months.map((m) => m.month)).toEqual(['2026-10', '2026-11']);
    expect(summary.startBalance).toBe(200);
    expect(summary.income).toBe(6000);
    expect(summary.expenses).toEqual([
      { name: 'Miete', total: 2800, months: 2 },
      { name: 'Einkauf', total: 800, months: 2 },
    ]);
    // November: 100 + 3000 - 1800 = 1300 → Kreditkarte 500 (rest), Ferien 300
    expect(summary.priorities).toEqual([
      { kind: 'debt', name: 'Kreditkarte', startAmount: 1500, paid: 1500, remaining: 0 },
      { kind: 'saving', name: 'Ferien', startAmount: 2000, paid: 600, remaining: 1400 },
    ]);
    expect(summary.endBalance).toBe(500);
    expect(summary.remainingDebt).toBe(0);
  });

  it('reports months whose planned expenses are not covered and ignores other years', () => {
    const broke = { ...OCTOBER, month: '2026-12', startBalance: 0, carryOverride: 0, incomes: [{ name: 'Lohn', amount: 1000 }] };
    const summary = summarize({ kind: 'year', year: 2026 }, [broke, { ...OCTOBER, month: '2027-01' }], '2026-12');
    expect(summary.months.map((m) => m.month)).toEqual(['2026-12']);
    expect(summary.uncoveredMonths).toEqual(['2026-12']);
  });

  it('counts unsaved months as carried over, like the month view, up to the current month', () => {
    const summary = summarize({ kind: 'year', year: 2026 }, [OCTOBER], '2026-12');
    expect(summary.months.map((m) => [m.month, m.carried])).toEqual([['2026-10', false], ['2026-11', true], ['2026-12', true]]);
    // November as the month view shows it: carried over from October
    expect(summary.months[1].startBalance).toBe(NOVEMBER.startBalance);
    expect(summary.months[1].endBalance).toBe(summarize({ kind: 'month', month: '2026-11' }, [OCTOBER, NOVEMBER]).endBalance);
    expect(summary.income).toBe(9000);

    // Months after today have not happened yet
    expect(summarize({ kind: 'year', year: 2026 }, [OCTOBER], '2026-11').months.map((m) => m.month)).toEqual(['2026-10', '2026-11']);
    // A single month shows what the month view shows, also in the future
    const january = summarize({ kind: 'month', month: '2027-01' }, [OCTOBER], '2026-11');
    expect(january.months.map((m) => [m.month, m.carried])).toEqual([['2027-01', true]]);
  });

  it('carries the whole year over from a month of the year before', () => {
    const summary = summarize({ kind: 'year', year: 2027 }, [OCTOBER], '2027-03');
    expect(summary.months.map((m) => m.month)).toEqual(['2027-01', '2027-02', '2027-03']);
    expect(summary.months.every((m) => m.carried)).toBe(true);
  });

  it('is empty when no month is saved before or in the period', () => {
    const summary = summarize({ kind: 'month', month: '2026-09' }, [OCTOBER]);
    expect(summary.months).toEqual([]);
    expect(summary.endBalance).toBe(0);
    expect(summarize({ kind: 'year', year: 2026 }, [], '2026-12').months).toEqual([]);
  });
});

describe('summary export', () => {
  it('adds a month table only to the year summary', () => {
    expect(summaryTables(summarize({ kind: 'month', month: '2026-10' }, [OCTOBER])).map((t) => t.title)).toEqual([
      'Übersicht',
      'Ausgaben',
      'Schulden & Sparen',
    ]);
    expect(summaryTables(summarize({ kind: 'year', year: 2026 }, [OCTOBER], '2026-10')).map((t) => t.title)).toContain('Monate');
  });

  it('puts plan and visibility on the first sheet', () => {
    const sheets = summarySheets(summarize({ kind: 'year', year: 2026 }, [OCTOBER, NOVEMBER], '2026-11'), {
      planName: 'Wir',
      visibility: 'Haushalt „Wir zwei“',
    });
    expect(sheets[0].rows.slice(0, 2)).toEqual([
      ['Plan', 'Wir'],
      ['Sichtbar für', 'Haushalt „Wir zwei“'],
    ]);
    // carry-over: first month's, balance: last month's
    expect(sheets[1].rows[0]).toEqual(['Monat', 'Übertrag', 'Einnahmen', 'Ausgaben', 'Sparen/Schulden', 'Saldo']);
    expect(sheets[1].rows.at(-1)).toEqual(['Total', 200, 6000, 3600, 2100, 500]);
  });
});
