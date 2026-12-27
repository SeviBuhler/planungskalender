import { Todo, dayCount, daysOverdue, isOverdue, nextAssignee, nextDue, sheetSections, todosOnDay } from './todo';

const NOW = new Date(2026, 11, 26, 10, 0); // Saturday

function todo(changes: Partial<Todo> = {}): Todo {
  return {
    id: Math.random().toString(36),
    title: 'Todo',
    note: null,
    due: new Date(2026, 11, 26),
    allDay: true,
    ownerId: 'a',
    householdId: null,
    assigneeId: null,
    alternate: false,
    recurrence: null,
    reminderMinutes: null,
    doneAt: null,
    doneBy: null,
    ...changes,
  };
}

describe('todos', () => {
  it('counts a todo as overdue from the day after it was due, until it is done', () => {
    expect(isOverdue(todo(), NOW)).toBe(false);
    expect(isOverdue(todo({ due: new Date(2026, 11, 25, 23, 0), allDay: false }), NOW)).toBe(true);
    expect(isOverdue(todo({ due: new Date(2026, 11, 22), doneAt: NOW }), NOW)).toBe(false);
    expect(isOverdue(todo({ due: null }), NOW)).toBe(false);
    expect(daysOverdue(todo({ due: new Date(2026, 11, 22) }), NOW)).toBe(4);
  });

  it('lists the todos of a day open first, then those with a time, then by title', () => {
    const list = [
      todo({ title: 'B' }),
      todo({ title: 'Erledigt', doneAt: NOW }),
      todo({ title: 'Um 8', due: new Date(2026, 11, 26, 8), allDay: false }),
      todo({ title: 'A' }),
      todo({ title: 'Morgen', due: new Date(2026, 11, 27) }),
    ];
    expect(todosOnDay(list, NOW).map((t) => t.title)).toEqual(['A', 'B', 'Um 8', 'Erledigt']);
  });

  it('shows overdue todos on their own day and on today, in red', () => {
    const list = [todo({ due: new Date(2026, 11, 22) }), todo(), todo({ doneAt: NOW })];
    expect(dayCount(list, NOW, NOW)).toEqual({ open: 2, late: true, done: 1 });
    expect(dayCount(list, new Date(2026, 11, 22), NOW)).toEqual({ open: 1, late: true, done: 0 });
    expect(dayCount(list, new Date(2026, 11, 27), NOW)).toEqual({ open: 0, late: false, done: 0 });
  });

  it('puts overdue todos in the sheet of today only, and undated ones on every day until done before today', () => {
    const late = todo({ title: 'Steuern', due: new Date(2026, 11, 22) });
    const someday = todo({ title: 'Keller', due: null });
    const doneYesterday = todo({ title: 'Alt', due: null, doneAt: new Date(2026, 11, 25, 20) });
    const doneToday = todo({ title: 'Neu', due: null, doneAt: new Date(2026, 11, 26, 9) });
    const today = sheetSections([late, someday, doneYesterday, doneToday], NOW, NOW);
    expect(today.overdue.map((t) => t.title)).toEqual(['Steuern']);
    expect(today.someday.map((t) => t.title)).toEqual(['Keller', 'Neu']);
    expect(sheetSections([late], new Date(2026, 11, 28), NOW).overdue).toEqual([]);
  });

  it('makes a repeating todo due next after today, keeping its rhythm and time', () => {
    const weekly = todo({ due: new Date(2026, 11, 19, 7, 30), allDay: false, recurrence: 'weekly' });
    expect(nextDue(weekly, NOW)).toEqual(new Date(2027, 0, 2, 7, 30));
    expect(nextDue(todo({ recurrence: 'daily' }), NOW)).toEqual(new Date(2026, 11, 27));
    expect(nextDue(todo({ due: new Date(2026, 0, 31), recurrence: 'monthly' }), new Date(2026, 1, 1))).toEqual(new Date(2026, 1, 28));
    expect(nextDue(todo(), NOW)).toBeNull();
  });

  it('hands a todo taken in turns to the next member', () => {
    const members = ['a', 'b'];
    expect(nextAssignee(todo({ alternate: true, assigneeId: 'a' }), members)).toBe('b');
    expect(nextAssignee(todo({ alternate: true, assigneeId: 'b' }), members)).toBe('a');
    expect(nextAssignee(todo({ alternate: true, assigneeId: 'gone' }), members)).toBe('a');
    expect(nextAssignee(todo({ assigneeId: 'b' }), members)).toBe('b');
  });
});
