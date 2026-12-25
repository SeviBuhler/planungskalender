import { Injectable, signal } from '@angular/core';
import { readSetting, writeSetting } from '../../services/local-setting';
import { Household } from '../households/household-store';
import { ItemChanges, ShoppingItem, ShoppingList, ShoppingStore } from './shopping-store';

// A change to a list made without reception, sent later in the same order
export type PendingChange =
  | { kind: 'add'; item: ShoppingItem }
  | { kind: 'update'; id: string; changes: ItemChanges }
  | { kind: 'delete'; id: string }
  | { kind: 'deleteChecked'; listId: string; ids: string[] };

// The lists as last seen on this device, so the shopping list opens and works in a shop without reception
interface Saved {
  userId: string;
  lists: ShoppingList[];
  households: Household[];
  items: Record<string, ShoppingItem[]>;
  pending: PendingChange[];
}

const KEY = 'fortwo.shoppingOffline';
// Without an 'online' event (the phone thinks it is online), what waited is tried again after this long
const RETRY_MS = 15_000;

// fetch failed: no reception, or the server cannot be reached
export function isNetworkError(error: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const e = error as { name?: string; message?: string; status?: number } | null;
  return !!e && (e.status === 0 || /failed to fetch|load failed|network ?error|networkerror/i.test(e.message ?? ''));
}

// A later change replaces an earlier one where it can, so the queue stays short
export function queueChange(pending: PendingChange[], change: PendingChange): PendingChange[] {
  if (change.kind === 'update') {
    const add = pending.findIndex((p) => p.kind === 'add' && p.item.id === change.id);
    if (add >= 0) {
      // Not sent yet: the new item is sent as it is now
      const item = (pending[add] as { item: ShoppingItem }).item;
      const next = { ...item, ...change.changes };
      if (change.changes.name !== undefined && change.changes.name !== item.name) Object.assign(next, { productCode: null, imageUrl: null });
      if (change.changes.checked !== undefined) next.checkedAt = change.changes.checked ? (change.changes.checkedAt ?? new Date().toISOString()) : null;
      return pending.map((p, i) => (i === add ? { kind: 'add', item: next } : p));
    }
    return [...pending, change];
  }
  if (change.kind === 'delete') {
    // Added and removed again without reception: nothing to send
    if (pending.some((p) => p.kind === 'add' && p.item.id === change.id)) return pending.filter((p) => !(p.kind === 'add' && p.item.id === change.id) && !(p.kind === 'update' && p.id === change.id));
    return [...pending.filter((p) => !(p.kind === 'update' && p.id === change.id)), change];
  }
  return [...pending, change];
}

@Injectable({ providedIn: 'root' })
export class ShoppingOffline {
  // Changes waiting for reception
  readonly pending = signal<PendingChange[]>([]);
  // The last request failed for lack of reception
  readonly offline = signal(false);
  // Changes sent later that the server refused (counted until the list shows it)
  readonly refused = signal(0);
  private userId: string | null = null;
  private sending: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private store: ShoppingStore) {}

  private read(): Saved | null {
    try {
      const saved = JSON.parse(readSetting(KEY) ?? 'null') as Saved | null;
      return saved && saved.userId === this.userId ? saved : null;
    } catch {
      return null;
    }
  }

  private write(change: (saved: Saved) => Saved) {
    if (!this.userId) return;
    const saved = this.read() ?? { userId: this.userId, lists: [], households: [], items: {}, pending: [] };
    writeSetting(KEY, JSON.stringify(change(saved)));
  }

  // The saved state belongs to one user; another user on this device starts empty
  start(userId: string | null) {
    this.userId = userId;
    const saved = this.read();
    if (!saved && userId) writeSetting(KEY, null);
    this.pending.set(saved?.pending ?? []);
  }

  saveLists(lists: ShoppingList[], households: Household[]) {
    this.write((s) => ({ ...s, lists, households, items: Object.fromEntries(Object.entries(s.items).filter(([id]) => lists.some((l) => l.id === id))) }));
  }

  saveItems(listId: string, items: ShoppingItem[]) {
    this.write((s) => ({ ...s, items: { ...s.items, [listId]: items } }));
  }

  savedLists(): { lists: ShoppingList[]; households: Household[] } | null {
    const saved = this.read();
    return saved && saved.lists.length > 0 ? { lists: saved.lists, households: saved.households } : null;
  }

  savedItems(listId: string): ShoppingItem[] | null {
    return this.read()?.items[listId] ?? null;
  }

  // Sends a change, or keeps it for later when there is no reception. Other errors are passed on.
  async run(change: PendingChange): Promise<void> {
    if (this.pending().length > 0) {
      this.keep(change); // keeps the order
      void this.flush(); // reception may be back without anyone noticing
      return;
    }
    try {
      await this.send(change);
      this.offline.set(false);
    } catch (error) {
      // Opened without reception, the keys could not load yet: the change waits for them as well
      if (!isNetworkError(error) && this.store.keysReady()) throw error;
      this.keep(change);
    }
  }

  private retryLater() {
    if (this.retryTimer !== undefined) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.flush();
    }, RETRY_MS);
  }

  private keep(change: PendingChange) {
    this.offline.set(true);
    this.retryLater();
    // "Erledigte löschen" later: only the items that were checked here, not ones others checked meanwhile
    const changes: PendingChange[] = change.kind === 'deleteChecked' ? change.ids.map((id) => ({ kind: 'delete', id })) : [change];
    this.pending.update((pending) => changes.reduce(queueChange, pending));
    this.write((s) => ({ ...s, pending: this.pending() }));
  }

  private async send(change: PendingChange) {
    switch (change.kind) {
      case 'add': return this.store.restoreItem(change.item);
      case 'update': return this.store.updateItem(change.id, change.changes);
      case 'delete': return this.store.deleteItem(change.id);
      case 'deleteChecked': return this.store.deleteChecked(change.listId);
    }
  }

  // Sends what waited, in order. Stops at the first missing reception; a change the server refuses
  // (e.g. the item was deleted by someone else meanwhile) is dropped and counted.
  flush(): Promise<{ sent: number; dropped: number }> {
    const run = async () => {
      let sent = 0;
      let dropped = 0;
      while (this.pending().length > 0) {
        const [change] = this.pending();
        try {
          await this.send(change);
          sent++;
        } catch (error) {
          // Keys not unlocked yet ("Später"): the change is encrypted and sent once they are
          if (isNetworkError(error) || !this.store.keysReady()) {
            this.offline.set(true);
            break;
          }
          // Already there: an add that reached the server before the answer got lost
          if ((error as { code?: string }).code === '23505') sent++;
          else dropped++;
        }
        this.pending.update((pending) => pending.slice(1));
        this.write((s) => ({ ...s, pending: this.pending() }));
      }
      if (dropped > 0) this.refused.update((n) => n + dropped);
      if (this.pending().length === 0) this.offline.set(false);
      else this.retryLater();
      return { sent, dropped };
    };
    const result = (this.sending ?? Promise.resolve()).then(run);
    this.sending = result.then(() => undefined, () => undefined);
    return result;
  }

  // Logging out: nothing of this user stays on the device
  clear() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    writeSetting(KEY, null);
    this.pending.set([]);
    this.offline.set(false);
  }
}
