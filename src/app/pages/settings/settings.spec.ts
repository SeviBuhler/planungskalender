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

// The second step part of the options page
describe('Settings second step', () => {
  let component: Settings;
  let calls: string[];
  let mailError: string | null;
  let verifyError: boolean;
  let otpWrong: boolean;
  let factorAfter: string;

  beforeEach(async () => {
    calls = [];
    otpWrong = false;
    factorAfter = 'none';
    mailError = null;
    verifyError = false;
    const supabase = {
      async userId() { return 'u1'; },
      async setMailCode(on: boolean) {
        calls.push(`mail:${on}`);
        if (mailError) throw new Error(mailError);
      },
      async secondFactor() { return factorAfter; },
      client: {
        auth: {
          getSession: async () => ({ data: { session: { user: { email: 'sevi@example.ch' } } } }),
          signInWithOtp: async (args: { email: string; options: { shouldCreateUser: boolean } }) => {
            calls.push(`send:${args.email}:${args.options.shouldCreateUser}`);
            return { error: null };
          },
          verifyOtp: async (args: { email: string; token: string; type: string }) => {
            calls.push(`check:${args.type}:${args.token}`);
            return { error: otpWrong ? { message: 'Token has expired or is invalid' } : null };
          },
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          updateUser: async () => {
            calls.push('updateUser');
            return { error: null };
          },
          mfa: {
            challengeAndVerify: async () => {
              calls.push('verify');
              return { error: verifyError ? { message: 'Invalid' } : null };
            },
          },
        },
      },
    };
    await TestBed.configureTestingModule({
      imports: [Settings],
      providers: [
        provideRouter([]),
        { provide: Supabase, useValue: supabase },
        { provide: Passkeys, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({}) } } },
      ],
    }).compileComponents();
    component = TestBed.createComponent(Settings).componentInstance;
  });

  it('switches the mail code on only after the code from the mail, over the server', async () => {
    await component.setMailCode(true);
    expect(calls).toEqual(['send:sevi@example.ch:false']);
    expect(component.mailConfirming()).toBe(true);
    expect(component.secondFactor()).toBe('none');
    component.mailCode = '1234 5678';
    await component.confirmMailCode();
    expect(calls).toEqual(['send:sevi@example.ch:false', 'check:email:12345678', 'mail:true']);
    expect(component.mailConfirming()).toBe(false);
    expect(component.secondFactor()).toBe('mail');
    expect(calls).not.toContain('updateUser');
  });

  it('leaves the mail code off when the code from the mail is wrong', async () => {
    await component.setMailCode(true);
    otpWrong = true;
    component.mailCode = '000000';
    await component.confirmMailCode();
    expect(calls).not.toContain('mail:true');
    expect(component.mailConfirming()).toBe(true);
    expect(component.mfaError()).toContain('Der Code stimmt nicht');
    component.cancelMailCode();
    expect(component.mailConfirming()).toBe(false);
  });

  it('switches the mail code off and shows what counts afterwards', async () => {
    component.secondFactor.set('mail');
    await component.setMailCode(false);
    expect(calls).toEqual(['mail:false']);
    expect(component.secondFactor()).toBe('none');
    expect(component.mfaMessage()).toBe('Der Code per E-Mail ist ausgeschaltet.');
  });

  it('warns about an authenticator app that shows up after switching the mail code off', async () => {
    component.secondFactor.set('mail');
    factorAfter = 'totp';
    await component.setMailCode(false);
    expect(component.secondFactor()).toBe('totp');
    expect(component.mfaMessage()).toContain('nicht selbst eingerichtet');
  });

  it('keeps the switch when the server refuses', async () => {
    component.secondFactor.set('mail');
    mailError = 'Zweiter Anmeldeschritt fehlt';
    await component.setMailCode(false);
    expect(component.secondFactor()).toBe('mail');
    expect(component.mfaError()).toContain('Zweiter Anmeldeschritt fehlt');
  });

  it('turns the mail code off on the server once the app is confirmed', async () => {
    component.secondFactor.set('mail');
    component.totpSetup.set({ factorId: 'f1', qrCode: '', secret: '' });
    component.totpCode = '123 456';
    await component.confirmTotp();
    expect(calls).toEqual(['verify', 'mail:false']);
    expect(component.secondFactor()).toBe('totp');
    expect(component.totpSetup()).toBeNull();
  });

  it('does not touch the mail code when it was off', async () => {
    component.totpSetup.set({ factorId: 'f1', qrCode: '', secret: '' });
    await component.confirmTotp();
    expect(calls).toEqual(['verify']);
    expect(component.secondFactor()).toBe('totp');
  });

  it('keeps the setup open when the mail code cannot be turned off, so confirming again does it', async () => {
    component.secondFactor.set('mail');
    component.totpSetup.set({ factorId: 'f1', qrCode: '', secret: '' });
    mailError = 'offline';
    await component.confirmTotp();
    expect(component.totpSetup()).not.toBeNull();
    expect(component.secondFactor()).toBe('mail');
    expect(component.mfaError()).toContain('noch eingeschaltet');
    mailError = null;
    await component.confirmTotp();
    expect(calls).toEqual(['verify', 'mail:false', 'verify', 'mail:false']);
    expect(component.secondFactor()).toBe('totp');
  });

  it('leaves the mail code alone when the app code is wrong', async () => {
    component.secondFactor.set('mail');
    component.totpSetup.set({ factorId: 'f1', qrCode: '', secret: '' });
    verifyError = true;
    await component.confirmTotp();
    expect(calls).toEqual(['verify']);
    expect(component.secondFactor()).toBe('mail');
  });
});

describe('Settings areas', () => {
  async function create(query: Record<string, string> = {}) {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [Settings],
      providers: [
        provideRouter([]),
        { provide: Supabase, useValue: new FakeSupabase() },
        { provide: Passkeys, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
      ],
    }).compileComponents();
    return TestBed.createComponent(Settings).componentInstance;
  }

  beforeEach(() => localStorage.removeItem('fortwo.optionsOpen'));

  it('starts with all areas closed and remembers the opened ones on this device', async () => {
    const first = await create();
    expect(first.isOpen('account')).toBe(false);
    first.setOpen('encryption', true);
    first.setOpen('display', true);
    first.setOpen('display', false);
    expect(localStorage.getItem('fortwo.optionsOpen')).toBe('encryption');
    const again = await create();
    expect(again.isOpen('encryption')).toBe(true);
    expect(again.isOpen('display')).toBe(false);
    again.setOpen('encryption', false);
    expect(localStorage.getItem('fortwo.optionsOpen')).toBeNull();
  });

  it('ignores unknown stored areas', async () => {
    localStorage.setItem('fortwo.optionsOpen', 'gibtsnicht,account');
    const component = await create();
    expect([...component.openAreas()]).toEqual(['account']);
  });

  it('opens Anmeldung und Sicherheit when coming from "Passwort vergessen"', async () => {
    const component = await create({ password: '1' });
    expect(component.isOpen('security')).toBe(true);
  });
});
