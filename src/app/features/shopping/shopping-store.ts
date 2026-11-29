import { Injectable } from '@angular/core';
import { RealtimeChannel } from '@supabase/supabase-js';
import { Supabase } from '../../services/supabase';

// A list without household is private: only its owner can see it
export interface ShoppingList {
  id: string;
  name: string;
  ownerId: string;
  householdId: string | null;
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

function toList(row: ListRow): ShoppingList {
  return { id: row.id, name: row.name, ownerId: row.owner_id, householdId: row.household_id };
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

// Shopping lists and their items live in Supabase; RLS decides who sees which list
@Injectable({
  providedIn: 'root'
})
export class ShoppingStore {
  constructor(private supabase: Supabase) {}

  userId(): Promise<string | null> {
    return this.supabase.userId();
  }

  async listLists(): Promise<ShoppingList[]> {
    const { data, error } = await this.supabase.client.from('shopping_lists').select(LIST_COLUMNS).order('created_at');
    if (error) throw error;
    return (data as ListRow[]).map(toList);
  }

  async createList(name: string, householdId: string | null): Promise<ShoppingList> {
    const { data, error } = await this.supabase.client
      .from('shopping_lists')
      .insert({ name, household_id: householdId })
      .select(LIST_COLUMNS)
      .single();
    if (error) throw error;
    return toList(data as ListRow);
  }

  async updateList(id: string, changes: { name?: string; householdId?: string | null }): Promise<void> {
    const row: Partial<ListRow> = {};
    if (changes.name !== undefined) row.name = changes.name;
    if (changes.householdId !== undefined) row.household_id = changes.householdId;
    const { error } = await this.supabase.client.from('shopping_lists').update(row).eq('id', id);
    if (error) throw error;
  }

  async deleteList(id: string): Promise<void> {
    const { error } = await this.supabase.client.from('shopping_lists').delete().eq('id', id);
    if (error) throw error;
  }

  async listItems(listId: string): Promise<ShoppingItem[]> {
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .select(ITEM_COLUMNS)
      .eq('list_id', listId)
      .order('created_at');
    if (error) throw error;
    return (data as ItemRow[]).map(toItem);
  }

  async addItem(listId: string, name: string, quantity: string | null, product: ItemProduct | null = null): Promise<ShoppingItem> {
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .insert({ list_id: listId, name, quantity, product_code: product?.code ?? null, image_url: product?.imageUrl ?? null })
      .select(ITEM_COLUMNS)
      .single();
    if (error) throw error;
    return toItem(data as ItemRow);
  }

  // A new name no longer matches the linked product, so its barcode and picture go
  async updateItem(id: string, changes: ItemChanges): Promise<void> {
    const row: Partial<ItemRow> = {};
    if (changes.name !== undefined) {
      row.name = changes.name;
      row.product_code = null;
      row.image_url = null;
    }
    if (changes.quantity !== undefined) row.quantity = changes.quantity;
    if (changes.checked !== undefined) {
      row.checked = changes.checked;
      row.checked_at = changes.checked ? (changes.checkedAt ?? new Date().toISOString()) : null;
    }
    const { error } = await this.supabase.client.from('shopping_items').update(row).eq('id', id);
    if (error) throw error;
  }

  // "Rückgängig" after deleting: the same row again, with its id, place in the list and check mark
  async restoreItem(item: ShoppingItem): Promise<void> {
    const { error } = await this.supabase.client.from('shopping_items').insert({
      id: item.id,
      list_id: item.listId,
      name: item.name,
      quantity: item.quantity,
      checked: item.checked,
      created_at: item.createdAt,
      checked_at: item.checkedAt,
      product_code: item.productCode,
      image_url: item.imageUrl,
    });
    if (error) throw error;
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
    const { data, error } = await this.supabase.client
      .from('shopping_items')
      .select('name')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw error;
    const seen = new Set<string>();
    return (data as { name: string }[])
      .map((row) => row.name.trim())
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
}
