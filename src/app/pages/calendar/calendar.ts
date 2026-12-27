import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { Supabase } from '../../services/supabase';
import {
  CalendarEvent,
  CalendarView,
  Category,
  Recurrence,
  addDays,
  buildMonthGrid,
  daysWithEvents,
  buildWeek,
  eventsOnDay,
  isSameDay,
  isoWeek,
  layoutDay,
  PositionedEvent,
  shiftDate,
  startOfDay,
  startOfWeek,
  visibleRange,
} from '../../features/calendar/calendar-layout';
import { CalendarStore } from '../../features/calendar/calendar-store';
import {
  EventForm,
  editEventForm,
  formChanged,
  fromInputs,
  newEventForm,
  patchEventForm,
  prepareSave,
  toggleParticipant,
  withCategory,
  withRecurrence,
} from '../../features/calendar/event-form';
import { age, dotClass, isBirthday, isInfo, isShort, tileClass, timeLabel } from '../../features/calendar/event-style';
import { Household, HouseholdMember, HouseholdStore } from '../../features/households/household-store';
import { Vault } from '../../features/crypto/vault';
import { ConfirmService } from '../../components/confirm/confirm';
import { SelectOption } from '../../components/select/select';
import { SubscribeDialog } from './subscribe-dialog';
import { ReminderDialog } from './reminder-dialog';
import { ImportDialog } from './import-dialog';
import { EventFormDialog } from './event-form-dialog';
import { EventDetail } from './event-detail';
import { UndoToast } from '../../components/undo-toast/undo-toast';
import { EventLabel } from './event-label';
import { SwipeTrack } from './swipe-track';
import { GLASS, PHONE_MENU_ITEM, PageHeader } from '../../components/page-header/page-header';
import { VIEWS as VIEW_OPTIONS, ViewPicker } from '../../components/view-picker/view-picker';
import { ScrollToHour } from './scroll-to-hour';
import { ScrollIntoView } from './scroll-into-view';
import { errorMessage } from '../../services/error-message';
import { readSetting, writeSetting } from '../../services/local-setting';
import { TodoStore } from '../../features/todos/todo-store';
import { Todo, dayCount, isOverdue, nextAssignee, nextDue } from '../../features/todos/todo';
import { TodoForm, editTodoForm, newTodoForm, patchTodoForm, todoFormChanged, todoInput } from '../../features/todos/todo-form';
import { TodoSheet } from './todo-sheet';
import { TodoFormDialog } from './todo-form-dialog';

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
// Phones show three days in the week view, larger screens Monday to Sunday
const COMPACT_QUERY = '(max-width: 767.98px)';
const COMPACT_DAYS = 3;
// Last chosen view, kept across module changes and app restarts
const VIEW_KEY = 'fortwo.calendarView';
const MAX_TILES = 3;
const MORNING = 7;
// A deleted event waits this long for "Rückgängig" before it is deleted on the server
const UNDO_MS = 5000;
// Who new todos are for by default: the choice of the last saved todo ('private' or a household)
const TODO_SCOPE_KEY = 'fortwo.todoScope';

// Hour a time grid opens at: today shortly before now, other days at the first event, else the morning
export function startHour(positioned: PositionedEvent[][], now: Date | null): number {
  if (now) return Math.max(0, now.getHours() - 1);
  // Events carried over from the evening before sit at the top of the day and say nothing about it
  const tops = positioned.flat().filter((p) => p.top > 0 || (p.event.start.getHours() === 0 && p.event.start.getMinutes() === 0)).map((p) => p.top);
  if (!tops.length) return MORNING;
  return Math.min(23, Math.floor((Math.min(...tops) / 100) * 24));
}

function savedView(): CalendarView {
  const view = readSetting(VIEW_KEY) as CalendarView | null;
  return view && VIEW_OPTIONS.some((o) => o.view === view) ? view : 'month';
}

function monthsOfYear(year: number, events: CalendarEvent[]) {
  const busy = daysWithEvents(events, new Date(year, 0, 1), new Date(year + 1, 0, 1));
  return Array.from({ length: 12 }, (_, month) => ({
    month,
    label: new Date(2000, month, 1).toLocaleDateString('de-CH', { month: 'long' }),
    days: buildMonthGrid(year, month).map((day) => ({ ...day, busy: day.inMonth && busy.has(day.date.getTime()) })),
  }));
}

// "26. Okt. – 1. Nov. 2026 · KW 44" or "26. – 28. Okt. 2026 · KW 44"; the first month and year
// only show when they differ from the last ones
function rangeTitle(first: Date, last: Date): string {
  const sameYear = first.getFullYear() === last.getFullYear();
  const sameMonth = sameYear && first.getMonth() === last.getMonth();
  const from = sameMonth
    ? `${first.getDate()}.`
    : first.toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' });
  const to = last.toLocaleDateString('de-CH', { day: 'numeric', month: 'short', year: 'numeric' });
  const weeks = isoWeek(first) === isoWeek(last) ? `${isoWeek(first)}` : `${isoWeek(first)}/${isoWeek(last)}`;
  return `${from} – ${to} · KW ${weeks}`;
}

@Component({
  selector: 'app-calendar',
  imports: [PageHeader, ViewPicker, SubscribeDialog, ReminderDialog, ImportDialog, EventFormDialog, EventDetail, EventLabel, ScrollToHour, ScrollIntoView, UndoToast, TodoSheet, TodoFormDialog],
  templateUrl: './calendar.html',
  styleUrl: './calendar.css',
  host: {
    '(document:keydown.escape)': '!$event.defaultPrevented && dismiss()',
    // The app goes to the background or closes: a waiting delete happens now, not never
    '(document:visibilitychange)': 'onVisibilityChange()',
    '(window:pagehide)': 'commitDelete()',
  },
})
export class Calendar {
  readonly weekdays = WEEKDAYS;
  readonly hours = Array.from({ length: 24 }, (_, i) => i);
  readonly maxTiles = MAX_TILES;
  readonly viewOptions = VIEW_OPTIONS;

  // How events look, used by the template
  readonly tileClass = tileClass;
  readonly timeLabel = timeLabel;
  readonly isShort = isShort;
  readonly isBirthday = isBirthday;
  readonly age = age;

  readonly view = signal<CalendarView>(savedView());
  readonly date = signal(startOfDay(new Date()));
  readonly compact = signal(false); // small screen: the week view shows three days
  readonly weekLength = computed(() => (this.compact() ? COMPACT_DAYS : 7));
  readonly events = signal<CalendarEvent[]>([]);
  readonly households = signal<Household[]>([]);
  readonly calendarHouseholds = computed(() => this.households().filter((h) => h.modules.includes('calendar')));
  readonly visibilityOptions = computed<SelectOption[]>(() => [
    { value: 'private', label: 'Nur ich' },
    ...this.calendarHouseholds().map((h) => ({ value: h.id, label: `Haushalt „${h.name}“` })),
  ]);
  readonly errorText = signal('');
  private loadError = '';
  readonly userId = signal<string | null>(null);
  // Members of each own household, for the participant chips
  readonly members = signal<Map<string, HouseholdMember[]>>(new Map());

  readonly swipe = new SwipeTrack((direction) => this.slide(direction));
  readonly trackAnimated = this.swipe.animated;
  readonly trackTransform = this.swipe.transform;
  readonly fadeClass = signal('');

  // Current time for the red line in the week and day view, updated every minute
  readonly now = signal(new Date());

  readonly form = signal<EventForm | null>(null);
  // Event shown read-only after a tap; "Bearbeiten" opens the form
  readonly detail = signal<CalendarEvent | null>(null);
  // Deleted, but "Rückgängig" can still bring it back; the server delete runs once the time is up
  readonly pendingDelete = signal<CalendarEvent | null>(null);
  private deleteTimer: ReturnType<typeof setTimeout> | undefined;
  // Deletes on their way to the server: still hidden, no longer undoable
  readonly deleting = signal<string[]>([]);
  private openedForm: EventForm | null = null; // as it was when the dialog opened
  // While saving or deleting: the buttons are locked so a double tap does not save twice
  readonly saving = signal(false);
  readonly subscribeOpen = signal(false);

  // ---- Todos ----
  readonly todos = signal<Todo[]>([]);
  // Day whose todos the sheet shows; null = closed
  readonly sheetDay = signal<Date | null>(null);
  readonly todoForm = signal<TodoForm | null>(null);
  private openedTodoForm: TodoForm | null = null;
  readonly pendingTodoDelete = signal<Todo | null>(null);
  private todoDeleteTimer: ReturnType<typeof setTimeout> | undefined;
  private todoRange: { from: Date; to: Date } | null = null;
  private todoToken = 0;
  readonly remindersOpen = signal(false);
  readonly importOpen = signal(false);

  readonly title = computed(() => {
    const date = this.date();
    switch (this.view()) {
      case 'year':
        return String(date.getFullYear());
      case 'month':
        return date.toLocaleDateString('de-CH', { month: 'long', year: 'numeric' });
      case 'week': {
        const days = buildWeek(date, this.weekLength());
        return rangeTitle(days[0].date, days[days.length - 1].date);
      }
      case 'day':
        return rangeTitle(startOfWeek(date), addDays(startOfWeek(date), 6));
    }
  });

  // Phone header: the year in the year view, otherwise month and year of the shown date
  readonly mobileTitle = computed(() =>
    this.view() === 'year' ? String(this.date().getFullYear()) : this.date().toLocaleDateString('de-CH', { month: 'long', year: 'numeric' })
  );

  // Whether today is on the shown page; otherwise phones offer the "Heute" button
  readonly showsToday = computed(() => {
    const date = this.date();
    const today = startOfDay(new Date());
    switch (this.view()) {
      case 'year':
        return date.getFullYear() === today.getFullYear();
      case 'month':
        return date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth();
      case 'week': {
        const { from, to } = visibleRange(date, 'week', this.weekLength());
        return today >= from && today < to;
      }
      case 'day':
        return isSameDay(date, today);
    }
  });

  readonly glass = GLASS;
  readonly menuItem = PHONE_MENU_ITEM;

  readonly dayHeading = computed(() =>
    this.date().toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  );

  // Day view: the week of the shown day with a dot per event
  readonly weekStrip = computed(() => {
    const events = this.visibleEvents();
    return buildWeek(this.date()).map((day, i) => ({
      ...day,
      weekday: WEEKDAYS[i],
      selected: isSameDay(day.date, this.date()),
      dots: eventsOnDay(events, day.date).slice(0, 4).map(dotClass),
      todos: dayCount(this.visibleTodos(), day.date, this.now()),
    }));
  });


  readonly pages = computed(() => {
    const view = this.view();
    const events = this.visibleEvents();
    const todos = this.visibleTodos();
    const now = this.now();
    const weekLength = this.weekLength();
    return ([-1, 0, 1] as const).map((offset) => {
      const date = offset === 0 ? this.date() : shiftDate(this.date(), view, offset, weekLength);
      return {
        offset,
        key: `${view}:${weekLength}:${date.getTime()}`,
        // Each month cell gets its events once, not on every check of the template
        monthDays: view === 'month' ? buildMonthGrid(date.getFullYear(), date.getMonth()).map((day) => ({ ...day, events: eventsOnDay(events, day.date), todos: dayCount(todos, day.date, now) })) : [],
        yearMonths: view === 'year' ? monthsOfYear(date.getFullYear(), events) : [],
        weekDays: view === 'week' ? buildWeek(date, weekLength).map((day) => ({
          ...day,
          weekday: WEEKDAYS[(day.date.getDay() + 6) % 7],
          todos: dayCount(todos, day.date, now),
          allDay: eventsOnDay(events, day.date).filter((e) => e.allDay),
          positioned: layoutDay(events, day.date),
        })) : [],
        date,
        allDay: view === 'day' ? eventsOnDay(events, date).filter((e) => e.allDay) : [],
        positioned: view === 'day' ? layoutDay(events, date) : [],
      };
    });
  });

  // Shared events of households that switched the calendar module off stay hidden, and so does
  // an event that waits to be deleted
  private readonly visibleEvents = computed(() => {
    const hidden = new Set([this.pendingDelete()?.id, ...this.deleting()]);
    return this.events().filter((e) => !hidden.has(e.id) && (e.householdId === null || this.calendarHouseholds().some((h) => h.id === e.householdId)));
  });

  // Like the events: hidden when the household switched the calendar off or while deleting
  readonly visibleTodos = computed(() => {
    const hidden = this.pendingTodoDelete()?.id;
    return this.todos().filter((t) => t.id !== hidden && (t.householdId === null || this.calendarHouseholds().some((h) => h.id === t.householdId)));
  });

  // Names of everyone in the user's households, for "Dana" chips and "Dana, 9:12"
  readonly memberNames = computed(() => {
    const names = new Map<string, string>();
    for (const list of this.members().values()) for (const m of list) names.set(m.id, m.name);
    return names;
  });

  // Day the todo button and sheet refer to: the shown day in the day view, otherwise today when
  // it is on the page, else the shown date
  readonly todoDay = computed(() => (this.view() === 'day' || !this.showsToday() ? this.date() : startOfDay(this.now())));
  readonly todoButton = computed(() => dayCount(this.visibleTodos(), this.todoDay(), this.now()));

  private loadToken = 0;

  constructor(
    public supabase: Supabase,
    private store: CalendarStore,
    private todoStore: TodoStore,
    private householdStore: HouseholdStore,
    private confirm: ConfirmService,
    readonly vault: Vault
  ) {
    this.householdStore.list().then(
      (households) => this.households.set(households),
      (error) => this.errorText.set(errorMessage(error))
    );
    this.householdStore.memberNames().then(
      (members) => this.members.set(members),
      (error) => this.errorText.set(errorMessage(error))
    );
    this.store.userId().then((id) => this.userId.set(id));
    if (typeof matchMedia === 'function') {
      const query = matchMedia(COMPACT_QUERY);
      this.compact.set(query.matches);
      const update = (e: MediaQueryListEvent) => this.compact.set(e.matches);
      query.addEventListener('change', update);
      inject(DestroyRef).onDestroy(() => query.removeEventListener('change', update));
    }
    const clock = setInterval(() => this.now.set(new Date()), 60_000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(clock);
      void this.commitDelete(); // leaving the calendar: the delete happens now
      void this.commitTodoDelete();
    });
    effect(() => {
      this.vault.keysVersion(); // a household key arrived: events that were locked become readable
      const [date, view, weekLength] = [this.date(), this.view(), this.weekLength()];
      // Loading reads other signals (e.g. the vault state); they must not start a new load,
      // otherwise "Später" in the encryption dialog opens it again right away
      untracked(() => this.loadEvents(date, view, weekLength));
    });
  }

  private async loadEvents(date: Date, view: CalendarView, weekLength = this.weekLength()) {
    const token = ++this.loadToken;
    // Also load the neighbouring pages, they are visible while swiping; the day view
    // also needs its whole week for the strip on top. The year view loads only its own year
    // for the dots, the years next to it would be a lot of events for a quick swipe.
    const year = view === 'year';
    let from = visibleRange(year ? date : shiftDate(date, view, -1, weekLength), view, weekLength).from;
    let to = visibleRange(year ? date : shiftDate(date, view, 1, weekLength), view, weekLength).to;
    if (view === 'day') {
      from = startOfWeek(from);
      to = addDays(startOfWeek(addDays(to, -1)), 7);
    }
    this.todoRange = { from, to };
    void this.loadTodos();
    try {
      const events = await this.store.listRange(from, to);
      if (token === this.loadToken) this.events.set(events);
      // An earlier load failed (e.g. keys not loaded yet): its message is out of date now
      if (this.loadError && this.errorText() === this.loadError) this.errorText.set('');
      this.loadError = '';
    } catch (error) {
      this.loadError = errorMessage(error);
      this.errorText.set(this.loadError);
    }
  }

  // After "Später": opens the encryption dialog again; the events load once the keys are there
  async unlockVault() {
    try {
      await this.vault.ready(true);
    } catch {
      // "Später" again: the hint stays
    }
  }

  reload() {
    return this.loadEvents(this.date(), this.view());
  }

  closeImport(imported: boolean) {
    this.importOpen.set(false);
    if (imported) this.reload();
  }

  // Position of the current time in a day column, in percent
  nowTop(): number {
    const now = this.now();
    return ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;
  }

  // Month view: whether a tile continues from the day before / into the next day. Cells have 4px
  // padding, so such a tile reaches over it to the cell edge.
  runOf(event: CalendarEvent, day: Date): { before: boolean; after: boolean; quiet: boolean; width: string | null } {
    const start = startOfDay(day);
    const before = event.start < start;
    const after = event.end > addDays(start, 1);
    const extra = (before ? 4 : 0) + (after ? 4 : 0);
    return { before, after, quiet: before && day.getDay() !== 1, width: extra ? `calc(100% + ${extra}px)` : null };
  }

  // Year view: the month of today, which phones scroll to
  isCurrentMonth(yearDate: Date, month: number): boolean {
    const now = this.now();
    return yearDate.getFullYear() === now.getFullYear() && month === now.getMonth();
  }

  isToday(date: Date): boolean {
    return isSameDay(date, this.now());
  }

  weekStartHour(days: { date: Date; positioned: PositionedEvent[] }[]): number {
    const today = days.some((d) => this.isToday(d.date));
    return startHour(days.map((d) => d.positioned), today ? this.now() : null);
  }

  dayStartHour(date: Date, positioned: PositionedEvent[]): number {
    return startHour([positioned], this.isToday(date) ? this.now() : null);
  }

  // Shared event the user does not take part in: shown dimmed with the badge "Info"
  isInfo(event: CalendarEvent): boolean {
    return isInfo(event, this.userId());
  }

  householdName(event: CalendarEvent): string | null {
    return this.households().find((h) => h.id === event.householdId)?.name ?? null;
  }

  setView(view: CalendarView) {
    if (view === this.view()) return;
    this.fadeClass.set('anim-fade-in');
    this.view.set(view);
    writeSetting(VIEW_KEY, view);
  }

  previous() {
    this.slide(-1);
  }

  next() {
    this.slide(1);
  }

  goToToday() {
    const today = startOfDay(new Date());
    if (today.getTime() === this.date().getTime()) return;
    this.fadeClass.set('anim-fade-in');
    this.date.set(today);
  }

  // Switches the page right away and lets the track glide from where the old page is shown
  private slide(direction: -1 | 1) {
    this.fadeClass.set('');
    this.date.set(shiftDate(this.date(), this.view(), direction, this.weekLength()));
    this.swipe.glide(direction);
  }

  openMonth(month: number) {
    if (this.consumeDrag()) return;
    this.fadeClass.set('anim-fade-in');
    this.date.set(new Date(this.date().getFullYear(), month, 1));
    this.view.set('month');
  }

  // Day view: a tap on the week strip shows that day
  selectDay(day: Date) {
    if (isSameDay(day, this.date())) return;
    this.fadeClass.set('anim-fade-in');
    this.date.set(startOfDay(day));
  }

  // For screen readers on the day number of a month cell: "Mittwoch, 28. Oktober öffnen"
  dayLabel(day: Date): string {
    return `${day.toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'long' })} öffnen`;
  }

  openDay(day: Date) {
    if (this.consumeDrag()) return;
    this.fadeClass.set('anim-fade-in');
    this.date.set(startOfDay(day));
    this.view.set('day');
  }

  // Swipe on touch screens and drag with the mouse: left = forward, right = back
  onPointerDown(event: PointerEvent) {
    this.swipe.down(event);
  }

  onPointerMove(event: PointerEvent) {
    this.swipe.move(event);
  }

  onPointerUp(event: PointerEvent) {
    this.swipe.up(event);
  }

  onPointerCancel() {
    this.swipe.cancel();
  }

  private consumeDrag(): boolean {
    return this.swipe.suppressClick;
  }

  newEvent(start?: Date) {
    if (this.consumeDrag()) return;
    const from = start ?? new Date(this.date().getFullYear(), this.date().getMonth(), this.date().getDate(), 9);
    this.openForm(newEventForm(from, this.userId()));
  }

  // "Neuer Termin um 09:00", in the week view with the day: "Neuer Termin am Mittwoch, 28. Oktober um 09:00"
  // Event tiles come first in the markup, so Tab reaches the events before the free hours
  slotLabel(hour: number, day?: Date): string {
    const time = `${String(hour).padStart(2, '0')}:00`;
    return day ? `Neuer Termin am ${day.toLocaleDateString('de-CH', { weekday: 'long', day: 'numeric', month: 'long' })} um ${time}` : `Neuer Termin um ${time}`;
  }

  newEventAt(hour: number, day = this.date()) {
    this.newEvent(new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour));
  }

  editEvent(event: CalendarEvent, domEvent?: Event) {
    domEvent?.stopPropagation();
    if (this.consumeDrag()) return;
    if (event.locked) {
      this.errorText.set('Dieser Termin ist verschlüsselt und für dich noch nicht freigegeben. Er wird lesbar, sobald ein anderes Mitglied des Haushalts ForTwo öffnet.');
      return;
    }
    this.errorText.set('');
    this.detail.set(event);
  }

  // From the detail view to the form
  editDetail() {
    const event = this.detail();
    if (!event) return;
    this.detail.set(null);
    this.openForm(editEventForm(event));
  }

  closeDetail() {
    if (this.saving() || this.confirm.question()) return;
    this.detail.set(null);
    this.errorText.set('');
  }

  // Members of the household of the shown event, for the participant names
  detailMembers(event: CalendarEvent): HouseholdMember[] {
    return event.householdId ? this.members().get(event.householdId) ?? [] : [];
  }

  // Escape: closes the topmost of todo form, sheet, detail view and event form
  dismiss() {
    if (this.todoForm()) void this.dismissTodoForm();
    else if (this.sheetDay()) this.closeTodos();
    else if (this.detail()) this.closeDetail();
    else void this.dismissForm();
  }

  private openForm(form: EventForm) {
    this.errorText.set('');
    this.openedForm = form;
    this.form.set(form);
  }

  // A tap next to the dialog or Escape: close right away when nothing changed, otherwise ask first,
  // so a slip of the finger on the phone does not throw the input away
  async dismissForm() {
    const f = this.form();
    if (!f || this.saving() || this.confirm.question()) return;
    if (this.openedForm && formChanged(f, this.openedForm) && !(await this.confirm.ask('Änderungen verwerfen?', 'Verwerfen'))) return;
    if (this.form()) this.closeForm();
  }

  patchForm(changes: Partial<EventForm>) {
    this.form.update((f) => (f ? patchEventForm(f, changes) : f));
  }

  setCategory(category: Category | '') {
    this.form.update((f) => (f ? withCategory(f, category) : f));
  }

  setRecurrence(recurrence: Recurrence | 'none') {
    this.form.update((f) => (f ? withRecurrence(f, recurrence) : f));
  }

  toggleParticipant(f: EventForm, id: string) {
    this.form.set(toggleParticipant(f, id, this.userId()));
  }

  // Members of the household the form's event belongs to, for the participant chips
  formMembers(f: EventForm): HouseholdMember[] {
    return f.householdChoice === 'private' ? [] : this.members().get(f.householdChoice) ?? [];
  }

  closeForm() {
    this.form.set(null);
    this.openedForm = null;
    this.errorText.set('');
  }

  async saveEvent() {
    const f = this.form();
    if (!f) return;
    const save = prepareSave(f, this.userId(), new Set(this.formMembers(f).map((m) => m.id)));
    if ('error' in save) {
      this.errorText.set(save.error);
      return;
    }
    if (this.saving()) return;
    this.saving.set(true);
    try {
      if (save.kind === 'update') await this.store.update(save.id, save.input);
      else await this.store.replace(save.remove, save.inputs);
      this.closeForm();
      this.saving.set(false); // a form opened while the calendar reloads is ready to use
      await this.reload();
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  async deleteEvent() {
    const f = this.form();
    const original = f?.original;
    if (!f || !original) return;
    if (await this.removeEvent(original, original.seriesId !== null && f.scope === 'following')) this.closeForm();
  }

  // "Löschen" in the detail view: only this event, a whole series is deleted from the form
  async deleteDetail() {
    const event = this.detail();
    if (event && (await this.removeEvent(event, false))) this.detail.set(null);
  }

  // A whole series from here on asks first; a single event goes at once with "Rückgängig"
  private async removeEvent(original: CalendarEvent, following: boolean): Promise<boolean> {
    if (this.saving()) return false;
    if (!following) {
      if (this.pendingDelete()?.id === original.id || this.deleting().includes(original.id)) return true; // double tap
      void this.commitDelete(); // an earlier delete still waiting goes through first
      this.pendingDelete.set(original);
      this.deleteTimer = setTimeout(() => void this.commitDelete(), UNDO_MS);
      return true;
    }
    if (!(await this.confirm.ask(`„${original.title}“ und alle folgenden Termine der Serie löschen?`, 'Löschen'))) return false;
    this.saving.set(true);
    try {
      await this.store.deleteSeriesFrom(original.seriesId!, original.start);
      this.saving.set(false); // a form opened while the calendar reloads is ready to use
      void this.reload();
      return true;
    } catch (error) {
      this.errorText.set(errorMessage(error));
      return false;
    } finally {
      this.saving.set(false);
    }
  }

  undoDelete() {
    clearTimeout(this.deleteTimer);
    this.pendingDelete.set(null);
  }

  onVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      void this.commitDelete();
      void this.commitTodoDelete();
    } else {
      void this.loadTodos(); // back in the app: ticks of the other person show up
    }
  }

  // Deletes the waiting event on the server; on failure it shows up again with the error.
  // It leaves the undo state at once, so neither "Rückgängig" nor a second call races the request.
  async commitDelete() {
    const event = this.pendingDelete();
    clearTimeout(this.deleteTimer);
    if (!event) return;
    this.pendingDelete.set(null);
    this.deleting.update((ids) => [...ids, event.id]);
    try {
      await this.store.delete(event.id);
      this.events.update((events) => events.filter((e) => e.id !== event.id));
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.deleting.update((ids) => ids.filter((id) => id !== event.id));
    }
  }

  // ---- Todos ----

  // All open todos plus the done ones of the loaded pages (and of the day the sheet shows)
  async loadTodos() {
    const range = this.todoRange;
    if (!range) return;
    const token = ++this.todoToken;
    const sheet = this.sheetDay();
    const from = sheet && sheet < range.from ? sheet : range.from;
    const to = sheet && addDays(sheet, 1) > range.to ? addDays(sheet, 1) : range.to;
    try {
      const todos = await this.todoStore.list(from, to, startOfDay(new Date()));
      if (token === this.todoToken) this.todos.set(todos);
    } catch (error) {
      // The events say the same (keys missing, offline); their message stays
      if (!this.errorText()) this.errorText.set(errorMessage(error));
    }
  }

  openTodos(day: Date = this.todoDay(), domEvent?: Event) {
    domEvent?.stopPropagation();
    if (this.consumeDrag()) return;
    this.errorText.set('');
    this.sheetDay.set(startOfDay(day));
  }

  closeTodos() {
    if (this.todoForm() || this.confirm.question()) return;
    this.sheetDay.set(null);
    this.errorText.set('');
  }

  moveTodoSheet(day: Date) {
    const range = this.todoRange;
    this.sheetDay.set(startOfDay(day));
    if (range && (day < range.from || day >= range.to)) void this.loadTodos();
  }

  isLate(todo: Todo): boolean {
    return isOverdue(todo, this.now());
  }

  private memberIds(householdId: string | null): string[] {
    return householdId ? (this.members().get(householdId) ?? []).map((m) => m.id) : [];
  }

  // Shows the tick right away; a repeating todo gets its next one with the tick
  async toggleTodo(todo: Todo) {
    const done = todo.doneAt === null;
    const next = done ? { due: nextDue(todo), assigneeId: nextAssignee(todo, this.memberIds(todo.householdId)) } : undefined;
    this.todos.update((list) => list.map((t) => (t.id === todo.id ? { ...t, doneAt: done ? new Date() : null, doneBy: done ? this.userId() : null } : t)));
    try {
      await this.todoStore.setDone(todo.id, done, next);
    } catch (error) {
      this.errorText.set(errorMessage(error));
    }
    await this.loadTodos();
  }

  // Default for new todos: the choice of the last saved one, while that household still shares the calendar
  private todoScope(): string {
    const saved = readSetting(TODO_SCOPE_KEY);
    return saved && this.calendarHouseholds().some((h) => h.id === saved) ? saved : 'private';
  }

  // The field at the top of the sheet: a todo for that day with only a title
  async quickAddTodo(title: string) {
    const day = this.sheetDay();
    if (!day || this.saving()) return;
    const input = todoInput({ ...newTodoForm(day, this.todoScope()), title }, this.userId(), []);
    if ('error' in input) return;
    this.saving.set(true);
    try {
      await this.todoStore.create(input);
      await this.loadTodos();
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  newTodo(day: Date | null = this.sheetDay() ?? this.date()) {
    this.openTodoForm(newTodoForm(day, this.todoScope()));
  }

  editTodo(todo: Todo) {
    if (todo.locked) return;
    this.openTodoForm(editTodoForm(todo));
  }

  // "Termin | Todo" in a new entry: the title and day come along
  switchToTodo() {
    const f = this.form();
    if (!f) return;
    this.closeForm();
    this.openTodoForm({ ...newTodoForm(fromInputs(f.startDate, '00:00'), this.todoScope()), title: f.title });
  }

  switchToEvent() {
    const f = this.todoForm();
    if (!f) return;
    this.closeTodoForm();
    const day = f.dueDate ? fromInputs(f.dueDate, f.dueTime || '09:00') : new Date(this.date().getFullYear(), this.date().getMonth(), this.date().getDate(), 9);
    this.openForm({ ...newEventForm(day, this.userId()), title: f.title });
  }

  private openTodoForm(form: TodoForm) {
    this.errorText.set('');
    this.openedTodoForm = form;
    this.todoForm.set(form);
  }

  patchTodo(changes: Partial<TodoForm>) {
    this.todoForm.update((f) => (f ? patchTodoForm(f, changes) : f));
  }

  todoMembers(f: TodoForm): HouseholdMember[] {
    return f.householdChoice === 'private' ? [] : this.members().get(f.householdChoice) ?? [];
  }

  async dismissTodoForm() {
    const f = this.todoForm();
    if (!f || this.saving() || this.confirm.question()) return;
    if (this.openedTodoForm && todoFormChanged(f, this.openedTodoForm) && !(await this.confirm.ask('Änderungen verwerfen?', 'Verwerfen'))) return;
    if (this.todoForm()) this.closeTodoForm();
  }

  closeTodoForm() {
    this.todoForm.set(null);
    this.openedTodoForm = null;
    this.errorText.set('');
  }

  async saveTodo() {
    const f = this.todoForm();
    if (!f || this.saving()) return;
    const input = todoInput(f, this.userId(), this.todoMembers(f).map((m) => m.id));
    if ('error' in input) {
      this.errorText.set(input.error);
      return;
    }
    this.saving.set(true);
    try {
      if (f.original) await this.todoStore.update(f.original.id, input);
      else {
        await this.todoStore.create(input);
        writeSetting(TODO_SCOPE_KEY, f.householdChoice);
      }
      this.closeTodoForm();
      this.saving.set(false);
      await this.loadTodos();
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }

  deleteTodoFromForm() {
    const original = this.todoForm()?.original;
    if (!original) return;
    this.closeTodoForm();
    this.removeTodo(original);
  }

  // Gone at once with "Rückgängig"; deleted on the server once the time is up
  removeTodo(todo: Todo) {
    if (this.pendingTodoDelete()?.id === todo.id) return;
    void this.commitTodoDelete();
    this.pendingTodoDelete.set(todo);
    this.todoDeleteTimer = setTimeout(() => void this.commitTodoDelete(), UNDO_MS);
  }

  undoTodoDelete() {
    clearTimeout(this.todoDeleteTimer);
    this.pendingTodoDelete.set(null);
  }

  async commitTodoDelete() {
    const todo = this.pendingTodoDelete();
    clearTimeout(this.todoDeleteTimer);
    if (!todo) return;
    try {
      await this.todoStore.delete(todo.id);
      this.todos.update((list) => list.filter((t) => t.id !== todo.id));
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      if (this.pendingTodoDelete()?.id === todo.id) this.pendingTodoDelete.set(null);
    }
  }
}
