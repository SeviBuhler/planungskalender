import { Todo } from './todo';
import { editTodoForm, newTodoForm, patchTodoForm, todoFormChanged, todoInput } from './todo-form';

const DAY = new Date(2026, 11, 26);

describe('todo form', () => {
  it('needs only a title; without date it is undated and has no repeat or reminder', () => {
    expect(todoInput(newTodoForm(DAY), 'a', [])).toEqual({ error: 'Bitte einen Titel eingeben.' });
    const form = patchTodoForm({ ...newTodoForm(DAY), title: ' Müll ', recurrence: 'weekly', reminder: '-540' }, { dueDate: '' });
    expect(form.recurrence).toBe('none');
    expect(todoInput(form, 'a', [])).toEqual({
      title: 'Müll', note: null, due: null, allDay: true, householdId: null, assigneeId: null, alternate: false, recurrence: null, reminderMinutes: null,
    });
  });

  it('saves a time, a person of the household and a reminder', () => {
    const form = { ...newTodoForm(DAY, 'h1'), title: 'Paket', dueTime: '11:00', who: 'b', reminder: '15' };
    expect(todoInput(form, 'a', ['a', 'b'])).toMatchObject({
      due: new Date(2026, 11, 26, 11), allDay: false, householdId: 'h1', assigneeId: 'b', reminderMinutes: 15,
    });
    // Someone no longer in the household: anyone
    expect(todoInput({ ...form, who: 'gone' }, 'a', ['a', 'b'])).toMatchObject({ assigneeId: null });
  });

  it('takes turns only for repeating household todos and starts with the user', () => {
    const form = patchTodoForm({ ...newTodoForm(DAY, 'h1'), title: 'Müll', recurrence: 'weekly' }, { who: 'alternate' });
    expect(todoInput(form, 'b', ['a', 'b'])).toMatchObject({ alternate: true, assigneeId: 'b', recurrence: 'weekly' });
    expect(patchTodoForm(form, { recurrence: 'none' }).who).toBe('anyone');
    expect(patchTodoForm(form, { householdChoice: 'private' }).who).toBe('anyone');
  });

  it('drops the reminder when switching between a time and the whole day', () => {
    const form = { ...newTodoForm(DAY), reminder: '-540' };
    expect(patchTodoForm(form, { dueTime: '10:00' }).reminder).toBe('');
    expect(patchTodoForm({ ...form, dueTime: '10:00', reminder: '15' }, { dueTime: '11:00' }).reminder).toBe('15');
  });

  it('fills the form from a todo and notices changes', () => {
    const todo: Todo = {
      id: '1', title: 'Müll', note: 'Karton auch', due: new Date(2026, 11, 26, 7, 30), allDay: false, ownerId: 'a', householdId: 'h1',
      assigneeId: 'b', alternate: true, recurrence: 'weekly', reminderMinutes: 15, doneAt: null, doneBy: null,
    };
    const form = editTodoForm(todo);
    expect(form).toMatchObject({ dueDate: '2026-12-26', dueTime: '07:30', householdChoice: 'h1', who: 'alternate', reminder: '15' });
    expect(todoFormChanged(form, editTodoForm(todo))).toBe(false);
    expect(todoFormChanged(patchTodoForm(form, { title: 'Abfall' }), form)).toBe(true);
    // Editing keeps whose turn it is
    expect(todoInput(form, 'a', ['a', 'b'])).toMatchObject({ assigneeId: 'b' });
  });
});
