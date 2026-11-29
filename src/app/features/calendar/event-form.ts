// The event dialog as plain data: filled from an event (or a new one), changed field by field and
// turned into what the store saves. No Angular here, so every rule can be tested on its own.
import { CalendarEvent, Category, Recurrence, addDays, startOfDay } from './calendar-layout';
import { EventInput, EventRemoval } from './calendar-store';
import { MAX_OCCURRENCES, RECURRENCES, occurrences } from './recurrence';

// A new birthday repeats every year for this long, practically for good
const BIRTHDAY_YEARS = 50;

export interface EventForm {
  original: CalendarEvent | null; // the event being edited
  title: string;
  description: string;
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  householdChoice: string; // 'private' or a household id
  category: Category | '';
  reminder: string; // minutes before the start, '' = none
  recurrence: Recurrence | 'none';
  recurrenceUntil: string;
  scope: 'one' | 'following'; // which occurrences of a series a change applies to
  birthYear: string; // birthdays only, '' = unknown
  participants: string[]; // user ids, always including the creator
}

const pad = (n: number) => String(n).padStart(2, '0');
export const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const timeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function fromInputs(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = (time || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, h, min);
}

// Date and time of the inputs as milliseconds of a clock without summer time; NaN when incomplete
function wallClock(date: string, time: string): number {
  const [y, m, d] = (date || '').split('-').map(Number);
  const [h, min] = (time || '00:00').split(':').map(Number);
  return date ? Date.UTC(y, m - 1, d, h, min) : NaN;
}

// A new event of one hour from `from`
export function newEventForm(from: Date, userId: string | null): EventForm {
  const to = new Date(from.getTime() + 60 * 60 * 1000);
  return {
    original: null,
    title: '',
    description: '',
    allDay: false,
    startDate: dateInput(from),
    startTime: timeInput(from),
    endDate: dateInput(to),
    endTime: timeInput(to),
    householdChoice: 'private',
    category: '',
    reminder: '',
    recurrence: 'none',
    recurrenceUntil: '',
    scope: 'one',
    birthYear: '',
    participants: userId ? [userId] : [],
  };
}

export function editEventForm(event: CalendarEvent): EventForm {
  // All-day events store the day after the last day as end
  const lastDay = event.allDay ? addDays(event.end, -1) : event.end;
  return {
    original: event,
    title: event.title,
    description: event.description ?? '',
    allDay: event.allDay,
    startDate: dateInput(event.start),
    startTime: timeInput(event.start),
    endDate: dateInput(lastDay),
    endTime: timeInput(event.end),
    householdChoice: event.householdId ?? 'private',
    category: event.category ?? '',
    reminder: event.reminderMinutes === null ? '' : String(event.reminderMinutes),
    recurrence: event.recurrence ?? 'none',
    recurrenceUntil: event.recurrenceUntil ?? '',
    scope: 'one',
    birthYear: event.birthYear === null ? '' : String(event.birthYear),
    participants: event.participants ?? [event.ownerId],
  };
}

export function patchEventForm(form: EventForm, changes: Partial<EventForm>): EventForm {
  // The reminder choices differ between timed and all-day events
  if (changes.allDay !== undefined && changes.allDay !== form.allDay) changes = { ...changes, reminder: '' };
  // A new start moves the end along, so the event keeps its length
  const startMoved = (changes.startDate !== undefined && changes.startDate !== form.startDate) || (changes.startTime !== undefined && changes.startTime !== form.startTime);
  if (startMoved && changes.endDate === undefined && changes.endTime === undefined) {
    // Counted on the wall clock (as UTC), so a change to summer time does not cost an hour or a day
    const oldStart = wallClock(form.startDate, form.startTime);
    const oldEnd = wallClock(form.endDate, form.endTime);
    const newStart = wallClock(changes.startDate ?? form.startDate, changes.startTime ?? form.startTime);
    if (!isNaN(oldStart) && !isNaN(oldEnd) && !isNaN(newStart) && oldEnd >= oldStart) {
      const end = new Date(newStart + (oldEnd - oldStart));
      changes = {
        ...changes,
        endDate: `${end.getUTCFullYear()}-${pad(end.getUTCMonth() + 1)}-${pad(end.getUTCDate())}`,
        endTime: `${pad(end.getUTCHours())}:${pad(end.getUTCMinutes())}`,
      };
    }
  }
  return { ...form, ...changes };
}

// Whether the user changed anything since the form was opened
export function formChanged(form: EventForm, opened: EventForm): boolean {
  // The order of the participants does not matter
  const comparable = ({ original: _, ...rest }: EventForm) => JSON.stringify({ ...rest, participants: [...rest.participants].sort() });
  return comparable(form) !== comparable(opened);
}

// A new birthday is all-day and repeats every year
export function withCategory(form: EventForm, category: Category | ''): EventForm {
  if (category !== 'birthday' || form.original) return patchEventForm(form, { category });
  const start = fromInputs(form.startDate, '00:00');
  return patchEventForm(form, {
    category,
    allDay: true,
    endDate: form.startDate,
    recurrence: 'yearly',
    recurrenceUntil: dateInput(new Date(start.getFullYear() + BIRTHDAY_YEARS, start.getMonth(), start.getDate())),
  });
}

// Choosing a repetition proposes an end date that fits it
export function withRecurrence(form: EventForm, recurrence: Recurrence | 'none'): EventForm {
  const rule = RECURRENCES.find((r) => r.id === recurrence);
  let until = form.recurrenceUntil;
  if (rule && !until) {
    const start = fromInputs(form.startDate, '00:00');
    until = dateInput(new Date(start.getFullYear(), start.getMonth() + rule.defaultMonths, start.getDate()));
  }
  return patchEventForm(form, { recurrence, recurrenceUntil: until });
}

// How long before its end a series offers to be extended
const SERIES_END_HINT_DAYS = 30;

// A series ends on its "Bis" date and simply stops there. Shortly before, the form says so.
export function seriesEndsSoon(form: EventForm, today = new Date()): Date | null {
  // Only series the app can extend; imported ones with a rule of their own have no recurrence
  const until = form.original?.seriesId && RECURRENCES.some((r) => r.id === form.original?.recurrence) && form.original.recurrenceUntil;
  if (!until) return null;
  const end = fromInputs(until, '00:00');
  const days = (end.getTime() - startOfDay(today).getTime()) / 86_400_000;
  return days >= 0 && days <= SERIES_END_HINT_DAYS ? end : null;
}

// 31 January + 1 month is 28 February, not 3 March
function addMonthsClamped(date: Date, months: number): Date {
  const lastDay = new Date(date.getFullYear(), date.getMonth() + months + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + months, Math.min(date.getDate(), lastDay));
}

// "Verlängern": this and the following occurrences again for the usual length of the repetition
export function extendSeries(form: EventForm): Partial<EventForm> {
  const rule = RECURRENCES.find((r) => r.id === form.original?.recurrence);
  const until = form.original?.recurrenceUntil;
  if (!rule || !until) return {};
  const end = fromInputs(until, '00:00');
  return {
    scope: 'following',
    recurrence: rule.id,
    recurrenceUntil: dateInput(addMonthsClamped(end, rule.defaultMonths)),
  };
}

// Recurrence can be set for new events, single events and "this and following"
export function showsRecurrence(form: EventForm): boolean {
  return !form.original?.seriesId || form.scope === 'following';
}

// The creator of the event in the form; for a new event that is the user
export function formCreator(form: EventForm, userId: string | null): string | null {
  return form.original?.ownerId ?? userId;
}

export function canEditParticipants(form: EventForm, userId: string | null): boolean {
  return formCreator(form, userId) === userId;
}

export function toggleParticipant(form: EventForm, id: string, userId: string | null): EventForm {
  if (id === formCreator(form, userId) || !canEditParticipants(form, userId)) return form;
  const participants = form.participants.includes(id) ? form.participants.filter((p) => p !== id) : [...form.participants, id];
  return patchEventForm(form, { participants });
}

// What saving the form does: change one event in place, or swap old events for new ones in one step
export type EventSave =
  | { kind: 'update'; id: string; input: EventInput }
  | { kind: 'replace'; remove: EventRemoval | null; inputs: EventInput[] };

// Checks the form and builds the save; `memberIds` are the members of the chosen household
export function prepareSave(form: EventForm, userId: string | null, memberIds: Set<string>): { error: string } | EventSave {
  const f = form;
  if (!f.title.trim()) return { error: 'Bitte einen Titel eingeben' };
  const start = f.allDay ? fromInputs(f.startDate, '00:00') : fromInputs(f.startDate, f.startTime);
  const end = f.allDay ? addDays(fromInputs(f.endDate, '00:00'), 1) : fromInputs(f.endDate, f.endTime);
  if (end < start) return { error: 'Das Ende liegt vor dem Beginn' };
  const birthYear = f.category === 'birthday' && String(f.birthYear).trim() ? Number(f.birthYear) : null;
  if (birthYear !== null && !(Number.isInteger(birthYear) && birthYear >= 1900 && birthYear <= start.getFullYear())) {
    return { error: 'Bitte ein gültiges Geburtsjahr eingeben, z.B. 1996' };
  }
  const base = {
    title: f.title.trim(),
    description: f.description.trim() || null,
    allDay: f.allDay,
    householdId: f.householdChoice === 'private' ? null : f.householdChoice,
    category: f.category || null,
    reminderMinutes: f.reminder === '' ? null : Number(f.reminder),
    birthYear,
  };
  const original = f.original;
  // Participants count only in a household; members who left are dropped
  const creator = formCreator(f, userId);
  const participants = f.participants.filter((id) => id === creator || memberIds.has(id));
  const repeat = showsRecurrence(f) && f.recurrence !== 'none' ? f.recurrence : null;

  // A single change keeps the occurrence in its series; everything else rebuilds the events
  if (original && (original.seriesId ? f.scope !== 'following' : repeat === null)) {
    return {
      kind: 'update',
      id: original.id,
      input: {
        ...base, start, end,
        seriesId: original.seriesId, recurrence: original.recurrence, recurrenceUntil: original.recurrenceUntil,
        // Only the creator changes participants
        ...(canEditParticipants(f, userId) ? { participants } : {}),
      },
    };
  }

  // Old and new events are swapped in one step, so a failed save loses nothing
  const remove: EventRemoval | null = original?.seriesId ? { seriesId: original.seriesId, from: original.start } : original ? { id: original.id } : null;
  if (!repeat) {
    return { kind: 'replace', remove, inputs: [{ ...base, start, end, seriesId: null, recurrence: null, recurrenceUntil: null, participants }] };
  }
  if (!f.recurrenceUntil || fromInputs(f.recurrenceUntil, '00:00') < startOfDay(start)) {
    return { error: 'Das Wiederholungsende liegt vor dem Beginn' };
  }
  const list = occurrences(start, end, repeat, fromInputs(f.recurrenceUntil, '00:00'));
  if (!list) return { error: `Höchstens ${MAX_OCCURRENCES} Wiederholungen möglich` };
  const seriesId = original?.seriesId ?? crypto.randomUUID();
  return {
    kind: 'replace',
    remove,
    inputs: list.map((o) => ({ ...base, ...o, seriesId, recurrence: repeat, recurrenceUntil: f.recurrenceUntil, participants })),
  };
}
