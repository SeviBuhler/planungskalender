import { Component, computed, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { addDays, isSameDay } from '../../features/calendar/calendar-layout';
import { Todo, daysOverdue, isOverdue, sheetSections } from '../../features/todos/todo';
import { SwipeDelete } from '../../components/swipe-delete/swipe-delete';

// The todos of one day: a sheet that rises from the bottom on phones and a panel on larger
// screens. Overdue todos show on today; undated ones ("Irgendwann") on every day.
// The calendar keeps the todos and saves; this shows them and reports taps.
@Component({
  selector: 'app-todo-sheet',
  imports: [FormsModule, NgTemplateOutlet, SwipeDelete],
  host: { style: 'display: contents' },
  template: `
    <div class="dialog-backdrop fixed inset-0 flex items-end md:items-center justify-center bg-black/40 md:p-3" style="padding-bottom: 0"
         animate.enter="anim-fade-in" animate.leave="anim-fade-out" (click)="closed.emit()">
      <section animate.enter="anim-sheet-in" animate.leave="anim-sheet-out"
               class="w-full md:max-w-md md:mb-3 max-h-[85dvh] flex flex-col rounded-t-3xl md:rounded-2xl bg-surface text-fg shadow-2xl"
               (click)="$event.stopPropagation()" role="dialog" aria-modal="true" aria-labelledby="todo-sheet-title">
        <button type="button" class="md:hidden mx-auto mt-2 h-1.5 w-10 rounded-full bg-line" aria-label="Schliessen" (click)="closed.emit()"></button>
        <header class="flex items-center gap-1 px-4 pt-2 md:pt-4">
          <button type="button" class="size-9 shrink-0 rounded-lg text-xl text-fg-soft hover:bg-accent-soft" aria-label="Tag davor" (click)="dayChange.emit(addDays(day(), -1))">‹</button>
          <h2 id="todo-sheet-title" class="flex-1 min-w-0 text-center font-semibold text-lg truncate">Todos · {{ dayTitle() }}</h2>
          <button type="button" class="size-9 shrink-0 rounded-lg text-xl text-fg-soft hover:bg-accent-soft" aria-label="Tag danach" (click)="dayChange.emit(addDays(day(), 1))">›</button>
        </header>
        <p class="px-4 text-center text-xs text-muted">{{ openCount() === 0 ? 'Alles erledigt' : openCount() === 1 ? '1 offen' : openCount() + ' offen' }}</p>

        <form class="flex gap-2 px-4 pt-3" (submit)="addTodo($event)">
          <input class="flex-1 min-w-0 p-2 rounded-lg bg-raised" [(ngModel)]="newTitle" name="title" enterkeyhint="done"
                 [placeholder]="'Neues Todo für ' + shortDay()" aria-label="Neues Todo" />
          <button type="submit" class="btn-primary px-3" [disabled]="!newTitle.trim() || busy()" aria-label="Todo hinzufügen">+</button>
        </form>
        @if (errorText()) {
          <p class="error-box mx-4 mt-2" role="alert">{{ errorText() }}</p>
        }
        <button type="button" class="self-start mx-4 mt-1 text-xs text-brand dark:text-brand-soft hover:underline" (click)="more.emit()">Mit Datum, Person, Wiederholung …</button>

        <div class="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-1">
          @if (sections().overdue.length) {
            <h3 class="mt-3 mb-1 text-xs font-bold uppercase tracking-wider text-danger">Überfällig</h3>
            <ul>@for (t of sections().overdue; track t.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: t }" /> }</ul>
          }
          @if (sections().overdue.length || sections().someday.length) {
            <h3 class="mt-3 mb-1 text-xs font-bold uppercase tracking-wider text-muted">{{ isToday() ? 'Heute' : shortDay() }}</h3>
          }
          @if (sections().day.length) {
            <ul>@for (t of sections().day; track t.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: t }" /> }</ul>
          } @else {
            <p class="py-2 text-sm text-muted">Nichts für diesen Tag.</p>
          }
          @if (sections().someday.length) {
            <h3 class="mt-3 mb-1 text-xs font-bold uppercase tracking-wider text-muted">Irgendwann</h3>
            <ul>@for (t of sections().someday; track t.id) { <ng-container *ngTemplateOutlet="row; context: { $implicit: t }" /> }</ul>
          }
        </div>
      </section>
    </div>

    <ng-template #row let-t>
      <li class="flex items-center gap-3 py-2 border-b border-line-soft last:border-b-0 bg-surface" (appSwipeDelete)="remove.emit(t)" [appSwipeDeleteDisabled]="t.locked">
        <button type="button" class="todo-box size-6 shrink-0 rounded-md border-2 flex items-center justify-center transition-colors"
                [class]="t.doneAt ? 'bg-brand border-brand text-white anim-check' : isOverdue(t) ? 'border-danger' : 'border-brand dark:border-brand-soft'"
                [attr.aria-pressed]="t.doneAt !== null" [attr.aria-label]="t.title + (t.doneAt ? ' wieder öffnen' : ' abhaken')"
                [disabled]="t.locked" (click)="toggle.emit(t)">
          @if (t.doneAt) {
            <svg class="size-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.6" aria-hidden="true"><path d="M5 10.5l3.2 3.2L15 7" /></svg>
          }
        </button>
        <button type="button" class="flex-1 min-w-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-left" [disabled]="t.locked" (click)="open.emit(t)">
          <span class="break-words min-w-0" [class.line-through]="t.doneAt" [class.text-faint]="t.doneAt">{{ t.title }}</span>
          @if (assigneeLabel(t); as who) {
            <span class="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold" [class]="who.mine ? 'bg-accent-soft text-brand dark:text-brand-soft' : 'bg-amber-200 text-amber-900'">{{ who.text }}</span>
          }
        </button>
        <span class="shrink-0 text-right text-xs" [class]="isOverdue(t) ? 'text-danger font-semibold' : 'text-muted'">{{ meta(t) }}</span>
      </li>
    </ng-template>
  `,
})
export class TodoSheet {
  readonly day = input.required<Date>();
  readonly todos = input<Todo[]>([]);
  readonly userId = input<string | null>(null);
  readonly names = input<Map<string, string>>(new Map()); // user id → name
  readonly busy = input(false);
  readonly errorText = input('');
  readonly now = input(new Date());

  readonly toggle = output<Todo>();
  readonly open = output<Todo>();
  readonly remove = output<Todo>();
  readonly add = output<string>();
  readonly more = output<void>();
  readonly dayChange = output<Date>();
  readonly closed = output<void>();

  readonly addDays = addDays;
  newTitle = '';

  readonly sections = computed(() => sheetSections(this.todos(), this.day(), this.now()));
  readonly openCount = computed(() => {
    const s = this.sections();
    return [...s.overdue, ...s.day].filter((t) => !t.doneAt).length;
  });
  readonly isToday = computed(() => isSameDay(this.day(), this.now()));
  readonly dayTitle = computed(() => {
    const day = this.day();
    if (this.isToday()) return 'Heute';
    if (isSameDay(day, addDays(this.now(), 1))) return 'Morgen';
    return day.toLocaleDateString('de-CH', { weekday: 'short', day: 'numeric', month: 'short' });
  });
  readonly shortDay = computed(() => (this.isToday() ? 'heute' : this.day().toLocaleDateString('de-CH', { weekday: 'short', day: 'numeric', month: 'short' })));

  isOverdue(todo: Todo): boolean {
    return isOverdue(todo, this.now());
  }

  addTodo(event: Event) {
    event.preventDefault();
    const title = this.newTitle.trim();
    if (!title || this.busy()) return;
    this.add.emit(title);
    this.newTitle = '';
  }

  // Chip behind the title: who does it; "↻" when the members take turns. Nothing for anyone.
  assigneeLabel(todo: Todo): { text: string; mine: boolean } | null {
    if (!todo.householdId || !todo.assigneeId) return null;
    const mine = todo.assigneeId === this.userId();
    const name = mine ? 'Ich' : this.names().get(todo.assigneeId) ?? 'Mitglied';
    return { text: todo.alternate ? `↻ ${name}` : name, mine };
  }

  // Right of the row: who ticked it and when, how long overdue, the time or the rhythm
  meta(todo: Todo): string {
    const time = (d: Date) => d.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
    if (todo.doneAt) {
      const by = todo.householdId && todo.doneBy && todo.doneBy !== this.userId() ? `${this.names().get(todo.doneBy) ?? 'Mitglied'}, ` : '';
      return `${by}${time(todo.doneAt)}`;
    }
    if (this.isOverdue(todo)) {
      const days = daysOverdue(todo, this.now());
      return days === 1 ? 'seit gestern' : `seit ${days} Tagen`;
    }
    const parts = [];
    if (todo.due && !todo.allDay) parts.push(`bis ${time(todo.due)}`);
    if (todo.recurrence && !(todo.alternate && todo.assigneeId)) parts.push('↻');
    return parts.join(' ');
  }
}
