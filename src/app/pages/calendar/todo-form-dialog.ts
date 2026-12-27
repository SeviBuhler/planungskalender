import { Component, computed, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ALL_DAY_REMINDERS, RECURRENCES, REMINDERS } from '../../features/calendar/recurrence';
import { TodoForm } from '../../features/todos/todo-form';
import { HouseholdMember } from '../../features/households/household-store';
import { Select, SelectOption } from '../../components/select/select';
import { KindSwitch } from './kind-switch';

const RECURRENCE_OPTIONS: SelectOption[] = [{ value: 'none', label: 'Nie' }, ...RECURRENCES.map((r) => ({ value: r.id, label: r.label }))];
const REMINDER_OPTIONS: SelectOption[] = [{ value: '', label: 'Keine' }, ...REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label }))];
const ALL_DAY_REMINDER_OPTIONS: SelectOption[] = [{ value: '', label: 'Keine' }, ...ALL_DAY_REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label }))];

// Fields of the todo dialog. Only the title is needed; date, person, repeat and reminder are
// optional. The calendar keeps the form and saves it; this shows it and reports each change.
@Component({
  selector: 'app-todo-form-dialog',
  imports: [FormsModule, Select, KindSwitch],
  host: { style: 'display: contents', '(keydown.enter)': 'onEnter($event)' },
  template: `
    @let f = form();
    @if (f.original) {
      <h2 class="font-semibold text-xl">Todo bearbeiten</h2>
    } @else {
      <app-kind-switch kind="todo" (kindChange)="switchToEvent.emit()" />
    }
    <input class="p-2 rounded bg-raised" [ngModel]="f.title" (ngModelChange)="patch.emit({ title: $event })" placeholder="Was ist zu tun?" aria-label="Titel" />
    <div class="grid grid-cols-[1fr_8rem] gap-2 text-sm">
      <label class="flex flex-col">Fällig
        <input class="mt-1 p-2 rounded bg-raised" type="date" [ngModel]="f.dueDate" (ngModelChange)="patch.emit({ dueDate: $event ?? '' })" />
      </label>
      <label class="flex flex-col">Uhrzeit
        <input class="mt-1 p-2 rounded bg-raised disabled:opacity-50" type="time" [disabled]="!f.dueDate" [ngModel]="f.dueTime" (ngModelChange)="patch.emit({ dueTime: $event ?? '' })" />
      </label>
    </div>
    <p class="-mt-2 text-xs text-muted">
      @if (f.dueDate) {
        <button type="button" class="text-link hover:underline" (click)="patch.emit({ dueDate: '' })">Ohne Datum</button> · steht dann unter „Irgendwann“.
      } @else {
        Ohne Datum steht das Todo unter „Irgendwann“.
      }
    </p>
    @if (f.dueDate) {
      <div class="grid grid-cols-2 gap-2 text-sm">
        <div class="flex flex-col gap-1">Wiederholen
          <app-select ariaLabel="Wiederholen" [options]="recurrenceOptions" [value]="f.recurrence" (valueChange)="patch.emit({ recurrence: $any($event) })" />
        </div>
        <div class="flex flex-col gap-1">Erinnerung
          <app-select ariaLabel="Erinnerung" [options]="f.dueTime ? reminderOptions : allDayReminderOptions" [value]="f.reminder" (valueChange)="patch.emit({ reminder: $event })" />
        </div>
      </div>
      @if (f.recurrence !== 'none') {
        <p class="-mt-2 text-xs text-muted">Das nächste wird erst fällig, wenn dieses abgehakt ist.</p>
      }
    }
    <div class="flex flex-col gap-1 text-sm">Wer sieht das Todo?
      <app-select ariaLabel="Wer sieht das Todo?" [options]="visibilityOptions()" [value]="f.householdChoice" (valueChange)="patch.emit({ householdChoice: $event })" />
    </div>
    @if (members().length) {
      <div class="flex flex-col gap-1 text-sm">Wer macht's?
        <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Wer macht's?">
          @for (choice of whoChoices(); track choice.value) {
            <button type="button" role="radio" class="px-3 py-1 rounded-full text-sm transition-colors"
                    [class]="f.who === choice.value ? 'bg-indigo-600 text-white' : 'bg-raised text-fg-soft hover:bg-accent-soft'"
                    [attr.aria-checked]="f.who === choice.value" (click)="patch.emit({ who: choice.value })">{{ choice.label }}</button>
          }
        </div>
        @if (f.who === 'alternate') {
          <span class="text-xs opacity-60">Nach jedem Abhaken ist die nächste Person dran.</span>
        } @else if (f.who === 'anyone') {
          <span class="text-xs opacity-60">Alle sehen es und bekommen die Erinnerung.</span>
        }
      </div>
    }
    <textarea class="p-2 rounded bg-raised" rows="2" [ngModel]="f.note" (ngModelChange)="patch.emit({ note: $event })" placeholder="Notiz (optional)" aria-label="Notiz"></textarea>
    @if (errorText()) {
      <p class="error-box">{{ errorText() }}</p>
    }
    <div class="sticky -bottom-4 -mx-4 -mb-4 px-4 pt-3 pb-4 flex flex-wrap gap-2 justify-end bg-surface border-t border-line shadow-[0_-6px_12px_-8px_rgba(37,19,77,0.35)]">
      @if (f.original) {
        <button class="mr-auto px-4 py-2 rounded-lg text-danger hover:bg-danger-soft disabled:opacity-60" [disabled]="saving()" (click)="remove.emit()">Löschen</button>
      }
      <button class="btn-ghost" (click)="cancel.emit()">Abbrechen</button>
      <button class="btn-primary" [disabled]="saving()" (click)="save.emit()">{{ saving() ? 'Speichert …' : 'Speichern' }}</button>
    </div>
  `,
})
export class TodoFormDialog {
  readonly form = input.required<TodoForm>();
  readonly saving = input(false);
  readonly errorText = input('');
  readonly userId = input<string | null>(null);
  readonly visibilityOptions = input<SelectOption[]>([]);
  readonly members = input<HouseholdMember[]>([]); // of the chosen household

  readonly patch = output<Partial<TodoForm>>();
  readonly save = output<void>();
  readonly remove = output<void>();
  readonly cancel = output<void>();
  readonly switchToEvent = output<void>();

  readonly recurrenceOptions = RECURRENCE_OPTIONS;
  readonly reminderOptions = REMINDER_OPTIONS;
  readonly allDayReminderOptions = ALL_DAY_REMINDER_OPTIONS;

  // "Egal wer", each member ("Ich" for the user) and, for repeating todos, "Abwechselnd"
  readonly whoChoices = computed(() => [
    { value: 'anyone', label: 'Egal wer' },
    ...this.members().map((m) => ({ value: m.id, label: m.id === this.userId() ? 'Ich' : m.name })),
    ...(this.form().recurrence !== 'none' && this.members().length > 1 ? [{ value: 'alternate', label: 'Abwechselnd' }] : []),
  ]);

  // Enter in a text, date or time field saves, like a form; not in the note
  onEnter(event: Event) {
    const target = event.target as HTMLElement;
    if (!(target instanceof HTMLInputElement) || this.saving()) return;
    if ((event as KeyboardEvent).isComposing) return;
    event.preventDefault();
    this.save.emit();
  }
}
