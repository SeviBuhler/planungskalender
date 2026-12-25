import { Vault } from './vault';
import { Supabase } from '../../services/supabase';
import { generateRecoveryCode } from './e2ee';

type Row = Record<string, unknown>;

// One in-memory database shared by several people, with the rules of the SQL functions the vault
// calls (create_encryption_scope, missing_scope_keys) and of remove_household_member.
class SharedDb {
  gate: Promise<void> | null = null; // holds missing_scope_keys, to let a second load start meanwhile
  tables: Record<string, Row[]> = { user_keys: [], encryption_scopes: [], scope_keys: [], household_members: [], feed_keys: [] };

  member(household: string, user: string) {
    this.tables['household_members'].push({ household_id: household, user_id: user });
  }

  // What remove_household_member does to the keys
  remove(household: string, user: string) {
    const t = this.tables;
    t['household_members'] = t['household_members'].filter((m) => !(m['household_id'] === household && m['user_id'] === user));
    const scopes = new Set(t['encryption_scopes'].filter((s) => s['household_id'] === household).map((s) => s['id']));
    t['scope_keys'] = t['scope_keys'].filter((k) => !(k['user_id'] === user && scopes.has(k['scope_id'])));
    for (const s of t['encryption_scopes']) if (s['household_id'] === household && !s['retired_at']) s['retired_at'] = 'now';
  }

  current(household: string) {
    return this.tables['encryption_scopes'].filter((s) => s['household_id'] === household && !s['retired_at']);
  }

  clientFor(userId: string) {
    const db = this;
    const query = (table: string) => {
      const filters: ((row: Row) => boolean)[] = [];
      let action: 'select' | 'update' | 'delete' = 'select';
      let changes: Row = {};
      const rows = () => db.tables[table].filter((row) => filters.every((f) => f(row)));
      const builder = {
        select: () => builder,
        update: (c: Row) => ((action = 'update'), (changes = c), builder),
        delete: () => ((action = 'delete'), builder),
        eq: (col: string, value: unknown) => (filters.push((r) => r[col] === value), builder),
        in: (col: string, values: unknown[]) => (filters.push((r) => values.includes(r[col])), builder),
        is: (col: string, value: unknown) => (filters.push((r) => (r[col] ?? null) === value), builder),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        insert: async (row: Row) => {
          if (table === 'user_keys' && db.tables[table].some((r) => r['user_id'] === row['user_id'])) return { error: { code: '23505', message: 'dup' } };
          if (table === 'scope_keys' && db.tables[table].some((r) => r['user_id'] === row['user_id'] && r['scope_id'] === row['scope_id'])) {
            return { error: { code: '23505', message: 'dup' } };
          }
          db.tables[table].push({ ...row });
          return { error: null };
        },
        upsert: async (list: Row[]) => {
          db.tables[table].push(...list);
          return { error: null };
        },
        then: (resolve: (result: { data: Row[]; error: null }) => void) => {
          const found = rows();
          if (action === 'update') for (const row of found) Object.assign(row, changes);
          if (action === 'delete') db.tables[table] = db.tables[table].filter((row) => !found.includes(row));
          resolve({ data: found.map((r) => ({ ...r })), error: null });
        },
      };
      return builder;
    };
    const rpc = async (name: string, args: Row) => {
      const t = db.tables;
      if (name === 'create_encryption_scope') {
        const household = args['household'] as string | null;
        if (t['encryption_scopes'].some((s) => s['id'] === args['scope'])) return { data: false, error: null };
        if (household && db.current(household).length) return { data: false, error: null };
        t['encryption_scopes'].push({ id: args['scope'], household_id: household, retired_at: null });
        t['scope_keys'].push({ scope_id: args['scope'], user_id: userId, sealed_key: args['sealed'] });
        return { data: true, error: null };
      }
      if (name === 'missing_scope_keys') {
        await db.gate;
        const result = [];
        for (const mine of t['scope_keys'].filter((k) => k['user_id'] === userId)) {
          const scope = t['encryption_scopes'].find((s) => s['id'] === mine['scope_id']);
          if (!scope?.['household_id']) continue;
          const members = t['household_members'].filter((m) => m['household_id'] === scope['household_id']).map((m) => m['user_id']);
          if (!members.includes(userId)) continue;
          for (const other of members.filter((m) => m !== userId)) {
            const keys = t['user_keys'].find((u) => u['user_id'] === other);
            if (!keys || t['scope_keys'].some((k) => k['scope_id'] === scope['id'] && k['user_id'] === other)) continue;
            result.push({ scope_id: scope['id'], user_id: other, public_key: keys['public_key'] });
          }
        }
        return { data: result, error: null };
      }
      throw new Error(`rpc ${name}`);
    };
    return {
      userId: async () => userId,
      client: { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) }, from: query, rpc },
    };
  }
}

const HOME = '11111111-1111-4111-8111-111111111111';

describe('Vault household key after someone is removed', () => {
  let db: SharedDb;
  let now: number;

  async function person(id: string) {
    const vault = new Vault(db.clientFor(id) as unknown as Supabase);
    await vault.setup(generateRecoveryCode());
    return vault;
  }

  beforeEach(() => {
    db = new SharedDb();
    now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => vi.restoreAllMocks());

  it('gives the remaining members a new key that the removed person cannot read', async () => {
    for (const user of ['a', 'b', 'c']) db.member(HOME, user);
    const a = await person('a');
    const b = await person('b');
    const c = await person('c');
    await a.refresh(); // a created the household key first and now shares it
    await b.refresh();
    await c.refresh();

    // The first key keeps the household id, so older app versions still find it
    expect(await b.scopeFor(HOME)).toBe(HOME);
    const before = await a.encrypt('calendar', await a.scopeFor(HOME), 'Ferien');
    expect(await c.decrypt('calendar', before)).toBe('Ferien');

    db.remove(HOME, 'c');
    await a.refresh(); // the app of the person who removes creates the new key right away

    const [fresh] = db.current(HOME);
    expect(fresh['id']).not.toBe(HOME);
    expect(db.tables['scope_keys'].filter((k) => k['scope_id'] === fresh['id']).map((k) => k['user_id']).sort()).toEqual(['a', 'b']);

    // b's app still knows the old key for a moment, then checks with the server
    expect(b.knownScope(HOME)).toBe(HOME);
    now += 31_000;
    const scope = await b.scopeFor(HOME);
    expect(scope).toBe(fresh['id']);

    const after = await b.encrypt('calendar', scope, 'Geschenk für C');
    expect(await a.decrypt('calendar', after)).toBe('Geschenk für C');
    expect(await c.decrypt('calendar', after)).toBeNull();
    // Older entries stay readable for the members
    expect(await b.decrypt('calendar', before)).toBe('Ferien');
  }, 30_000);

  it('creates only one new key when two members notice at the same time', async () => {
    for (const user of ['a', 'b', 'c']) db.member(HOME, user);
    const a = await person('a');
    const b = await person('b');
    await person('c');
    await a.refresh();
    await b.refresh();

    db.remove(HOME, 'c');
    now += 31_000;
    const [fromA, fromB] = await Promise.allSettled([a.scopeFor(HOME), b.scopeFor(HOME)]);
    expect(db.current(HOME).length).toBe(1);
    const winner = db.current(HOME)[0]['id'];
    // One of them got it first; the other gets it once the first shares it
    expect([fromA, fromB].filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<string>).value)).toContain(winner);
    await a.refresh();
    await b.refresh();
    now += 31_000;
    expect(await a.scopeFor(HOME)).toBe(winner);
    expect(await b.scopeFor(HOME)).toBe(winner);
  }, 30_000);

  it('says the key is missing instead of using a household key it does not have', async () => {
    db.member(HOME, 'a');
    db.member(HOME, 'b');
    const a = await person('a'); // creates the household key
    const b = await person('b'); // a has not shared it yet
    expect(a.knownScope(HOME)).toBe(HOME);
    expect(b.knownScope(HOME)).toBeNull();
    await expect(b.scopeFor(HOME)).rejects.toThrow('fehlt auf diesem Konto');
    expect(await b.scopeFor(null)).toBe(b.personalScope());
  }, 30_000);

  it('keeps every key when two loads use the keys at the same time (app start)', async () => {
    db.member(HOME, 'a');
    const code = generateRecoveryCode();
    const a = new Vault(db.clientFor('a') as unknown as Supabase);
    await a.setup(code);
    const mine = await a.encrypt('calendar', await a.scopeFor(null), 'Arzt');
    const ours = await a.encrypt('calendar', await a.scopeFor(HOME), 'Ferien');
    const personal = a.personalScope();

    // Restoring the stored key and a page asking for the keys run side by side
    const internals = a as unknown as { privateKey: CryptoKey; useKeys: (...args: unknown[]) => Promise<void> };
    const key = internals.privateKey;
    const row = db.tables['user_keys'][0];
    // The second starts while the first is still sharing keys (after it opened them)
    const keys = (a as unknown as { scopeKeys: Map<string, unknown> }).scopeKeys;
    let open!: () => void;
    db.gate = new Promise((resolve) => (open = resolve));
    const first = internals.useKeys('a', key, row['public_key'], personal, false);
    for (let i = 0; i < 200 && keys.size < 2; i++) await new Promise((r) => setTimeout(r));
    expect(keys.size).toBe(2);
    const second = internals.useKeys('a', key, row['public_key'], personal, false);
    await new Promise((r) => setTimeout(r));
    open();
    await Promise.all([first, second]);
    expect(await a.decrypt('calendar', mine)).toBe('Arzt');
    expect(await a.decrypt('calendar', ours)).toBe('Ferien');
    expect(a.personalScope()).toBe(personal); // no new personal key
  }, 30_000);
});
