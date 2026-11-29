import { CalendarEvent } from './calendar-layout';
import { editEventForm, extendSeries, formChanged, seriesEndsSoon, newEventForm, patchEventForm, prepareSave, toggleParticipant, withCategory, withRecurrence } from './event-form';

const event = (changes: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', title: 'Zahnarzt', description: null, locked: false,
  start: new Date(2026, 10, 3, 9), end: new Date(2026, 10, 3, 10), allDay: false,
  ownerId: 'me', householdId: null, category: null, seriesId: null, recurrence: null, recurrenceUntil: null,
  reminderMinutes: null, birthYear: null, participants: ['me'], ...changes,
});

describe('event form', () => {
  it('starts a new event of one hour with the user as participant', () => {
    const f = newEventForm(new Date(2026, 10, 3, 9), 'me');
    expect([f.startDate, f.startTime, f.endDate, f.endTime]).toEqual(['2026-11-03', '09:00', '2026-11-03', '10:00']);
    expect(f.participants).toEqual(['me']);
  });

  it('shows the last day of an all-day event as its end', () => {
    const f = editEventForm(event({ allDay: true, start: new Date(2026, 10, 3), end: new Date(2026, 10, 5) }));
    expect(f.endDate).toBe('2026-11-04');
  });

  it('clears the reminder when switching between timed and all-day', () => {
    const f = patchEventForm({ ...newEventForm(new Date(2026, 10, 3, 9), 'me'), reminder: '15' }, { allDay: true });
    expect(f.reminder).toBe('');
  });

  it('moves the end along with the start, keeping the length', () => {
    const f = newEventForm(new Date(2026, 10, 3, 9), 'me'); // 09:00 - 10:00
    const later = patchEventForm(f, { startTime: '14:30' });
    expect([later.endDate, later.endTime]).toEqual(['2026-11-03', '15:30']);
    const nextDay = patchEventForm(later, { startDate: '2026-11-05' });
    expect([nextDay.endDate, nextDay.endTime]).toEqual(['2026-11-05', '15:30']);
    // Late in the evening the end moves to the next day
    const evening = patchEventForm(f, { startTime: '23:30' });
    expect([evening.endDate, evening.endTime]).toEqual(['2026-11-04', '00:30']);
  });

  it('keeps an end the user gives together with the start', () => {
    const f = patchEventForm(newEventForm(new Date(2026, 10, 3, 9), 'me'), { startTime: '11:00', endTime: '11:15' });
    expect([f.endDate, f.endTime]).toEqual(['2026-11-03', '11:15']);
  });

  it('keeps the end when the start is cleared or the end lies before the start', () => {
    const f = newEventForm(new Date(2026, 10, 3, 9), 'me');
    expect(patchEventForm(f, { startDate: '' }).endDate).toBe('2026-11-03');
    const broken = { ...f, endDate: '2026-11-02' };
    expect(patchEventForm(broken, { startTime: '12:00' }).endDate).toBe('2026-11-02');
  });

  it('moves the end of an all-day event by whole days', () => {
    const f = editEventForm(event({ allDay: true, start: new Date(2026, 10, 3), end: new Date(2026, 10, 5) })); // 3. - 4.
    const moved = patchEventForm(f, { startDate: '2026-11-10' });
    expect([moved.startDate, moved.endDate]).toEqual(['2026-11-10', '2026-11-11']);
  });

  it('keeps whole days when an all-day event moves across the change to summer time', () => {
    const f = editEventForm(event({ allDay: true, start: new Date(2026, 2, 28), end: new Date(2026, 2, 31) })); // 28. - 30. March
    const moved = patchEventForm(f, { startDate: '2026-04-05' });
    expect([moved.endDate, moved.endTime]).toEqual(['2026-04-07', '00:00']);
  });

  it('keeps the clock times when a timed event moves across the change to summer time', () => {
    const f = patchEventForm(newEventForm(new Date(2026, 2, 28, 22), 'me'), { endDate: '2026-03-29', endTime: '02:00' }); // 22:00 - 02:00
    const moved = patchEventForm(f, { startDate: '2026-03-29' });
    expect([moved.endDate, moved.endTime]).toEqual(['2026-03-30', '02:00']);
  });

  it('does not count a participant removed and added again as a change', () => {
    const opened = { ...newEventForm(new Date(2026, 10, 3, 9), 'me'), householdChoice: 'h1', participants: ['me', 'u2'] };
    const again = toggleParticipant(toggleParticipant(opened, 'u2', 'me'), 'u2', 'me');
    expect(formChanged(again, opened)).toBe(false);
  });

  it('knows whether the user changed the form', () => {
    const opened = newEventForm(new Date(2026, 10, 3, 9), 'me');
    expect(formChanged(opened, opened)).toBe(false);
    expect(formChanged(patchEventForm(opened, { title: 'Kino' }), opened)).toBe(true);
    expect(formChanged(patchEventForm(patchEventForm(opened, { title: 'Kino' }), { title: '' }), opened)).toBe(false);
    expect(formChanged(toggleParticipant({ ...opened, householdChoice: 'h1' }, 'u2', 'me'), opened)).toBe(true);
  });

  it('makes a new birthday all-day and yearly', () => {
    const f = withCategory(newEventForm(new Date(2026, 10, 3, 9), 'me'), 'birthday');
    expect([f.allDay, f.recurrence, f.recurrenceUntil]).toEqual([true, 'yearly', '2076-11-03']);
  });

  it('proposes an end for a new repetition', () => {
    expect(withRecurrence(newEventForm(new Date(2026, 10, 3, 9), 'me'), 'daily').recurrenceUntil).toBe('2027-02-03');
  });

  it('lets only the creator change participants, and the creator always stays', () => {
    const own = { ...newEventForm(new Date(2026, 10, 3, 9), 'me'), householdChoice: 'h1' };
    expect(toggleParticipant(own, 'u2', 'me').participants).toEqual(['me', 'u2']);
    expect(toggleParticipant(own, 'me', 'me')).toBe(own);
    const other = editEventForm(event({ ownerId: 'u2', householdId: 'h1', participants: ['u2'] }));
    expect(toggleParticipant(other, 'me', 'me')).toBe(other);
  });

  it('refuses a form without title or with the end before the start', () => {
    const f = newEventForm(new Date(2026, 10, 3, 9), 'me');
    expect(prepareSave(f, 'me', new Set())).toEqual({ error: 'Bitte einen Titel eingeben' });
    expect(prepareSave({ ...f, title: 'X', endTime: '08:00' }, 'me', new Set())).toEqual({ error: 'Das Ende liegt vor dem Beginn' });
  });

  it('creates a new event and drops participants who are not members', () => {
    const f = { ...newEventForm(new Date(2026, 10, 3, 9), 'me'), title: ' Kino ', householdChoice: 'h1', participants: ['me', 'u2', 'gone'] };
    const save = prepareSave(f, 'me', new Set(['me', 'u2']));
    expect(save).toMatchObject({ kind: 'replace', remove: null });
    if (!('kind' in save) || save.kind !== 'replace') throw new Error('expected replace');
    expect(save.inputs).toHaveLength(1);
    expect(save.inputs[0]).toMatchObject({ title: 'Kino', householdId: 'h1', participants: ['me', 'u2'] });
  });

  it('changes a single event in place', () => {
    const save = prepareSave({ ...editEventForm(event()), title: 'Zahnarzt neu' }, 'me', new Set());
    expect(save).toMatchObject({ kind: 'update', id: 'e1', input: { title: 'Zahnarzt neu', seriesId: null } });
  });

  it('replaces the following occurrences of a series', () => {
    const occurrence = event({ seriesId: 's1', recurrence: 'weekly', recurrenceUntil: '2026-11-24' });
    const save = prepareSave({ ...editEventForm(occurrence), scope: 'following' }, 'me', new Set());
    expect(save).toMatchObject({ kind: 'replace', remove: { seriesId: 's1', from: occurrence.start } });
    if (!('kind' in save) || save.kind !== 'replace') throw new Error('expected replace');
    expect(save.inputs.map((i) => i.start.getDate())).toEqual([3, 10, 17, 24]);
    expect(save.inputs.every((i) => i.seriesId === 's1')).toBe(true);
  });

  it('refuses a repetition that ends before it starts', () => {
    const f = { ...newEventForm(new Date(2026, 10, 3, 9), 'me'), title: 'Yoga', recurrence: 'weekly' as const, recurrenceUntil: '2026-11-01' };
    expect(prepareSave(f, 'me', new Set())).toEqual({ error: 'Das Wiederholungsende liegt vor dem Beginn' });
  });

  it('checks the birth year', () => {
    const f = { ...withCategory(newEventForm(new Date(2026, 10, 3, 9), 'me'), 'birthday'), title: 'Dana', birthYear: '1800' };
    expect(prepareSave(f, 'me', new Set())).toEqual({ error: 'Bitte ein gültiges Geburtsjahr eingeben, z.B. 1996' });
  });

  it('keeps the participants of an event the user did not create', () => {
    const shared = editEventForm(event({ ownerId: 'u2', householdId: 'h1', participants: ['u2', 'me'] }));
    const save = prepareSave({ ...shared, title: 'Kino neu' }, 'me', new Set(['me', 'u2']));
    if (!('kind' in save) || save.kind !== 'update') throw new Error('expected update');
    expect('participants' in save.input).toBe(false);
  });

  it('keeps an end of the repetition that is already set', () => {
    const f = { ...newEventForm(new Date(2026, 10, 3, 9), 'me'), recurrenceUntil: '2026-12-24' };
    expect(withRecurrence(f, 'weekly').recurrenceUntil).toBe('2026-12-24');
  });

  it('only sets the category when an existing event becomes a birthday', () => {
    const f = withCategory(editEventForm(event()), 'birthday');
    expect([f.category, f.allDay, f.recurrence]).toEqual(['birthday', false, 'none']);
  });

  it('says shortly before that a series ends', () => {
    const today = new Date(2026, 10, 1);
    const series = (until: string) => editEventForm(event({ seriesId: 's1', recurrence: 'weekly', recurrenceUntil: until }));
    expect(seriesEndsSoon(series('2026-11-24'), today)).toEqual(new Date(2026, 10, 24));
    expect(seriesEndsSoon(series('2026-11-01'), today)).toEqual(new Date(2026, 10, 1)); // ends today
    expect(seriesEndsSoon(series('2027-01-15'), today)).toBeNull(); // still far away
    expect(seriesEndsSoon(series('2026-10-31'), today)).toBeNull(); // already over
    expect(seriesEndsSoon(editEventForm(event()), today)).toBeNull(); // no series
    // An imported series with a rule the app does not know can't be extended, so no hint
    expect(seriesEndsSoon(editEventForm(event({ seriesId: 's1', recurrence: null, recurrenceUntil: '2026-11-24' })), today)).toBeNull();
    expect(seriesEndsSoon(newEventForm(new Date(2026, 10, 3, 9), 'me'), today)).toBeNull();
  });

  it('extends a series from this occurrence for the usual length', () => {
    const occurrence = event({ seriesId: 's1', recurrence: 'weekly', recurrenceUntil: '2026-11-24' });
    const f = patchEventForm(editEventForm(occurrence), extendSeries(editEventForm(occurrence)));
    expect([f.scope, f.recurrence, f.recurrenceUntil]).toEqual(['following', 'weekly', '2027-11-24']);
    const save = prepareSave(f, 'me', new Set());
    if (!('kind' in save) || save.kind !== 'replace') throw new Error('expected replace');
    expect(save.inputs.at(-1)?.start).toEqual(new Date(2027, 10, 23, 9)); // last Tuesday before the new end
    expect(save).toMatchObject({ kind: 'replace', remove: { seriesId: 's1', from: occurrence.start } });
    expect(extendSeries(editEventForm(event()))).toEqual({});
    const leap = event({ start: new Date(2028, 1, 29, 9), end: new Date(2028, 1, 29, 10), seriesId: 's2', recurrence: 'weekly', recurrenceUntil: '2028-02-29' });
    expect(extendSeries(editEventForm(leap)).recurrenceUntil).toBe('2029-02-28');
  });
});
