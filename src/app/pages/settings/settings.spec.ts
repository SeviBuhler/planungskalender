import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router, convertToParamMap, provideRouter } from '@angular/router';

import { Settings } from './settings';
import { Supabase } from '../../services/supabase';
import { Passkeys } from '../../features/auth/passkeys';

// Only the account part of the options page
class FakeSupabase {
  calls: string[] = [];
  profileName: string | null = 'Sevi';
  profileError: { message: string } | null = null;
  profileRow = true; // the profile row exists
  profileWritable = true;
  metaError: { message: string } | null = null;
  deleteError: { message: string } | null = null;

  async userId() { return 'u1'; }

  client = {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      updateUser: async (args: { data: { display_name: string } }) => {
        this.calls.push(`meta:${args.data.display_name}`);
        return { error: this.metaError };
      },
      signOut: async (args: { scope: string }) => {
        this.calls.push(`signOut:${args.scope}`);
        return { error: null };
      },
    },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: this.profileRow ? { display_name: this.profileName } : null, error: null }) }) }),
      update: (changes: { display_name: string }) => ({
        eq: (_column: string, id: string) => ({
          select: async () => {
            this.calls.push(`${table}:${id}:${changes.display_name}`);
            const changed = this.profileRow && this.profileWritable;
            return { data: changed ? [{ id }] : [], error: this.profileError };
          },
        }),
      }),
    }),
    rpc: async (name: string) => {
      this.calls.push(`rpc:${name}`);
      return { error: this.deleteError };
    },
  };
}

describe('Settings account', () => {
  let supabase: FakeSupabase;
  let component: Settings;
  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    supabase = new FakeSupabase();
    await TestBed.configureTestingModule({
      imports: [Settings],
      providers: [
        provideRouter([]),
        { provide: Supabase, useValue: supabase },
        { provide: Passkeys, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    }).compileComponents();
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    component = TestBed.createComponent(Settings).componentInstance;
  });

  it('saves the name in the profile and the login data', async () => {
    component.displayName = '  Severin ';
    await component.saveName();
    expect(supabase.calls).toEqual(['meta:Severin', 'profiles:u1:Severin']);
    expect(component.displayName).toBe('Severin');
    expect(component.accountMessage()).toBe('Name gespeichert.');
  });

  it('refuses an empty name and reports a failed save', async () => {
    component.displayName = ' ';
    await component.saveName();
    expect(component.accountError()).toBe('Bitte einen Namen eingeben.');
    expect(supabase.calls).toEqual([]);

    supabase.profileError = { message: 'permission denied' };
    component.displayName = 'Severin';
    await component.saveName();
    expect(component.accountError()).toContain('permission denied');
    expect(component.accountMessage()).toBe('');
  });

  it('is fine without a profile row, but says so when the row stays unchanged', async () => {
    supabase.profileRow = false;
    component.displayName = 'Severin';
    await component.saveName();
    expect(component.accountMessage()).toBe('Name gespeichert.');

    supabase.profileRow = true;
    supabase.profileWritable = false;
    await component.saveName();
    expect(component.accountError()).toBe('Der Name konnte nicht gespeichert werden.');
    expect(component.accountMessage()).toBe('');
  });

  it('reports when the login data cannot be changed', async () => {
    supabase.metaError = { message: 'offline' };
    component.displayName = 'Severin';
    await component.saveName();
    expect(component.accountError()).toBe('offline');
    expect(supabase.calls).toEqual(['meta:Severin']);
  });

  it('deletes the account only after typing LÖSCHEN, then logs out here', async () => {
    component.deleting.set(true);
    component.deleteConfirm = 'loesch';
    await component.deleteAccount();
    expect(supabase.calls).toEqual([]);

    component.deleteConfirm = ' löschen ';
    await component.deleteAccount();
    expect(supabase.calls).toEqual(['rpc:delete_own_account', 'signOut:local']);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('stays logged in when deleting fails', async () => {
    supabase.deleteError = { message: 'timeout' };
    component.deleteConfirm = 'LÖSCHEN';
    await component.deleteAccount();
    expect(component.accountError()).toBe('Das Konto konnte nicht gelöscht werden (timeout).');
    expect(supabase.calls).toEqual(['rpc:delete_own_account']);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('closes the delete step and forgets the typed word', () => {
    component.deleting.set(true);
    component.deleteConfirm = 'LÖ';
    component.cancelDelete();
    expect(component.deleting()).toBe(false);
    expect(component.deleteConfirm).toBe('');
  });
});
