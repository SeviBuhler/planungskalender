import { Injectable } from '@angular/core';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';
import { MonthBudget, normalizeBudget } from './allocate';

// Someone else saved the month since it was loaded
export class BudgetConflict extends Error {
  constructor() {
    super('Der Monat wurde inzwischen von jemand anderem geändert.');
    this.name = 'BudgetConflict';
  }
}

// The key of the plan's household has not reached this account yet
export class BudgetLocked extends Error {
  constructor() {
    super('Dieser Plan ist verschlüsselt und der Schlüssel des Haushalts fehlt auf diesem Konto noch. Er wird freigegeben, sobald ein anderes Mitglied ForTwo öffnet.');
    this.name = 'BudgetLocked';
  }
}

// A plan without household is private: only its owner can see it
export interface FinancePlan {
  id: string;
  name: string;
  ownerId: string;
  householdId: string | null;
  // The name could not be decrypted (household key missing)
  locked?: boolean;
}

interface PlanRow {
  id: string;
  name: string;
  owner_id: string;
  household_id: string | null;
}

// month_budgets.data: the whole month as encrypted JSON, or a plain month saved before encryption
interface SealedData {
  enc: string;
}
type StoredData = SealedData | (MonthBudget & Record<string, unknown>);

interface MonthRow {
  plan_id: string;
  month: string;
  updated_at: string;
  enc: string | null;
}

const PLAN_COLUMNS = 'id, name, owner_id, household_id';
const LOCKED_NAME = '🔒 Verschlüsselt';
// Supabase returns at most 1000 rows per request
const PAGE_SIZE = 1000;
const CHANGED_ELSEWHERE = 'Der Plan wurde inzwischen auf einem anderen Gerät geändert. Bitte die Seite neu laden und nochmals versuchen.';

function isSealed(data: StoredData | null | undefined): data is SealedData {
  return !!data && typeof (data as SealedData).enc === 'string';
}

// Plan names and months are encrypted with the key of the plan's household, or with the owner's
// personal key for a private plan (only the owner can see it). Plan ids, months, household and
// owner stay readable for the server. Months saved before encryption are still read as they are
// and encrypted once in the background (see encryptExisting).
@Injectable({
  providedIn: 'root'
})
export class BudgetStore {
  private migration: { key: string; done: Promise<void> } | null = null;

  constructor(private supabase: Supabase, private vault: Vault) {}

  userId(): Promise<string | null> {
    return this.supabase.userId();
  }

  async listPlans(): Promise<FinancePlan[]> {
    await this.vault.ready();
    await this.encryptOnce();
    const { data, error } = await this.supabase.client.from('finance_plans').select(PLAN_COLUMNS).order('created_at');
    if (error) throw error;
    return Promise.all((data as PlanRow[]).map((row) => this.toPlan(row)));
  }

  async createPlan(name: string, householdId: string | null): Promise<FinancePlan> {
    await this.vault.ready(true);
    const { data, error } = await this.supabase.client
      .from('finance_plans')
      .insert({ name: await this.vault.encrypt('finance', await this.scope(householdId), name), household_id: householdId })
      .select(PLAN_COLUMNS)
      .single();
    if (error) throw error;
    return this.toPlan(data as PlanRow);
  }

  // Moving a plan to another household (or to private) encrypts its months with the new key first;
  // until the plan itself has moved, the owner can still read both.
  // `fromHouseholdId`: where the plan was when the form opened; if another device moved it since,
  // nothing is changed here, so that move is not undone
  async updatePlan(id: string, changes: { name?: string; householdId?: string | null; fromHouseholdId?: string | null }): Promise<void> {
    await this.vault.ready(true);
    const current = await this.planRow(id);
    if (changes.fromHouseholdId !== undefined && changes.fromHouseholdId !== current.household_id) throw new Error(CHANGED_ELSEWHERE);
    const householdId = changes.householdId === undefined ? current.household_id : changes.householdId;
    const scope = await this.scope(householdId);
    const moves = householdId !== current.household_id;
    let name = changes.name;
    if (name === undefined) {
      const plain = await this.vault.decrypt('finance', current.name);
      if (plain === null) throw new BudgetLocked();
      name = plain;
    }
    const row: Partial<PlanRow> = { name: await this.vault.encrypt('finance', scope, name), household_id: householdId };
    if (moves) await this.reencryptMonths(id, scope);
    // Only if the plan is still where it was read: a move on another device is not undone here
    const { data, error } = await this.supabase.client
      .from('finance_plans')
      .update(row)
      .eq('id', id)
      .eq('name', current.name)
      .select('id');
    const failed = error ?? (!(data as unknown[] | null)?.length ? new Error(CHANGED_ELSEWHERE) : null);
    if (failed) {
      // The months go back to the key of where the plan still is
      if (moves) await this.repairMonths(id);
      throw failed;
    }
    // Months someone saved during the move still have the old key
    if (moves) await this.encryptPlanMonths(id, scope).catch(() => this.repairLater());
  }

  // Encrypts the months of a plan with the key of where the plan is now; when that fails too,
  // the next listing tries again
  private async repairMonths(planId: string) {
    try {
      await this.encryptPlanMonths(planId, await this.scope((await this.planRow(planId)).household_id));
    } catch (error) {
      console.error('Monate zurück verschlüsseln fehlgeschlagen', error);
      this.repairLater();
    }
  }

  private repairLater() {
    this.migration = null;
  }

  async deletePlan(id: string): Promise<void> {
    const { error } = await this.supabase.client.from('finance_plans').delete().eq('id', id);
    if (error) throw error;
  }

  // The newest saved month, or the newest up to `until` (YYYY-MM, inclusive)
  async latestMonth(planId: string, until?: string): Promise<string | null> {
    let query = this.supabase.client.from('month_budgets').select('month').eq('plan_id', planId);
    if (until) query = query.lte('month', until);
    const { data, error } = await query
      .order('month', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data?.month ?? null;
  }

  // The saved months after `month`, oldest first
  async monthsAfter(planId: string, month: string): Promise<string[]> {
    const { data, error } = await this.supabase.client.from('month_budgets').select('month').eq('plan_id', planId).gt('month', month).order('month');
    if (error) throw error;
    return (data as { month: string }[]).map((row) => row.month);
  }

  // One saved month with its version, for save()
  async loadVersioned(planId: string, month: string): Promise<{ budget: MonthBudget; version: string } | null> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data, updated_at')
      .eq('plan_id', planId)
      .eq('month', month)
      .maybeSingle();
    if (error) throw error;
    return data ? { budget: await this.open(data.data as StoredData, month), version: data.updated_at as string } : null;
  }

  async load(planId: string, month: string): Promise<MonthBudget | null> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data')
      .eq('plan_id', planId)
      .eq('month', month)
      .maybeSingle();
    if (error) throw error;
    return data ? this.open(data.data as StoredData, month) : null;
  }

  // All saved months from `from` to `to` (YYYY-MM, inclusive), oldest first
  async loadRange(planId: string, from: string, to: string): Promise<MonthBudget[]> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('month, data')
      .eq('plan_id', planId)
      .gte('month', from)
      .lte('month', to)
      .order('month');
    if (error) throw error;
    return Promise.all((data as { month: string; data: StoredData }[]).map((row) => this.open(row.data, row.month)));
  }

  // All saved months up to `to` (YYYY-MM, inclusive), oldest first: the carry-over runs through all of them
  loadUntil(planId: string, to: string): Promise<MonthBudget[]> {
    return this.loadRange(planId, '0000-01', to);
  }

  // Like loadUntil, plus the version of the month `to` itself (null: not saved yet), for save()
  async loadForEditing(planId: string, to: string): Promise<{ budgets: MonthBudget[]; version: string | null }> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('month, data, updated_at')
      .eq('plan_id', planId)
      .lte('month', to)
      .order('month');
    if (error) throw error;
    const rows = data as { month: string; data: StoredData; updated_at: string }[];
    return {
      budgets: await Promise.all(rows.map((row) => this.open(row.data, row.month))),
      version: rows.find((row) => row.month === to)?.updated_at ?? null,
    };
  }

  // Saves a month only if nobody else saved it since `version` was loaded (null: it did not exist yet).
  // `force` overwrites whatever is there. Returns the new version.
  async save(planId: string, budget: MonthBudget, version: string | null, force = false): Promise<string> {
    await this.vault.ready(true);
    // Read fresh: the plan may have moved on another device since it was listed
    const sealed = await this.seal((await this.planRow(planId)).household_id, budget);
    const db = this.supabase.client.from('month_budgets');
    const row = { plan_id: planId, month: budget.month, data: sealed };
    const request = force
      ? db.upsert(row, { onConflict: 'plan_id,month' })
      : version === null
        ? db.insert(row)
        : db.update({ data: sealed }).eq('plan_id', planId).eq('month', budget.month).eq('updated_at', version);
    const { data, error } = await request.select('updated_at');
    // Created by someone else meanwhile
    if (error?.code === '23505') throw new BudgetConflict();
    if (error) throw error;
    const saved = (data as { updated_at: string }[] | null)?.[0];
    if (!saved) throw new BudgetConflict(); // changed by someone else meanwhile
    return saved.updated_at;
  }

  // ---- Encryption ----

  // The key a plan's content belongs to: the current key of its household, or the personal key
  // of the owner. Saving checks with the server; background upgrades use what is known here.
  private scope(householdId: string | null): Promise<string> {
    return this.vault.scopeFor(householdId);
  }

  private knownScope(householdId: string | null): string | null {
    return this.vault.knownScope(householdId);
  }

  private async toPlan(row: PlanRow): Promise<FinancePlan> {
    const name = await this.vault.decrypt('finance', row.name);
    const plan: FinancePlan = { id: row.id, name: name ?? LOCKED_NAME, ownerId: row.owner_id, householdId: row.household_id };
    return name === null ? { ...plan, locked: true } : plan;
  }

  private async planRow(id: string): Promise<PlanRow> {
    const { data, error } = await this.supabase.client.from('finance_plans').select(PLAN_COLUMNS).eq('id', id).single();
    if (error) throw error;
    return data as PlanRow;
  }

  private async seal(householdId: string | null, budget: MonthBudget): Promise<SealedData> {
    return { enc: await this.vault.encrypt('finance', await this.scope(householdId), JSON.stringify(budget)) };
  }

  // The month of the row counts, not the one inside the encrypted data
  private async open(data: StoredData, month: string): Promise<MonthBudget> {
    if (!isSealed(data)) return { ...normalizeBudget(data as MonthBudget), month };
    const text = await this.vault.decrypt('finance', data.enc);
    if (text === null) throw new BudgetLocked();
    return { ...normalizeBudget(JSON.parse(text) as MonthBudget), month };
  }

  // All months of a plan with the key of `scope`, before the plan moves there. Every month is
  // read first, so a month that cannot be read stops the move before anything is written. Should a
  // write fail half-way (someone saved meanwhile), the months go back to the key of where the plan is.
  private async reencryptMonths(planId: string, scope: string) {
    const rows = await this.monthRows([planId]);
    const months = [];
    for (const row of rows) {
      if (row.enc?.startsWith(`e1:${scope}:`)) continue;
      months.push({ row, budget: await this.open(await this.fullData(row), row.month) });
    }
    try {
      for (const { row, budget } of months) {
        if (!(await this.rewrite(row, scope, budget))) throw new BudgetConflict();
      }
    } catch (error) {
      await this.repairMonths(planId);
      throw error;
    }
  }

  // Months of a plan not yet encrypted with `scope` get encrypted with it; what cannot be read or
  // was saved by someone else meanwhile stays as it is
  private async encryptPlanMonths(planId: string, scope: string, rows?: MonthRow[]) {
    for (const row of rows ?? (await this.monthRows([planId]))) {
      if (row.enc?.startsWith(`e1:${scope}:`)) continue;
      let budget: MonthBudget;
      try {
        budget = await this.open(await this.fullData(row), row.month);
      } catch {
        continue; // key missing or unreadable
      }
      await this.rewrite(row, scope, budget);
    }
  }

  // Saves a month again with the key of `scope`, only if nobody saved it since it was read
  private async rewrite(row: MonthRow, scope: string, budget: MonthBudget): Promise<boolean> {
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .update({ data: { enc: await this.vault.encrypt('finance', scope, JSON.stringify(budget)) } })
      .eq('plan_id', row.plan_id)
      .eq('month', row.month)
      .eq('updated_at', row.updated_at)
      .select('updated_at');
    if (error) throw error;
    return !!(data as unknown[] | null)?.length;
  }

  // A month saved before encryption has no encrypted text; its whole data is fetched only to encrypt it
  private async fullData(row: MonthRow): Promise<StoredData> {
    if (row.enc) return { enc: row.enc };
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data')
      .eq('plan_id', row.plan_id)
      .eq('month', row.month)
      .single();
    if (error) throw error;
    return (data as { data: StoredData }).data;
  }

  // Plan, month, version and the encrypted text (null: saved before encryption)
  private async monthRows(planIds: string[]): Promise<MonthRow[]> {
    const rows: MonthRow[] = [];
    if (!planIds.length) return rows;
    // Stops on an empty page, so a server limit below PAGE_SIZE does not end the list early
    for (let offset = 0; ; ) {
      const { data, error } = await this.supabase.client
        .from('month_budgets')
        .select('plan_id, month, updated_at, enc:data->>enc')
        .in('plan_id', planIds)
        .order('plan_id')
        .order('month')
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      if (!data.length) break;
      rows.push(...(data as MonthRow[]));
      offset += data.length;
    }
    return rows;
  }

  // Once per login and app start, and again when new keys arrived (e.g. a household key);
  // a failed run is tried again on the next listing
  private encryptOnce(): Promise<void> {
    return (async () => {
      const userId = await this.userId();
      if (!userId) return;
      const key = `${userId}|${this.vault.keysVersion()}`;
      if (this.migration?.key !== key) {
        const migration = {
          key,
          done: this.encryptExisting(userId).catch((error) => {
            console.error('Finanzen verschlüsseln fehlgeschlagen', error);
            if (this.migration === migration) this.migration = null;
          }),
        };
        this.migration = migration;
      }
      await this.migration.done;
    })();
  }

  // Plans and months saved before encryption, or with the key of a household the plan has left
  // (e.g. the owner left the household), are encrypted with the key they belong to now.
  // A month someone saved meanwhile is left alone: their save is encrypted already.
  private async encryptExisting(userId: string): Promise<void> {
    const db = this.supabase.client;
    const { data, error } = await db.from('finance_plans').select(PLAN_COLUMNS);
    if (error) throw error;
    const targets = new Map<string, string>();
    let failed: unknown = null;
    for (const plan of data as PlanRow[]) {
      // Private plans of others are never visible; the check keeps it that way should RLS change
      if (plan.household_id === null && plan.owner_id !== userId) continue;
      const scope = this.knownScope(plan.household_id);
      if (!scope) continue;
      targets.set(plan.id, scope);
      // Only the owner may change the plan itself
      if (plan.owner_id !== userId || plan.name.startsWith(`e1:${scope}:`)) continue;
      const name = await this.vault.decrypt('finance', plan.name);
      if (name === null) continue;
      const { error: nameError } = await db
        .from('finance_plans')
        .update({ name: await this.vault.encrypt('finance', scope, name) })
        .eq('id', plan.id)
        .eq('name', plan.name);
      failed ??= nameError; // the other plans and the months still go on
    }

    const rows = await this.monthRows([...targets.keys()]);
    // Moved on another device meanwhile: that device encrypts its months
    const { data: now, error: nowError } = await db.from('finance_plans').select(PLAN_COLUMNS);
    if (nowError) throw nowError;
    const scopeNow = new Map((now as PlanRow[]).map((plan) => [plan.id, this.knownScope(plan.household_id)]));
    for (const [planId, scope] of targets) {
      try {
        if (scopeNow.get(planId) !== scope) continue;
        await this.encryptPlanMonths(planId, scope, rows.filter((row) => row.plan_id === planId));
      } catch (monthError) {
        failed ??= monthError;
      }
    }
    if (failed) throw failed;
  }
}
