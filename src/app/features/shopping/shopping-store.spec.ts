import { LOCKED_NAME, ShoppingStore, quantityLabel } from './shopping-store';
import { ShoppingOffline } from './shopping-offline';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';
import { decryptText, encryptText, isEncrypted, moduleKey, newScopeKey, scopeOf } from '../crypto/e2ee';

const ME = 'user-a';
const OTHER = 'user-b';
const PERSONAL = 'personal-a';
const HOME = 'household-1';
const AWAY = 'household-2';
const IMAGE = 'https://images.openfoodfacts.org/images/products/761/1.jpg';

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message: string } | null };

// Stands in for the vault: "encrypts" readably, but only with the scopes it holds
class FakeVault {
  scopes = new Set([PERSONAL, HOME]);
  readyCalls: boolean[] = [];
  version = 0;
  unlocked = true;
  keysVersion = () => this.version;
  state = () => (this.unlocked ? 'ready' : 'idle');
  async ready(ask = false) {
    this.readyCalls.push(ask);
    if (!this.unlocked) throw new Error('Die Verschlüsselung ist auf diesem Gerät noch nicht entsperrt.');
  }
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
    if (!scope) throw new Error('Der Schlüssel für diesen Haushalt fehlt auf diesem Konto noch.');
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

const sealed = (scope: string, text: string) => `e1:${scope}:${btoa(encodeURIComponent(text))}`;

// In-memory tables with the parts of the Supabase query builder the store uses
class FakeDb {
  tables: Record<string, Row[]> = { shopping_lists: [], shopping_items: [] };
  writes: string[] = [];
  private next = 1;

  userId = async () => ME;

  client = {
    from: (table: string) => this.query(table),
  };

  private query(table: string) {
    const filters: ((row: Row) => boolean)[] = [];
    let action: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row | null = null;
    let single = false;
    let range: [number, number] | null = null;
    const db = this;
    const run = (): Result => {
      const rows = db.tables[table];
      let result: Row[];
      if (action === 'insert') {
        const row = { ...payload } as Row;
        row['id'] ??= `${table === 'shopping_lists' ? 'list' : 'item'}-${db.next++}`;
        if (table === 'shopping_lists') row['owner_id'] ??= ME;
        else Object.assign(row, { checked: row['checked'] ?? false, created_at: row['created_at'] ?? `t${db.next++}`, checked_at: row['checked_at'] ?? null });
        rows.push(row);
        db.writes.push(`insert:${table}`);
        result = [row];
      } else {
        result = rows.filter((row) => filters.every((f) => f(row)));
        if (action === 'update') {
          for (const row of result) Object.assign(row, payload);
          db.writes.push(`update:${table}:${result.length}`);
        }
        if (action === 'delete') db.tables[table] = rows.filter((row) => !result.includes(row));
      }
      result = result.map((row) => structuredClone(row));
      if (range) result = result.slice(range[0], range[1] + 1);
      if (single) return result.length ? { data: result[0], error: null } : { data: null, error: { message: 'no row' } };
      return { data: result, error: null };
    };
    const query: Record<string, unknown> = {
      select: () => query,
      insert: (row: Row) => ((action = 'insert'), (payload = row), query),
      update: (row: Row) => ((action = 'update'), (payload = row), query),
      delete: () => ((action = 'delete'), query),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), query),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), query),
      order: () => query,
      limit: () => query,
      range: (from: number, to: number) => ((range = [from, to]), query),
      single: async () => ((single = true), run()),
      then: (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return query;
  }

  list(id: string, name: string, householdId: string | null, ownerId = ME) {
    this.tables['shopping_lists'].push({ id, name, owner_id: ownerId, household_id: householdId, created_at: `t${this.next++}` });
  }

  item(id: string, listId: string, texts: Partial<Row> = {}) {
    this.tables['shopping_items'].push({
      id, list_id: listId, name: 'Milch', quantity: null, product_code: null, image_url: null, checked: false, created_at: `t${this.next++}`, checked_at: null, ...texts,
    });
  }

  row(table: string, id: string) {
    return this.tables[table].find((r) => r['id'] === id)!;
  }
}

describe('ShoppingStore encryption', () => {
  let db: FakeDb;
  let vault: FakeVault;
  let store: ShoppingStore;
  // Lets the background encryption of earlier entries finish
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    db = new FakeDb();
    vault = new FakeVault();
    store = new ShoppingStore(db as unknown as Supabase, vault as unknown as Vault);
  });

  it('stores list name and item texts with the key of the list, and reads them back', async () => {
    const list = await store.createList('Wocheneinkauf', HOME);
    expect(db.row('shopping_lists', list.id)['name']).toBe(sealed(HOME, 'Wocheneinkauf'));
    const item = await store.addItem(list.id, 'Milch', '2', { code: '7610', imageUrl: IMAGE });
    expect(db.row('shopping_items', item.id)).toMatchObject({
      name: sealed(HOME, 'Milch'),
      quantity: sealed(HOME, '2'),
      product_code: sealed(HOME, '7610'),
      image_url: sealed(HOME, IMAGE),
    });
    expect(item).toMatchObject({ name: 'Milch', quantity: '2', productCode: '7610', imageUrl: IMAGE });
    expect(vault.readyCalls).toContain(true); // saving may ask for the recovery code

    await store.updateItem(item.id, { name: 'Hafermilch', quantity: null });
    expect(db.row('shopping_items', item.id)).toMatchObject({ name: sealed(HOME, 'Hafermilch'), quantity: null, product_code: null, image_url: null });
    expect((await store.listItems(list.id))[0]).toMatchObject({ name: 'Hafermilch', quantity: null });

    const priv = await store.createList('Geschenke', null);
    expect(db.row('shopping_lists', priv.id)['name']).toBe(sealed(PERSONAL, 'Geschenke'));
  });

  it('finds the key of an item it has not seen yet (sent later after a restart)', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l1', { name: sealed(HOME, 'Brot') });
    await store.updateItem('i1', { quantity: '3' });
    expect(db.row('shopping_items', 'i1')['quantity']).toBe(sealed(HOME, '3'));
  });

  it('checks items off without needing the keys', async () => {
    vault.unlocked = false;
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l1', { name: sealed(HOME, 'Brot') });
    await store.updateItem('i1', { checked: true, checkedAt: 'now' });
    expect(db.row('shopping_items', 'i1')).toMatchObject({ checked: true, checked_at: 'now', name: sealed(HOME, 'Brot') });
  });

  it('shows items and lists without key as locked, and only Open Food Facts pictures', async () => {
    db.list('l1', sealed(AWAY, 'Fremd'), AWAY);
    db.list('l2', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l2', { name: sealed(AWAY, 'Geheim'), quantity: sealed(AWAY, '1') });
    db.item('i2', 'l2', { name: sealed(HOME, 'Brot'), image_url: sealed(HOME, 'https://evil.example/x.png') });
    const lists = await store.listLists();
    expect(lists[0]).toMatchObject({ name: LOCKED_NAME, locked: true });
    expect(lists[1]).toMatchObject({ name: 'Woche' });
    const [locked, bread] = await store.listItems('l2');
    expect(locked).toMatchObject({ name: LOCKED_NAME, quantity: null, locked: true });
    expect(bread).toMatchObject({ name: 'Brot', imageUrl: null });
    expect(bread.locked).toBeUndefined();
    await expect(store.restoreItem(locked)).rejects.toThrow();
  });

  it('moves a list only after its items carry the new key', async () => {
    db.list('l1', sealed(PERSONAL, 'Woche'), null);
    db.item('i1', 'l1', { name: sealed(PERSONAL, 'Brot'), quantity: sealed(PERSONAL, '2') });
    db.item('i2', 'l1', { name: 'Käse' }); // saved before encryption
    await store.updateList('l1', { name: 'Woche', householdId: HOME });
    expect(db.row('shopping_lists', 'l1')).toMatchObject({ name: sealed(HOME, 'Woche'), household_id: HOME });
    expect(db.row('shopping_items', 'i1')).toMatchObject({ name: sealed(HOME, 'Brot'), quantity: sealed(HOME, '2') });
    expect(db.row('shopping_items', 'i2')['name']).toBe(sealed(HOME, 'Käse'));
    expect(db.writes.indexOf('update:shopping_lists:1')).toBeGreaterThan(db.writes.lastIndexOf('update:shopping_items:1'));
    // A new item of the moved list gets the household key as well
    expect(db.row('shopping_items', (await store.addItem('l1', 'Eier', null)).id)['name']).toBe(sealed(HOME, 'Eier'));
  });

  it('does not move a list when one of its items cannot be read', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l1', { name: sealed(HOME, 'Brot') });
    db.item('i2', 'l1', { name: sealed(AWAY, 'Geheim') });
    await expect(store.updateList('l1', { name: 'Woche', householdId: null })).rejects.toThrow(/nicht lesen/);
    expect(db.writes).toEqual([]);
    expect(db.row('shopping_lists', 'l1')['household_id']).toBe(HOME);
  });

  it('asks for a new name when the old one cannot be read', async () => {
    db.list('l1', sealed(AWAY, 'Fremd'), null);
    await expect(store.updateList('l1', { householdId: null })).rejects.toThrow(/neuen Namen/);
    await store.updateList('l1', { name: 'Neu' });
    expect(db.row('shopping_lists', 'l1')['name']).toBe(sealed(PERSONAL, 'Neu'));
  });

  it('encrypts earlier lists and items with the key they belong to now', async () => {
    db.list('own', 'Woche', HOME);
    db.list('theirs', 'Party', HOME, OTHER); // only the owner renames a list
    db.list('left', sealed(HOME, 'Alt'), null); // the owner left the household
    db.list('foreign', 'Fremd', AWAY); // no key for this household yet
    db.item('a', 'own', { name: 'Milch', quantity: '2', product_code: '7610', image_url: IMAGE });
    db.item('b', 'theirs', { name: 'Chips' });
    db.item('c', 'left', { name: sealed(HOME, 'Brot') });
    db.item('d', 'foreign', { name: 'Bier' });
    db.item('e', 'own', { name: sealed(AWAY, 'Geheim') }); // key missing: another member does it
    await store.listLists();
    await settle();
    expect(db.row('shopping_lists', 'own')['name']).toBe(sealed(HOME, 'Woche'));
    expect(db.row('shopping_lists', 'theirs')['name']).toBe('Party');
    expect(db.row('shopping_lists', 'left')['name']).toBe(sealed(PERSONAL, 'Alt'));
    expect(db.row('shopping_lists', 'foreign')['name']).toBe('Fremd');
    expect(db.row('shopping_items', 'a')).toMatchObject({
      name: sealed(HOME, 'Milch'), quantity: sealed(HOME, '2'), product_code: sealed(HOME, '7610'), image_url: sealed(HOME, IMAGE),
    });
    expect(db.row('shopping_items', 'b')['name']).toBe(sealed(HOME, 'Chips'));
    expect(db.row('shopping_items', 'c')['name']).toBe(sealed(PERSONAL, 'Brot'));
    expect(db.row('shopping_items', 'd')['name']).toBe('Bier');
    expect(db.row('shopping_items', 'e')['name']).toBe(sealed(AWAY, 'Geheim'));

    // Once per key version; a new household key starts another run
    const writes = db.writes.length;
    await store.listLists();
    await settle();
    expect(db.writes.length).toBe(writes);
    vault.scopes.add(AWAY);
    vault.version++;
    await store.listLists();
    await settle();
    expect(db.row('shopping_items', 'd')['name']).toBe(sealed(AWAY, 'Bier'));
    expect(db.row('shopping_items', 'e')['name']).toBe(sealed(HOME, 'Geheim'));
  });

  it('moves a household list to the new household key after someone was removed', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l1', { name: sealed(HOME, 'Brot'), quantity: sealed(HOME, '1') });
    await store.listItems('l1'); // the list was open before the key changed
    vault.scopes.add('household-1b');
    vault.current.set(HOME, 'household-1b');

    await store.listLists();
    await settle();
    expect(db.row('shopping_lists', 'l1')['name']).toBe(sealed('household-1b', 'Woche'));
    expect(db.row('shopping_items', 'i1')).toMatchObject({ name: sealed('household-1b', 'Brot'), quantity: sealed('household-1b', '1') });

    // New and changed items use the new key as well, also on a list seen before
    const added = await store.addItem('l1', 'Milch', null);
    expect(db.row('shopping_items', added.id)['name']).toBe(sealed('household-1b', 'Milch'));
    await store.updateItem('i1', { quantity: '2' });
    expect(db.row('shopping_items', 'i1')['quantity']).toBe(sealed('household-1b', '2'));
  });

  it('leaves an item alone that someone renamed meanwhile', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('a', 'l1', { name: 'Milch' });
    const original = vault.decrypt.bind(vault);
    vault.decrypt = async (module: string, value: string) => {
      if (value === 'Milch') db.row('shopping_items', 'a')['name'] = sealed(HOME, 'Hafermilch');
      return original(module, value);
    };
    await store.listLists();
    await settle();
    expect(db.row('shopping_items', 'a')['name']).toBe(sealed(HOME, 'Hafermilch'));
  });

  it('suggests earlier names it can read', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('a', 'l1', { name: sealed(HOME, 'Milch') });
    db.item('b', 'l1', { name: sealed(AWAY, 'Geheim') });
    db.item('c', 'l1', { name: sealed(HOME, 'milch ') });
    db.item('d', 'l1', { name: 'Brot' });
    expect(await store.recentNames()).toEqual(['Milch', 'Brot']);
  });

  it('keeps changes made offline until the keys are unlocked', async () => {
    db.list('l1', sealed(HOME, 'Woche'), HOME);
    db.item('i1', 'l1', { name: sealed(HOME, 'Brot') });
    vault.unlocked = false;
    localStorage.clear();
    const offline = new ShoppingOffline(store);
    offline.start(ME);
    await offline.run({ kind: 'update', id: 'i1', changes: { name: 'Zopf' } });
    expect(offline.pending()).toHaveLength(1);
    expect(await offline.flush()).toEqual({ sent: 0, dropped: 0 });
    vault.unlocked = true;
    expect(await offline.flush()).toEqual({ sent: 1, dropped: 0 });
    expect(db.row('shopping_items', 'i1')['name']).toBe(sealed(HOME, 'Zopf'));
    offline.clear();
  });

  it('leaves nothing readable with real keys', async () => {
    const keys = new Map([[PERSONAL, await moduleKey(newScopeKey(), 'shopping')]]);
    const real = {
      readyCalls: [],
      ready: async () => {},
      state: () => 'ready',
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
    store = new ShoppingStore(db as unknown as Supabase, real as unknown as Vault);
    const list = await store.createList('Geheimliste', null);
    await store.addItem(list.id, 'Schokolade', '500 g', { code: '7613', imageUrl: IMAGE });
    const stored = JSON.stringify(db.tables);
    for (const text of ['Geheimliste', 'Schokolade', '500 g', '7613', 'openfoodfacts']) expect(stored).not.toContain(text);
    expect(await store.listItems(list.id)).toEqual([expect.objectContaining({ name: 'Schokolade', quantity: '500 g', productCode: '7613', imageUrl: IMAGE })]);
    // The migration lets exactly this shape through the database checks
    const pattern = /^e1:[0-9a-f-]{36}:[A-Za-z0-9+/=]+$/;
    const uuidScope = crypto.randomUUID();
    expect(await encryptText(keys.get(PERSONAL)!, uuidScope, '7613')).toMatch(pattern);
  });
});

describe('quantityLabel', () => {
  it('turns a plain number into a count', () => {
    expect(quantityLabel('2')).toBe('2×');
    expect(quantityLabel(' 1,5 ')).toBe('1,5×');
  });

  it('keeps quantities with a unit as typed', () => {
    expect(quantityLabel('500 g')).toBe('500 g');
    expect(quantityLabel('2x')).toBe('2x');
  });

  it('is empty without a quantity', () => {
    expect(quantityLabel(null)).toBe('');
    expect(quantityLabel('  ')).toBe('');
  });
});

describe('ShoppingStore.subscribe', () => {
  it('reloads after every (re)connect, because changes made while offline are not sent again', () => {
    let status: ((s: string) => void) | undefined;
    const channel = {
      on: () => channel,
      subscribe: (cb: (s: string) => void) => {
        status = cb;
        return channel;
      },
    };
    const supabase = { client: { channel: () => channel, removeChannel: () => undefined } } as unknown as Supabase;
    const store = new ShoppingStore(supabase, {} as Vault);
    const onChange = vi.fn();
    store.subscribe('l1', onChange);

    status!('SUBSCRIBED');
    status!('CHANNEL_ERROR');
    status!('SUBSCRIBED');
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
