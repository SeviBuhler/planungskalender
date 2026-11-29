import { Injectable } from '@angular/core';
import { Supabase } from '../../services/supabase';
import { MonthBudget, normalizeBudget } from './allocate';

// A plan without household is private: only its owner can see it
// Someone else saved the month since it was loaded
export class BudgetConflict extends Error {
  constructor() {
    super('Der Monat wurde inzwischen von jemand anderem geändert.');
    this.name = 'BudgetConflict';
  }
}

export interface FinancePlan {
  id: string;
  name: string;
  ownerId: string;
  householdId: string | null;
}

interface PlanRow {
  id: string;
  name: string;
  owner_id: string;
  household_id: string | null;
}

const PLAN_COLUMNS = 'id, name, owner_id, household_id';

function toPlan(row: PlanRow): FinancePlan {
  return { id: row.id, name: row.name, ownerId: row.owner_id, householdId: row.household_id };
}

// Plans and their monthly budgets live in Supabase; RLS decides who sees which plan
@Injectable({
  providedIn: 'root'
})
export class BudgetStore {
  constructor(private supabase: Supabase) {}

  userId(): Promise<string | null> {
    return this.supabase.userId();
  }

  async listPlans(): Promise<FinancePlan[]> {
    const { data, error } = await this.supabase.client.from('finance_plans').select(PLAN_COLUMNS).order('created_at');
    if (error) throw error;
    return (data as PlanRow[]).map(toPlan);
  }

  async createPlan(name: string, householdId: string | null): Promise<FinancePlan> {
    const { data, error } = await this.supabase.client
      .from('finance_plans')
      .insert({ name, household_id: householdId })
      .select(PLAN_COLUMNS)
      .single();
    if (error) throw error;
    return toPlan(data as PlanRow);
  }

  async updatePlan(id: string, changes: { name?: string; householdId?: string | null }): Promise<void> {
    const row: Partial<PlanRow> = {};
    if (changes.name !== undefined) row.name = changes.name;
    if (changes.householdId !== undefined) row.household_id = changes.householdId;
    const { error } = await this.supabase.client.from('finance_plans').update(row).eq('id', id);
    if (error) throw error;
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
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data, updated_at')
      .eq('plan_id', planId)
      .eq('month', month)
      .maybeSingle();
    if (error) throw error;
    return data ? { budget: normalizeBudget(data.data as MonthBudget), version: data.updated_at as string } : null;
  }

  async load(planId: string, month: string): Promise<MonthBudget | null> {
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data')
      .eq('plan_id', planId)
      .eq('month', month)
      .maybeSingle();
    if (error) throw error;
    return data ? normalizeBudget(data.data as MonthBudget) : null;
  }

  // All saved months from `from` to `to` (YYYY-MM, inclusive), oldest first
  async loadRange(planId: string, from: string, to: string): Promise<MonthBudget[]> {
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('data')
      .eq('plan_id', planId)
      .gte('month', from)
      .lte('month', to)
      .order('month');
    if (error) throw error;
    return (data as { data: MonthBudget }[]).map((row) => normalizeBudget(row.data));
  }

  // All saved months up to `to` (YYYY-MM, inclusive), oldest first: the carry-over runs through all of them
  loadUntil(planId: string, to: string): Promise<MonthBudget[]> {
    return this.loadRange(planId, '0000-01', to);
  }

  // Like loadUntil, plus the version of the month `to` itself (null: not saved yet), for save()
  async loadForEditing(planId: string, to: string): Promise<{ budgets: MonthBudget[]; version: string | null }> {
    const { data, error } = await this.supabase.client
      .from('month_budgets')
      .select('month, data, updated_at')
      .eq('plan_id', planId)
      .lte('month', to)
      .order('month');
    if (error) throw error;
    const rows = data as { month: string; data: MonthBudget; updated_at: string }[];
    return { budgets: rows.map((row) => normalizeBudget(row.data)), version: rows.find((row) => row.month === to)?.updated_at ?? null };
  }

  // Saves a month only if nobody else saved it since `version` was loaded (null: it did not exist yet).
  // `force` overwrites whatever is there. Returns the new version.
  async save(planId: string, budget: MonthBudget, version: string | null, force = false): Promise<string> {
    const db = this.supabase.client.from('month_budgets');
    const row = { plan_id: planId, month: budget.month, data: budget };
    const request = force
      ? db.upsert(row, { onConflict: 'plan_id,month' })
      : version === null
        ? db.insert(row)
        : db.update({ data: budget }).eq('plan_id', planId).eq('month', budget.month).eq('updated_at', version);
    const { data, error } = await request.select('updated_at');
    // Created by someone else meanwhile
    if (error?.code === '23505') throw new BudgetConflict();
    if (error) throw error;
    const saved = (data as { updated_at: string }[] | null)?.[0];
    if (!saved) throw new BudgetConflict(); // changed by someone else meanwhile
    return saved.updated_at;
  }
}
