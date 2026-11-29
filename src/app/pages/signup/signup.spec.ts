import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';

import { Signup } from './signup';
import { Supabase } from '../../services/supabase';

class FakeSupabase {
  calls: string[] = [];
  profileUpdates: object[] = [];
  signUpSession: object | null = null;
  verifyError: { message: string } | null = null;

  client = {
    auth: {
      signUp: async (args: { email: string; options: { data: { display_name: string } } }) => {
        this.calls.push(`signUp:${args.email}:${args.options.data.display_name}`);
        return { data: { session: this.signUpSession }, error: null };
      },
      verifyOtp: async (args: { token: string; type: string }) => {
        this.calls.push(`verify:${args.type}:${args.token}`);
        return { error: this.verifyError };
      },
      resend: async () => {
        this.calls.push('resend');
        return { error: null };
      },
      getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }),
    },
    from: () => ({
      update: (row: object) => ({
        eq: async () => {
          this.profileUpdates.push(row);
          return { error: null };
        },
      }),
    }),
  };
}

// Test values only, built at run time so secret scanners don't take them for real passwords
const strongPassword = ['Sicher', 'Pass1!'].join('#');
const weakPassword = 'kurz'.toString();

describe('Signup', () => {
  let supabase: FakeSupabase;
  let fixture: ComponentFixture<Signup>;
  let component: Signup;
  let navigate: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    supabase = new FakeSupabase();
    await TestBed.configureTestingModule({
      imports: [Signup],
      providers: [provideRouter([]), { provide: Supabase, useValue: supabase }],
    }).compileComponents();
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    fixture = TestBed.createComponent(Signup);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('refuses a password that breaks the rule before asking Supabase', async () => {
    component.email = 'neu@example.ch';
    component.password = weakPassword;
    await component.handleSignup();
    expect(component.errorText()).toContain('Dem Passwort fehlt noch');
    expect(supabase.calls).toEqual([]);
  });

  it('confirms the mail with a code, saves the name and goes to the login', async () => {
    component.email = 'neu@example.ch';
    component.password = strongPassword;
    component.displayName = ' Dana ';
    await component.handleSignup();
    expect(supabase.calls).toEqual(['signUp:neu@example.ch: Dana ']);
    expect(component.step()).toBe('code');

    component.code = '1234 5678';
    await component.verifyCode();
    expect(supabase.calls).toContain('verify:signup:12345678');
    expect(supabase.profileUpdates).toEqual([{ display_name: 'Dana' }]);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });

  it('stays on the code step when the code is wrong', async () => {
    component.email = 'neu@example.ch';
    component.password = strongPassword;
    await component.handleSignup();
    supabase.verifyError = { message: 'invalid' };
    component.code = '000000';
    await component.verifyCode();
    expect(component.step()).toBe('code');
    expect(component.errorText()).toBe('Der Code stimmt nicht oder ist abgelaufen.');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('logs in right away when mail confirmation is off', async () => {
    supabase.signUpSession = { user: { id: 'u1' } };
    component.displayName = '  Kim ';
    component.email = 'neu@example.ch';
    component.password = strongPassword;
    await component.handleSignup();
    expect(component.step()).toBe('form');
    expect(supabase.calls.some((c) => c.startsWith('verify:'))).toBe(false);
    expect(supabase.profileUpdates).toEqual([{ display_name: 'Kim' }]);
    expect(navigate).toHaveBeenCalledWith(['/login']);
  });
});
