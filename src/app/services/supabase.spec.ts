import { TestBed } from '@angular/core/testing';

import { Supabase } from './supabase';

// A stand-in for the Supabase client with the parts the second step uses
function fakeClient(opts: { appMeta?: Record<string, unknown>; userMeta?: Record<string, unknown>; totp?: number; rpcError?: string; refreshError?: string }) {
  const calls: string[] = [];
  const client = {
    auth: {
      getSession: async () => ({ data: { session: { user: { app_metadata: opts.appMeta ?? {}, user_metadata: opts.userMeta ?? {} } } } }),
      mfa: { listFactors: async () => ({ data: { totp: Array.from({ length: opts.totp ?? 0 }, (_, i) => ({ id: `f${i}` })) } }) },
      refreshSession: async () => {
        calls.push('refresh');
        return { error: opts.refreshError ? { message: opts.refreshError } : null };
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
