import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { Finance, EXAMPLE_ROWS } from './finance';
import { BudgetConflict, BudgetLocked, BudgetStore, FinancePlan } from '../../features/finance/budget-store';
import { Vault } from '../../features/crypto/vault';
import { ConfirmService } from '../../components/confirm/confirm';
import { Household, HouseholdStore } from '../../features/households/household-store';
import { MonthBudget } from '../../features/finance/allocate';

const ME = 'user-a';

// In-memory stand-ins for the Supabase tables
class FakeHouseholdStore {
  households: Household[] = [];
  async list() { return [...this.households]; }
}

class FakeBudgetStore {
  plans: FinancePlan[] = [];
  rows = new Map<string, MonthBudget>();
  private nextId = 1;

  // Plans whose months cannot be read on this account; an error for the next listPlans
  lockedPlans = new Set<string>();
  listError: Error | null = null;
  updates: { id: string; changes: { name?: string; householdId?: string | null; fromHouseholdId?: string | null } }[] = [];
  async userId() { return ME; }
  async listPlans() {
    const error = this.listError;
    this.listError = null;
    if (error) throw error;
    return [...this.plans];
  }
  async createPlan(name: string, householdId: string | null) {
    const plan = { id: `p${this.nextId++}`, name, ownerId: ME, householdId };
    this.plans.push(plan);
    return plan;
  }
  async updatePlan(id: string, changes: { name?: string; householdId?: string | null; fromHouseholdId?: string | null }) {
    this.updates.push({ id, changes });
    const { fromHouseholdId, ...plain } = changes;
    if (fromHouseholdId !== undefined && fromHouseholdId !== this.plans.find((p) => p.id === id)?.householdId) throw new Error('anderen Gerät');
    // Moving encrypts the months again, which gives them new versions
    if (plain.householdId !== undefined && plain.householdId !== this.plans.find((p) => p.id === id)?.householdId) {
      for (const key of this.versions.keys()) if (key.startsWith(id + '/')) this.versions.set(key, `moved${this.nextVersion++}`);
    }
    this.plans = this.plans.map((p) => (p.id === id ? { ...p, ...plain } : p));
  }
  async deletePlan(id: string) { this.plans = this.plans.filter((p) => p.id !== id); }
  async latestMonth(planId: string, until = '9999-12') {
    const months = [...this.rows.keys()].filter((k) => k.startsWith(planId + '/')).map((k) => k.split('/')[1]).filter((m) => m <= until).sort();
    return months.at(-1) ?? null;
  }
  async load(planId: string, month: string) { return this.rows.get(`${planId}/${month}`) ?? null; }
  async monthsAfter(planId: string, month: string) {
    return [...this.rows.keys()].filter((k) => k.startsWith(planId + '/')).map((k) => k.split('/')[1]).filter((m) => m > month).sort();
  }
  async loadVersioned(planId: string, month: string) {
    const budget = this.rows.get(`${planId}/${month}`);
    if (!budget) return null;
    const key = `${planId}/${month}`;
    if (!this.versions.has(key)) this.versions.set(key, 'v0');
    return { budget: structuredClone(budget), version: this.versions.get(key)! };
  }
  async loadRange(planId: string, from: string, to: string) {
    return [...this.rows.entries()]
      .filter(([key]) => key.startsWith(planId + '/') && key.split('/')[1] >= from && key.split('/')[1] <= to)
      .map(([, budget]) => budget);
  }
  loadUntil(planId: string, to: string) { return this.loadRange(planId, '0000-01', to); }
  // Version per month like updated_at; bumped on every save, also by "someone else"
  versions = new Map<string, string>();
  saves: { month: string; version: string | null; force: boolean }[] = [];
  private nextVersion = 1;
  async loadForEditing(planId: string, to: string) {
    if (this.lockedPlans.has(planId)) throw new BudgetLocked();
    return { budgets: await this.loadUntil(planId, to), version: this.versions.get(`${planId}/${to}`) ?? null };
  }
  async save(planId: string, budget: MonthBudget, version: string | null = null, force = false) {
    const key = `${planId}/${budget.month}`;
    this.saves.push({ month: budget.month, version, force });
    if (!force && (this.versions.get(key) ?? null) !== version) throw new BudgetConflict();
    this.rows.set(key, structuredClone(budget));
    const next = `v${this.nextVersion++}`;
    this.versions.set(key, next);
    return next;
  }
  // Another member saves the month
  saveAsOther(planId: string, budget: MonthBudget) {
    const key = `${planId}/${budget.month}`;
    this.rows.set(key, structuredClone(budget));
    this.versions.set(key, `other${this.nextVersion++}`);
  }
}

const BUDGET: MonthBudget = {
  month: '2026-10',
  startBalance: 200,
  carryOverride: 200,
  incomes: [{ name: 'Lohn', amount: 3000 }],
  expenses: [{ name: 'Miete', amountPerUnit: 1400, quantity: 1 }],
  priorities: [
    { kind: 'debt', name: 'Rechnung', amount: 500, desiredRate: null },
    { kind: 'debt', name: 'Kreditkarte', amount: 1500, desiredRate: null },
  ],
};

describe('Finance', () => {
  let store: FakeBudgetStore;
  let households: FakeHouseholdStore;
  let vault: { keysVersion: ReturnType<typeof signal<number>>; dismissed: ReturnType<typeof signal<boolean>>; ready: (ask?: boolean) => Promise<void> };
  let fixture: ComponentFixture<Finance>;
  let component: Finance;

  async function create() {
    await TestBed.configureTestingModule({
      imports: [Finance],
      providers: [
        provideRouter([]),
        { provide: BudgetStore, useValue: store },
        { provide: HouseholdStore, useValue: households },
        { provide: Vault, useValue: vault },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Finance);
    component = fixture.componentInstance;
    await fixture.whenStable();
  }

  async function createPlan(name: string, choice = 'private', example = false) {
    component.openNewPlan();
    component.withExample = example;
    component.planName = name;
    component.householdChoice = choice;
    await component.createPlan();
    await fixture.whenStable();
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 9, 26));
    localStorage.clear();
    store = new FakeBudgetStore();
    households = new FakeHouseholdStore();
    vault = { keysVersion: signal(0), dismissed: signal(false), ready: async () => {} };
  });

  afterEach(() => vi.useRealTimers());

  it('asks for a first plan without forcing a household', async () => {
    await create();
    expect(component.state()).toBe('empty');
    expect(component.panel()).toBe('new');
    expect(component.householdChoice).toBe('private');
  });

  it('creates a private plan without any household', async () => {
    await create();
    await createPlan('Mein Budget');

    expect(store.plans).toEqual([{ id: 'p1', name: 'Mein Budget', ownerId: ME, householdId: null }]);
    expect(component.state()).toBe('ready');
    expect(component.budget()).toEqual({ month: '2026-10', startBalance: 0, carryOverride: null, incomes: [], expenses: [], priorities: [] });
  });

  it('fills the first plan with example rows on request and shows the hints until Verstanden', async () => {
    await create();
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Mit Beispiel starten');
    await createPlan('Mein Budget', 'private', true);
    fixture.detectChanges();
    expect(component.budget()).toMatchObject(EXAMPLE_ROWS);
    expect(component.expenseChanges()).toEqual([]);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('So funktioniert der Plan');
    component.dismissHints();
    fixture.detectChanges();
    expect(el.textContent).not.toContain('So funktioniert der Plan');
    expect(localStorage.getItem('fortwo.financeHintsSeen')).toBe('1');

    // A second plan starts empty and offers no example
    component.openNewPlan();
    fixture.detectChanges();
    expect(el.textContent).not.toContain('Mit Beispiel starten');
    component.planName = 'Zweiter';
    await component.createPlan();
    expect(component.budget().incomes).toEqual([]);
  });

  it('adds a monthly expense from the + in the header and puts the cursor in its name', async () => {
    await create();
    await createPlan('Mein Budget');
    component.showSummary.set(true);
    fixture.detectChanges();
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    component.addExpenseFromHeader();
    fixture.detectChanges();
    vi.runAllTimers();
    expect(component.showSummary()).toBe(false);
    expect(component.budget()?.expenses).toEqual([{ name: '', amountPerUnit: 0, quantity: 1 }]);
    const inputs = fixture.nativeElement.querySelectorAll('[data-expense-name]');
    expect(inputs.length).toBe(1);
    expect(document.activeElement).toBe(inputs[0]);
    expect(scroll).toHaveBeenCalled();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it('creates a plan only once when the button is tapped twice', async () => {
    await create();
    component.planName = 'Mein Budget';
    await Promise.all([component.createPlan(), component.createPlan()]);
    expect(store.plans.length).toBe(1);
    expect(component.busy()).toBe(false);
  });

  it('offers only households that use the finance module', async () => {
    households.households.push(
      { id: 'h1', name: 'Wir zwei', inviteCode: 'A', memberCount: 2, modules: ['finance', 'calendar'] },
      { id: 'h2', name: 'Familie', inviteCode: 'B', memberCount: 5, modules: ['calendar'] },
    );
    store.plans.push({ id: 'hidden', name: 'Familienbudget', ownerId: 'user-b', householdId: 'h2' });
    await create();

    expect(component.financeHouseholds().map((h) => h.name)).toEqual(['Wir zwei']);
    expect(component.plans().length).toBe(0);

    await createPlan('Gemeinsam', 'h1');
    expect(component.plan()?.householdId).toBe('h1');
    expect(component.planHousehold()?.name).toBe('Wir zwei');
  });

  it('shares a private plan later and makes it private again', async () => {
    households.households.push({ id: 'h9', name: 'Wir zwei', inviteCode: 'X', memberCount: 2, modules: ['finance'] });
    await create();
    await createPlan('Mein Budget');

    component.openSettings();
    component.householdChoice = 'h9';
    await component.saveSettings();
    expect(store.plans[0].householdId).toBe('h9');

    component.openSettings();
    expect(component.householdChoice).toBe('h9');
    component.householdChoice = 'private';
    await component.saveSettings();
    expect(store.plans[0].householdId).toBeNull();
  });

  it('keeps budgets of different plans apart and saves after a short delay', async () => {
    await create();
    await createPlan('A');
    await createPlan('B');

    component.addIncome();
    component.setItem('incomes', 0, 'name', 'Lohn');
    component.setItem('incomes', 0, 'amount', '4000');
    expect(component.saveState()).toBe('saving');
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.rows.get('p2/2026-10')?.incomes).toEqual([{ name: 'Lohn', amount: 4000 }]);
    expect(component.saveState()).toBe('saved');

    await component.selectPlan('p1');
    expect(component.budget().incomes).toEqual([]);
  });

  it('only lets the owner edit a plan', async () => {
    households.households.push({ id: 'h1', name: 'Wir zwei', inviteCode: 'A', memberCount: 2, modules: ['finance'] });
    store.plans.push({ id: 'shared', name: 'Von Partner', ownerId: 'user-b', householdId: 'h1' });
    await create();
    expect(component.plan()?.id).toBe('shared');
    expect(component.isOwner()).toBe(false);
  });

  describe('saving a shared month', () => {
    async function openShared() {
      store.plans.push({ id: 'p0', name: 'Haushalt', ownerId: ME, householdId: null });
      store.saveAsOther('p0', BUDGET);
      await create();
      expect(component.budget().month).toBe('2026-10');
    }

    it('saves with the loaded version and keeps the next version for the next save', async () => {
      await openShared();
      const loaded = store.versions.get('p0/2026-10');
      component.setItem('incomes', 0, 'amount', '3100');
      await vi.advanceTimersByTimeAsync(1000);
      const first = store.versions.get('p0/2026-10');
      component.setItem('incomes', 0, 'amount', '3200');
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.saves.map((x) => x.version)).toEqual([loaded, first]);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3200);
      expect(component.saveState()).toBe('saved');
    });

    it('asks when someone else saved meanwhile and keeps mine unless the new version is chosen', async () => {
      await openShared();
      const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
      store.saveAsOther('p0', { ...BUDGET, incomes: [{ name: 'Lohn', amount: 9999 }] });
      component.setItem('incomes', 0, 'amount', '3100');
      await vi.advanceTimersByTimeAsync(1000);
      expect(ask.mock.calls[0][0]).toContain('inzwischen geändert');
      expect(ask.mock.calls[0].slice(1)).toEqual(['Neue Version laden', 'Meine behalten']);
      expect(store.saves.at(-1)?.force).toBe(true);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3100);
      expect(component.saveState()).toBe('saved');

      // The version from the forced save counts from now on: no new question
      component.setItem('incomes', 0, 'amount', '3200');
      await vi.advanceTimersByTimeAsync(1000);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3200);
    });

    it('loads the other version when I choose it', async () => {
      await openShared();
      vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
      store.saveAsOther('p0', { ...BUDGET, incomes: [{ name: 'Lohn', amount: 9999 }] });
      component.setItem('incomes', 0, 'amount', '3100');
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(9999);
      expect(component.budget().incomes[0].amount).toBe(9999);

      // Editing the reloaded version saves without a question
      component.setItem('incomes', 0, 'amount', '5000');
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(5000);
    });

    it('saves what was typed while the next month loads into the old month, not the new one', async () => {
      await openShared();
      let release!: () => void;
      const slow = new Promise<void>((resolve) => (release = resolve));
      const save = store.save.bind(store);
      vi.spyOn(store, 'save').mockImplementationOnce(async (...args) => {
        await slow;
        return save(...args);
      });
      component.setItem('incomes', 0, 'amount', '3100');
      const switching = component.goToNextMonth(); // waits for the slow save
      await vi.advanceTimersByTimeAsync(0);
      component.setItem('incomes', 0, 'amount', '3333'); // still October on screen
      release();
      await switching;
      await vi.advanceTimersByTimeAsync(1000);

      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3333);
      expect(component.budget().month).toBe('2026-11');
      expect(store.rows.has('p0/2026-11')).toBe(false); // carried over only, not saved
      expect(component.budget().incomes[0].amount).toBe(3333); // carried from the saved October
    });

    it('saves at once when the app goes to the background', async () => {
      await openShared();
      component.setItem('incomes', 0, 'amount', '3100');
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3100);
      delete (document as { visibilityState?: unknown }).visibilityState;
    });

    it('does not save while the app is in front without a typing pause', async () => {
      await openShared();
      component.setItem('incomes', 0, 'amount', '3100');
      document.dispatchEvent(new Event('visibilitychange')); // visible
      await vi.advanceTimersByTimeAsync(100);
      expect(store.saves).toHaveLength(0);
    });
  });

  it('opens the current month, carried over from the last saved month', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2026-08', { ...BUDGET, month: '2026-08' });
    store.rows.set('p0/2026-12', { ...BUDGET, month: '2026-12' });
    await create();
    expect(component.budget().month).toBe('2026-10'); // today, not the newest (December)
    expect(component.budget().incomes).toEqual(BUDGET.incomes);
  });

  it('opens the newest month of a plan that only has later months', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2027-01', { ...BUDGET, month: '2027-01' });
    await create();
    expect(component.budget().month).toBe('2027-01');
  });

  it('opens the newest month and carries it over into the next one', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2026-10', BUDGET);
    await create();
    expect(component.budget().month).toBe('2026-10');

    await component.goToNextMonth();
    expect(component.budget().month).toBe('2026-11');
    expect(component.budget().priorities).toEqual([{ kind: 'debt', name: 'Kreditkarte', amount: 200, desiredRate: null }]);
    expect(component.budget().incomes).toEqual(BUDGET.incomes);
  });

  it('carries the previous balance over, can be set by hand and reset', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2026-10', { ...BUDGET, priorities: [] }); // 200 + 3000 - 1400 = 1800
    store.rows.set('p0/2026-11', { ...BUDGET, month: '2026-11', startBalance: 0, carryOverride: null, priorities: [] });
    await create();
    expect(component.budget().month).toBe('2026-10'); // today
    await component.goToNextMonth();
    expect(component.budget().month).toBe('2026-11');
    expect(component.budget().startBalance).toBe(1800);
    expect(component.computedCarry()).toBe(1800);

    component.setCarry(1000);
    expect(component.budget().carryOverride).toBe(1000);
    expect(component.result().endBalance).toBe(2600);
    await vi.advanceTimersByTimeAsync(1000);
    await component.goToNextMonth(); // December follows the override
    expect(component.budget().startBalance).toBe(2600);

    await component.goToPreviousMonth();
    component.resetCarry();
    expect(component.budget().carryOverride).toBeNull();
    expect(component.budget().startBalance).toBe(1800);
  });

  it('mixes debts and savings in one priority list with desired payments', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2026-10', { ...BUDGET, incomes: [{ name: 'Lohn', amount: 3500 }] });
    await create();

    component.addPriority('saving');
    component.setItem('priorities', 2, 'name', 'Ferien');
    component.setItem('priorities', 2, 'amount', 1000);
    component.setItem('priorities', 2, 'desiredRate', 300);
    component.move(2, -1);
    component.move(1, -1);
    component.setItem('priorities', 1, 'desiredRate', 200); // Rechnung: only 200 this month
    expect(component.budget().priorities.map((p) => p.name)).toEqual(['Ferien', 'Rechnung', 'Kreditkarte']);
    // 2300 left after rent: Ferien 300, Rechnung 200, Kreditkarte gets the rest
    expect(component.result().priorities.map((p) => p.payment)).toEqual([300, 200, 1500]);

    component.setItem('priorities', 1, 'desiredRate', '');
    expect(component.budget().priorities[1].desiredRate).toBeNull();
    component.setItem('priorities', 0, 'kind', 'debt');
    expect(component.result().debtTotal).toBe(2300);
  });

  it('saves pending edits before showing the summary of the open month', async () => {
    store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
    store.rows.set('p0/2026-10', BUDGET);
    await create();

    component.setItem('incomes', 0, 'amount', 3500);
    await component.openSummary();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.rows.get('p0/2026-10')?.incomes[0].amount).toBe(3500);
    expect(component.visibilityLabel()).toBe('Privat');
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Oktober 2026');
    expect(text).toContain('Kreditkarte');
    expect(text).toContain('Kontostand Ende');
  });

  describe('changed monthly expenses and the following months', () => {
    const expense = (name: string, amountPerUnit: number, extra: object = {}) => ({ name, amountPerUnit, quantity: 1, ...extra });
    const month = (m: string, expenses: object[]) => ({ ...BUDGET, month: m, expenses }) as MonthBudget;
    async function open() {
      store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
      store.rows.set('p0/2026-10', month('2026-10', [expense('Miete', 1400), expense('Handy', 30), expense('Velo', 300, { oneTime: true })]));
      store.rows.set('p0/2026-12', month('2026-12', [expense('Miete', 1400), expense('Handy', 25), expense('Zahnarzt', 200, { oneTime: true })]));
      store.rows.set('p0/2027-02', month('2027-02', [expense('Miete', 1500)]));
      await create();
      fixture.detectChanges();
    }
    const offer = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')].find((b) => b.textContent?.includes('Auch für die folgenden Monate'));

    it('offers nothing until a monthly expense changes, and nothing for one-time ones', async () => {
      await open();
      expect(offer()).toBeUndefined();
      component.setItem('expenses', 2, 'amountPerUnit', 350); // one-time: stays in this month
      fixture.detectChanges();
      expect(offer()).toBeUndefined();
      component.setItem('expenses', 0, 'amountPerUnit', 1450);
      fixture.detectChanges();
      expect(offer()).toBeDefined();
      expect(fixture.nativeElement.textContent).toContain('Die 2 gespeicherten Folgemonate behalten die alten.');
      component.setItem('expenses', 0, 'amountPerUnit', 1400); // back as it was
      fixture.detectChanges();
      expect(offer()).toBeUndefined();
    });

    it('removes a row at once and puts it back at its place with Rückgängig', async () => {
      await open();
      const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask');
      const names = () => component.budget().expenses.map((e) => e.name);
      const before = names();
      component.removeItem('expenses', 1);
      expect(ask).not.toHaveBeenCalled();
      expect(names()).toEqual(before.filter((_, i) => i !== 1));
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-undo-toast')?.textContent).toContain(`${before[1]}gelöscht`);
      component.undoRemove();
      expect(names()).toEqual(before);
      expect(component.removedRow()).toBeNull();
    });

    it('does not put a removed row into another plan that was opened meanwhile', async () => {
      store.plans.push({ id: 'p9', name: 'Ferien', ownerId: ME, householdId: null });
      store.rows.set('p9/2026-10', month('2026-10', [expense('Hotel', 500)]));
      await open();
      await component.selectPlan('p0');
      component.removeItem('expenses', 0);
      await component.selectPlan('p9');
      expect(component.plan()?.id).toBe('p9');
      expect(component.budget().month).toBe('2026-10');
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('app-undo-toast')).toBeNull();
      component.undoRemove();
      expect(component.budget().expenses.map((e) => e.name)).toEqual(['Hotel']);
    });

    it('takes a changed, added and removed monthly expense into the saved later months', async () => {
      await open();
      component.setItem('expenses', 0, 'amountPerUnit', 1450);
      component.addExpense(false);
      component.setItem('expenses', 3, 'name', 'Streaming');
      component.setItem('expenses', 3, 'amountPerUnit', 15);
      vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
      await component.removeItem('expenses', 1); // Handy
      await component.applyToFollowing();
      fixture.detectChanges();

      expect(store.rows.get('p0/2026-10')!.expenses.map((e) => `${e.name} ${e.amountPerUnit}`)).toEqual(['Miete 1450', 'Velo 300', 'Streaming 15']);
      // December had its own Handy price: that stays, like its one-time expense
      expect(store.rows.get('p0/2026-12')!.expenses.map((e) => `${e.name} ${e.amountPerUnit}`)).toEqual(['Miete 1450', 'Handy 25', 'Zahnarzt 200', 'Streaming 15']);
      // February already plans a higher rent: it keeps it and only gets the new expense
      expect(store.rows.get('p0/2027-02')!.expenses.map((e) => `${e.name} ${e.amountPerUnit}`)).toEqual(['Miete 1500', 'Streaming 15']);
      expect(offer()).toBeUndefined();
      expect(fixture.nativeElement.textContent).toContain('In 2 Folgemonate übernommen. Ausgaben, die dort einen eigenen Betrag haben, bleiben so.');

      // A month in between that was never saved copies October anyway
      await component.goToNextMonth();
      expect(component.budget().expenses.map((e) => e.name)).toEqual(['Miete', 'Streaming']);
    });

    it('does not take changes over when this month could not be saved, and keeps what was typed meanwhile', async () => {
      await open();
      component.setItem('expenses', 0, 'amountPerUnit', 1450);
      const save = store.save.bind(store);
      const failing = vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('offline'));
      await component.applyToFollowing();
      expect(component.saveState()).toBe('error');
      expect(component.followingError()).toContain('noch nicht gespeichert');
      expect(store.rows.get('p0/2026-12')!.expenses[0].amountPerUnit).toBe(1400);
      failing.mockImplementation(save);

      // A change typed while the later months are saved stays offered
      const load = store.loadVersioned.bind(store);
      vi.spyOn(store, 'loadVersioned').mockImplementation(async (planId, month) => {
        if (month === '2026-12') component.setItem('expenses', 1, 'amountPerUnit', 35);
        return load(planId, month);
      });
      component.setItem('expenses', 0, 'amountPerUnit', 1460);
      await component.applyToFollowing();
      expect(store.rows.get('p0/2026-12')!.expenses[0].amountPerUnit).toBe(1460);
      fixture.detectChanges();
      expect(offer()).toBeDefined();
    });

    it('says so when a later month was changed by someone else meanwhile, and keeps the offer', async () => {
      await open();
      component.setItem('expenses', 0, 'amountPerUnit', 1450);
      const save = store.save.bind(store);
      vi.spyOn(store, 'save').mockImplementation(async (planId, budget, version, force) => {
        if (budget.month === '2026-12') throw new BudgetConflict();
        return save(planId, budget, version, force);
      });
      await component.applyToFollowing();
      fixture.detectChanges();
      expect(component.followingError()).toContain('Folgemonat wurde gerade');
      expect(component.saveState()).not.toBe('error'); // this month itself is saved
      expect(offer()).toBeDefined();
      // Trying again works without typing anything first
      vi.mocked(store.save).mockImplementation(save);
      await component.applyToFollowing();
      expect(store.rows.get('p0/2026-12')!.expenses[0].amountPerUnit).toBe(1450);
      expect(component.followingError()).toBe('');
    });

    it('offers nothing when there are no saved months after this one', async () => {
      store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
      store.rows.set('p0/2026-10', month('2026-10', [expense('Miete', 1400)]));
      await create();
      component.setItem('expenses', 0, 'amountPerUnit', 1450);
      fixture.detectChanges();
      expect(offer()).toBeUndefined();
    });
  });

  describe('encryption', () => {
    const buttons = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll('button')];
    const button = (text: string) => buttons().find((b) => b.textContent?.includes(text));

    it('opens a readable plan instead of a remembered one whose key is missing', async () => {
      store.plans.push(
        { id: 'locked', name: '🔒 Verschlüsselt', ownerId: 'user-b', householdId: null, locked: true },
        { id: 'ok', name: 'Mein Budget', ownerId: ME, householdId: null }
      );
      localStorage.setItem('financeSelectedPlan', 'locked');
      await create();
      expect(component.plan()?.id).toBe('ok');
      expect(component.state()).toBe('ready');
    });

    it('shows why a plan cannot be read, lets another plan or a new one open and the owner delete it', async () => {
      store.plans.push(
        { id: 'p0', name: '🔒 Verschlüsselt', ownerId: ME, householdId: null, locked: true },
        { id: 'p1', name: 'Lesbar', ownerId: ME, householdId: null }
      );
      await create();
      await component.selectPlan('p0');
      fixture.detectChanges();
      expect(component.state()).toBe('error');
      expect(component.errorText()).toContain('Schlüssel');
      expect(fixture.nativeElement.querySelector('app-select')).not.toBeNull();
      expect(button('Plan löschen')).toBeDefined();

      button('Neuer Plan')!.click();
      expect(component.state()).toBe('empty');
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).not.toContain('noch keinen Finanzplan');
      component.closePanel();
      await vi.waitFor(() => expect(component.state()).toBe('error'));
      expect(component.panel()).toBe('none');

      await component.selectPlan('p1');
      expect(component.state()).toBe('ready');
      expect(component.planLocked()).toBe(false);
    });

    it('does not offer to delete a household plan the other members may still read', async () => {
      households.households.push({ id: 'h1', name: 'Wir zwei', inviteCode: 'A', memberCount: 2, modules: ['finance'] });
      store.plans.push({ id: 'p0', name: '🔒 Verschlüsselt', ownerId: ME, householdId: 'h1', locked: true });
      await create();
      fixture.detectChanges();
      expect(component.state()).toBe('error');
      expect(button('Plan löschen')).toBeUndefined();
      expect(component.budget().incomes).toEqual([]);
    });

    it('offers to unlock after "Später" and loads once the keys are there', async () => {
      store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
      store.listError = new Error('Die Verschlüsselung ist auf diesem Gerät noch nicht entsperrt.');
      const ready = vi.spyOn(vault, 'ready');
      vault.dismissed.set(true);
      await create();
      fixture.detectChanges();
      expect(component.state()).toBe('error');

      button('Jetzt entsperren')!.click();
      await fixture.whenStable();
      expect(ready).toHaveBeenCalledWith(true);

      // The vault reports the keys
      vault.dismissed.set(false);
      vault.keysVersion.update((v) => v + 1);
      fixture.detectChanges();
      await fixture.whenStable();
      await vi.waitFor(() => expect(component.state()).toBe('ready'));
      expect(component.plan()?.id).toBe('p0');
    });

    it('does not reload a readable page when a key arrives', async () => {
      store.plans.push({ id: 'p0', name: 'Mein Budget', ownerId: ME, householdId: null });
      await create();
      component.addIncome();
      const lists = vi.spyOn(store, 'listPlans');
      vault.keysVersion.update((v) => v + 1);
      fixture.detectChanges();
      await fixture.whenStable();
      expect(lists).not.toHaveBeenCalled();
      expect(component.budget().incomes.length).toBe(1);
    });

    it('saves what was typed before moving a plan and keeps saving with the new version', async () => {
      households.households.push({ id: 'h9', name: 'Wir zwei', inviteCode: 'X', memberCount: 2, modules: ['finance'] });
      await create();
      await createPlan('Mein Budget');
      component.addIncome();
      component.setItem('incomes', 0, 'amount', '100');

      component.openSettings();
      component.householdChoice = 'h9';
      await component.saveSettings();
      expect(store.rows.get('p1/2026-10')?.incomes).toEqual([{ name: '', amount: 100 }]);
      expect(store.plans[0].householdId).toBe('h9');

      component.setItem('incomes', 0, 'amount', '200');
      await vi.advanceTimersByTimeAsync(1000);
      expect(component.saveState()).toBe('saved');
      expect(store.rows.get('p1/2026-10')?.incomes).toEqual([{ name: '', amount: 200 }]);
    });

    it('saves what is typed during a move after it, with the new version and without asking', async () => {
      households.households.push({ id: 'h9', name: 'Wir zwei', inviteCode: 'X', memberCount: 2, modules: ['finance'] });
      await create();
      await createPlan('Mein Budget');
      component.addIncome();
      await vi.advanceTimersByTimeAsync(1000);
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'ask');

      let finish!: () => void;
      const update = store.updatePlan.bind(store);
      store.updatePlan = async (id, changes) => {
        await new Promise<void>((resolve) => (finish = resolve));
        return update(id, changes);
      };
      component.openSettings();
      component.householdChoice = 'h9';
      const saving = component.saveSettings();
      await vi.advanceTimersByTimeAsync(0);
      component.setItem('incomes', 0, 'amount', '300');
      await vi.advanceTimersByTimeAsync(1000);
      finish();
      await saving;
      await vi.advanceTimersByTimeAsync(1000);
      await component.flushSave();
      expect(confirm).not.toHaveBeenCalled();
      expect(component.saveState()).toBe('saved');
      expect(store.rows.get('p1/2026-10')?.incomes).toEqual([{ name: '', amount: 300 }]);
      expect(store.plans[0].householdId).toBe('h9');
    });

    it('does not ask about someone else after a failed move that saved the months again', async () => {
      households.households.push({ id: 'h9', name: 'Wir zwei', inviteCode: 'X', memberCount: 2, modules: ['finance'] });
      await create();
      await createPlan('Mein Budget');
      component.addIncome();
      await vi.advanceTimersByTimeAsync(1000);
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'ask');
      store.updatePlan = async (id) => {
        for (const key of store.versions.keys()) if (key.startsWith(id + '/')) store.versions.set(key, `back${key}`);
        throw new Error('offline');
      };
      component.openSettings();
      component.householdChoice = 'h9';
      await component.saveSettings();
      expect(component.errorText()).toBe('offline');
      component.closePanel();
      component.setItem('incomes', 0, 'amount', '50');
      await vi.advanceTimersByTimeAsync(1000);
      await component.flushSave();
      expect(confirm).not.toHaveBeenCalled();
      expect(store.rows.get('p1/2026-10')?.incomes).toEqual([{ name: '', amount: 50 }]);
    });

    it('tells where the plan was when the form opened, so a move elsewhere is not undone', async () => {
      households.households.push({ id: 'h9', name: 'Wir zwei', inviteCode: 'X', memberCount: 2, modules: ['finance'] });
      store.plans.push({ id: 'p0', name: 'Budget', ownerId: ME, householdId: 'h9' });
      await create();
      component.openSettings();
      // Moved to private on another device meanwhile
      store.plans[0] = { ...store.plans[0], householdId: null };
      component.planName = 'Neu';
      await component.saveSettings();
      expect(store.updates[0].changes.fromHouseholdId).toBe('h9');
      expect(component.errorText()).toContain('anderen Gerät');
      expect(store.plans[0]).toMatchObject({ name: 'Budget', householdId: null });
    });

    it('does not ask when the month was only encrypted again and the version could not be read', async () => {
      store.plans.push({ id: 'p0', name: 'Budget', ownerId: ME, householdId: null });
      store.saveAsOther('p0', BUDGET);
      await create();
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'ask');
      // Same content saved again (e.g. re-encrypted) without this page learning the new version
      store.versions.set('p0/2026-10', 'reencrypted');
      component.addIncome();
      await vi.advanceTimersByTimeAsync(1000);
      await component.flushSave();
      expect(confirm).not.toHaveBeenCalled();
      expect(component.saveState()).toBe('saved');
      expect(store.rows.get('p0/2026-10')?.incomes.length).toBe(BUDGET.incomes.length + 1);
    });

    it('still asks when someone else really changed the month', async () => {
      store.plans.push({ id: 'p0', name: 'Budget', ownerId: ME, householdId: null });
      store.saveAsOther('p0', BUDGET);
      await create();
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
      store.saveAsOther('p0', { ...BUDGET, carryOverride: 777 });
      component.addIncome();
      await vi.advanceTimersByTimeAsync(1000);
      await component.flushSave();
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('still asks about a change by someone else after the plan settings were saved', async () => {
      households.households.push({ id: 'h1', name: 'Wir zwei', inviteCode: 'A', memberCount: 2, modules: ['finance'] });
      store.plans.push({ id: 'p0', name: 'Budget', ownerId: ME, householdId: 'h1' });
      store.saveAsOther('p0', BUDGET);
      await create();
      const confirm = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
      store.saveAsOther('p0', { ...BUDGET, incomes: [{ name: 'Lohn', amount: 9999 }] });
      component.openSettings();
      component.planName = 'Neu';
      await component.saveSettings();
      component.addIncome();
      await vi.advanceTimersByTimeAsync(1000);
      await component.flushSave();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(component.budget().incomes).toEqual([{ name: 'Lohn', amount: 9999 }]);
    });

    it('does not save the placeholder of an unreadable name as the new name', async () => {
      store.plans.push({ id: 'p0', name: '🔒 Verschlüsselt', ownerId: ME, householdId: null, locked: true });
      await create();
      component.openSettings();
      await component.saveSettings();
      expect(store.updates[0].changes.name).toBeUndefined();
    });
  });
});
