import { BudgetConflict, BudgetLocked, BudgetStore } from './budget-store';
import { MonthBudget } from './allocate';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';
import { decryptText, encryptText, isEncrypted, moduleKey, newScopeKey, scopeOf } from '../crypto/e2ee';

const ME = 'user-a';
const OTHER = 'user-b';
const PERSONAL = 'personal-a';
const HOME = 'household-1';

const BUDGET: MonthBudget = {
  month: '2026-10',
  startBalance: 0,
  carryOverride: null,
  incomes: [{ name: 'Lohn', amount: 5000 }],
  expenses: [{ name: 'Miete', amountPerUnit: 1800, quantity: 1 }],
  priorities: [],
};

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

// Stands in for the vault: "encrypts" readably, but only with the scopes it holds
class FakeVault {
  scopes = new Set([PERSONAL, HOME]);
  readyCalls: boolean[] = [];
  version = 0;
  keysVersion = () => this.version;
  async ready(ask = false) { this.readyCalls.push(ask); }
  // Household id → current scope (after someone left or was removed); otherwise the household id
  current = new Map<string, string>();
  personalScope() { return PERSONAL; }
  hasScope(scope: string) { return this.scopes.has(scope); }
  knownScope(household: string | null) {
    const scope = household === null ? PERSONAL : (this.current.get(household) ?? household);
    return this.scopes.has(scope) ? scope : null;
  }
  async scopeFor(household: string | null) {
    const scope = this.knownScope(household);
    if (!scope) throw new Error('Schlüssel fehlt');
    return scope;
  }
  async encrypt(_module: string, scope: string, text: string) {
    if (!this.scopes.has(scope)) throw new Error('Schlüssel fehlt');
    return `e1:${scope}:${btoa(encodeURIComponent(text))}`;
  }
  async decrypt(_module: string, value: string) {
    if (!value.startsWith('e1:')) return value;
    const [, scope, data] = value.split(':');
    return this.scopes.has(scope) ? decodeURIComponent(atob(data)) : null;
  }
}

// In-memory tables with the parts of the Supabase query builder the store uses.
// Every write gives the row a new updated_at, like the trigger on month_budgets.
class FakeDb {
  tables: Record<string, Row[]> = { finance_plans: [], month_budgets: [] };
  log: string[] = [];
  fail: Result['error'] = null;
  private version = 1;

  userId = async () => ME;

  client = {
    from: (table: string) => this.query(table),
  };

  private query(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let action: 'select' | 'insert' | 'upsert' | 'update' | 'delete' = 'select';
    let payload: Row | null = null;
    let single: 'one' | 'maybe' | null = null;
    let range: [number, number] | null = null;
    let columns = '';
    const db = this;
    const run = (): Result => {
      if (db.fail) return { data: null, error: db.fail };
      const rows = db.tables[table];
      const match = () => rows.filter((row) => filters.every((f) => f(row)));
      let result: Row[];
      if (action === 'insert' || action === 'upsert') {
        const row = { ...payload, updated_at: `v${db.version++}` } as Row;
        if (table === 'finance_plans') {
          row['id'] ??= `plan-${db.version}`;
          row['owner_id'] ??= ME;
        }
        const existing = rows.findIndex((r) => r['plan_id'] === row['plan_id'] && r['month'] === row['month'] && table === 'month_budgets');
        if (existing >= 0 && action === 'insert') return { data: null, error: { code: '23505', message: 'duplicate key' } };
        if (existing >= 0) rows[existing] = row;
        else rows.push(row);
        db.log.push(`${action}:${table}`);
        result = [row];
      } else if (action === 'update') {
        result = match();
        for (const row of result) Object.assign(row, payload, { updated_at: `v${db.version++}` });
        db.log.push(`update:${table}:${result.length}`);
      } else if (action === 'delete') {
        result = match();
        db.tables[table] = rows.filter((row) => !result.includes(row));
      } else {
        result = match();
      }
      result = result.map((row) => structuredClone(row));
      // The encrypted text only, like data->>enc in PostgREST
      if (columns.includes('enc:data->>enc')) result = result.map(({ data, ...row }) => ({ ...row, enc: (data as { enc?: string })?.enc ?? null }));
      if (range) result = result.slice(range[0], range[1] + 1);
      if (single) return result.length ? { data: result[0], error: null } : single === 'maybe' ? { data: null, error: null } : { data: null, error: { message: 'no row' } };
      return { data: result, error: null };
    };
    const query: Record<string, unknown> = {
      select: (cols = '') => ((columns = cols), query),
      insert: (row: Row) => ((action = 'insert'), (payload = row), query),
      upsert: (row: Row) => ((action = 'upsert'), (payload = row), query),
      update: (row: Row) => ((action = 'update'), (payload = row), query),
      delete: () => ((action = 'delete'), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      gt: (column: string, value: string) => (filters.push((row) => (row[column] as string) > value), query),
      gte: (column: string, value: string) => (filters.push((row) => (row[column] as string) >= value), query),
      lte: (column: string, value: string) => (filters.push((row) => (row[column] as string) <= value), query),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      order: () => query,
      limit: () => query,
      range: (from: number, to: number) => ((range = [from, to]), query),
      single: async () => ((single = 'one'), run()),
      maybeSingle: async () => ((single = 'maybe'), run()),
      then: (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return query;
  }

  plan(id: string, name: string, householdId: string | null, ownerId = ME) {
    this.tables['finance_plans'].push({ id, name, owner_id: ownerId, household_id: householdId, updated_at: `v${this.version++}` });
  }

  month(planId: string, data: unknown) {
    const month = (data as { month?: string }).month ?? '2026-10';
    this.tables['month_budgets'].push({ plan_id: planId, month, data, updated_at: `v${this.version++}` });
  }

  row(planId: string, month: string) {
    return this.tables['month_budgets'].find((r) => r['plan_id'] === planId && r['month'] === month)!;
  }
}

describe('BudgetStore', () => {
  let db: FakeDb;
  let vault: FakeVault;
  let store: BudgetStore;
  const enc = (data: unknown) => (data as { enc: string }).enc;

  beforeEach(() => {
    db = new FakeDb();
    vault = new FakeVault();
    store = new BudgetStore(db as unknown as Supabase, vault as unknown as Vault);
  });

  describe('save', () => {
    beforeEach(() => db.plan('p1', 'e1:personal-a:x', null));

    it('saves the month encrypted with the personal key of a private plan', async () => {
      const version = await store.save('p1', BUDGET, null);
      const row = db.row('p1', '2026-10');
      expect(row['updated_at']).toBe(version);
      expect(enc(row['data'])).toMatch(/^e1:personal-a:/);
      expect(JSON.stringify(row['data'])).not.toContain('Miete');
      expect(await store.load('p1', '2026-10')).toEqual(BUDGET);
      expect(vault.readyCalls).toContain(true); // saving may ask for the recovery code
    });

    it('uses the household key for a household plan', async () => {
      db.plan('p2', 'e1:household-1:x', HOME);
      await store.save('p2', BUDGET, null);
      expect(enc(db.row('p2', '2026-10')['data'])).toMatch(/^e1:household-1:/);
    });

    it('updates only the version that was loaded and reports conflicts', async () => {
      const v1 = await store.save('p1', BUDGET, null);
      const v2 = await store.save('p1', { ...BUDGET, startBalance: 10 }, v1);
      expect(v2).not.toBe(v1);
      await expect(store.save('p1', BUDGET, v1)).rejects.toBeInstanceOf(BudgetConflict);
      await expect(store.save('p1', BUDGET, null)).rejects.toBeInstanceOf(BudgetConflict);
      await store.save('p1', { ...BUDGET, startBalance: 99 }, v1, true);
      expect((await store.load('p1', '2026-10'))!.startBalance).toBe(99);
    });

    it('passes other errors on', async () => {
      db.fail = { code: '42501', message: 'permission denied' };
      await expect(store.save('p1', BUDGET, 'v1')).rejects.toMatchObject({ message: 'permission denied' });
    });

    it('does not save without the key of the household', async () => {
      db.plan('p2', 'e1:household-2:x', 'household-2');
      await expect(store.save('p2', BUDGET, null)).rejects.toThrow('Schlüssel fehlt');
      expect(db.tables['month_budgets']).toEqual([]);
    });
  });

  describe('reading', () => {
    it('reads months saved before encryption as they are', async () => {
      db.plan('p1', 'Alt', null);
      db.month('p1', { ...BUDGET, month: '2026-09' });
      // Older shape: one income number instead of the list
      db.month('p1', { month: '2026-10', startBalance: 0, income: 3000, expenses: [], priorities: [] });
      vault.scopes.clear(); // no key needed for plain months
      const { budgets, version } = await store.loadForEditing('p1', '2026-10');
      expect(budgets.map((b) => b.month)).toEqual(['2026-09', '2026-10']);
      expect(budgets[1].incomes).toEqual([{ name: 'Einnahme', amount: 3000 }]);
      expect(version).toBe(db.row('p1', '2026-10')['updated_at']);
    });

    it('reports a month whose key is missing instead of showing it empty', async () => {
      db.plan('p2', 'x', 'household-2');
      db.month('p2', { enc: 'e1:household-2:abc' });
      await expect(store.loadUntil('p2', '2026-12')).rejects.toBeInstanceOf(BudgetLocked);
      await expect(store.loadVersioned('p2', '2026-10')).rejects.toBeInstanceOf(BudgetLocked);
    });

    it('takes the month from the row, not from inside the encrypted data', async () => {
      db.plan('p1', 'x', null);
      await store.save('p1', BUDGET, null);
      db.row('p1', '2026-10')['month'] = '2026-11';
      expect((await store.loadVersioned('p1', '2026-11'))!.budget.month).toBe('2026-11');
    });

    it('lists the saved months after a month without needing the keys', async () => {
      db.plan('p1', 'x', null);
      db.month('p1', { enc: 'e1:gone:x', month: '2026-12' });
      db.month('p1', { enc: 'e1:gone:x', month: '2026-08' });
      expect(await store.monthsAfter('p1', '2026-10')).toEqual(['2026-12']);
      expect(await store.latestMonth('p1')).toBe('2026-12');
    });
  });

  describe('plans', () => {
    it('creates plans with an encrypted name and lists them readable', async () => {
      const plan = await store.createPlan('Haushaltskasse', HOME);
      expect(plan).toMatchObject({ name: 'Haushaltskasse', householdId: HOME });
      expect(db.tables['finance_plans'][0]['name']).toMatch(/^e1:household-1:/);
      expect((await store.listPlans()).map((p) => p.name)).toEqual(['Haushaltskasse']);
    });

    it('shows a plan whose household key is missing as locked', async () => {
      db.plan('p9', 'e1:household-2:abc', 'household-2', OTHER);
      const [plan] = await store.listPlans();
      expect(plan.locked).toBe(true);
      expect(plan.name).toContain('Verschlüsselt');
    });

    it('encrypts every month with the new key when a plan moves to a household', async () => {
      const plan = await store.createPlan('Ferien', null);
      await store.save(plan.id, BUDGET, null);
      await store.save(plan.id, { ...BUDGET, month: '2026-11' }, null);
      await store.updatePlan(plan.id, { name: 'Ferien', householdId: HOME });
      const rows = db.tables['month_budgets'];
      expect(rows.map((r) => enc(r['data']).split(':')[1])).toEqual([HOME, HOME]);
      expect(db.tables['finance_plans'][0]).toMatchObject({ household_id: HOME });
      expect(db.tables['finance_plans'][0]['name']).toMatch(/^e1:household-1:/);
      // Saved later with the household key as well
      const { version } = await store.loadForEditing(plan.id, '2026-10');
      await store.save(plan.id, { ...BUDGET, startBalance: 5 }, version);
      expect(enc(db.row(plan.id, '2026-10')['data'])).toMatch(/^e1:household-1:/);
      expect((await store.load(plan.id, '2026-11'))!.expenses[0].name).toBe('Miete');
    });

    it('keeps the name when only the household changes', async () => {
      const plan = await store.createPlan('Auto', HOME);
      await store.updatePlan(plan.id, { householdId: null });
      expect(db.tables['finance_plans'][0]['name']).toMatch(/^e1:personal-a:/);
      expect((await store.listPlans())[0].name).toBe('Auto');
    });

    it('does not move a plan whose months cannot be read', async () => {
      db.plan('p1', 'e1:personal-a:' + btoa('Alt'), null);
      db.month('p1', { enc: 'e1:old-scope:abc' });
      await expect(store.updatePlan('p1', { name: 'Alt', householdId: HOME })).rejects.toBeInstanceOf(BudgetLocked);
      expect(db.tables['finance_plans'][0]['household_id']).toBeNull();
    });
  });

  describe('encrypting existing data', () => {
    it('encrypts plain plans and months once, with the key they belong to', async () => {
      db.plan('mine', 'Privat', null);
      db.plan('ours', 'Gemeinsam', HOME, OTHER);
      db.month('mine', BUDGET);
      db.month('ours', { ...BUDGET, month: '2026-11' });

      const plans = await store.listPlans();
      expect(plans.map((p) => p.name)).toEqual(['Privat', 'Gemeinsam']);
      const [mine, ours] = db.tables['finance_plans'];
      expect(mine['name']).toMatch(/^e1:personal-a:/);
      expect(ours['name']).toBe('Gemeinsam'); // only the owner changes the plan itself
      expect(enc(db.row('mine', '2026-10')['data'])).toMatch(/^e1:personal-a:/);
      expect(enc(db.row('ours', '2026-11')['data'])).toMatch(/^e1:household-1:/);
      expect((await store.load('ours', '2026-11'))).toEqual({ ...BUDGET, month: '2026-11' });

      // Once per app start
      db.log = [];
      await store.listPlans();
      expect(db.log).toEqual([]);
    });

    it('moves months of a plan that left its household to the personal key', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), null); // owner left the household
      db.month('p1', { enc: `e1:household-1:${btoa(encodeURIComponent(JSON.stringify(BUDGET)))}` });
      await store.listPlans();
      expect(db.tables['finance_plans'][0]['name']).toMatch(/^e1:personal-a:/);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:personal-a:/);
    });

    it('moves a household plan to the new household key after someone was removed', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), HOME);
      db.month('p1', { enc: `e1:household-1:${btoa(encodeURIComponent(JSON.stringify(BUDGET)))}` });
      vault.scopes.add('household-1b');
      vault.current.set(HOME, 'household-1b');
      await store.listPlans();
      expect(db.tables['finance_plans'][0]['name']).toMatch(/^e1:household-1b:/);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:household-1b:/);
      expect(await store.load('p1', '2026-10')).toEqual(BUDGET);

      // New saves use the new key as well
      await store.save('p1', { ...BUDGET, month: '2026-11' }, null);
      expect(enc(db.row('p1', '2026-11')['data'])).toMatch(/^e1:household-1b:/);
    });

    it('leaves alone what it cannot read or whose key is missing', async () => {
      db.plan('p2', 'Fremd', 'household-2', OTHER);
      db.month('p2', BUDGET);
      db.plan('p3', 'e1:gone:x', null);
      db.month('p3', { enc: 'e1:gone:x' });
      await store.listPlans();
      expect(db.row('p2', '2026-10')['data']).toEqual(BUDGET);
      expect(enc(db.row('p3', '2026-10')['data'])).toBe('e1:gone:x');
      expect(db.tables['finance_plans'][1]['name']).toBe('e1:gone:x');
    });

    it('does not overwrite a month saved meanwhile', async () => {
      db.plan('p1', 'Plan', null);
      db.month('p1', BUDGET);
      const row = db.row('p1', '2026-10');
      // Someone saves right after the upgrade read the row
      const original = db.client.from;
      let sawMonths = false;
      db.client.from = (table: string) => {
        const query = original(table) as Record<string, (...args: unknown[]) => unknown>;
        if (table === 'month_budgets' && !sawMonths) {
          sawMonths = true;
          const range = query['range'];
          query['range'] = (...args: unknown[]) => {
            const result = range(...args) as PromiseLike<Result>;
            return { then: (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(result).then((r) => { row['updated_at'] = 'theirs'; row['data'] = { enc: 'e1:personal-a:theirs' }; return r; }).then(ok, bad) };
          };
        }
        return query;
      };
      await store.listPlans();
      expect(enc(row['data'])).toBe('e1:personal-a:theirs');
    });
  });

  describe('moving and other devices', () => {
    it('moves nothing when one month cannot be read', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), HOME);
      await store.save('p1', BUDGET, null);
      db.month('p1', { enc: 'e1:gone:abc', month: '2026-11' });
      await expect(store.updatePlan('p1', { householdId: null })).rejects.toBeInstanceOf(BudgetLocked);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:household-1:/);
      expect(db.tables['finance_plans'][0]['household_id']).toBe(HOME);
    });

    it('puts the months back to the old key when someone saves during the move', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), HOME);
      await store.save('p1', BUDGET, null);
      await store.save('p1', { ...BUDGET, month: '2026-11' }, null);
      // The partner saves November right after the move read it
      const original = db.client.from;
      let updates = 0;
      db.client.from = (table: string) => {
        const query = original(table) as Record<string, (...args: unknown[]) => unknown>;
        const update = query['update'];
        query['update'] = (...args: unknown[]) => {
          if (table === 'month_budgets' && ++updates === 1) db.row('p1', '2026-11')['updated_at'] = 'theirs';
          return update(...args);
        };
        return query;
      };
      await expect(store.updatePlan('p1', { householdId: null })).rejects.toBeInstanceOf(BudgetConflict);
      db.client.from = original;
      expect(db.tables['finance_plans'][0]['household_id']).toBe(HOME);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:household-1:/);
      expect(enc(db.row('p1', '2026-11')['data'])).toMatch(/^e1:household-1:/);
    });

    // Lets the next update of `table` fail (or run `before` first)
    function onUpdate(table: string, before: () => Result | void) {
      const original = db.client.from;
      db.client.from = (name: string) => {
        const query = original(name) as Record<string, (...args: unknown[]) => unknown>;
        if (name !== table) return query;
        const update = query['update'];
        query['update'] = (...args: unknown[]) => {
          db.client.from = original;
          const result = before();
          if (result) return { eq: () => ({ eq: () => ({ select: async () => result }) }) };
          return update(...args);
        };
        return query;
      };
    }

    it('puts the months back when the plan itself cannot be moved', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), HOME);
      await store.save('p1', BUDGET, null);
      onUpdate('finance_plans', () => ({ data: null, error: { message: 'offline' } }));
      await expect(store.updatePlan('p1', { householdId: null })).rejects.toMatchObject({ message: 'offline' });
      expect(db.tables['finance_plans'][0]['household_id']).toBe(HOME);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:household-1:/);
    });

    it('encrypts a month saved during the move with the new key afterwards', async () => {
      db.plan('p1', 'e1:household-1:' + btoa('Plan'), HOME);
      await store.save('p1', BUDGET, null);
      // The partner saves December between the months and the plan
      onUpdate('finance_plans', () => {
        db.month('p1', { enc: `e1:household-1:${btoa(encodeURIComponent(JSON.stringify({ ...BUDGET, month: '2026-12' })))}`, month: '2026-12' });
      });
      await store.updatePlan('p1', { householdId: null });
      expect(enc(db.row('p1', '2026-12')['data'])).toMatch(/^e1:personal-a:/);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:personal-a:/);
    });

    it('does not move a plan back that another device moved meanwhile', async () => {
      db.plan('p1', 'e1:personal-a:' + btoa('Plan'), null);
      const plan = db.tables['finance_plans'][0];
      // Read by this device, then moved on the other one
      const original = db.client.from;
      let reads = 0;
      db.client.from = (name: string) => {
        const query = original(name) as Record<string, (...args: unknown[]) => unknown>;
        if (name === 'finance_plans') {
          const single = query['single'];
          query['single'] = async () => {
            const result = await single();
            if (++reads === 1) Object.assign(plan, { household_id: HOME, name: 'e1:household-1:' + btoa('Plan') });
            return result;
          };
        }
        return query;
      };
      await expect(store.updatePlan('p1', { name: 'Neu' })).rejects.toThrow('anderen Gerät');
      db.client.from = original;
      expect(plan['household_id']).toBe(HOME);
    });

    it('changes nothing when the plan is no longer where the form opened it', async () => {
      db.plan('p1', 'e1:personal-a:' + btoa('Plan'), null);
      await store.save('p1', BUDGET, null);
      await expect(store.updatePlan('p1', { name: 'Neu', householdId: HOME, fromHouseholdId: HOME })).rejects.toThrow('anderen Gerät');
      expect(db.tables['finance_plans'][0]['household_id']).toBeNull();
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:personal-a:/);
    });

    it('leaves the months of a plan that moved on another device during the upgrade', async () => {
      db.plan('p1', 'e1:personal-a:' + btoa('Plan'), null);
      const household = `e1:household-1:${btoa(encodeURIComponent(JSON.stringify(BUDGET)))}`;
      db.month('p1', BUDGET);
      const original = db.client.from;
      db.client.from = (name: string) => {
        const query = original(name) as Record<string, (...args: unknown[]) => unknown>;
        if (name === 'month_budgets') {
          const range = query['range'];
          query['range'] = (...args: unknown[]) => {
            // The other device moves the plan and its months right now
            db.tables['finance_plans'][0]['household_id'] = HOME;
            db.row('p1', '2026-10')['data'] = { enc: household };
            return range(...args);
          };
        }
        return query;
      };
      await store.listPlans();
      db.client.from = original;
      expect(enc(db.row('p1', '2026-10')['data'])).toBe(household);
    });

    it('saves with the key of the household the plan belongs to now, also after a move on another device', async () => {
      db.plan('p1', 'e1:personal-a:' + btoa('Plan'), null);
      await store.listPlans();
      db.tables['finance_plans'][0]['household_id'] = HOME;
      await store.save('p1', BUDGET, null);
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:household-1:/);
    });

    it('encrypts again once a household key arrived later', async () => {
      vault.scopes.delete(HOME);
      db.plan('ours', 'Gemeinsam', HOME, OTHER);
      db.month('ours', BUDGET);
      await store.listPlans();
      expect(db.row('ours', '2026-10')['data']).toEqual(BUDGET);
      vault.scopes.add(HOME);
      vault.version++;
      await store.listPlans();
      expect(enc(db.row('ours', '2026-10')['data'])).toMatch(/^e1:household-1:/);
    });

    it('tries again on the next listing after a failed run', async () => {
      db.plan('p1', 'Plan', null);
      db.month('p1', BUDGET);
      const original = db.client.from;
      db.client.from = (table: string) => {
        const query = original(table) as Record<string, (...args: unknown[]) => unknown>;
        if (table === 'month_budgets') query['range'] = () => Promise.resolve({ data: null, error: { message: 'offline' } });
        return query;
      };
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await store.listPlans();
      db.client.from = original;
      expect(db.row('p1', '2026-10')['data']).toEqual(BUDGET);
      await store.listPlans();
      expect(enc(db.row('p1', '2026-10')['data'])).toMatch(/^e1:personal-a:/);
    });
  });

  it('works with the real encryption: unreadable on the server, readable with the key', async () => {
    const keys = new Map([[PERSONAL, await moduleKey(newScopeKey(), 'finance')]]);
    const real = {
      readyCalls: [],
      ready: async () => {},
      keysVersion: () => 0,
      personalScope: () => PERSONAL,
      hasScope: (scope: string) => keys.has(scope),
      knownScope: (household: string | null) => household ?? PERSONAL,
      scopeFor: async (household: string | null) => household ?? PERSONAL,
      encrypt: async (_m: string, scope: string, text: string) => encryptText(keys.get(scope)!, scope, text),
      decrypt: async (_m: string, value: string) => {
        if (!isEncrypted(value)) return value;
        const key = keys.get(scopeOf(value)!);
        return key ? decryptText(key, value).catch(() => null) : null;
      },
    };
    store = new BudgetStore(db as unknown as Supabase, real as unknown as Vault);
    const plan = await store.createPlan('Geheim', null);
    await store.save(plan.id, BUDGET, null);
    const stored = JSON.stringify(db.tables);
    expect(stored).not.toContain('Geheim');
    expect(stored).not.toContain('Miete');
    expect(stored).not.toContain('5000');
    expect(await store.load(plan.id, '2026-10')).toEqual(BUDGET);
    // A different key (e.g. after the recovery code was reset) cannot open it
    keys.set(PERSONAL, await moduleKey(newScopeKey(), 'finance'));
    await expect(store.load(plan.id, '2026-10')).rejects.toBeInstanceOf(BudgetLocked);
  });
});
