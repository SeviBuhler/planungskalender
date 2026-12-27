// Todos as plain data: what shows on which day, what counts as overdue and when a repeating todo
// is due next. No Angular here, so every rule can be tested on its own.
import { Recurrence, isSameDay, startOfDay } from '../calendar/calendar-layout';
import { nthStart } from '../calendar/recurrence';

export interface Todo {
  id: string;
  title: string;
  note: string | null;
  due: Date | null; // null = "Irgendwann"; all-day todos: midnight of the day
  allDay: boolean; // false = due at a time
  ownerId: string;
  householdId: string | null;
  assigneeId: string | null; // null = anyone
  alternate: boolean; // repeating: the members take turns
  recurrence: Recurrence | null;
  reminderMinutes: number | null;
  doneAt: Date | null;
  doneBy: string | null;
  locked?: boolean; // encrypted with a household key this account does not have yet
}

export type TodoInput = Omit<Todo, 'id' | 'ownerId' | 'doneAt' | 'doneBy' | 'locked'>;

// Open and due before the start of today
export function isOverdue(todo: Todo, now: Date = new Date()): boolean {
  return !todo.doneAt && todo.due !== null && todo.due < startOfDay(now);
}

// Whole days a todo is overdue: "seit 4 Tagen"
export function daysOverdue(todo: Todo, now: Date = new Date()): number {
  if (!todo.due) return 0;
  return Math.round((startOfDay(now).getTime() - startOfDay(todo.due).getTime()) / 86_400_000);
}

// Todos due on a day, open ones first, then by time, then by title
export function todosOnDay(todos: Todo[], day: Date): Todo[] {
  return sortTodos(todos.filter((t) => t.due !== null && isSameDay(t.due, day)));
}

export function sortTodos(todos: Todo[]): Todo[] {
  return [...todos].sort(
    (a, b) =>
      Number(a.doneAt !== null) - Number(b.doneAt !== null) ||
      Number(!a.allDay) - Number(!b.allDay) ||
      (a.due?.getTime() ?? 0) - (b.due?.getTime() ?? 0) ||
      a.title.localeCompare(b.title, 'de-CH')
  );
}

export interface DayCount {
  open: number; // open todos due that day (today: plus the overdue ones)
  late: boolean; // one of them is overdue
  done: number;
}

// The badge of a day: overdue todos show on their own day and on today, so nothing slips away
export function dayCount(todos: Todo[], day: Date, now: Date = new Date()): DayCount {
  const onDay = todosOnDay(todos, day);
  const open = onDay.filter((t) => !t.doneAt);
  const late = isSameDay(day, now) ? todos.filter((t) => isOverdue(t, now)) : [];
  return {
    open: open.length + late.length,
    late: late.length > 0 || open.some((t) => isOverdue(t, now)),
    done: onDay.length - open.length,
  };
}

// Next due date after the todo is done: the next step of its rhythm that lies after today, so a
// weekly chore done late does not pile up. Keeps the time of day.
export function nextDue(todo: Todo, now: Date = new Date()): Date | null {
  if (!todo.recurrence || !todo.due) return null;
  const today = startOfDay(now);
  for (let n = 1; n < 10_000; n++) {
    const next = nthStart(todo.due, todo.recurrence, n);
    if (startOfDay(next) > today) return next;
  }
  return null;
}

// Taking turns: the member after the current one (by the order given), back to the first
export function nextAssignee(todo: Todo, memberIds: string[]): string | null {
  if (!todo.alternate || memberIds.length === 0) return todo.assigneeId;
  const i = todo.assigneeId ? memberIds.indexOf(todo.assigneeId) : -1;
  return memberIds[(i + 1) % memberIds.length];
}

// Sheet sections for a day: overdue (only when the day is today), that day, and undated
export function sheetSections(todos: Todo[], day: Date, now: Date = new Date()) {
  const today = isSameDay(day, now);
  return {
    overdue: today ? sortTodos(todos.filter((t) => isOverdue(t, now))) : [],
    day: todosOnDay(todos, day),
    someday: sortTodos(todos.filter((t) => t.due === null && (!t.doneAt || t.doneAt >= startOfDay(now)))),
  };
}

