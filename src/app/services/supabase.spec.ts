import { TestBed } from '@angular/core/testing';

import { Supabase } from './supabase';

// A stand-in for the Supabase client with the parts the second step uses
function fakeClient(opts: { appMeta?: Record<string, unknown>; userMeta?: Record<string, unknown>; storedMeta?: Record<string, unknown>; offline?: boolean; totp?: number; rpcError?: string; refreshError?: string }) {
  const calls: string[] = [];
  const factors = [
    ...Array.from({ length: opts.totp ?? 0 }, (_, i) => ({ id: `f${i}`, factor_type: 'totp', status: 'verified' })),
    // An app setup that was never finished does not count
    { id: 'open', factor_type: 'totp', status: 'unverified' },
  ];
  const user = { app_metadata: opts.appMeta ?? {}, user_metadata: opts.userMeta ?? {}, factors };
  const client = {
    auth: {
      // getUser asks the server; the session is what this device stored at the last login or refresh
      getUser: async () => (opts.offline ? { data: { user: null }, error: { message: 'Failed to fetch' } } : { data: { user }, error: null }),
      getSession: async () => ({ data: { session: { user: { ...user, app_metadata: opts.storedMeta ?? user.app_metadata } } } }),
      refreshSession: async () => {
        calls.push('refresh');
        if (opts.refreshError) throw new Error(opts.refreshError);
        return { error: null };
      },
    },
    rpc: async (name: string, args: unknown) => {
      calls.push(`${name}:${JSON.stringify(args)}`);
      return { error: opts.rpcError ? { message: opts.rpcError } : null };
    },
  };
  return { client, calls };
}

describe('Supabase', () => {
  let service: Supabase;

  beforeEach(() => {
    TestBed.configureTestingModule({});
    service = TestBed.inject(Supabase);
  });

  const use = (client: unknown) => ((service as unknown as { supabase: unknown }).supabase = client);

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('reads the mail code switch from app_metadata only', async () => {
    use(fakeClient({ appMeta: { mfa_mail: true } }).client);
    expect(await service.secondFactor()).toBe('mail');
    // user_metadata can be changed by the user and no longer counts
    use(fakeClient({ userMeta: { mfa_mail: true } }).client);
    expect(await service.secondFactor()).toBe('none');
  });

  it('takes the app when the mail code is off, and the mail code over an app like the server', async () => {
    use(fakeClient({ totp: 1 }).client);
    expect(await service.secondFactor()).toBe('totp');
    use(fakeClient({ totp: 1, appMeta: { mfa_mail: true } }).client);
    expect(await service.secondFactor()).toBe('mail');
  });

  it('reads the switch fresh from the server, and the stored login only offline', async () => {
    // Another device switched it on; this device still has the old login stored
    use(fakeClient({ appMeta: { mfa_mail: true }, storedMeta: {} }).client);
    expect(await service.secondFactor()).toBe('mail');
    use(fakeClient({ appMeta: {}, storedMeta: { mfa_mail: true }, offline: true }).client);
    expect(await service.secondFactor()).toBe('mail');
  });

  it('counts the switch as changed even when reloading the login fails', async () => {
    const fake = fakeClient({ refreshError: 'offline' });
    use(fake.client);
    await expect(service.setMailCode(false)).resolves.toBeUndefined();
    expect(fake.calls).toEqual(['set_mail_code:{"enabled":false}', 'refresh']);
  });

  it('switches the mail code on the server and loads the new switch', async () => {
    const fake = fakeClient({});
    use(fake.client);
    await service.setMailCode(true);
    expect(fake.calls).toEqual(['set_mail_code:{"enabled":true}', 'refresh']);
  });

  it('passes on a refusal from the server without reloading', async () => {
    const fake = fakeClient({ rpcError: 'Zweiter Anmeldeschritt fehlt' });
    use(fake.client);
    await expect(service.setMailCode(false)).rejects.toThrow('Zweiter Anmeldeschritt fehlt');
    expect(fake.calls).toEqual(['set_mail_code:{"enabled":false}']);
  });
});
