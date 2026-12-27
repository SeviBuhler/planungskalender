import { Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Category, Recurrence } from '../../features/calendar/calendar-layout';
import { EventForm, canEditParticipants, extendSeries, formCreator, fromInputs, seriesEndsSoon, showsRecurrence } from '../../features/calendar/event-form';
import { ALL_DAY_REMINDERS, CATEGORIES, RECURRENCES, REMINDERS } from '../../features/calendar/recurrence';
import { HouseholdMember } from '../../features/households/household-store';
import { Select, SelectOption } from '../../components/select/select';
import { BirthdayIcon } from '../../components/birthday-icon/birthday-icon';
import { KindSwitch } from './kind-switch';

const SCOPE_OPTIONS: SelectOption[] = [
  { value: 'one', label: 'Nur diesen Termin' },
  { value: 'following', label: 'Diesen und alle folgenden' },
];
const RECURRENCE_OPTIONS: SelectOption[] = [{ value: 'none', label: 'Nie' }, ...RECURRENCES.map((r) => ({ value: r.id, label: r.label }))];
const REMINDER_OPTIONS: SelectOption[] = [{ value: '', label: 'Keine' }, ...REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label }))];
const ALL_DAY_REMINDER_OPTIONS: SelectOption[] = [{ value: '', label: 'Keine' }, ...ALL_DAY_REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label }))];
const CATEGORY_OPTIONS: SelectOption[] = [{ value: '', label: 'Keine' }, ...CATEGORIES.map((c) => ({ value: c.id, label: c.label }))];

// Fields of the event dialog. The calendar keeps the form and saves it; this only shows it and
// reports each change. Sits inside the dialog card (display: contents keeps the card's layout).
@Component({
  selector: 'app-event-form-dialog',
  imports: [FormsModule, Select, BirthdayIcon, KindSwitch],
  host: { style: 'display: contents', '(keydown.enter)': 'onEnter($event)' },
  templateUrl: './event-form-dialog.html',
})
export class EventFormDialog {
  readonly form = input.required<EventForm>();
  readonly saving = input(false);
  readonly errorText = input('');
  readonly userId = input<string | null>(null);
  readonly visibilityOptions = input<SelectOption[]>([]);
  readonly members = input<HouseholdMember[]>([]); // of the chosen household
  readonly canSwitch = input(false); // a new entry may become a todo

  readonly patch = output<Partial<EventForm>>();
  readonly categoryChange = output<Category | ''>();
  readonly recurrenceChange = output<Recurrence | 'none'>();
  readonly participantToggle = output<string>();
  readonly save = output<void>();

  readonly remove = output<void>();
  readonly cancel = output<void>();
  readonly switchToTodo = output<void>();

  readonly scopeOptions = SCOPE_OPTIONS;
  readonly recurrenceOptions = RECURRENCE_OPTIONS;
  readonly reminderOptions = REMINDER_OPTIONS;
  readonly allDayReminderOptions = ALL_DAY_REMINDER_OPTIONS;
  readonly categoryOptions = CATEGORY_OPTIONS;

  readonly creatorId = computed(() => formCreator(this.form(), this.userId()));
  readonly canEditParticipants = computed(() => canEditParticipants(this.form(), this.userId()));
  readonly showsRecurrence = computed(() => showsRecurrence(this.form()));
  // Reminders are per participant; someone who only sees a shared event gets none
  readonly takesPart = computed(() => {
    const f = this.form();
    const userId = this.userId();
    return !f.original || f.householdChoice === 'private' || !userId || f.participants.includes(userId);
  });
  // The last day of a series that ends within the next weeks, for the hint with "Verlängern"
  readonly seriesEnd = computed(() => seriesEndsSoon(this.form()));

  // Enter in a text, date or time field saves, like a form; not in the description or on a button
  onEnter(event: Event) {
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLInputElement) || target.type === 'checkbox' || this.saving()) return;
    if ((event as KeyboardEvent).isComposing) return; // e.g. choosing a character with an IME
    event.preventDefault();
    this.save.emit();
  }

  // "2026-12-24" → "24. Dezember 2026"
  dateLabel(value: string | null | undefined): string {
    return value ? fromInputs(value, '00:00').toLocaleDateString('de-CH', { day: 'numeric', month: 'long', year: 'numeric' }) : '';
  }

  extendSeries() {
    this.patch.emit(extendSeries(this.form()));
  }
}
