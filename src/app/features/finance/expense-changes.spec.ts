import { MonthBudget, PlannedExpense } from './allocate';
import { applyChanges, monthlyChanges } from './expense-changes';

const e = (name: string, amountPerUnit: number, extra: Partial<PlannedExpense> = {}): PlannedExpense => ({ name, amountPerUnit, quantity: 1, ...extra });
const month = (expenses: PlannedExpense[]): MonthBudget => ({ month: '2026-12', startBalance: 0, carryOverride: null, incomes: [], expenses, priorities: [] });

describe('expense changes', () => {
  const opened = [e('Miete', 1400), e('Handy', 30), e('Velo', 300, { oneTime: true })];

  it('finds changed, added, removed and switched monthly expenses only', () => {
    expect(monthlyChanges(opened, [0, 1, 2], opened)).toEqual([]);
    // Velo is one-time: its change stays in its month
    expect(monthlyChanges(opened, [0, 1, 2], [opened[0], opened[1], e('Velo', 350, { oneTime: true })])).toEqual([]);
    expect(monthlyChanges(opened, [0, 1, 2, -1], [e('Miete', 1450), opened[1], opened[2], e('Streaming', 15)])).toEqual([
      { before: opened[0], after: e('Miete', 1450) },
      { before: null, after: e('Streaming', 15) },
    ]);
    // Handy removed, a new row without a name does not count yet
    expect(monthlyChanges(opened, [0, 2, -1], [opened[0], opened[2], e('', 0)])).toEqual([{ before: opened[1], after: null }]);
    // Monthly becomes one-time: no longer in the later months; one-time becomes monthly: added
    expect(monthlyChanges(opened, [0, 1, 2], [opened[0], e('Handy', 30, { oneTime: true }), e('Velo', 300)])).toEqual([
      { before: opened[1], after: null },
      { before: null, after: e('Velo', 300) },
    ]);
  });

  it('applies the changes by name and keeps what the later month has of its own', () => {
    const later = month([e('Miete', 1400, { note: 'Dauerauftrag' }), e('handy ', 25), e('Zahnarzt', 200, { oneTime: true }), e('Handy', 30)]);
    const result = applyChanges(later, [
      { before: e('Miete', 1400), after: e('Miete neu', 1450) },
      { before: e('Handy', 30), after: null },
      { before: null, after: e('Streaming', 15, { oneTime: undefined }) },
      { before: e('Gym', 60), after: e('Gym', 70) }, // not in that month: left out
    ]);
    // Handy has its own amount there (25, not 30): it stays
    expect(result?.expenses).toEqual([e('Miete neu', 1450, { note: 'Dauerauftrag' }), e('handy ', 25), e('Zahnarzt', 200, { oneTime: true }), { name: 'Streaming', amountPerUnit: 15, quantity: 1 }]);
    expect(later.expenses).toHaveLength(4); // not changed in place
  });

  it('returns null when the later month already has it so', () => {
    const later = month([e('Miete', 1450), e('Streaming', 15)]);
    // Changed there by hand already: found by name, nothing left to change
    expect(applyChanges(later, [{ before: e('Miete', 1400), after: e('Miete', 1450) }])).toBeNull();
    expect(applyChanges(month([e('Miete', 1450)]), [{ before: e('Miete', 1450), after: e('Miete', 1450) }])).toBeNull();
    expect(applyChanges(later, [{ before: null, after: e('Streaming', 15) }])).toBeNull();
    expect(applyChanges(later, [{ before: e('Gym', 60), after: null }])).toBeNull();
  });

  it('changes the matching one of two expenses with the same name', () => {
    const later = month([e('Krankenkasse', 380), e('Krankenkasse', 290)]);
    const result = applyChanges(later, [{ before: e('Krankenkasse', 290), after: e('Krankenkasse', 300) }]);
    expect(result?.expenses).toEqual([e('Krankenkasse', 380), e('Krankenkasse', 300)]);
    expect(applyChanges(later, [{ before: e('Krankenkasse', 290), after: null }])?.expenses).toEqual([e('Krankenkasse', 380)]);
  });
});
