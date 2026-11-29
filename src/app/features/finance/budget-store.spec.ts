import { BudgetConflict, BudgetStore } from './budget-store';
import { MonthBudget } from './allocate';
import { Supabase } from '../../services/supabase';

const BUDGET: MonthBudget = { month: '2026-10', startBalance: 0, carryOverride: null, incomes: [], expenses: [], priorities: [] };

// Records the query the store builds and answers with `result`
class FakeSupabase {
  steps: string[] = [];
  result: { data: unknown; error: { code?: string; message: string } | null } = { data: [{ updated_at: 'new' }], error: null };
  client = {
    from: (table: string) => {
      this.steps.push(`from:${table}`);
      const query = {
        insert: () => (this.steps.push('insert'), query),
        upsert: () => (this.steps.push('upsert'), query),
        update: () => (this.steps.push('update'), query),
        eq: (column: string, value: string) => (this.steps.push(`eq:${column}=${value}`), query),
        select: async (columns: string) => (this.steps.push(`select:${columns}`), this.result),
      };
      return query;
    },
  };
}

describe('BudgetStore.save', () => {
  let supabase: FakeSupabase;
  let store: BudgetStore;

  beforeEach(() => {
    supabase = new FakeSupabase();
    store = new BudgetStore(supabase as unknown as Supabase);
  });

  it('updates only the version that was loaded and returns the new one', async () => {
    expect(await store.save('p1', BUDGET, 'v1')).toBe('new');
    expect(supabase.steps).toEqual(['from:month_budgets', 'update', 'eq:plan_id=p1', 'eq:month=2026-10', 'eq:updated_at=v1', 'select:updated_at']);
  });

  it('creates a month that was not saved yet', async () => {
    await store.save('p1', BUDGET, null);
    expect(supabase.steps).toContain('insert');
  });

  it('overwrites when forced', async () => {
    await store.save('p1', BUDGET, 'v1', true);
    expect(supabase.steps).toContain('upsert');
    expect(supabase.steps).not.toContain('eq:updated_at=v1');
  });

  it('reports a conflict when nothing matched or the month was created meanwhile', async () => {
    supabase.result = { data: [], error: null };
    await expect(store.save('p1', BUDGET, 'v1')).rejects.toBeInstanceOf(BudgetConflict);
    supabase.result = { data: null, error: { code: '23505', message: 'duplicate key' } };
    await expect(store.save('p1', BUDGET, null)).rejects.toBeInstanceOf(BudgetConflict);
  });

  it('passes other errors on', async () => {
    supabase.result = { data: null, error: { code: '42501', message: 'permission denied' } };
    await expect(store.save('p1', BUDGET, 'v1')).rejects.toMatchObject({ message: 'permission denied' });
  });
});

// Chainable read query that records its steps and resolves to `result`
function readSupabase(result: { data: unknown; error: null | { message: string } }) {
  const steps: string[] = [];
  const query: Record<string, unknown> = {};
  for (const step of ['select', 'eq', 'gt', 'lte', 'order']) query[step] = (...args: unknown[]) => (steps.push(`${step}:${args.filter((a) => typeof a === 'string').join('=')}`), query);
  query['maybeSingle'] = async () => (steps.push('maybeSingle'), result);
  query['then'] = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return { steps, supabase: { client: { from: (table: string) => (steps.push(`from:${table}`), query) } } as unknown as Supabase };
}

describe('BudgetStore months after', () => {
  it('lists the saved months after a month, oldest first', async () => {
    const { steps, supabase } = readSupabase({ data: [{ month: '2026-12' }, { month: '2027-02' }], error: null });
    expect(await new BudgetStore(supabase).monthsAfter('p1', '2026-10')).toEqual(['2026-12', '2027-02']);
    expect(steps).toEqual(['from:month_budgets', 'select:month', 'eq:plan_id=p1', 'gt:month=2026-10', 'order:month']);
  });

  it('loads one month with its version, or null', async () => {
    const { steps, supabase } = readSupabase({ data: { data: BUDGET, updated_at: 'v7' }, error: null });
    expect(await new BudgetStore(supabase).loadVersioned('p1', '2026-10')).toEqual({ budget: BUDGET, version: 'v7' });
    expect(steps).toEqual(['from:month_budgets', 'select:data, updated_at', 'eq:plan_id=p1', 'eq:month=2026-10', 'maybeSingle']);
    expect(await new BudgetStore(readSupabase({ data: null, error: null }).supabase).loadVersioned('p1', '2026-11')).toBeNull();
  });
});
