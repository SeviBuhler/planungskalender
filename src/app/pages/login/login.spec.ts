import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { Login } from './login';
import { Supabase } from '../../services/supabase';
import { Passkeys } from '../../features/auth/passkeys';
import { TrustState } from '../../features/auth/trust';

// Stand-in for the Supabase client: records the calls the login page makes
class FakeSupabase {
  trustState: TrustState = 'trusted';
  session: object | null = null;
  calls: string[] = [];
  passwordError: { code?: string; message: string } | null = null;
  otpError: { message: string } | null = null;
  verifyError: { message: string } | null = null;
  totpError: { message: string } | null = null;

  async trust() { return this.trustState; }

  client = {
    auth: {
      getSession: async () => ({ data: { session: this.session } }),
      signInWithPassword: async () => {
        this.calls.push('password');
        return { error: this.passwordError };
      },
      signInWithOtp: async (args: { email: string; options?: { shouldCreateUser?: boolean } }) => {
        this.calls.push(`otp:${args.email}:create=${args.options?.shouldCreateUser}`);
        return { error: this.otpError };
      },
      resend: async (args: { type: string }) => {
        this.calls.push(`resend:${args.type}`);
        return { error: null };
      },
      verifyOtp: async (args: { token: string; type: string }) => {
        this.calls.push(`verify:${args.type}:${args.token}`);
        if (!this.verifyError) this.trustState = 'trusted';
        return { error: this.verifyError };
      },
      signOut: async (args?: { scope?: string }) => {
        this.calls.push(`signOut:${args?.scope}`);
        return { error: null };
      },
      mfa: {
        listFactors: async () => ({ data: { totp: [{ id: 'f1' }] }, error: null }),
        challengeAndVerify: async (args: { code: string }) => {
          this.calls.push(`totp:${args.code}`);
          return { error: this.totpError };
        },
      },
    },
  };
}

class FakePasskeys {
  registeredHere = true;
  async supported() { return false; }
}

describe('Login', () => {
  let supabase: FakeSupabase;
  let fixture: ComponentFixture<Login>;
  let component: Login;
  let navigate: ReturnType<typeof vi.spyOn>;

  async function create() {
    await TestBed.configureTestingModule({
      imports: [Login],
      providers: [
        provideRouter([]),
        { provide: Supabase, useValue: supabase },
        { provide: Passkeys, useValue: new FakePasskeys() },
      ],
    }).compileComponents();
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(Login);
    component = fixture.componentInstance;
    await component.ngOnInit();
  }

  beforeEach(() => {
    localStorage.clear();
    supabase = new FakeSupabase();
  });

  it('opens the calendar after a password login without second step', async () => {
    await create();
    component.email = 'sevi@example.ch';
    component.password = 'geheim';
    await component.handleLogin();
    expect(supabase.calls).toEqual(['password']);
    expect(navigate).toHaveBeenCalledWith(['/calendar']);
  });

  it('says so when e-mail or password are wrong', async () => {
    supabase.passwordError = { message: 'Invalid login credentials' };
    await create();
    await component.handleLogin();
    expect(component.errorText()).toBe('E-Mail oder Passwort ist falsch.');
    expect(component.step()).toBe('credentials');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('asks for the mail code when the user switched it on', async () => {
    await create();
    supabase.trustState = 'mail-code';
    component.email = 'sevi@example.ch';
    await component.handleLogin();
    expect(component.step()).toBe('code');
    expect(supabase.calls).toContain('otp:sevi@example.ch:create=false');

    component.code = '1234 5678';
    await component.verifyCode();
    expect(supabase.calls).toContain('verify:email:12345678');
    expect(navigate).toHaveBeenCalledWith(['/calendar']);
  });

  it('keeps the code step when the code is wrong', async () => {
    await create();
    supabase.trustState = 'mail-code';
    await component.handleLogin();
    supabase.verifyError = { message: 'Token has expired or is invalid' };
    component.code = '000000';
    await component.verifyCode();
    expect(component.step()).toBe('code');
    expect(component.errorText()).toBe('Der Code stimmt nicht oder ist abgelaufen.');
  });

  it('asks for the authenticator code when the app is set up', async () => {
    await create();
    supabase.trustState = 'totp';
    await component.handleLogin();
    expect(component.step()).toBe('totp');

    supabase.totpError = { message: 'Invalid TOTP code' };
    component.code = '111111';
    await component.verifyTotp();
    expect(component.errorText()).toContain('Der Code stimmt nicht');

    supabase.totpError = null;
    component.code = '123 456';
    await component.verifyTotp();
    expect(supabase.calls).toContain('totp:123456');
    expect(navigate).toHaveBeenCalledWith(['/calendar']);
  });

  it('confirms the mail address first on the first login', async () => {
    supabase.passwordError = { code: 'email_not_confirmed', message: 'Email not confirmed' };
    await create();
    component.email = 'neu@example.ch';
    await component.handleLogin();
    expect(supabase.calls).toContain('resend:signup');
    expect(component.step()).toBe('code');
    expect(component.codePurpose()).toBe('confirm-email');

    component.code = '12345678';
    await component.verifyCode();
    expect(supabase.calls).toContain('verify:signup:12345678');
  });

  it('logs in with a mail code and opens the password change after "forgot password"', async () => {
    await create();
    await component.handleForgotPassword();
    expect(component.errorText()).toBe('Gib zuerst deine E-Mail-Adresse ein.');

    component.email = 'sevi@example.ch';
    await component.handleForgotPassword();
    expect(component.codePurpose()).toBe('forgot-password');
    expect(supabase.calls).toContain('otp:sevi@example.ch:create=false');
    component.code = '12345678';
    await component.verifyCode();
    expect(navigate).toHaveBeenCalledWith(['/settings'], { queryParams: { password: 1 } });
  });

  it('continues a stored login when the page opens', async () => {
    supabase.session = { user: { email: 'sevi@example.ch' } };
    await create();
    expect(component.email).toBe('sevi@example.ch');
    expect(navigate).toHaveBeenCalledWith(['/calendar']);
  });

  it('goes back to the start and logs out on this device only', async () => {
    await create();
    supabase.trustState = 'mail-code';
    await component.handleLogin();
    await component.backToStart();
    expect(component.step()).toBe('credentials');
    expect(supabase.calls).toContain('signOut:local');
  });
});
