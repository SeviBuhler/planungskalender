import { Component, computed, input, output } from '@angular/core';
import { CalendarEvent, addDays, isSameDay } from '../../features/calendar/calendar-layout';
import { ALL_DAY_REMINDERS, CATEGORIES, RECURRENCES, REMINDERS } from '../../features/calendar/recurrence';
import { age, isBirthday } from '../../features/calendar/event-style';
import { HouseholdMember } from '../../features/households/household-store';
import { EventLabel } from './event-label';

const DAY = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' } as const;
const TIME = { hour: '2-digit', minute: '2-digit' } as const;

// "Montag, 22. Dezember 2026 · 09:00–18:00", across days with both dates, all-day events without times
export function whenLabel(event: CalendarEvent): string {
  const start = event.start.toLocaleDateString('de-CH', DAY);
  if (event.allDay) {
    const last = addDays(event.end, -1); // all-day events end at midnight after the last day
    return isSameDay(event.start, last) ? `${start} · ganztägig` : `${start} bis ${last.toLocaleDateString('de-CH', DAY)}`;
  }
  const from = event.start.toLocaleTimeString('de-CH', TIME);
  const to = event.end.toLocaleTimeString('de-CH', TIME);
  if (isSameDay(event.start, event.end)) return `${start} · ${from}–${to}`;
  // Ends at midnight: still the same evening
  if (isSameDay(event.start, new Date(event.end.getTime() - 1)) && event.end.getHours() === 0 && event.end.getMinutes() === 0) return `${start} · ${from}–24:00`;
  return `${start}, ${from} bis ${event.end.toLocaleDateString('de-CH', DAY)}, ${to}`;
}

// Read-only view of an event: a tap shows what it is, "Bearbeiten" opens the form
@Component({
  selector: 'app-event-detail',
  imports: [EventLabel],
  template: `
    @let e = event();
    <h2 id="event-detail-title" class="text-xl font-semibold break-words"><app-event-label [event]="e" [info]="info()" /></h2>
    <p class="text-sm">{{ when() }}</p>
    <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
      @if (householdName(); as name) {
        <dt class="text-fg-soft">Haushalt</dt><dd>{{ name }}</dd>
        <dt class="text-fg-soft">Dabei</dt><dd>{{ participants() || 'Niemand' }}</dd>
      } @else {
        <dt class="text-fg-soft">Sichtbar für</dt><dd>Nur ich</dd>
      }
      @if (recurrence(); as r) {
        <dt class="text-fg-soft">Wiederholen</dt><dd>{{ r }}</dd>
      }
      @if (category(); as c) {
        <dt class="text-fg-soft">Kategorie</dt><dd>{{ c }}</dd>
      }
      @if (years(); as a) {
        <dt class="text-fg-soft">Alter</dt><dd>wird {{ a }}</dd>
      }
      <dt class="text-fg-soft">Erinnerung</dt><dd>{{ reminder() }}</dd>
    </dl>
    @if (e.description) {
      <p class="whitespace-pre-line break-words rounded-lg bg-raised p-2 text-sm">{{ e.description }}</p>
    }
    @if (info()) {
      <p class="text-xs text-fg-soft">Du bist bei diesem Termin nicht dabei, er steht nur zur Info in deinem Kalender.</p>
    }
    <div class="flex flex-wrap items-center gap-2 pt-1">
      <button type="button" class="mr-auto text-red-600 dark:text-red-400 disabled:opacity-60" [disabled]="busy()" (click)="remove.emit()">Löschen</button>
      <button type="button" class="btn-ghost" (click)="closed.emit()">Schliessen</button>
      <button type="button" class="btn-primary" [disabled]="busy()" (click)="edit.emit()">Bearbeiten</button>
    </div>
  `,
  host: { class: 'flex flex-col gap-3' },
})
export class EventDetail {
  readonly event = input.required<CalendarEvent>();
  readonly info = input(false);
  readonly busy = input(false);
  readonly householdName = input<string | null>(null);
  readonly members = input<HouseholdMember[]>([]);
  readonly edit = output<void>();
  readonly remove = output<void>();
  readonly closed = output<void>();

  readonly when = computed(() => whenLabel(this.event()));
  readonly years = computed(() => age(this.event()));

  readonly participants = computed(() => {
    const ids = this.event().participants ?? [this.event().ownerId];
    return this.members()
      .filter((m) => ids.includes(m.id))
      .map((m) => m.name)
      .join(', ');
  });

  readonly recurrence = computed(() => {
    const e = this.event();
    if (!e.recurrence || isBirthday(e)) return null;
    const label = RECURRENCES.find((r) => r.id === e.recurrence)?.label ?? '';
    if (!e.recurrenceUntil) return label;
    const until = new Date(`${e.recurrenceUntil}T00:00`).toLocaleDateString('de-CH', { day: 'numeric', month: 'long', year: 'numeric' });
    return `${label} bis ${until}`;
  });

  readonly category = computed(() => CATEGORIES.find((c) => c.id === this.event().category)?.label ?? null);

  readonly reminder = computed(() => {
    const minutes = this.event().reminderMinutes;
    if (minutes === null) return 'Keine';
    const list = this.event().allDay ? ALL_DAY_REMINDERS : REMINDERS;
    return list.find((r) => r.minutes === minutes)?.label ?? `${minutes} Minuten vorher`;
  });
}
