import { Vault } from './vault';
import { Supabase } from '../../services/supabase';
import { exportPublicKey, generateRecoveryCode, generateUserKeys, wrapPrivateKey } from './e2ee';

// Only what the vault needs to find out that no keys exist yet
class FakeSupabase {
  rowLoads = 0;
  row: object | null = null;
  authListener: ((event: string) => void) | null = null;
  async userId() { return 'u1'; }
  client = {
    auth: {
      onAuthStateChange: (listener: (event: string) => void) => {
        this.authListener = listener;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            this.rowLoads++;
            return { data: this.row, error: null };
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

  it('reloads the pages once the keys arrive after "Später", and asks normally again', async () => {
    const code = generateRecoveryCode();
    const keys = await generateUserKeys();
    supabase.row = {
      public_key: await exportPublicKey(keys.publicKey),
      wrapped_private_key: await wrapPrivateKey(keys.privateKey, code),
      personal_scope: 's',
      feed_titles: false,
    };
    void vault.ready().catch(() => {});
    await settle();
    expect(vault.state()).toBe('locked'); // no key stored on this device
    vault.cancel();
    const version = vault.keysVersion();

    // Unlocked later without the dialog asking for it (e.g. in another tab): "Später" no longer counts
    vi.spyOn(vault as unknown as { syncScopes: () => Promise<void> }, 'syncScopes').mockResolvedValue();
    await vault.unlock(code);

    expect(vault.state()).toBe('ready');
    expect(vault.dismissed()).toBe(false);
    expect(vault.keysVersion()).toBe(version + 1);
    await expect(vault.ready()).resolves.toBeUndefined();
  }, 20_000);

  it('forgets "Später" on sign-out', async () => {
    void vault.ready().catch(() => {});
    await settle();
    vault.cancel();
    expect(vault.dismissed()).toBe(true);
    supabase.authListener!('SIGNED_OUT');
    await settle();
    expect(vault.dismissed()).toBe(false);
    expect(vault.state()).toBe('idle');
  });
});
