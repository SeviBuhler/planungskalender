import { Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Supabase } from '../../services/supabase';
import {
  CalendarEvent,
  CalendarView,
  Category,
  PositionedEvent,
  Recurrence,
  addDays,
  buildMonthGrid,
  buildWeek,
  eventsOnDay,
  isSameDay,
  isoWeek,
  layoutDay,
  shiftDate,
  startOfDay,
  startOfWeek,
  visibleRange,
} from '../../features/calendar/calendar-layout';
import { CalendarStore, EventInput } from '../../features/calendar/calendar-store';
import { ALL_DAY_REMINDERS, CATEGORIES, REMINDERS, DEFAULT_DOT, DEFAULT_TILE, MAX_OCCURRENCES, RECURRENCES, occurrences } from '../../features/calendar/recurrence';
import { Household, HouseholdMember, HouseholdStore } from '../../features/households/household-store';
import { Vault } from '../../features/crypto/vault';
import { ConfirmService } from '../../components/confirm/confirm';
import { Select, SelectOption } from '../../components/select/select';
import { SubscribeDialog } from './subscribe-dialog';
import { ReminderDialog } from './reminder-dialog';
import { ImportDialog } from './import-dialog';
import { GLASS, PHONE_MENU_ITEM, PageHeader } from '../../components/page-header/page-header';
import { ViewPicker } from '../../components/view-picker/view-picker';
import { ScrollToHour } from './scroll-to-hour';
import { BirthdayIcon } from '../../components/birthday-icon/birthday-icon';

const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
// Phones show three days in the week view, larger screens Monday to Sunday
const COMPACT_QUERY = '(max-width: 767.98px)';
const COMPACT_DAYS = 3;
// Last chosen view, kept across module changes and app restarts
const VIEW_KEY = 'fortwo.calendarView';
const VIEWS: CalendarView[] = ['year', 'month', 'week', 'day'];

function savedView(): CalendarView {
  try {
    const view = localStorage.getItem(VIEW_KEY) as CalendarView | null;
    return view && VIEWS.includes(view) ? view : 'month';
  } catch {
    return 'month'; // private mode
  }
}
const SWIPE_MIN_PX = 60;
const FLICK_MIN_PX = 20;
const FLICK_MIN_SPEED = 0.4; // px per ms
const MAX_TILES = 3;
// A new birthday repeats every year for this long, practically for good
const BIRTHDAY_YEARS = 50;

interface EventForm {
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
const dateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const timeInput = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function fromInputs(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = (time || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, h, min);
}

function monthsOfYear(year: number) {
  return Array.from({ length: 12 }, (_, month) => ({
    month,
    label: new Date(2000, month, 1).toLocaleDateString('de-CH', { month: 'long' }),
    days: buildMonthGrid(year, month),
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

function errorMessage(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error
    ? String((error as { message: string }).message)
    : 'Unbekannter Fehler';
}

@Component({
  selector: 'app-calendar',
  imports: [PageHeader, ViewPicker, FormsModule, Select, SubscribeDialog, ReminderDialog, ImportDialog, ScrollToHour, BirthdayIcon],
  templateUrl: './calendar.html',
  styleUrl: './calendar.css',
})
export class Calendar {
  readonly weekdays = WEEKDAYS;
  readonly hours = Array.from({ length: 24 }, (_, i) => i);
  readonly maxTiles = MAX_TILES;
  readonly scopeOptions: SelectOption[] = [
    { value: 'one', label: 'Nur diesen Termin' },
    { value: 'following', label: 'Diesen und alle folgenden' },
  ];
  readonly recurrenceOptions: SelectOption[] = [
    { value: 'none', label: 'Nie' },
    ...RECURRENCES.map((r) => ({ value: r.id, label: r.label })),
  ];
  readonly reminderOptions: SelectOption[] = [
    { value: '', label: 'Keine' },
    ...REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label })),
  ];
  readonly allDayReminderOptions: SelectOption[] = [
    { value: '', label: 'Keine' },
    ...ALL_DAY_REMINDERS.map((r) => ({ value: String(r.minutes), label: r.label })),
  ];
  readonly categoryOptions: SelectOption[] = [
    { value: '', label: 'Keine' },
    ...CATEGORIES.map((c) => ({ value: c.id, label: c.label })),
  ];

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
  // Swipe carousel: previous, current and next page sit side by side and the track follows the
  // pointer. Changing the page moves the track by one page width (-100% shows the current page).
  readonly dragX = signal(0);
  readonly dragging = signal(false);
  readonly trackShift = signal(0); // extra percent, used to start the slide from where the old page is
  readonly trackAnimated = signal(true);
  readonly trackTransform = computed(() => `translateX(calc(${this.trackShift() - 100}% + ${this.dragX()}px))`);
  readonly fadeClass = signal('');
  readonly form = signal<EventForm | null>(null);
  // While saving or deleting: the buttons are locked so a double tap does not save twice
  readonly saving = signal(false);
  readonly subscribeOpen = signal(false);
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
      dots: eventsOnDay(events, day.date).slice(0, 4).map((e) => this.dotClass(e)),
    }));
  });

  readonly monthDays = computed(() => buildMonthGrid(this.date().getFullYear(), this.date().getMonth()));
  readonly yearMonths = computed(() => monthsOfYear(this.date().getFullYear()));
  readonly dayEvents = computed(() => eventsOnDay(this.visibleEvents(), this.date()));
  readonly allDayEvents = computed(() => this.dayEvents().filter((e) => e.allDay));
  readonly positionedEvents = computed(() => layoutDay(this.visibleEvents(), this.date()));

  readonly pages = computed(() => {
    const view = this.view();
    const events = this.visibleEvents();
    const weekLength = this.weekLength();
    return ([-1, 0, 1] as const).map((offset) => {
      const date = offset === 0 ? this.date() : shiftDate(this.date(), view, offset, weekLength);
      return {
        offset,
        key: `${view}:${weekLength}:${date.getTime()}`,
        monthDays: view === 'month' ? buildMonthGrid(date.getFullYear(), date.getMonth()) : [],
        yearMonths: view === 'year' ? monthsOfYear(date.getFullYear()) : [],
        weekDays: view === 'week' ? buildWeek(date, weekLength).map((day) => ({
          ...day,
          weekday: WEEKDAYS[(day.date.getDay() + 6) % 7],
          allDay: eventsOnDay(events, day.date).filter((e) => e.allDay),
          positioned: layoutDay(events, day.date),
        })) : [],
        allDay: view === 'day' ? eventsOnDay(events, date).filter((e) => e.allDay) : [],
        positioned: view === 'day' ? layoutDay(events, date) : [],
      };
    });
  });

  // Shared events of households that switched the calendar module off stay hidden
  private readonly visibleEvents = computed(() =>
    this.events().filter((e) => e.householdId === null || this.calendarHouseholds().some((h) => h.id === e.householdId))
  );

  private pointerStart: { x: number; y: number } | null = null;
  private lastMove: { x: number; time: number; speed: number } | null = null;
  private suppressClick = false;
  private loadToken = 0;

  constructor(
    public supabase: Supabase,
    private store: CalendarStore,
    private householdStore: HouseholdStore,
    private confirm: ConfirmService,
    private vault: Vault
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
    effect(() => {
      this.vault.keysVersion(); // a household key arrived: events that were locked become readable
      const [date, view, weekLength] = [this.date(), this.view(), this.weekLength()];
      // Loading reads other signals (e.g. the vault state); they must not start a new load,
      // otherwise "Später" in the encryption dialog opens it again right away
      untracked(() => this.loadEvents(date, view, weekLength));
    });
  }

  private async loadEvents(date: Date, view: CalendarView, weekLength = this.weekLength()) {
    if (view === 'year') return; // the year view only navigates
    const token = ++this.loadToken;
    // Also load the neighbouring pages, they are visible while swiping; the day view
    // also needs its whole week for the strip on top
    let from = visibleRange(shiftDate(date, view, -1, weekLength), view, weekLength).from;
    let to = visibleRange(shiftDate(date, view, 1, weekLength), view, weekLength).to;
    if (view === 'day') {
      from = startOfWeek(from);
      to = addDays(startOfWeek(addDays(to, -1)), 7);
    }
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

  reload() {
    return this.loadEvents(this.date(), this.view());
  }

  closeImport(imported: boolean) {
    this.importOpen.set(false);
    if (imported) this.reload();
  }

  eventsFor(day: Date): CalendarEvent[] {
    return eventsOnDay(this.visibleEvents(), day);
  }

  timeLabel(event: CalendarEvent): string {
    return event.allDay ? 'Ganztägig' : `${timeInput(event.start)}–${timeInput(event.end)}`;
  }

  /** Timed tiles of 30 min or less are too low for two lines, so they show title and time on one line. */
  isShort(p: PositionedEvent): boolean {
    return p.height <= (30 / 1440) * 100 + 0.001;
  }

  tileClass(event: CalendarEvent): string {
    return CATEGORIES.find((c) => c.id === event.category)?.tile ?? DEFAULT_TILE;
  }

  isBirthday(event: CalendarEvent): boolean {
    return event.category === 'birthday';
  }

  // The age a person turns on this occurrence, when the birth year is known
  age(event: CalendarEvent): number | null {
    if (event.category !== 'birthday' || event.birthYear === null) return null;
    const age = event.start.getFullYear() - event.birthYear;
    return age > 0 ? age : null;
  }

  dotClass(event: CalendarEvent): string {
    return CATEGORIES.find((c) => c.id === event.category)?.dot ?? DEFAULT_DOT;
  }

  // Recurrence can be set for new events, single events and "this and following"
  showRecurrence(f: EventForm): boolean {
    return !f.original?.seriesId || f.scope === 'following';
  }

  // Shared event the user does not take part in: shown dimmed with the badge "Info"
  isInfo(event: CalendarEvent): boolean {
    const me = this.userId();
    return !!event.householdId && !!me && !!event.participants && !event.participants.includes(me);
  }

  // The creator of the event in the form; for a new event that is the user
  formCreator(f: EventForm): string | null {
    return f.original?.ownerId ?? this.userId();
  }

  canEditParticipants(f: EventForm): boolean {
    return this.formCreator(f) === this.userId();
  }

  formMembers(f: EventForm): HouseholdMember[] {
    return f.householdChoice === 'private' ? [] : this.members().get(f.householdChoice) ?? [];
  }

  toggleParticipant(f: EventForm, id: string) {
    if (id === this.formCreator(f) || !this.canEditParticipants(f)) return;
    const participants = f.participants.includes(id) ? f.participants.filter((p) => p !== id) : [...f.participants, id];
    this.patchForm({ participants });
  }

  householdName(event: CalendarEvent): string | null {
    return this.households().find((h) => h.id === event.householdId)?.name ?? null;
  }

  isToday(day: Date): boolean {
    return isSameDay(day, new Date());
  }

  setView(view: CalendarView) {
    if (view === this.view()) return;
    this.fadeClass.set('anim-fade-in');
    this.view.set(view);
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ }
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
  // (including the distance the finger already dragged) to the new page
  private slide(direction: -1 | 1) {
    const dragged = this.dragX();
    this.fadeClass.set('');
    this.trackAnimated.set(false);
    this.date.set(shiftDate(this.date(), this.view(), direction, this.weekLength()));
    this.trackShift.set(direction * 100);
    this.dragX.set(dragged);
    // Two frames: the jump without transition is painted before the glide starts
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this.trackAnimated.set(true);
        this.trackShift.set(0);
        this.dragX.set(0);
      })
    );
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

  openDay(day: Date) {
    if (this.consumeDrag()) return;
    this.fadeClass.set('anim-fade-in');
    this.date.set(startOfDay(day));
    this.view.set('day');
  }

  // Swipe on touch screens and drag with the mouse: left = forward, right = back
  onPointerDown(event: PointerEvent) {
    this.pointerStart = { x: event.clientX, y: event.clientY };
    this.lastMove = { x: event.clientX, time: event.timeStamp, speed: 0 };
  }

  onPointerMove(event: PointerEvent) {
    if (!this.pointerStart) return;
    const dx = event.clientX - this.pointerStart.x;
    const dy = event.clientY - this.pointerStart.y;
    if (this.lastMove && event.timeStamp > this.lastMove.time) {
      const speed = (event.clientX - this.lastMove.x) / (event.timeStamp - this.lastMove.time);
      this.lastMove = { x: event.clientX, time: event.timeStamp, speed };
    }
    if (!this.dragging()) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      this.dragging.set(true);
      this.trackAnimated.set(false);
      // Keep receiving moves when the mouse leaves the calendar while dragging
      (event.target as Element | null)?.setPointerCapture?.(event.pointerId);
    }
    this.dragX.set(dx);
  }

  onPointerUp(event: PointerEvent) {
    if (!this.pointerStart) return;
    const dx = event.clientX - this.pointerStart.x;
    const dy = event.clientY - this.pointerStart.y;
    const speed = this.lastMove?.speed ?? 0;
    this.pointerStart = null;
    this.lastMove = null;
    this.dragging.set(false);
    const horizontal = Math.abs(dx) >= Math.abs(dy) * 1.5;
    // A long drag or a quick flick in the same direction changes the page
    const flick = Math.abs(dx) >= FLICK_MIN_PX && Math.abs(speed) >= FLICK_MIN_SPEED && Math.sign(speed) === Math.sign(dx);
    if (!horizontal || (Math.abs(dx) < SWIPE_MIN_PX && !flick)) {
      this.snapBack();
      return;
    }
    // The click that follows the drag must not open a day or an event
    this.suppressClick = true;
    setTimeout(() => (this.suppressClick = false));
    this.dragX.set(dx);
    if (dx < 0) this.next();
    else this.previous();
  }

  onPointerCancel() {
    this.pointerStart = null;
    this.lastMove = null;
    this.dragging.set(false);
    this.snapBack();
  }

  private snapBack() {
    this.trackAnimated.set(true);
    this.dragX.set(0);
  }

  private consumeDrag(): boolean {
    return this.suppressClick;
  }

  newEvent(start?: Date) {
    if (this.consumeDrag()) return;
    const from = start ?? new Date(this.date().getFullYear(), this.date().getMonth(), this.date().getDate(), 9);
    const to = new Date(from.getTime() + 60 * 60 * 1000);
    this.errorText.set('');
    this.form.set({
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
      participants: this.userId() ? [this.userId()!] : [],
    });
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
    // All-day events store the day after the last day as end
    const lastDay = event.allDay ? addDays(event.end, -1) : event.end;
    this.errorText.set('');
    this.form.set({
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
    });
  }

  patchForm(changes: Partial<EventForm>) {
    // The reminder choices differ between timed and all-day events
    if (changes.allDay !== undefined && changes.allDay !== this.form()?.allDay) changes = { ...changes, reminder: '' };
    this.form.update((f) => (f ? { ...f, ...changes } : f));
  }

  // A new birthday is all-day and repeats every year
  setCategory(category: Category | '') {
    const f = this.form();
    if (!f) return;
    if (category !== 'birthday' || f.original) {
      this.patchForm({ category });
      return;
    }
    const start = fromInputs(f.startDate, '00:00');
    this.patchForm({
      category,
      allDay: true,
      endDate: f.startDate,
      recurrence: 'yearly',
      recurrenceUntil: dateInput(new Date(start.getFullYear() + BIRTHDAY_YEARS, start.getMonth(), start.getDate())),
    });
  }

  setRecurrence(recurrence: Recurrence | 'none') {
    const f = this.form();
    if (!f) return;
    const rule = RECURRENCES.find((r) => r.id === recurrence);
    let until = f.recurrenceUntil;
    if (rule && !until) {
      const start = fromInputs(f.startDate, '00:00');
      until = dateInput(new Date(start.getFullYear(), start.getMonth() + rule.defaultMonths, start.getDate()));
    }
    this.patchForm({ recurrence, recurrenceUntil: until });
  }

  closeForm() {
    this.form.set(null);
    this.errorText.set('');
  }

  async saveEvent() {
    const f = this.form();
    if (!f) return;
    if (!f.title.trim()) {
      this.errorText.set('Bitte einen Titel eingeben');
      return;
    }
    const start = f.allDay ? fromInputs(f.startDate, '00:00') : fromInputs(f.startDate, f.startTime);
    const end = f.allDay ? addDays(fromInputs(f.endDate, '00:00'), 1) : fromInputs(f.endDate, f.endTime);
    if (end < start) {
      this.errorText.set('Das Ende liegt vor dem Beginn');
      return;
    }
    const birthYear = f.category === 'birthday' && String(f.birthYear).trim() ? Number(f.birthYear) : null;
    if (birthYear !== null && !(Number.isInteger(birthYear) && birthYear >= 1900 && birthYear <= start.getFullYear())) {
      this.errorText.set('Bitte ein gültiges Geburtsjahr eingeben, z.B. 1996');
      return;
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
    const memberIds = new Set(this.formMembers(f).map((m) => m.id));
    const participants = f.participants.filter((id) => id === this.formCreator(f) || memberIds.has(id));
    const repeat = this.showRecurrence(f) && f.recurrence !== 'none' ? f.recurrence : null;
    // A single change keeps the occurrence in its series; everything else rebuilds the events
    const rebuild = !original || (original.seriesId ? f.scope === 'following' : repeat !== null);

    let inputs: EventInput[];
    if (!rebuild) {
      inputs = [{
        ...base, start, end,
        seriesId: original.seriesId, recurrence: original.recurrence, recurrenceUntil: original.recurrenceUntil,
        // Only the creator changes participants
        ...(this.canEditParticipants(f) ? { participants } : {}),
      }];
    } else if (repeat) {
      if (!f.recurrenceUntil || fromInputs(f.recurrenceUntil, '00:00') < startOfDay(start)) {
        this.errorText.set('Das Wiederholungsende liegt vor dem Beginn');
        return;
      }
      const list = occurrences(start, end, repeat, fromInputs(f.recurrenceUntil, '00:00'));
      if (!list) {
        this.errorText.set(`Höchstens ${MAX_OCCURRENCES} Wiederholungen möglich`);
        return;
      }
      const seriesId = original?.seriesId ?? crypto.randomUUID();
      inputs = list.map((o) => ({ ...base, ...o, seriesId, recurrence: repeat, recurrenceUntil: f.recurrenceUntil, participants }));
    } else {
      inputs = [{ ...base, start, end, seriesId: null, recurrence: null, recurrenceUntil: null, participants }];
    }

    if (this.saving()) return;
    this.saving.set(true);
    try {
      if (!rebuild) {
        await this.store.update(original!.id, inputs[0]);
      } else {
        // Old and new events are swapped in one step, so a failed save loses nothing
        const remove = original?.seriesId ? { seriesId: original.seriesId, from: original.start } : original ? { id: original.id } : null;
        await this.store.replace(remove, inputs);
      }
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
    const following = original.seriesId !== null && f.scope === 'following';
    const question = following ? `„${original.title}“ und alle folgenden Termine der Serie löschen?` : `Termin „${original.title}“ löschen?`;
    if (this.saving() || !(await this.confirm.ask(question, 'Löschen'))) return;
    this.saving.set(true);
    try {
      if (following) await this.store.deleteSeriesFrom(original.seriesId!, original.start);
      else await this.store.delete(original.id);
      this.closeForm();
      this.saving.set(false); // a form opened while the calendar reloads is ready to use
      await this.reload();
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }
}
