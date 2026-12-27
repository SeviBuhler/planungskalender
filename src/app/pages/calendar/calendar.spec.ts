import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { provideRouter } from '@angular/router';

import { Calendar, startHour } from './calendar';
import { whenLabel } from './event-detail';
import { CalendarEvent, eventsOnDay } from '../../features/calendar/calendar-layout';
import { CalendarStore, EventInput, EventRemoval } from '../../features/calendar/calendar-store';
import { Household, HouseholdStore } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { Vault } from '../../features/crypto/vault';
import { canEditParticipants, showsRecurrence } from '../../features/calendar/event-form';
import { TodoStore } from '../../features/todos/todo-store';
import { Todo, TodoInput } from '../../features/todos/todo';

// Like the database: ticking a repeating todo creates the next one, unticking removes it again
class FakeTodoStore {
  todos: Todo[] = [];
  private nextId = 1;
  async list() { return this.todos.map((t) => ({ ...t })); }
  async create(input: TodoInput) {
    this.todos.push({ ...input, id: `t${this.nextId++}`, ownerId: 'me', doneAt: null, doneBy: null });
  }
  async update(id: string, input: TodoInput) {
    this.todos = this.todos.map((t) => (t.id === id ? { ...t, ...input } : t));
  }
  follows = new Map<string, string>();
  async setDone(id: string, done: boolean, next?: { due: Date | null; assigneeId: string | null }) {
    const todo = this.todos.find((t) => t.id === id)!;
    if (done) {
      todo.doneAt = new Date();
      todo.doneBy = 'me';
      if (todo.recurrence && next?.due) {
        const nextId = `t${this.nextId++}`;
        this.todos.push({ ...todo, id: nextId, due: next.due, assigneeId: todo.alternate ? next.assigneeId : todo.assigneeId, doneAt: null, doneBy: null });
        this.follows.set(id, nextId);
      }
    } else {
      todo.doneAt = null;
      todo.doneBy = null;
      const nextId = this.follows.get(id);
      this.todos = this.todos.filter((t) => t.id !== nextId || t.doneAt);
    }
  }
  async delete(id: string) { this.todos = this.todos.filter((t) => t.id !== id); }
}

class FakeCalendarStore {
  events: CalendarEvent[] = [];
  ranges: [Date, Date][] = [];
  private nextId = 1;

  async userId() { return 'me'; }
  async listRange(from: Date, to: Date) {
    this.ranges.push([from, to]);
    return this.events.filter((e) => e.start < to && e.end >= from);
  }
  replaceCalls = 0;
  failReplace = false;
  // Like the database function: removing and creating happen together or not at all
  async replace(remove: EventRemoval | null, inputs: EventInput[]) {
    this.replaceCalls++;
    await Promise.resolve();
    if (this.failReplace) throw new Error('offline');
    if (remove && 'seriesId' in remove) await this.deleteSeriesFrom(remove.seriesId, remove.from);
    else if (remove) await this.delete(remove.id);
    for (const input of inputs) this.events.push({ ...input, id: `e${this.nextId++}`, ownerId: 'me' });
  }
  async update(id: string, input: EventInput) {
    this.events = this.events.map((e) => (e.id === id ? { ...e, ...input } : e));
  }
  async delete(id: string) { this.events = this.events.filter((e) => e.id !== id); }
  async deleteSeriesFrom(seriesId: string, from: Date) {
    this.events = this.events.filter((e) => e.seriesId !== seriesId || e.start < from);
  }
}

class FakeHouseholdStore {
  households: Household[] = [
    { id: 'h1', name: 'Wir zwei', inviteCode: 'A', memberCount: 2, modules: ['calendar'] },
    { id: 'h2', name: 'Nur Finanzen', inviteCode: 'B', memberCount: 2, modules: ['finance'] },
  ];
  async list() { return this.households; }
  async memberNames() {
    return new Map([['h1', [{ id: 'me', name: 'Sevi' }, { id: 'u2', name: 'Dana' }]]]);
  }
}

function pointer(type: string, x: number, y = 0) {
  return { clientX: x, clientY: y, type } as PointerEvent;
}

describe('Calendar', () => {
  let store: FakeCalendarStore;
  let todoStore: FakeTodoStore;
  let fixture: ComponentFixture<Calendar>;
  let component: Calendar;

  beforeEach(async () => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 26, 12));
    store = new FakeCalendarStore();
    todoStore = new FakeTodoStore();
    store.events.push({
      id: 'x', title: 'Zahnarzt', description: null, start: new Date(2026, 9, 28, 9), end: new Date(2026, 9, 28, 10),
      allDay: false, ownerId: 'me', householdId: null, category: null, seriesId: null, recurrence: null, recurrenceUntil: null, reminderMinutes: null, birthYear: null,
    });
    await TestBed.configureTestingModule({
      imports: [Calendar],
      providers: [
        provideRouter([]),
        { provide: CalendarStore, useValue: store },
        { provide: TodoStore, useValue: todoStore },
        { provide: HouseholdStore, useValue: new FakeHouseholdStore() },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Calendar);
    component = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => vi.useRealTimers());

  const eventsOn = (day: Date) => eventsOnDay(component.events(), day);

  it('loads the events of the visible month', () => {
    expect(component.view()).toBe('month');
    expect(store.ranges[0]).toEqual([new Date(2026, 7, 31), new Date(2026, 11, 7)]);
    expect(eventsOn(new Date(2026, 9, 28)).map((e) => e.title)).toEqual(['Zahnarzt']);
  });

  it('switches between year, month and day', () => {
    component.setView('year');
    component.next();
    expect(component.title()).toBe('2027');

    component.openMonth(2);
    expect(component.view()).toBe('month');
    expect(component.date()).toEqual(new Date(2027, 2, 1));

    component.openDay(new Date(2027, 2, 14));
    expect(component.view()).toBe('day');
    component.previous();
    expect(component.date()).toEqual(new Date(2027, 2, 13));
  });

  it('shows a week from Monday to Sunday and moves by weeks', () => {
    component.setView('week');
    fixture.detectChanges();
    expect(component.title()).toBe('26. Okt. – 1. Nov. 2026 · KW 44');
    const week = component.pages().find((p) => p.offset === 0)!.weekDays;
    expect(week.map((d) => d.date.getDate())).toEqual([26, 27, 28, 29, 30, 31, 1]);
    expect(week[2].positioned.map((p) => p.event.title)).toEqual(['Zahnarzt']);
    expect(fixture.nativeElement.textContent).toContain('Zahnarzt');

    component.next();
    expect(component.date()).toEqual(new Date(2026, 10, 2));
    component.openDay(new Date(2026, 10, 4));
    expect(component.view()).toBe('day');
  });

  it('shows three days from the shown date on small screens', () => {
    component.compact.set(true);
    component.setView('week');
    expect(component.title()).toBe('26. – 28. Okt. 2026 · KW 44');
    expect(component.pages().find((p) => p.offset === 0)!.weekDays.length).toBe(3);
    component.next();
    expect(component.date()).toEqual(new Date(2026, 9, 29));
    expect(component.title()).toBe('29. – 31. Okt. 2026 · KW 44');
  });

  it('shows the week strip in the day view and switches days with it', () => {
    component.openDay(new Date(2026, 9, 27));
    fixture.detectChanges();
    expect(component.title()).toBe('26. Okt. – 1. Nov. 2026 · KW 44');
    const strip = component.weekStrip();
    expect(strip.map((d) => d.weekday)).toEqual(['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']);
    expect(strip[1].selected).toBe(true);
    expect(strip[2].dots.length).toBe(1);

    component.selectDay(new Date(2026, 9, 28));
    expect(component.date()).toEqual(new Date(2026, 9, 28));
    expect(component.dayHeading()).toBe('Mittwoch, 28. Oktober 2026');
  });

  it('changes the month with a horizontal swipe or mouse drag', () => {
    component.onPointerDown(pointer('pointerdown', 300));
    component.onPointerUp(pointer('pointerup', 100));
    expect(component.date().getMonth()).toBe(10);

    // the click after the drag does not open a day
    component.openDay(new Date(2026, 10, 5));
    expect(component.view()).toBe('month');

    component.onPointerDown(pointer('pointerdown', 100));
    component.onPointerUp(pointer('pointerup', 110, 200)); // mostly vertical: scrolling, not a swipe
    expect(component.date().getMonth()).toBe(10);
  });

  it('lets the page follow the pointer and glides to the next page', () => {
    component.onPointerDown(pointer('pointerdown', 300));
    component.onPointerMove(pointer('pointermove', 295));
    expect(component.swipe.dragging()).toBe(false); // too small to be a drag
    component.onPointerMove(pointer('pointermove', 220));
    expect(component.swipe.dragging()).toBe(true);
    expect(component.trackTransform()).toBe('translateX(calc(-100% + -80px))');

    component.onPointerUp(pointer('pointerup', 200));
    expect(component.date().getMonth()).toBe(10);
    // the old page (now on the left) stays where the finger left it, then the track glides
    expect(component.trackTransform()).toBe('translateX(calc(0% + -100px))');
    expect(component.pages().map((p) => p.offset)).toEqual([-1, 0, 1]);
    expect(component.pages()[1].monthDays.some((d) => d.inMonth && d.date.getMonth() === 10)).toBe(true);
  });

  it('snaps back after a short slow drag and pages on a quick flick', () => {
    const at = (type: string, x: number, timeStamp: number) => ({ clientX: x, clientY: 0, type, timeStamp }) as PointerEvent;
    component.onPointerDown(at('pointerdown', 300, 0));
    component.onPointerMove(at('pointermove', 270, 400));
    component.onPointerUp(at('pointerup', 270, 800));
    expect(component.date().getMonth()).toBe(9);
    expect(component.swipe.dragX()).toBe(0);

    component.onPointerDown(at('pointerdown', 300, 1000));
    component.onPointerMove(at('pointermove', 290, 1010));
    component.onPointerMove(at('pointermove', 270, 1030)); // 1 px per ms
    component.onPointerUp(at('pointerup', 270, 1035));
    expect(component.date().getMonth()).toBe(10);
  });

  it('loads the events of the neighbouring pages and the whole week of the day too', async () => {
    component.openDay(new Date(2026, 9, 28));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(store.ranges.at(-1)).toEqual([new Date(2026, 9, 26), new Date(2026, 10, 2)]);

    component.openDay(new Date(2026, 10, 1)); // Sunday: the next day lies in the following week
    fixture.detectChanges();
    await fixture.whenStable();
    expect(store.ranges.at(-1)).toEqual([new Date(2026, 9, 26), new Date(2026, 10, 9)]);
  });

  it('creates a timed event in a household with the calendar module', async () => {
    expect(component.calendarHouseholds().map((h) => h.name)).toEqual(['Wir zwei']);

    component.openDay(new Date(2026, 9, 30));
    component.newEventAt(14);
    expect(component.form()?.startTime).toBe('14:00');
    expect(component.form()?.endTime).toBe('15:00');

    component.patchForm({ title: 'Kino', householdChoice: 'h1' });
    await component.saveEvent();

    const created = store.events.find((e) => e.title === 'Kino')!;
    expect(created.start).toEqual(new Date(2026, 9, 30, 14));
    expect(created.householdId).toBe('h1');
    expect(component.form()).toBeNull();
    expect(component.pages()[1].positioned.map((p) => p.event.title)).toEqual(['Kino']);
  });

  it('lets the creator pick participants, the creator stays fixed', async () => {
    component.newEventAt(10, new Date(2026, 9, 29));
    component.patchForm({ title: 'Znacht', householdChoice: 'h1' });
    const f = () => component.form()!;
    expect(component.formMembers(f()).map((m) => m.name)).toEqual(['Sevi', 'Dana']);
    expect(f().participants).toEqual(['me']);

    component.toggleParticipant(f(), 'me'); // the creator cannot be removed
    expect(f().participants).toEqual(['me']);
    component.toggleParticipant(f(), 'u2');
    expect(f().participants).toEqual(['me', 'u2']);
    await component.saveEvent();
    expect(store.events.find((e) => e.title === 'Znacht')!.participants).toEqual(['me', 'u2']);
  });

  it('shows shared events without the user as info and keeps their participants', async () => {
    const shared: CalendarEvent = {
      id: 's', title: 'Yoga', description: null, start: new Date(2026, 9, 29, 18), end: new Date(2026, 9, 29, 19),
      allDay: false, ownerId: 'u2', householdId: 'h1', category: null, seriesId: null, recurrence: null, recurrenceUntil: null,
      reminderMinutes: null, birthYear: null, participants: ['u2'],
    };
    store.events.push(shared);
    await component.reload();
    expect(component.isInfo(eventsOn(new Date(2026, 9, 29))[0])).toBe(true);
    expect(component.isInfo(store.events[0])).toBe(false); // private

    component.editEvent(shared);

    component.editDetail();
    const f = component.form()!;
    expect(canEditParticipants(f, component.userId())).toBe(false);
    component.toggleParticipant(f, 'me');
    expect(component.form()!.participants).toEqual(['u2']);
    component.patchForm({ title: 'Yoga am Abend' });
    await component.saveEvent();
    expect(store.events.find((e) => e.id === 's')!.participants).toEqual(['u2']);
  });

  it('offers a reminder only to participants and says it is their own', async () => {
    const shared = (participants: string[]): CalendarEvent => ({
      id: 's', title: 'Yoga', description: null, start: new Date(2026, 9, 29, 18), end: new Date(2026, 9, 29, 19),
      allDay: false, ownerId: 'u2', householdId: 'h1', category: null, seriesId: null, recurrence: null, recurrenceUntil: null,
      reminderMinutes: null, birthYear: null, participants,
    });
    const el: HTMLElement = fixture.nativeElement;
    const reminderSelect = () => el.querySelector('[role=dialog] [aria-label=Erinnerung]');
    component.editEvent(shared(['u2']));
    component.editDetail();
    fixture.detectChanges();
    expect(reminderSelect()).toBeNull();
    expect(el.textContent).toContain('Du nimmst nicht teil, darum bekommst du keine Erinnerung.');
    component.closeForm();
    component.editEvent(shared(['u2', 'me']));
    component.editDetail();
    fixture.detectChanges();
    expect(reminderSelect()).not.toBeNull();
    expect(el.textContent).toContain('Gilt nur für dich, die anderen behalten ihre eigene.');
  });

  it('stores all-day events up to the start of the following day', async () => {
    component.newEvent();
    component.patchForm({ title: 'Ferien', allDay: true, startDate: '2026-11-02', endDate: '2026-11-06' });
    await component.saveEvent();

    const created = store.events.find((e) => e.title === 'Ferien')!;
    expect(created.start).toEqual(new Date(2026, 10, 2));
    expect(created.end).toEqual(new Date(2026, 10, 7));

    component.editEvent(created);

    component.editDetail();
    expect(component.form()?.endDate).toBe('2026-11-06');
  });

  it('rejects an end before the start', async () => {
    component.newEvent();
    component.patchForm({ title: 'Falsch', startTime: '10:00', endTime: '09:00' });
    await component.saveEvent();
    expect(component.errorText()).toBe('Das Ende liegt vor dem Beginn');
    expect(store.events.length).toBe(1);
  });

  it('stores the category', async () => {
    component.newEvent();
    component.patchForm({ title: 'Lauftraining', category: 'leisure' });
    await component.saveEvent();
    const created = store.events.find((e) => e.title === 'Lauftraining')!;
    expect(created.category).toBe('leisure');
    expect(component.tileClass(created)).toContain('violet');
  });

  it('makes a birthday all-day and yearly and shows the age', async () => {
    component.newEvent(new Date(2026, 9, 30, 9));
    component.patchForm({ title: 'Anna' });
    component.setCategory('birthday');
    const f = component.form()!;
    expect(f.allDay).toBe(true);
    expect(f.recurrence).toBe('yearly');
    expect(f.recurrenceUntil).toBe('2076-10-30');
    component.patchForm({ birthYear: '1996' });
    await component.saveEvent();
    const birthdays = store.events.filter((e) => e.title === 'Anna');
    expect(birthdays.length).toBe(51);
    expect(birthdays.every((e) => e.allDay && e.birthYear === 1996)).toBe(true);
    expect(component.age(birthdays[0])).toBe(30);
    expect(component.age(birthdays[1])).toBe(31);
    expect(component.tileClass(birthdays[0])).toContain('amber');
  });

  it('rejects an invalid birth year', async () => {
    component.newEvent();
    component.patchForm({ title: 'Lukas' });
    component.setCategory('birthday');
    component.patchForm({ birthYear: '3000' });
    await component.saveEvent();
    expect(component.errorText()).toContain('Geburtsjahr');
  });

  it('stores the reminder and clears it when switching to all-day', async () => {
    component.newEvent();
    component.patchForm({ title: 'Arzt', reminder: '15' });
    await component.saveEvent();
    expect(store.events.find((e) => e.title === 'Arzt')!.reminderMinutes).toBe(15);

    component.newEvent();
    component.patchForm({ title: 'Ferien', reminder: '15' });
    component.patchForm({ allDay: true });
    expect(component.form()!.reminder).toBe('');
    component.patchForm({ reminder: '-540' });
    await component.saveEvent();
    expect(store.events.find((e) => e.title === 'Ferien')!.reminderMinutes).toBe(-540);
  });

  it('creates a weekly series up to the end date', async () => {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Yoga' });
    component.setRecurrence('weekly');
    expect(component.form()?.recurrenceUntil).toBe('2027-11-02');
    component.patchForm({ recurrenceUntil: '2026-11-30' });
    await component.saveEvent();

    const yoga = store.events.filter((e) => e.title === 'Yoga');
    expect(yoga.map((e) => e.start.getDate())).toEqual([2, 9, 16, 23, 30]);
    expect(new Set(yoga.map((e) => e.seriesId)).size).toBe(1);
    expect(yoga[0].recurrence).toBe('weekly');
  });

  async function createSeries() {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Yoga', recurrence: 'weekly', recurrenceUntil: '2026-11-30' });
    await component.saveEvent();
    return () => store.events.filter((e) => e.seriesId).sort((a, b) => a.start.getTime() - b.start.getTime());
  }

  it('changes a single occurrence and keeps it in the series', async () => {
    const series = await createSeries();
    component.editEvent(series()[1]);
    component.editDetail();
    expect(showsRecurrence(component.form()!)).toBe(false);
    component.patchForm({ title: 'Yoga (Halle 2)', startTime: '19:00', endTime: '20:00' });
    await component.saveEvent();

    expect(series().map((e) => e.title)).toEqual(['Yoga', 'Yoga (Halle 2)', 'Yoga', 'Yoga', 'Yoga']);
    expect(series()[1].start).toEqual(new Date(2026, 10, 9, 19));
  });

  it('changes this and all following occurrences', async () => {
    const series = await createSeries();
    component.editEvent(series()[2]);
    component.editDetail();
    component.patchForm({ scope: 'following', title: 'Pilates', recurrence: 'biweekly' });
    await component.saveEvent();

    expect(series().map((e) => `${e.title} ${e.start.getDate()}`)).toEqual(['Yoga 2', 'Yoga 9', 'Pilates 16', 'Pilates 30']);
  });

  it('deletes this and all following occurrences', async () => {
    const series = await createSeries();
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    component.editEvent(series()[3]);
    component.editDetail();
    component.patchForm({ scope: 'following' });
    await component.deleteEvent();
    expect(series().map((e) => e.start.getDate())).toEqual([2, 9, 16]);
  });

  it('keeps the old series when saving the changed one fails', async () => {
    const series = await createSeries();
    component.editEvent(series()[2]);
    component.editDetail();
    component.patchForm({ scope: 'following', title: 'Pilates' });
    store.failReplace = true;
    await component.saveEvent();

    expect(series().map((e) => e.title)).toEqual(['Yoga', 'Yoga', 'Yoga', 'Yoga', 'Yoga']);
    expect(component.form()).not.toBeNull();
    expect(component.errorText()).toBe('offline');
    expect(component.saving()).toBe(false);
  });

  it('saves only once when Speichern is tapped twice', async () => {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Yoga', recurrence: 'weekly', recurrenceUntil: '2026-11-30' });
    await Promise.all([component.saveEvent(), component.saveEvent()]);
    expect(store.replaceCalls).toBe(1);
    expect(store.events.filter((e) => e.title === 'Yoga').length).toBe(5);
  });

  it('locks the save button while saving', async () => {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Kino' });
    const saving = component.saveEvent();
    fixture.detectChanges();
    const button = [...fixture.nativeElement.querySelectorAll('button')].find((b: HTMLButtonElement) => b.textContent?.includes('Speichert')) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    await saving;
  });

  it('does not load again when a signal read while loading changes', async () => {
    const other = signal(0);
    const listRange = store.listRange.bind(store);
    store.listRange = async (from: Date, to: Date) => {
      other(); // like vault.ready() reading the vault state
      return listRange(from, to);
    };
    component.next();
    TestBed.tick();
    await fixture.whenStable();
    const loads = store.ranges.length;
    other.set(1);
    TestBed.tick();
    await fixture.whenStable();
    expect(store.ranges.length).toBe(loads);
  });

  it('rejects a repeat end before the start', async () => {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Yoga', recurrence: 'daily', recurrenceUntil: '2026-11-01' });
    await component.saveEvent();
    expect(component.errorText()).toBe('Das Wiederholungsende liegt vor dem Beginn');
  });

  it('offers "Heute" on phones only once the shown page no longer contains today', () => {
    expect(component.showsToday()).toBe(true);
    component.next();
    expect(component.showsToday()).toBe(false);
    expect(component.mobileTitle()).toBe('November 2026');
    component.goToToday();
    component.setView('day');
    expect(component.showsToday()).toBe(true);
    component.next();
    expect(component.showsToday()).toBe(false);
    component.setView('year');
    expect(component.showsToday()).toBe(true);
    expect(component.mobileTitle()).toBe('2026');
  });

  it('remembers the chosen view for the next visit', () => {
    component.setView('week');
    expect(localStorage.getItem('fortwo.calendarView')).toBe('week');
    const again = TestBed.createComponent(Calendar).componentInstance;
    expect(again.view()).toBe('week');
  });

  it('closes an untouched dialog with a tap next to it or Escape', async () => {
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask');
    component.newEvent();
    await component.dismissForm();
    expect(component.form()).toBeNull();

    component.editEvent(store.events[0]);

    component.editDetail();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await fixture.whenStable();
    expect(component.form()).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks before throwing away changes and keeps them on "no"', async () => {
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
    component.newEvent();
    component.patchForm({ title: 'Kino' });
    await component.dismissForm();
    expect(ask).toHaveBeenCalledWith('Änderungen verwerfen?', 'Verwerfen');
    expect(component.form()?.title).toBe('Kino');

    ask.mockResolvedValue(true);
    await component.dismissForm();
    expect(component.form()).toBeNull();
  });

  it('does not close the dialog while saving or while a question is open', async () => {
    const confirm = TestBed.inject(ConfirmService);
    component.newEvent();
    component.saving.set(true);
    await component.dismissForm();
    expect(component.form()).not.toBeNull();
    component.saving.set(false);

    void confirm.ask('Termin löschen?', 'Löschen');
    await component.dismissForm();
    expect(component.form()).not.toBeNull();
    confirm.answer(false);
  });

  it('lets Escape answer an open question first, the dialog stays', async () => {
    const confirm = TestBed.inject(ConfirmService);
    component.newEvent();
    component.patchForm({ title: 'Kino' });
    const answer = confirm.ask('Termin löschen?', 'Löschen');
    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault(); // what the confirm dialog does with the Escape it handles
    document.dispatchEvent(event);
    await fixture.whenStable();
    expect(component.form()?.title).toBe('Kino');
    confirm.answer(false);
    expect(await answer).toBe(false);
  });

  it('clears an old error when a dialog opens', () => {
    component.errorText.set('Laden fehlgeschlagen');
    component.newEvent();
    expect(component.errorText()).toBe('');
  });

  it('offers to unlock after "Später" and asks the vault on purpose', async () => {
    const vault = TestBed.inject(Vault);
    const ready = vi.spyOn(vault, 'ready').mockRejectedValue(new Error('noch nicht entsperrt'));
    component.errorText.set('Die Verschlüsselung ist auf diesem Gerät noch nicht entsperrt.');
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const button = () => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Jetzt entsperren'));
    expect(button()).toBeUndefined();

    vault.dismissed.set(true);
    fixture.detectChanges();
    button()!.click();
    await fixture.whenStable();
    expect(ready).toHaveBeenCalledWith(true);
    // "Später" again: the hint stays
    expect(component.errorText()).toContain('noch nicht entsperrt');
  });

  it('loads the shown year and marks the days with events in the year view', async () => {
    store.events.push({
      id: 'trip', title: 'Ferien', description: null, start: new Date(2026, 6, 30), end: new Date(2026, 7, 2),
      allDay: true, ownerId: 'me', householdId: null, category: null, seriesId: null, recurrence: null, recurrenceUntil: null, reminderMinutes: null, birthYear: null,
    });
    component.setView('year');
    await fixture.whenStable();
    const [from, to] = store.ranges.at(-1)!;
    expect([from, to]).toEqual([new Date(2026, 0, 1), new Date(2027, 0, 1)]);

    const page = component.pages()[1];
    const busy = page.yearMonths.flatMap((m) => m.days.filter((d) => d.busy).map((d) => `${d.date.getMonth() + 1}/${d.date.getDate()}`));
    expect(busy).toEqual(['7/30', '7/31', '8/1', '10/28']);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('[aria-label$="mit Terminen"]').length).toBe(4);
  });

  it('opens a day from the keyboard with the day number of a month cell', () => {
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button[aria-label="Mittwoch, 28. Oktober öffnen"]') as HTMLButtonElement;
    expect(button).toBeTruthy();
    button.click();
    expect(component.view()).toBe('day');
    expect(component.date()).toEqual(new Date(2026, 9, 28));
  });

  it('offers the hours of the day view as buttons for a new event', () => {
    component.setView('day');
    fixture.detectChanges();
    const slot = fixture.nativeElement.querySelector('button[aria-label="Neuer Termin um 14:00"]') as HTMLButtonElement;
    slot.click();
    expect(component.form()?.startTime).toBe('14:00');
  });

  it('offers the hours of the week view as buttons, after the events in the tab order', async () => {
    component.newEvent(new Date(2026, 9, 28, 9));
    component.patchForm({ title: 'Zahnarzt' });
    await component.saveEvent();
    component.setView('week');
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const slot = el.querySelector('button[aria-label="Neuer Termin am Mittwoch, 28. Oktober um 14:00"]') as HTMLButtonElement;
    const tile = [...el.querySelectorAll('button')].find((b) => b.title.startsWith('Zahnarzt'))!;
    expect(tile.compareDocumentPosition(slot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    slot.click();
    expect([component.form()?.startDate, component.form()?.startTime]).toEqual(['2026-10-28', '14:00']);
  });

  it('saves the event with Enter in the title, but not with Enter on a checkbox', async () => {
    const save = vi.spyOn(component, 'saveEvent').mockResolvedValue();
    component.newEvent();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const box = el.querySelector('[role=dialog] input[type=checkbox]') as HTMLInputElement;
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(save).not.toHaveBeenCalled();
    const title = el.querySelector('input[aria-label=Titel]') as HTMLInputElement;
    title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(save).toHaveBeenCalledTimes(1);
    const description = el.querySelector('[role=dialog] textarea');
    description?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('says when a series ends soon and extends it from this occurrence', async () => {
    component.newEvent(new Date(2026, 10, 2, 18));
    component.patchForm({ title: 'Yoga', recurrence: 'weekly', recurrenceUntil: '2026-11-16' }); // 21 days after today
    await component.saveEvent();
    const series = () => store.events.filter((e) => e.seriesId).sort((a, b) => a.start.getTime() - b.start.getTime());
    component.editEvent(series()[1]);
    component.editDetail();
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const hint = () => el.querySelector('[role=dialog] [role=status]')?.textContent ?? '';
    expect(hint()).toContain('Diese Serie endet am 16. November 2026.');
    const extend = [...el.querySelectorAll('[role=dialog] button')].find((b) => b.textContent?.trim() === 'Verlängern') as HTMLButtonElement;
    extend.click();
    fixture.detectChanges();
    expect(hint()).toContain('Neu bis 16. November 2027');
    await component.saveEvent();
    expect(series()[0].start).toEqual(new Date(2026, 10, 2, 18));
    expect(series().at(-1)?.start).toEqual(new Date(2027, 10, 15, 18));
    expect(new Set(series().map((e) => e.seriesId)).size).toBe(1);
  });

  it('shows no end hint for a series that runs on for long', async () => {
    const series = await createSeries(); // ends 35 days after today
    component.editEvent(series()[0]);
    component.editDetail();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelector('[role=dialog] [role=status]')).toBeNull();
  });

  it('shows a tapped event read-only first and opens the form from there', async () => {
    await fixture.whenStable();
    const event = store.events[0];
    component.editEvent(event);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    expect(component.form()).toBeNull();
    expect(el.querySelector('app-event-detail')?.textContent).toContain('Mittwoch, 28. Oktober 2026 · 09:00–10:00');

    const edit = [...el.querySelectorAll('app-event-detail button')].find((b) => b.textContent?.trim() === 'Bearbeiten') as HTMLButtonElement;
    edit.click();
    expect(component.detail()).toBeNull();
    expect(component.form()?.title).toBe('Zahnarzt');
  });

  it('deletes from the detail view at once with Rückgängig and closes it with Escape', async () => {
    await fixture.whenStable();
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask');
    const zahnarzt = store.events[0];
    const shown = () => component.pages()[1].monthDays.flatMap((d) => d.events.map((e) => e.id));
    component.editEvent(zahnarzt);
    await component.deleteDetail();
    expect(ask).not.toHaveBeenCalled();
    expect(component.detail()).toBeNull();
    expect(shown()).not.toContain('x');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('app-undo-toast')?.textContent).toContain('Zahnarztgelöscht');

    // Rückgängig: nothing was deleted on the server
    component.undoDelete();
    expect(shown()).toContain('x');
    expect(store.events).toEqual([zahnarzt]);

    // Without Rückgängig the delete happens once the time is up
    component.editEvent(zahnarzt);
    await component.deleteDetail();
    await component.commitDelete();
    expect(store.events).toEqual([]);
    expect(component.pendingDelete()).toBeNull();

    component.editEvent({ id: 'y', title: 'Kino', start: new Date(2026, 9, 29, 20), end: new Date(2026, 9, 29, 22), allDay: false, ownerId: 'me', householdId: null, category: null, seriesId: null, recurrence: null, recurrenceUntil: null, reminderMinutes: null, birthYear: null, description: null });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(component.detail()).toBeNull();
  });

  it('starts the time grid before now today, at the first event on other days, else in the morning', () => {
    const at = (top: number) => ({ event: store.events[0], top, height: 4, left: 0, width: 100 });
    expect(startHour([[at(50)]], new Date(2026, 9, 26, 14, 30))).toBe(13);
    expect(startHour([[at(50)], [at(25)]], null)).toBe(6);
    expect(startHour([[], []], null)).toBe(7);
    expect(startHour([[]], new Date(2026, 9, 26, 0, 10))).toBe(0);
    // Carried over from the evening before: the day still opens at its own first event
    const night = { event: { ...store.events[0], start: new Date(2026, 9, 27, 23), end: new Date(2026, 9, 28, 1) }, top: 0, height: 4, left: 0, width: 100 };
    expect(startHour([[night, at(37.5)]], null)).toBe(9);
  });

  it('describes when an event takes place', () => {
    const base = store.events[0];
    expect(whenLabel(base)).toBe('Mittwoch, 28. Oktober 2026 · 09:00–10:00');
    expect(whenLabel({ ...base, allDay: true, start: new Date(2026, 11, 27), end: new Date(2026, 11, 31) }))
      .toBe('Sonntag, 27. Dezember 2026 bis Mittwoch, 30. Dezember 2026');
    expect(whenLabel({ ...base, allDay: true, start: new Date(2026, 11, 27), end: new Date(2026, 11, 28) })).toBe('Sonntag, 27. Dezember 2026 · ganztägig');
    expect(whenLabel({ ...base, start: new Date(2026, 11, 27, 22), end: new Date(2026, 11, 28) })).toBe('Sonntag, 27. Dezember 2026 · 22:00–24:00');
    expect(whenLabel({ ...base, start: new Date(2026, 11, 27, 23), end: new Date(2026, 11, 28, 1) })).toBe('Sonntag, 27. Dezember 2026, 23:00 bis Montag, 28. Dezember 2026, 01:00');
  });

  it('joins the tiles of an event over several days in the month view', () => {
    const trip = { ...store.events[0], allDay: true, start: new Date(2026, 11, 26), end: new Date(2026, 11, 30) }; // Sa 26. – Di 29.
    expect(component.runOf(trip, new Date(2026, 11, 26))).toEqual({ before: false, after: true, quiet: false, width: 'calc(100% + 4px)' });
    expect(component.runOf(trip, new Date(2026, 11, 27))).toEqual({ before: true, after: true, quiet: true, width: 'calc(100% + 8px)' });
    // Monday starts a new row: the title shows again
    expect(component.runOf(trip, new Date(2026, 11, 28)).quiet).toBe(false);
    expect(component.runOf(trip, new Date(2026, 11, 29))).toEqual({ before: true, after: false, quiet: true, width: 'calc(100% + 4px)' });
    expect(component.runOf(store.events[0], new Date(2026, 9, 28))).toEqual({ before: false, after: false, quiet: false, width: null });
  });

  it('commits a waiting delete before the next one, once only, and brings the event back when it fails', async () => {
    await fixture.whenStable();
    const second = { ...store.events[0], id: 'y', title: 'Kino', start: new Date(2026, 9, 29, 20), end: new Date(2026, 9, 29, 22) };
    store.events.push(second);
    await component.reload();
    const remove = vi.spyOn(store, 'delete');
    component.editEvent(store.events[0]);
    await component.deleteDetail();
    await component.deleteDetail(); // double tap: nothing more
    component.editEvent(second);
    await component.deleteDetail();
    await fixture.whenStable();
    expect(remove.mock.calls).toEqual([['x']]);
    expect(component.pendingDelete()?.id).toBe('y');

    remove.mockRejectedValueOnce(new Error('offline'));
    await component.commitDelete();
    expect(component.errorText()).toBe('offline');
    expect(component.pages()[1].monthDays.flatMap((d) => d.events.map((e) => e.id))).toContain('y');
  });

  describe('todos', () => {
    const todo = (changes: Partial<Todo>): Todo => ({
      id: 't0', title: 'Müll', note: null, due: new Date(2026, 9, 26), allDay: true, ownerId: 'me', householdId: null,
      assigneeId: null, alternate: false, recurrence: null, reminderMinutes: null, doneAt: null, doneBy: null, ...changes,
    });
    const reload = async () => {
      await component.loadTodos();
      fixture.detectChanges();
    };
    const cell = (day: number) => component.pages()[1].monthDays.find((d) => d.inMonth && d.date.getDate() === day)!;

    it('shows how many are open per day; overdue ones also on today, in red', async () => {
      todoStore.todos.push(todo({ id: 'a', title: 'Steuern', due: new Date(2026, 9, 22) }), todo({ id: 'b' }), todo({ id: 'c', doneAt: new Date() }));
      await reload();
      expect(cell(22).todos).toEqual({ open: 1, late: true, done: 0 });
      expect(cell(26).todos).toEqual({ open: 2, late: true, done: 1 });
      expect(component.todoButton().open).toBe(2);
      const badge = [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '2 offene Todos');
      expect(badge).toBeDefined();
    });

    it('adds a todo for the day of the sheet with the quick field', async () => {
      component.openTodos(new Date(2026, 9, 28));
      await component.quickAddTodo('Velo flicken');
      expect(todoStore.todos.map((t) => [t.title, t.due, t.householdId])).toEqual([['Velo flicken', new Date(2026, 9, 28), null]]);
      expect(cell(28).todos.open).toBe(1);
    });

    it('ticks a repeating household todo and hands the next one to the other person', async () => {
      todoStore.todos.push(todo({ id: 'm', householdId: 'h1', recurrence: 'weekly', alternate: true, assigneeId: 'me' }));
      await reload();
      await component.toggleTodo(component.todos()[0]);
      const next = component.todos().find((t) => !t.doneAt)!;
      expect(next.due).toEqual(new Date(2026, 10, 2));
      expect(next.assigneeId).toBe('u2');
      await component.toggleTodo(component.todos().find((t) => t.id === 'm')!);
      expect(component.todos().map((t) => t.id)).toEqual(['m']);
    });

    it('turns a new event into a todo with its title and day, and back', () => {
      component.newEvent(new Date(2026, 9, 30, 14));
      component.patchForm({ title: 'Geschenk' });
      component.switchToTodo();
      expect(component.form()).toBeNull();
      expect(component.todoForm()).toMatchObject({ title: 'Geschenk', dueDate: '2026-10-30' });
      component.patchTodo({ dueTime: '10:00' });
      component.switchToEvent();
      expect(component.form()).toMatchObject({ title: 'Geschenk', startDate: '2026-10-30', startTime: '10:00' });
    });

    it('remembers the household of the last saved todo for the next one', async () => {
      component.newTodo(new Date(2026, 9, 27));
      component.patchTodo({ title: 'Einkaufen', householdChoice: 'h1' });
      component.patchTodo({ who: 'u2' });
      await component.saveTodo();
      expect(todoStore.todos[0]).toMatchObject({ householdId: 'h1', assigneeId: 'u2' });
      component.newTodo();
      expect(component.todoForm()?.householdChoice).toBe('h1');
    });

    it('deletes a todo with Rückgängig', async () => {
      todoStore.todos.push(todo({ id: 'x' }));
      await reload();
      component.removeTodo(component.todos()[0]);
      expect(component.visibleTodos()).toEqual([]);
      component.undoTodoDelete();
      expect(component.visibleTodos().length).toBe(1);
      component.removeTodo(component.todos()[0]);
      await component.commitTodoDelete();
      expect(todoStore.todos).toEqual([]);
    });
  });
});
