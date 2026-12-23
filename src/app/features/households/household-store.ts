import { Injectable } from '@angular/core';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';

export type HouseholdModule = 'finance' | 'calendar' | 'shopping';

export const MODULES: { id: HouseholdModule; label: string }[] = [
  { id: 'finance', label: 'Finanzplanung' },
  { id: 'calendar', label: 'Kalender' },
  { id: 'shopping', label: 'Einkaufsliste' },
];

export interface Household {
  id: string;
  name: string;
  inviteCode: string;
  memberCount: number;
  modules: HouseholdModule[];
}

export interface HouseholdMember {
  id: string;
  name: string;
}

interface HouseholdRow {
  id: string;
  name: string;
  invite_code: string;
  modules: HouseholdModule[];
  household_members?: { user_id: string }[];
}

const COLUMNS = 'id, name, invite_code, modules, household_members(user_id)';

function toHousehold(row: HouseholdRow): Household {
  return {
    id: row.id,
    name: row.name,
    inviteCode: row.invite_code,
    memberCount: row.household_members?.length ?? 1,
    modules: row.modules ?? [],
  };
}

// Households group people who share modules; RLS only returns the ones the user belongs to
@Injectable({
  providedIn: 'root'
})
export class HouseholdStore {
  constructor(private supabase: Supabase, private vault: Vault) {}

  async list(): Promise<Household[]> {
    const { data, error } = await this.supabase.client.from('households').select(COLUMNS).order('created_at');
    if (error) throw error;
    return (data as HouseholdRow[]).map(toHousehold);
  }

  // Members of all own households by household id, oldest member first
  async memberNames(): Promise<Map<string, HouseholdMember[]>> {
    const { data, error } = await this.supabase.client.rpc('household_member_names');
    if (error) throw error;
    const result = new Map<string, HouseholdMember[]>();
    for (const row of (data ?? []) as { household_id: string; user_id: string; display_name: string | null }[]) {
      const list = result.get(row.household_id) ?? [];
      list.push({ id: row.user_id, name: row.display_name || 'Mitglied' });
      result.set(row.household_id, list);
    }
    return result;
  }

  async create(name: string, modules: HouseholdModule[]): Promise<Household> {
    const { data, error } = await this.supabase.client.rpc('create_household', {
      household_name: name,
      household_modules: modules,
    });
    if (error) throw error;
    await this.vault.refresh(); // creates the household key
    return toHousehold(data as HouseholdRow);
  }

  async join(code: string): Promise<Household> {
    const { data, error } = await this.supabase.client.rpc('join_household', { code });
    if (error) throw error;
    await this.vault.refresh(); // the household key itself arrives once another member opens ForTwo
    return toHousehold(data as HouseholdRow);
  }

  async update(id: string, changes: { name?: string; modules?: HouseholdModule[] }): Promise<void> {
    const { error } = await this.supabase.client.from('households').update(changes).eq('id', id);
    if (error) throw error;
  }

  // A new invite code; the old one stops working
  async renewInviteCode(id: string): Promise<string> {
    const { data, error } = await this.supabase.client.rpc('renew_invite_code', { target: id });
    if (error) throw error;
    return data as string;
  }

  // Removes another member. Their shared entries stay in the household (and pass to the current
  // user) and/or go with them as a private copy. The household gets a new key (created here right
  // away) and a new invite code.
  async removeMember(id: string, memberId: string, keep: { household: boolean; member: boolean }): Promise<void> {
    const { error } = await this.supabase.client.rpc('remove_household_member', {
      target: id,
      member: memberId,
      keep_household: keep.household,
      keep_member: keep.member,
    });
    if (error) throw error;
    await this.vault.refresh();
  }

  // Own shared entries stay in the household (with the longest-standing member) and/or come along
  // as private entries. The last member always takes them along.
  async leave(id: string, keep: { household: boolean; mine: boolean } = { household: false, mine: true }): Promise<void> {
    const { error } = await this.supabase.client.rpc('leave_household', { target: id, keep_household: keep.household, keep_mine: keep.mine });
    if (error) throw error;
  }
}
