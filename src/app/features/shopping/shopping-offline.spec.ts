import { PendingChange, ShoppingOffline, isNetworkError, queueChange } from './shopping-offline';
import { ShoppingItem, ShoppingStore } from './shopping-store';

const item = (id: string, changes: Partial<ShoppingItem> = {}): ShoppingItem => ({
  id, listId: 'l1', name: 'Milch', quantity: null, checked: false, createdAt: '2026-11-29T10:00:00Z', checkedAt: null, productCode: '761', imageUrl: 'x.jpg', ...changes,
});
const NO_RECEPTION = { message: 'TypeError: Failed to fetch', code: '' };

describe('shopping offline', () => {
  beforeEach(() => localStorage.clear());

  it('tells a missing reception from other errors', () => {
    expect(isNetworkError(NO_RECEPTION)).toBe(true);
    expect(isNetworkError({ message: 'Load failed' })).toBe(true); // Safari
    expect(isNetworkError({ message: 'permission denied', code: '42501' })).toBe(false);
    expect(isNetworkError(new TypeError('x is undefined'))).toBe(false);
  });

  it('folds later changes into an item that was not sent yet', () => {
    let pending: PendingChange[] = [{ kind: 'add', item: item('n') }];
    pending = queueChange(pending, { kind: 'update', id: 'n', changes: { checked: true } });
    pending = queueChange(pending, { kind: 'update', id: 'n', changes: { name: 'Hafermilch' } });
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ kind: 'add', item: { id: 'n', checked: true, name: 'Hafermilch', productCode: null, imageUrl: null } });
    expect((pending[0] as { item: ShoppingItem }).item.checkedAt).not.toBeNull();
    // Added and removed again: nothing left to send
    expect(queueChange(pending, { kind: 'delete', id: 'n' })).toEqual([]);
    // A saved item: its updates go when it is deleted
    const saved = queueChange([{ kind: 'update', id: 's', changes: { checked: true } }], { kind: 'delete', id: 's' });
    expect(saved).toEqual([{ kind: 'delete', id: 's' }]);
  });

  it('sends in order, stops without reception and drops what the server refuses', async () => {
    const calls: string[] = [];
    let reachable = false;
    const fail = new Map<string, unknown>([['gone', { message: 'not found', code: 'PGRST116' }], ['twice', { message: 'duplicate key', code: '23505' }]]);
    const store = {
      keysReady: () => true,
      async updateItem(id: string) {
        if (!reachable) throw NO_RECEPTION;
        calls.push(`update ${id}`);
        if (fail.has(id)) throw fail.get(id);
      },
      async restoreItem(i: ShoppingItem) {
        if (!reachable) throw NO_RECEPTION;
        calls.push(`add ${i.id}`);
        if (fail.has(i.id)) throw fail.get(i.id);
      },
      async deleteItem(id: string) {
        if (!reachable) throw NO_RECEPTION;
        calls.push(`delete ${id}`);
      },
      async deleteChecked() {
        throw new Error('not used offline');
      },
    } as unknown as ShoppingStore;
    const offline = new ShoppingOffline(store);
    offline.start('me');
    await offline.run({ kind: 'update', id: 'a', changes: { checked: true } });
    await offline.run({ kind: 'update', id: 'gone', changes: { checked: true } });
    await offline.run({ kind: 'add', item: item('twice') });
    await offline.run({ kind: 'deleteChecked', listId: 'l1', ids: ['c', 'd'] });
    expect(offline.offline()).toBe(true);
    expect(offline.pending().map((p) => p.kind)).toEqual(['update', 'update', 'add', 'delete', 'delete']);
    expect(await offline.flush()).toEqual({ sent: 0, dropped: 0 }); // still no reception
    expect(offline.pending()).toHaveLength(5);

    // Kept over a restart of the app
    const again = new ShoppingOffline(store);
    again.start('me');
    expect(again.pending()).toHaveLength(5);
    reachable = true;
    expect(await again.flush()).toEqual({ sent: 4, dropped: 1 });
    expect(calls).toEqual(['update a', 'update gone', 'add twice', 'delete c', 'delete d']);
    expect(again.pending()).toEqual([]);
    expect(again.offline()).toBe(false);
  });

  it('passes other errors on instead of keeping the change', async () => {
    const store = { keysReady: () => true, async updateItem() { throw { message: 'permission denied', code: '42501' }; } } as unknown as ShoppingStore;
    const offline = new ShoppingOffline(store);
    offline.start('me');
    await expect(offline.run({ kind: 'update', id: 'a', changes: { checked: true } })).rejects.toMatchObject({ code: '42501' });
    expect(offline.pending()).toEqual([]);
  });

  it('keeps the lists per user and removes them on clear', () => {
    const offline = new ShoppingOffline({} as ShoppingStore);
    offline.start('me');
    offline.saveLists([{ id: 'l1', name: 'Woche', ownerId: 'me', householdId: null }], []);
    offline.saveItems('l1', [item('a')]);
    expect(offline.savedItems('l1')).toEqual([item('a')]);
    // A deleted list's items go with it
    offline.saveItems('l2', [item('b')]);
    offline.saveLists([{ id: 'l1', name: 'Woche', ownerId: 'me', householdId: null }], []);
    expect(offline.savedItems('l2')).toBeNull();

    offline.start('someone-else');
    expect(offline.savedLists()).toBeNull();
    offline.start('me');
    expect(offline.savedLists()).toBeNull(); // wiped when the other user started

    offline.saveLists([{ id: 'l1', name: 'Woche', ownerId: 'me', householdId: null }], []);
    offline.clear();
    expect(localStorage.getItem('fortwo.shoppingOffline')).toBeNull();
  });
});
