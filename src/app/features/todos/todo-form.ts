// The todo dialog as plain data: filled from a todo (or a new one) and turned into what the store
// saves. No Angular here, so every rule can be tested on its own.
import { Recurrence } from '../calendar/calendar-layout';
import { dateInput, fromInputs, timeInput } from '../calendar/event-form';
import { Todo, TodoInput } from './todo';

export interface TodoForm {
  original: Todo | null;
  title: string;
  note: string;
  dueDate: string; // '' = "Irgendwann"
  dueTime: string; // '' = during the day, no time
  householdChoice: string; // 'private' or a household id
  who: string; // 'anyone', 'alternate' or a user id
  recurrence: Recurrence | 'none';
  reminder: string; // minutes before, '' = none
}

export function newTodoForm(day: Date | null, householdChoice = 'private'): TodoForm {
  return {
    original: null,
    title: '',
    note: '',
    dueDate: day ? dateInput(day) : '',
    dueTime: '',
    householdChoice,
    who: 'anyone',
    recurrence: 'none',
    reminder: '',
  };
}

export function editTodoForm(todo: Todo): TodoForm {
  return {
    original: todo,
    title: todo.title,
    note: todo.note ?? '',
    dueDate: todo.due ? dateInput(todo.due) : '',
    dueTime: todo.due && !todo.allDay ? timeInput(todo.due) : '',
    householdChoice: todo.householdId ?? 'private',
    who: todo.alternate ? 'alternate' : todo.assigneeId ?? 'anyone',
    recurrence: todo.recurrence ?? 'none',
    reminder: todo.reminderMinutes === null ? '' : String(todo.reminderMinutes),
  };
}

// Changing what has to stay consistent: no date means no repeat and no reminder; a reminder set
// for a time ("15 Minuten vorher") makes no sense without one and the other way round
export function patchTodoForm(form: TodoForm, changes: Partial<TodoForm>): TodoForm {
  const next = { ...form, ...changes };
  if (!next.dueDate) {
    next.dueTime = '';
    next.recurrence = 'none';
    next.reminder = '';
  }
  if ('dueTime' in changes && Boolean(changes.dueTime) !== Boolean(form.dueTime)) next.reminder = '';
  if ('householdChoice' in changes && changes.householdChoice !== form.householdChoice) next.who = 'anyone';
  if (next.who === 'alternate' && next.recurrence === 'none') next.who = 'anyone';
  return next;
}

export function todoFormChanged(a: TodoForm, b: TodoForm): boolean {
  const { original: _a, ...restA } = a;
  const { original: _b, ...restB } = b;
  return JSON.stringify(restA) !== JSON.stringify(restB);
}

// The input for the store, or what is missing. Taking turns starts with the user (or the first
// member when the user is not in the household).
export function todoInput(form: TodoForm, userId: string | null, memberIds: string[]): TodoInput | { error: string } {
  const title = form.title.trim();
  if (!title) return { error: 'Bitte einen Titel eingeben.' };
  const householdId = form.householdChoice === 'private' ? null : form.householdChoice;
  const due = form.dueDate ? fromInputs(form.dueDate, form.dueTime || '00:00') : null;
  if (due && isNaN(due.getTime())) return { error: 'Das Datum ist ungültig.' };
  const recurrence = due && form.recurrence !== 'none' ? form.recurrence : null;
  const alternate = householdId !== null && recurrence !== null && form.who === 'alternate';
  let assigneeId: string | null = null;
  if (householdId && alternate) {
    assigneeId = form.original?.alternate && form.original.assigneeId && memberIds.includes(form.original.assigneeId)
      ? form.original.assigneeId
      : userId && memberIds.includes(userId) ? userId : memberIds[0] ?? null;
  } else if (householdId && form.who !== 'anyone' && memberIds.includes(form.who)) {
    assigneeId = form.who;
  }
  return {
    title,
    note: form.note.trim() || null,
    due,
    allDay: !form.dueTime,
    householdId,
    assigneeId,
    alternate,
    recurrence,
    reminderMinutes: due && form.reminder !== '' ? Number(form.reminder) : null,
  };
}
