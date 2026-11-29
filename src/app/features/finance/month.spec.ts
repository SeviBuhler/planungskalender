import { currentMonth, nextMonth, previousMonth, shiftMonth } from './month';

describe('month helpers', () => {
  it('moves across year boundaries', () => {
    expect(nextMonth('2026-12')).toBe('2027-01');
    expect(previousMonth('2027-01')).toBe('2026-12');
    expect(shiftMonth('2026-11', -13)).toBe('2025-10');
  });

  it('names the current month', () => {
    expect(currentMonth(new Date(2026, 1, 28))).toBe('2026-02');
  });
});
