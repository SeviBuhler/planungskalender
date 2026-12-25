import { Component, ElementRef, OnDestroy, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MonthBudget, PlannedExpense, PriorityKind, allocate, budgetFor, computedCarry, expenseTotal, resolveCarry } from '../../features/finance/allocate';
import { currentMonth, nextMonth, previousMonth } from '../../features/finance/month';
import { BudgetConflict, BudgetLocked, BudgetStore, FinancePlan } from '../../features/finance/budget-store';
import { Vault } from '../../features/crypto/vault';
import { applyChanges, monthlyChanges } from '../../features/finance/expense-changes';
import { Household, HouseholdStore } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { Select, SelectOption } from '../../components/select/select';
import { IconButton } from '../../components/icon-button/icon-button';
import { UndoToast } from '../../components/undo-toast/undo-toast';
import { SelectAll } from '../../components/select-all/select-all';
import { GLASS, PHONE_MENU_ITEM, PageHeader } from '../../components/page-header/page-header';
import { TitleOption, TitlePicker } from '../../components/title-picker/title-picker';
import { FinanceSummary } from './finance-summary';
import { errorMessage } from '../../services/error-message';
import { runBusy } from '../../services/busy';
import { readSetting, writeSetting } from '../../services/local-setting';

type ListKey = 'incomes' | 'expenses' | 'priorities';
// How long "… gelöscht · Rückgängig" stays after removing a row
const UNDO_MS = 5000;

// A row just removed with ×, which "Rückgängig" puts back at its place in the same month
interface RemovedRow {
  planId: string;
  month: string;
  list: ListKey;
  index: number;
  row: object;
  origin: number | null; // expenses: which opened expense it was, for "Auch in den Folgemonaten"
  name: string;
}
type ViewState = 'loading' | 'empty' | 'ready' | 'error';
type SaveState = 'idle' | 'saving' | 'saved' | 'error';
type Panel = 'none' | 'new' | 'settings';

// 'private' or the id of a household that uses the finance module
type HouseholdChoice = string;

const SAVE_DELAY_MS = 600;
const SELECTED_PLAN_KEY = 'financeSelectedPlan';

// Text fields stay text, an empty desired payment means "as much as possible", everything else is a number
function parseField(field: string, value: string | number | null): string | number | null {
  if (field === 'name' || field === 'note' || field === 'kind') return value;
  if (field === 'desiredRate' && (value === null || value === '')) return null;
  return Number(value) || 0;
}

// Compares two months by content; key order does not matter, nor the computed carry-over
// (startBalance is worked out again on every load, a carry-over set by hand is carryOverride)
function sameBudget(a: MonthBudget, b: MonthBudget): boolean {
  a = { ...a, startBalance: 0 };
  b = { ...b, startBalance: 0 };
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]))
        : value;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function emptyBudget(month: string): MonthBudget {
  return { month, startBalance: 0, carryOverride: null, incomes: [], expenses: [], priorities: [] };
}

// Without storage the first plan opens next time
const rememberPlan = (id: string) => writeSetting(SELECTED_PLAN_KEY, id);
// The three hints on how a plan works, until "Verstanden"
const HINTS_KEY = 'fortwo.financeHintsSeen';

// "Mit Beispiel starten" for the first plan: a few typical rows to overwrite instead of an empty month
export const EXAMPLE_ROWS: Pick<MonthBudget, 'incomes' | 'expenses' | 'priorities'> = {
  incomes: [{ name: 'Lohn', amount: 5000 }],
  expenses: [
    { name: 'Miete', amountPerUnit: 1500, quantity: 1 },
    { name: 'Krankenkasse', amountPerUnit: 350, quantity: 1 },
  ],
  priorities: [{ kind: 'saving', name: 'Notgroschen', amount: 3000, desiredRate: 300 }],
};
const rememberedPlan = () => readSetting(SELECTED_PLAN_KEY);

@Component({
  selector: 'app-finance',
  imports: [NgTemplateOutlet, PageHeader, TitlePicker, FormsModule, RouterLink, Select, FinanceSummary, IconButton, SelectAll, UndoToast],
  // Closing the app or switching away saves at once instead of after the typing pause
  host: { '(document:visibilitychange)': 'onVisibilityChange()', '(window:pagehide)': 'flushSave()' },
  templateUrl: './finance.html',
})
export class Finance implements OnDestroy {
  readonly state = signal<ViewState>('loading');
  readonly saveState = signal<SaveState>('idle');
  readonly errorText = signal('');
  // The open plan cannot be read on this account (household key missing, or the recovery code was reset)
  readonly planLocked = signal(false);
  readonly panel = signal<Panel>('none');
  readonly busy = signal(false);
  readonly removedRow = signal<RemovedRow | null>(null);
  readonly hintsSeen = signal(readSetting(HINTS_KEY) !== null);
  // First plan only: start with example rows (on by default)
  withExample = true;
  private undoTimer: ReturnType<typeof setTimeout> | undefined;

  readonly households = signal<Household[]>([]);
  // Households that switched the finance module on; plans of other households stay hidden
  readonly financeHouseholds = computed(() => this.households().filter((h) => h.modules.includes('finance')));
  private readonly allPlans = signal<FinancePlan[]>([]);
  readonly plans = computed(() =>
    this.allPlans().filter((p) => p.householdId === null || this.financeHouseholds().some((h) => h.id === p.householdId))
  );
  readonly planOptions = computed<SelectOption[]>(() => this.plans().map((p) => ({ value: p.id, label: this.planLabel(p) })));
  readonly userId = signal<string | null>(null);
  readonly plan = signal<FinancePlan | null>(null);

  readonly planHousehold = computed(() => this.householdOf(this.plan()));
  readonly menuItem = PHONE_MENU_ITEM;
  readonly glass = GLASS;
  readonly planTitles = computed<TitleOption[]>(() =>
    this.plans().map((p) => {
      const household = this.householdOf(p);
      return { value: p.id, label: p.name, sub: household ? household.name : 'Privat', shared: !!household };
    })
  );
  readonly isOwner = computed(() => this.plan()?.ownerId === this.userId());
  readonly visibilityLabel = computed(() => {
    const household = this.planHousehold();
    return household ? `Haushalt „${household.name}“` : 'Privat';
  });
  // Month/year summary instead of the month editor
  readonly showSummary = signal(false);
  readonly priorityInfo = signal(false);
  // Phones: the month card scrolls by itself while plan and month stay in view
  readonly fillsScreen = computed(() => this.state() === 'ready' && this.panel() === 'none' && !this.showSummary());

  // Form fields for "Neuer Plan" and the plan settings
  planName = '';
  householdChoice: HouseholdChoice = 'private';

  readonly budget = signal<MonthBudget>(emptyBudget(currentMonth()));
  readonly result = computed(() => allocate(this.budget()));
  // Balance of the previous month, used when the carry-over is not set by hand
  readonly computedCarry = signal(0);
  readonly expenseTotal = expenseTotal;

  readonly monthLabel = computed(() => {
    const [year, m] = this.budget().month.split('-').map(Number);
    return new Date(year, m - 1, 1).toLocaleDateString('de-CH', { month: 'long', year: 'numeric' });
  });

  // Monthly expenses as the month was opened, and where each current one came from (-1: added),
  // to offer the changes for the saved months after it
  private readonly openedExpenses = signal<PlannedExpense[]>([]);
  private readonly expenseOrigins = signal<number[]>([]);
  readonly laterMonths = signal<string[]>([]);
  readonly expenseChanges = computed(() => monthlyChanges(this.openedExpenses(), this.expenseOrigins(), this.budget().expenses));
  readonly followingNote = signal('');
  readonly followingError = signal('');

  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  // Saves run one after the other, each with the version the one before returned
  private saving: Promise<void> = Promise.resolve();
  // Version of the open month on the server (null: not saved yet), to notice changes by others
  private version: string | null = null;
  // The open month as it is on the server at `version`, to tell a real change by someone else
  // from the same month only encrypted again (e.g. after moving the plan)
  private base: { planId: string; budget: MonthBudget } | null = null;
  private loadToken = 0;

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly vault = inject(Vault);

  constructor(private store: BudgetStore, private householdStore: HouseholdStore, private confirm: ConfirmService) {
    this.init();
    // Keys arrived (unlocked after "Später", or a household key was shared): load what could not be read
    const startVersion = this.vault.keysVersion();
    effect(() => {
      if (this.vault.keysVersion() === startVersion) return;
      untracked(() => {
        if (this.state() === 'error') void this.reload();
        // Only the names in the plan list: the open month and a form being typed in stay as they are
        else if (this.allPlans().some((p) => p.locked)) void this.reloadLists().catch(() => {});
      });
    });
  }

  private async reload() {
    await this.flushSave();
    this.state.set('loading');
    await this.init();
  }

  // After "Später" in the encryption dialog: asks again, the plans load once the keys are there
  async unlockVault() {
    try {
      await this.vault.ready(true);
    } catch {
      // "Später" again: the hint stays
    }
  }

  ngOnDestroy() {
    clearTimeout(this.undoTimer);
    void this.flushSave();
  }

  onVisibilityChange() {
    if (document.visibilityState === 'hidden') void this.flushSave();
  }

  chf(value: number): string {
    return value.toLocaleString('de-CH', { maximumFractionDigits: 2 });
  }

  householdOf(plan: FinancePlan | null): Household | null {
    return this.households().find((h) => h.id === plan?.householdId) ?? null;
  }

  planLabel(plan: FinancePlan): string {
    const household = this.householdOf(plan);
    return `${plan.name} · ${household ? household.name : 'Privat'}`;
  }

  private async init() {
    try {
      const [userId] = await Promise.all([this.store.userId(), this.reloadLists()]);
      this.userId.set(userId);
      const plans = this.plans();
      if (plans.length === 0) {
        this.openNewPlan();
        this.state.set('empty');
        return;
      }
      // A plan this account cannot read (yet) only opens when nothing else is there
      const readable = plans.filter((p) => !p.locked);
      const choice = readable.find((p) => p.id === rememberedPlan()) ?? readable[0] ?? plans[0];
      await this.selectPlan(choice.id);
    } catch (error) {
      this.fail(error);
    }
  }

  private async reloadLists() {
    const [plans, households] = await Promise.all([this.store.listPlans(), this.householdStore.list()]);
    this.allPlans.set(plans);
    this.households.set(households);
  }

  async selectPlan(id: string) {
    const plan = this.plans().find((p) => p.id === id);
    if (!plan) return;
    await this.flushSave();
    this.plan.set(plan);
    this.panel.set('none');
    rememberPlan(plan.id);
    try {
      // The current month, saved or carried over; a plan that only has later months opens its newest
      const today = currentMonth();
      const carried = await this.store.latestMonth(plan.id, today);
      await this.openMonth(carried ? today : (await this.store.latestMonth(plan.id)) ?? today);
    } catch (error) {
      this.fail(error);
    }
  }

  // From the error notice: a new plan when the open one cannot be read
  newPlanInstead() {
    this.openNewPlan();
    this.state.set('empty');
  }

  openNewPlan() {
    this.planName = '';
    this.householdChoice = 'private';
    this.errorText.set('');
    this.panel.set('new');
  }

  openSettings() {
    const plan = this.plan();
    if (!plan) return;
    this.planName = plan.name;
    this.householdChoice = plan.householdId ?? 'private';
    this.errorText.set('');
    this.panel.set('settings');
  }

  // Pending edits are saved first so the summary includes them
  async openSummary() {
    await this.flushSave();
    this.panel.set('none');
    this.showSummary.set(true);
  }

  closePanel() {
    this.errorText.set('');
    // Came from the error notice: back to the plan that was open (selectPlan closes the form)
    const plan = this.plan();
    if (this.state() === 'empty' && plan) {
      if (this.plans().some((p) => p.id === plan.id)) void this.selectPlan(plan.id);
      else this.openNewPlan();
      return;
    }
    this.panel.set('none');
  }

  private chosenHousehold(): string | null {
    return this.householdChoice === 'private' ? null : this.householdChoice;
  }

  createPlan() {
    return this.locked(async () => {
      if (!this.planName.trim()) {
        this.errorText.set('Bitte einen Namen eingeben');
        return;
      }
      this.errorText.set('');
      try {
        const first = this.plans().length === 0;
        const plan = await this.store.createPlan(this.planName.trim(), this.chosenHousehold());
        await this.reloadLists();
        await this.selectPlan(plan.id);
        const b = this.budget();
        if (first && this.withExample && !b.incomes.length && !b.expenses.length && !b.priorities.length) {
          this.edit((budget) => ({ ...budget, ...structuredClone(EXAMPLE_ROWS) }));
          this.trackExpenses(this.budget()); // a new plan has no following months to update
        }
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }

  saveSettings() {
    return this.locked(async () => {
      const plan = this.plan();
      if (!plan || !this.planName.trim()) return;
      this.errorText.set('');
      const householdId = this.chosenHousehold();
      // The placeholder of a name that cannot be read is not saved as the new name
      const name = plan.locked && this.planName.trim() === plan.name ? undefined : this.planName.trim();
      // A move encrypts every month again with the key of the new household. It runs in the save
      // queue: typed changes are saved before it, and changes typed meanwhile wait for it. Their
      // version is then out of date, but the content on the server is the same, so the conflict
      // check saves them without asking (and still asks when someone else changed the month).
      await this.flushSave();
      const move = this.saving.then(() => this.store.updatePlan(plan.id, { name, householdId, fromHouseholdId: plan.householdId }));
      this.saving = move.catch(() => {});
      try {
        await move;
        this.panel.set('none');
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
      try {
        await this.reloadLists();
        this.plan.set(this.plans().find((p) => p.id === plan.id) ?? null);
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }


  deletePlan() {
    return this.locked(async () => {
      const plan = this.plan();
      if (!plan || !(await this.confirm.ask(`Plan „${plan.name}“ mit allen Monaten löschen?`, 'Löschen'))) return;
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      await this.saving; // a save still on its way would otherwise land after the delete
      try {
        await this.store.deletePlan(plan.id);
        await this.reloadLists();
        this.plan.set(null);
        const next = this.plans()[0];
        if (next) {
          await this.selectPlan(next.id);
        } else {
          this.openNewPlan();
          this.state.set('empty');
        }
      } catch (error) {
        this.errorText.set(errorMessage(error));
      }
    });
  }

  async openMonth(month: string) {
    if (!this.plan()) return;
    await this.flushSave();
    await this.loadMonth(month);
  }

  private async loadMonth(month: string) {
    const plan = this.plan();
    if (!plan) return;
    const token = ++this.loadToken;
    if (this.state() !== 'ready') this.state.set('loading');

    try {
      // Unreadable name: its months cannot be read either, and must not open as an empty month
      if (plan.locked) throw new BudgetLocked();
      const [{ budget, carry, version }, later] = await Promise.all([this.findBudget(plan.id, month), this.store.monthsAfter(plan.id, month)]);
      if (token !== this.loadToken) return; // a newer month or plan was opened meanwhile
      // Typed in the old month while this one loaded: save that first, it may change the carry-over
      if (this.saveTimer !== undefined) {
        await this.flushSave();
        if (token === this.loadToken) await this.loadMonth(month);
        return;
      }
      this.budget.set(budget);
      this.trackExpenses(budget);
      this.laterMonths.set(later);
      this.followingNote.set('');
      this.followingError.set('');
      this.version = version;
      this.base = version === null ? null : { planId: plan.id, budget };
      this.computedCarry.set(carry);
      this.saveState.set('idle');
      this.planLocked.set(false);
      this.state.set('ready');
    } catch (error) {
      if (token === this.loadToken) this.fail(error);
    }
  }

  // The carry-over runs through all months before, so they are all loaded. A month without data
  // is carried over from the last saved month before it.
  private async findBudget(planId: string, month: string): Promise<{ budget: MonthBudget; carry: number; version: string | null }> {
    const { budgets, version } = await this.store.loadForEditing(planId, month);
    const resolved = resolveCarry(budgets);
    return { budget: budgetFor(month, resolved) ?? emptyBudget(month), carry: computedCarry(month, resolved), version };
  }

  private trackExpenses(budget: MonthBudget) {
    this.openedExpenses.set(budget.expenses);
    this.expenseOrigins.set(budget.expenses.map((_, i) => i));
  }

  // "Auch in den Folgemonaten": the changed monthly expenses also in the saved months after this one.
  // Months in between that are not saved take them over anyway, they copy the month before.
  applyToFollowing() {
    return this.locked(async () => {
      const plan = this.plan();
      if (!plan) return;
      this.followingError.set('');
      await this.flushSave();
      // Not if this month could not be saved; after loading someone else's version there is nothing left
      if (this.saveState() === 'error') {
        this.followingError.set('Dieser Monat ist noch nicht gespeichert, darum wurde nichts übernommen.');
        return;
      }
      const changes = this.expenseChanges();
      const expenses = this.budget().expenses;
      if (changes.length === 0) return;
      let count = 0;
      try {
        for (const month of this.laterMonths()) {
          const saved = await this.store.loadVersioned(plan.id, month);
          const updated = saved && applyChanges(saved.budget, changes);
          if (!updated) continue;
          await this.store.save(plan.id, updated, saved.version);
          count++;
        }
      } catch (error) {
        // Only the following months failed: this month is saved, so its save state stays
        this.followingError.set(error instanceof BudgetConflict ? 'Ein Folgemonat wurde gerade von jemand anderem geändert. Bitte nochmals übernehmen.' : errorMessage(error));
        return;
      }
      // Typed meanwhile: those changes are offered again (what was taken over no longer matches there)
      if (this.budget().expenses === expenses) this.trackExpenses(this.budget());
      this.followingNote.set(
        (count === 0 ? 'Kein Folgemonat geändert.' : count === 1 ? 'In 1 Folgemonat übernommen.' : `In ${count} Folgemonate übernommen.`) +
          ' Ausgaben, die dort einen eigenen Betrag haben, bleiben so.'
      );
    });
  }

  goToPreviousMonth() {
    return this.openMonth(previousMonth(this.budget().month));
  }

  goToNextMonth() {
    return this.openMonth(nextMonth(this.budget().month));
  }

  private edit(change: (budget: MonthBudget) => MonthBudget) {
    this.budget.update(change);
    this.saveState.set('saving');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), SAVE_DELAY_MS);
  }

  flushSave(): Promise<void> {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      const plan = this.plan();
      // The month as it is now: a month opened meanwhile must not be saved in its place
      const budget = this.budget();
      if (plan) this.saving = this.saving.then(() => this.save(plan.id, budget));
    }
    return this.saving;
  }

  private async save(planId: string, budget: MonthBudget, force = false, retried = false): Promise<void> {
    try {
      const version = await this.store.save(planId, budget, this.version, force);
      // The version belongs to the open month; it only changes while that month is open
      if (this.plan()?.id === planId && this.budget().month === budget.month) {
        this.version = version;
        this.base = { planId, budget };
      }
      this.saveState.set('saved');
    } catch (error) {
      if (error instanceof BudgetConflict && !force) return this.resolveConflict(planId, budget, retried);
      this.saveState.set('error');
      this.errorText.set(errorMessage(error));
    }
  }

  // Someone else saved this month meanwhile (household plan): keep one of the two versions.
  // Closing the question keeps mine, so nothing typed is lost by accident.
  private async resolveConflict(planId: string, budget: MonthBudget, retried = false): Promise<void> {
    // Same content, only saved again (encrypted with another key): no one else changed anything
    const theirs = retried ? null : await this.store.loadVersioned(planId, budget.month).catch(() => null);
    const base = this.base;
    if (theirs && base?.planId === planId && base.budget.month === budget.month && sameBudget(theirs.budget, base.budget)) {
      const stillOpen = this.plan()?.id === planId && this.budget().month === budget.month;
      if (!stillOpen) {
        // Not open any more: saved with the version just read, so a change in between still asks
        try {
          await this.store.save(planId, budget, theirs.version);
          this.saveState.set('saved');
        } catch (error) {
          this.saveState.set('error');
          this.errorText.set(errorMessage(error));
        }
        return;
      }
      this.version = theirs.version;
      return this.save(planId, this.budget(), false, true);
    }
    const loadTheirs = await this.confirm.ask(
      `Jemand anderes hat ${this.monthLabel()} inzwischen geändert. Die neue Version laden (deine letzten Änderungen gehen verloren) oder deine behalten und die andere überschreiben?`,
      'Neue Version laden',
      'Meine behalten'
    );
    const stillOpen = this.plan()?.id === planId && this.budget().month === budget.month;
    if (!loadTheirs) return this.save(planId, stillOpen ? this.budget() : budget, true);
    if (!stillOpen) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    await this.loadMonth(budget.month); // not openMonth: it waits for the saves, and this is one of them
  }

  private fail(error: unknown) {
    this.planLocked.set(error instanceof BudgetLocked);
    // A private plan has no household that could share the key again (e.g. after a new recovery code)
    this.errorText.set(
      error instanceof BudgetLocked && this.plan() && !this.plan()!.householdId
        ? 'Dieser Plan wurde mit einem früheren Schlüssel verschlüsselt (zum Beispiel vor einem neuen Wiederherstellungscode) und lässt sich auf diesem Konto nicht mehr öffnen. Du kannst ihn löschen.'
        : errorMessage(error)
    );
    this.state.set('error');
  }

  // Typing a carry-over sets it by hand; it then also counts for all following months
  setCarry(value: number) {
    const amount = Number(value) || 0;
    this.edit((b) => ({ ...b, carryOverride: amount, startBalance: amount }));
  }

  resetCarry() {
    this.edit((b) => ({ ...b, carryOverride: null, startBalance: this.computedCarry() }));
  }

  addIncome() {
    this.edit((b) => ({ ...b, incomes: [...b.incomes, { name: '', amount: 0 }] }));
  }

  setItem(list: ListKey, index: number, field: string, value: string | number | null) {
    this.edit((b) => {
      const items = (b[list] as object[]).map((item, i) => (i === index ? { ...item, [field]: parseField(field, value) } : item));
      return { ...b, [list]: items };
    });
  }

  // One-time expenses stay in this month, the others are carried over into the next ones
  addExpense(oneTime: boolean) {
    const expense = oneTime ? { name: '', amountPerUnit: 0, quantity: 1, oneTime } : { name: '', amountPerUnit: 0, quantity: 1 };
    this.edit((b) => ({ ...b, expenses: [...b.expenses, expense] }));
    this.expenseOrigins.update((origins) => [...origins, -1]);
  }

  // The + in the header: a new monthly expense, ready to type its name
  addExpenseFromHeader() {
    this.showSummary.set(false);
    this.addExpense(false);
    setTimeout(() => {
      const inputs = this.host.nativeElement.querySelectorAll<HTMLInputElement>('[data-expense-name]');
      const input = inputs[inputs.length - 1];
      input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input?.focus();
    });
  }

  toggleOneTime(index: number) {
    this.edit((b) => ({
      ...b,
      expenses: b.expenses.map((e, i) => {
        if (i !== index) return e;
        const { oneTime, ...rest } = e;
        return oneTime ? rest : { ...rest, oneTime: true };
      }),
    }));
  }

  addPriority(kind: PriorityKind) {
    this.edit((b) => ({ ...b, priorities: [...b.priorities, { kind, name: '', amount: 0, desiredRate: null }] }));
  }

  // The × on a row: gone at once, with "Rückgängig" for a few seconds (like on the shopping list)
  removeItem(list: ListKey, index: number) {
    const budget = this.budget();
    const row = budget[list][index] as { name: string };
    if (!row || !this.plan()) return;
    const origin = list === 'expenses' ? this.expenseOrigins()[index] ?? null : null;
    this.edit((b) => ({ ...b, [list]: (b[list] as object[]).filter((_, i) => i !== index) }));
    if (list === 'expenses') this.expenseOrigins.update((origins) => origins.filter((_, i) => i !== index));
    const planId = this.plan()?.id;
    if (!planId) return;
    const removed: RemovedRow = { planId, month: budget.month, list, index, row, origin, name: row.name.trim() || 'Position' };
    this.removedRow.set(removed);
    clearTimeout(this.undoTimer);
    this.undoTimer = setTimeout(() => this.removedRow.update((r) => (r === removed ? null : r)), UNDO_MS);
  }

  dismissHints() {
    this.hintsSeen.set(true);
    writeSetting(HINTS_KEY, '1');
  }

  canUndo(removed: RemovedRow): boolean {
    return removed.planId === this.plan()?.id && removed.month === this.budget().month;
  }

  undoRemove() {
    const removed = this.removedRow();
    clearTimeout(this.undoTimer);
    this.removedRow.set(null);
    // Another month or plan is open meanwhile: putting the row there would be wrong
    if (!removed || !this.canUndo(removed)) return;
    const insert = <T>(items: T[], item: T) => [...items.slice(0, removed.index), item, ...items.slice(removed.index)];
    this.edit((b) => ({ ...b, [removed.list]: insert(b[removed.list] as object[], removed.row) }));
    if (removed.list === 'expenses') this.expenseOrigins.update((origins) => insert(origins, removed.origin ?? -1));
  }

  // Debts and savings goals share one priority list that is paid top to bottom
  move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= this.budget().priorities.length) return;
    this.edit((b) => {
      const items = [...b.priorities];
      [items[target], items[index]] = [items[index], items[target]];
      return { ...b, priorities: items };
    });
  }

  // Locks the buttons while a create / save / delete runs, so a double tap does not run it twice
  private locked(action: () => Promise<void>) {
    return runBusy(this.busy, action);
  }

}
