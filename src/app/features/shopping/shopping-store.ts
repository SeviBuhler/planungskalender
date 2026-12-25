import { Injectable } from '@angular/core';
import { RealtimeChannel } from '@supabase/supabase-js';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';
import { safeImageUrl } from './product-search';

// A list without household is private: only its owner can see it
export interface ShoppingList {
  id: string;
  name: string;
  ownerId: string;
  householdId: string | null;
  locked?: boolean; // the key to read the name is missing on this account
}

export interface ShoppingItem {
  id: string;
  listId: string;
  name: string;
  quantity: string | null;
  checked: boolean;
  createdAt: string;
  checkedAt: string | null;
  productCode: string | null;
  imageUrl: string | null;
  locked?: boolean;
}

// A change to an item; checkedAt keeps the time it was checked off when that is sent later
export interface ItemChanges {
  name?: string;
  quantity?: string | null;
  checked?: boolean;
  checkedAt?: string | null;
}

// What a new item may carry besides its name: a product picked from Open Food Facts
export interface ItemProduct {
  code: string;
  imageUrl: string | null;
}

interface ListRow {
  id: string;
  name: string;
  owner_id: string;
  household_id: string | null;
}

interface ItemRow {
  id: string;
  list_id: string;
  name: string;
  quantity: string | null;
  checked: boolean;
  created_at: string;
  checked_at: string | null;
  product_code: string | null;
  image_url: string | null;
}

const LIST_COLUMNS = 'id, name, owner_id, household_id';
const ITEM_COLUMNS = 'id, list_id, name, quantity, checked, created_at, checked_at, product_code, image_url';

// Shown in front of the name: a plain number reads as a count ("2" → "2×"), anything else as typed ("500 g")
export function quantityLabel(quantity: string | null): string {
  const text = quantity?.trim() ?? '';
  return /^\d+([.,]\d+)?$/.test(text) ? `${text}×` : text;
}

function toList(row: ListRow, name: string | null): ShoppingList {
  const list: ShoppingList = { id: row.id, name: name ?? LOCKED_NAME, ownerId: row.owner_id, householdId: row.household_id };
  return name === null ? { ...list, locked: true } : list;
}

function toItem(row: ItemRow): ShoppingItem {
  return {
    id: row.id,
    listId: row.list_id,
    name: row.name,
    quantity: row.quantity,
    checked: row.checked,
    createdAt: row.created_at,
    checkedAt: row.checked_at,
    productCode: row.product_code,
    imageUrl: row.image_url,
  };
}

// Shown instead of a name whose key is missing on this account
export const LOCKED_NAME = '🔒 Verschlüsselt';
// Supabase returns at most 1000 rows per request
const PAGE_SIZE = 1000;
// Items encrypted again at the same time
const WRITE_PARALLEL = 10;

// The texts of an item that are stored encrypted
type ItemTexts = Pick<ItemRow, 'name' | 'quantity' | 'product_code' | 'image_url'>;

// Shopping lists and their items live in Supabase; RLS decides who sees which list.
// List names and the item texts (name, quantity, product code and picture) are encrypted with the
// key of the list's household, or with the personal key of the owner for a private list.
// Whether an item is checked, and the times, stay readable for the server.
@Injectable({
  providedIn: 'root'
})
export class ShoppingStore {
  // Which household a list belongs to (null: private), and which list an item is on, as last seen.
  // The key itself is asked from the vault each time: a household's key changes when someone leaves.
  private listHouseholds = new Map<string, string | null>();
  private itemLists = new Map<string, string>();
  private migration: { key: string; done: Promise<void> } | null = null;

  constructor(private supabase: Supabase, private vault: Vault) {}

  userId(): Promise<string | null> {
    return this.supabase.userId();
  }

  // Changes can be encrypted on this device right now
  keysReady(): boolean {
    return this.vault.state() === 'ready';
  }

  async listLists(): Promise<ShoppingList[]> {
    await this.vault.ready();
    void this.encryptOnce();
    const { data, error } = await this.supabase.client.from('shopping_lists').select(LIST_COLUMNS).order('created_at');
    if (error) throw error;
    return Promise.all((data as ListRow[]).map((row) => this.readList(row)));
  }

  async createList(name: string, householdId: string | null): Promise<ShoppingList> {
    await this.vault.ready(true);
    const { data, error } = await this.supabase.client
      .from('shopping_lists')
      .insert({ name: await this.vault.encrypt('shopping', await this.scope(householdId), name), household_id: householdId })
      .select(LIST_COLUMNS)
      .single();
    if (error) throw error;
    return this.readList(data as ListRow);
  }

  // Moving a list to a household or back to private encrypts its items with the new key first.
  // Should that stop half-way, the list stays where it was and the next opening of the shopping
  // page encrypts the items that ended up with the other key back to the list's key.
  async updateList(id: string, changes: { name?: string; householdId?: string | null }): Promise<void> {
    await this.vault.ready(true);
    const { data: current, error: readError } = await this.supabase.client.from('shopping_lists').select(LIST_COLUMNS).eq('id', id).single();
    if (readError) throw readError;
    const before = current as ListRow;
    const householdId = changes.householdId !== undefined ? changes.householdId : before.household_id;
    const scope = await this.scope(householdId);
    const name = changes.name ?? (await this.vault.decrypt('shopping', before.name));
    if (name === null) throw new Error('Der Name dieser Liste lässt sich mit deinem Konto nicht lesen. Gib einen neuen Namen ein.');
    const row: Partial<ListRow> = { name: await this.vault.encrypt('shopping', scope, name) };
    if (householdId !== before.household_id) {
      row.household_id = householdId;
      await this.encryptItems(id, scope);
    }
    const { error } = await this.supabase.client.from('shopping_lists').update(row).eq('id', id);
    if (error) throw error;
    this.listHouseholds.set(id, householdId);
  }

  async deleteList(id: string): Promise<void> {
    const { error } = await this.supabase.client.from('shopping_lists').delete().eq('id', id);
    if (error) throw error;
  }

  async listItems(listId: string): Promise<ShoppingItem[]> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .select(ITEM_COLUMNS)
      .eq('list_id', listId)
      .order('created_at');
    if (error) throw error;
    return Promise.all((data as ItemRow[]).map((row) => this.readItem(row)));
  }

  async addItem(listId: string, name: string, quantity: string | null, product: ItemProduct | null = null): Promise<ShoppingItem> {
    await this.vault.ready(true);
    const texts = await this.encryptTexts(await this.listScope(listId), {
      name,
      quantity,
      product_code: product?.code ?? null,
      image_url: product?.imageUrl ?? null,
    });
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .insert({ list_id: listId, ...texts })
      .select(ITEM_COLUMNS)
      .single();
    if (error) throw error;
    return this.readItem(data as ItemRow);
  }

  // A new name no longer matches the linked product, so its barcode and picture go
  async updateItem(id: string, changes: ItemChanges): Promise<void> {
    const row: Partial<ItemRow> = {};
    if (changes.name !== undefined || changes.quantity !== undefined) {
      await this.vault.ready(true);
      const scope = await this.itemScope(id);
      if (changes.name !== undefined) {
        row.name = await this.vault.encrypt('shopping', scope, changes.name);
        row.product_code = null;
        row.image_url = null;
      }
      if (changes.quantity !== undefined) row.quantity = await this.encryptOptional(scope, changes.quantity);
    }
    if (changes.checked !== undefined) {
      row.checked = changes.checked;
      row.checked_at = changes.checked ? (changes.checkedAt ?? new Date().toISOString()) : null;
    }
    const { error } = await this.supabase.client.from('shopping_items').update(row).eq('id', id);
    if (error) throw error;
  }

  // "Rückgängig" after deleting, and items added without reception: the same row again, with its
  // id, place in the list and check mark
  async restoreItem(item: ShoppingItem): Promise<void> {
    if (item.locked) throw new Error('Dieser Artikel lässt sich mit deinem Konto nicht lesen.');
    await this.vault.ready(true);
    const texts = await this.encryptTexts(await this.listScope(item.listId), {
      name: item.name,
      quantity: item.quantity,
      product_code: item.productCode,
      image_url: item.imageUrl,
    });
    const { error } = await this.supabase.client.from('shopping_items').insert({
      id: item.id,
      list_id: item.listId,
      ...texts,
      checked: item.checked,
      created_at: item.createdAt,
      checked_at: item.checkedAt,
    });
    if (error) throw error;
    this.itemLists.set(item.id, item.listId);
  }

  async deleteItem(id: string): Promise<void> {
    const { error } = await this.supabase.client.from('shopping_items').delete().eq('id', id);
    if (error) throw error;
  }

  async deleteChecked(listId: string): Promise<void> {
    const { error } = await this.supabase.client.from('shopping_items').delete().eq('list_id', listId).eq('checked', true);
    if (error) throw error;
  }

  // Item names the user entered before, newest first, for the input suggestions
  async recentNames(limit = 200): Promise<string[]> {
    await this.vault.ready();
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .select('name')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    const names = await Promise.all((data as { name: string }[]).map((row) => this.vault.decrypt('shopping', row.name)));
    const seen = new Set<string>();
    return names
      .filter((name): name is string => name !== null)
      .map((name) => name.trim())
      .filter((name) => !seen.has(name.toLowerCase()) && !!seen.add(name.toLowerCase()));
  }

  // Calls onChange whenever someone adds, changes or removes an item of the list, and after each (re)connect
  subscribe(listId: string, onChange: () => void): () => void {
    const channel: RealtimeChannel = this.supabase.client
      .channel(`shopping-items-${listId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shopping_items', filter: `list_id=eq.${listId}` }, onChange)
      // Changes made while the connection was down (phone asleep, no signal) are not sent again:
      // after every (re)connect the list is loaded once
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') onChange();
      });
    return () => {
      this.supabase.client.removeChannel(channel);
    };
  }

  // ---- Encryption ----

  // The key a list's content belongs to: the current key of its household, or the personal key
  // of the owner. Saving checks with the server; the background upgrade uses what is known here.
  private scope(householdId: string | null): Promise<string> {
    return this.vault.scopeFor(householdId);
  }

  private async readList(row: ListRow): Promise<ShoppingList> {
    this.listHouseholds.set(row.id, row.household_id);
    return toList(row, await this.vault.decrypt('shopping', row.name));
  }

  private async readItem(row: ItemRow): Promise<ShoppingItem> {
    this.itemLists.set(row.id, row.list_id);
    const texts = await this.decryptTexts(row);
    const item = toItem({ ...row, ...(texts ?? { name: LOCKED_NAME, quantity: null, product_code: null, image_url: null }) });
    // Only pictures from Open Food Facts: the database cannot check an encrypted address
    item.imageUrl = safeImageUrl(item.imageUrl);
    return texts ? item : { ...item, locked: true };
  }

  private async encryptOptional(scope: string, text: string | null): Promise<string | null> {
    return text === null ? null : this.vault.encrypt('shopping', scope, text);
  }

  private async encryptTexts(scope: string, texts: ItemTexts): Promise<ItemTexts> {
    return {
      name: await this.vault.encrypt('shopping', scope, texts.name),
      quantity: await this.encryptOptional(scope, texts.quantity),
      product_code: await this.encryptOptional(scope, texts.product_code),
      image_url: await this.encryptOptional(scope, texts.image_url),
    };
  }

  // null when one of the texts cannot be read with the keys of this account
  private async decryptTexts(row: ItemTexts): Promise<ItemTexts | null> {
    const open = async (text: string | null) => (text === null ? null : this.vault.decrypt('shopping', text));
    const texts = { name: await open(row.name), quantity: await open(row.quantity), product_code: await open(row.product_code), image_url: await open(row.image_url) };
    if (texts.name === null || (row.quantity !== null && texts.quantity === null)) return null;
    if ((row.product_code !== null && texts.product_code === null) || (row.image_url !== null && texts.image_url === null)) return null;
    return texts as ItemTexts;
  }

  // Every text already carries this key (or is empty)
  private static inScope(row: ItemTexts, scope: string): boolean {
    return [row.name, row.quantity, row.product_code, row.image_url].every((text) => text === null || text.startsWith(`e1:${scope}:`));
  }

  private async listScope(listId: string): Promise<string> {
    if (!this.listHouseholds.has(listId)) {
      const { data, error } = await this.supabase.client.from('shopping_lists').select('household_id').eq('id', listId).single();
      if (error) throw error;
      this.listHouseholds.set(listId, (data as { household_id: string | null }).household_id);
    }
    return this.scope(this.listHouseholds.get(listId)!);
  }

  private async itemScope(itemId: string): Promise<string> {
    let listId = this.itemLists.get(itemId);
    if (!listId) {
      const { data, error } = await this.supabase.client.from('shopping_items').select('list_id').eq('id', itemId).single();
      if (error) throw error;
      listId = (data as { list_id: string }).list_id;
      this.itemLists.set(itemId, listId);
    }
    return this.listScope(listId);
  }

  private async itemRows(listIds: string[]): Promise<ItemRow[]> {
    const rows: ItemRow[] = [];
    if (!listIds.length) return rows;
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await this.supabase.client
        .from('shopping_items')
        .select(ITEM_COLUMNS)
        .in('list_id', listIds)
        .order('id')
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      rows.push(...(data as ItemRow[]));
      if (data.length < PAGE_SIZE) break;
    }
    return rows;
  }

  // All items of a list with the key of `scope`, before the list moves there. Every item is read
  // and encrypted first, so an item that cannot be read stops the move before anything is written.
  private async encryptItems(listId: string, scope: string) {
    const updates: { id: string; texts: ItemTexts }[] = [];
    for (const row of await this.itemRows([listId])) {
      if (ShoppingStore.inScope(row, scope)) continue;
      const texts = await this.decryptTexts(row);
      if (!texts) throw new Error('Einige Artikel dieser Liste lassen sich mit deinem Konto nicht lesen. Die Liste kann deshalb nicht verschoben werden.');
      updates.push({ id: row.id, texts: await this.encryptTexts(scope, texts) });
    }
    await this.writeItems(updates.map((u) => ({ ...u, unchanged: null })));
  }

  // `unchanged`: only if the name is still this one; someone who saved meanwhile encrypted already
  private async writeItems(updates: { id: string; texts: ItemTexts; unchanged: string | null }[]) {
    for (let i = 0; i < updates.length; i += WRITE_PARALLEL) {
      const results = await Promise.all(
        updates.slice(i, i + WRITE_PARALLEL).map(({ id, texts, unchanged }) => {
          let query = this.supabase.client.from('shopping_items').update(texts).eq('id', id);
          if (unchanged !== null) query = query.eq('name', unchanged);
          return query;
        })
      );
      const failed = results.find((r) => r.error);
      if (failed) throw failed.error;
    }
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
            console.error('Einkaufslisten verschlüsseln fehlgeschlagen', error);
            if (this.migration === migration) this.migration = null;
          }),
        };
        this.migration = migration;
      }
      await this.migration.done;
    })();
  }

  // Lists and items saved before encryption, or with the key of a household the list has left
  // (e.g. the owner left the household), are encrypted with the key they belong to now.
  // Every member may do this for the items; only the owner may change the list name.
  private async encryptExisting(userId: string): Promise<void> {
    const db = this.supabase.client;
    const { data, error } = await db.from('shopping_lists').select(LIST_COLUMNS);
    if (error) throw error;
    const targets = new Map<string, string>();
    let failed: unknown = null;
    for (const list of data as ListRow[]) {
      // Private lists of others are never visible; the check keeps it that way should RLS change
      if (list.household_id === null && list.owner_id !== userId) continue;
      const scope = this.vault.knownScope(list.household_id);
      if (!scope) continue;
      targets.set(list.id, scope);
      if (list.owner_id !== userId || list.name.startsWith(`e1:${scope}:`)) continue;
      const name = await this.vault.decrypt('shopping', list.name);
      if (name === null) continue;
      const { error: nameError } = await db
        .from('shopping_lists')
        .update({ name: await this.vault.encrypt('shopping', scope, name) })
        .eq('id', list.id)
        .eq('name', list.name);
      failed ??= nameError; // the other lists and the items still go on
    }

    const updates: { id: string; texts: ItemTexts; unchanged: string | null }[] = [];
    for (const row of await this.itemRows([...targets.keys()])) {
      const scope = targets.get(row.list_id)!;
      if (ShoppingStore.inScope(row, scope)) continue;
      const texts = await this.decryptTexts(row);
      if (!texts) continue; // key missing: another member encrypts it
      updates.push({ id: row.id, texts: await this.encryptTexts(scope, texts), unchanged: row.name });
    }
    await this.writeItems(updates);
    if (failed) throw failed;
  }
}
