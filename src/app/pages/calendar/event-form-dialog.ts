import { Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Category, Recurrence } from '../../features/calendar/calendar-layout';
import { EventForm, canEditParticipants, formCreator, showsRecurrence } from '../../features/calendar/event-form';
import { ALL_DAY_REMINDERS, CATEGORIES, RECURRENCES, REMINDERS } from '../../features/calendar/recurrence';
import { HouseholdMember } from '../../features/households/household-store';
import { Select, SelectOption } from '../../components/select/select';
import { BirthdayIcon } from '../../components/birthday-icon/birthday-icon';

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
  imports: [FormsModule, Select, BirthdayIcon],
  host: { style: 'display: contents' },
  templateUrl: './event-form-dialog.html',
})
export class EventFormDialog {
  readonly form = input.required<EventForm>();
  readonly saving = input(false);
  readonly errorText = input('');
  readonly userId = input<string | null>(null);
  readonly visibilityOptions = input<SelectOption[]>([]);
  readonly members = input<HouseholdMember[]>([]); // of the chosen household

  readonly patch = output<Partial<EventForm>>();
  readonly categoryChange = output<Category | ''>();
  readonly recurrenceChange = output<Recurrence | 'none'>();
  readonly participantToggle = output<string>();
  readonly save = output<void>();
  readonly remove = output<void>();
  readonly cancel = output<void>();

  readonly scopeOptions = SCOPE_OPTIONS;
  readonly recurrenceOptions = RECURRENCE_OPTIONS;
  readonly reminderOptions = REMINDER_OPTIONS;
  readonly allDayReminderOptions = ALL_DAY_REMINDER_OPTIONS;
  readonly categoryOptions = CATEGORY_OPTIONS;

  readonly creatorId = computed(() => formCreator(this.form(), this.userId()));
  readonly canEditParticipants = computed(() => canEditParticipants(this.form(), this.userId()));
  readonly showsRecurrence = computed(() => showsRecurrence(this.form()));
}
