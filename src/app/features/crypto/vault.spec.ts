import { Vault } from './vault';
import { Supabase } from '../../services/supabase';

// Only what the vault needs to find out that no keys exist yet
class FakeSupabase {
  rowLoads = 0;
  async userId() { return 'u1'; }
  client = {
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            this.rowLoads++;
            return { data: null, error: null };
          },
        }),
      }),
    }),
  };
}

describe('Vault after "Später"', () => {
  let supabase: FakeSupabase;
  let vault: Vault;

  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    supabase = new FakeSupabase();
    vault = new Vault(supabase as unknown as Supabase);
  });

  it('asks once, then stops opening the dialog for pages that only load', async () => {
    const first = vault.ready();
    await settle();
    expect(vault.state()).toBe('setup');

    vault.cancel();
    await expect(first).rejects.toThrow('noch nicht entsperrt');
    expect(vault.state()).toBe('idle');
    expect(vault.dismissed()).toBe(true);

    // e.g. the next calendar month loads
    await expect(vault.ready()).rejects.toThrow('noch nicht entsperrt');
    await settle();
    expect(vault.state()).toBe('idle');
    expect(supabase.rowLoads).toBe(1);
  });

  it('opens the dialog again when the user wants to unlock or save', async () => {
    void vault.ready().catch(() => {});
    await settle();
    vault.cancel();

    const again = vault.ready(true);
    expect(vault.dismissed()).toBe(false);
    await settle();
    expect(vault.state()).toBe('setup');
    expect(supabase.rowLoads).toBe(2);

    vault.cancel();
    await expect(again).rejects.toThrow();
    expect(vault.dismissed()).toBe(true);
  });
});
