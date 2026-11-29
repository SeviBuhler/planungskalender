// Months of the finance plan are written as "YYYY-MM"

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

// The month `by` months before (negative) or after this one
export function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split('-').map(Number);
  return monthKey(new Date(year, m - 1 + by, 1));
}

export function nextMonth(month: string): string {
  return shiftMonth(month, 1);
}

export function previousMonth(month: string): string {
  return shiftMonth(month, -1);
}

export function currentMonth(now: Date = new Date()): string {
  return monthKey(now);
}
