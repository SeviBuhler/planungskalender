import { Component, signal } from '@angular/core';
import { Supabase } from '../../services/supabase'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { DEFAULT_PAGE, safeReturnUrl } from '../../features/auth/return-url';
import { FormsModule } from '@angular/forms';
import { authErrorText, codeCheckText } from '../../features/auth/auth-error';
import { PASSWORD_RULE_TEXT, passwordChecks, passwordRuleError } from '../../features/auth/password-rule';
import { readCodeFromClipboard } from '../../features/auth/paste-code';
import { runBusy } from '../../services/busy';

// Sign-up: the account becomes active with the code from the confirmation mail,
// which proves the mail address is real. The login page then offers a passkey.
@Component({
  selector: 'app-signup',
  imports: [FormsModule, RouterLink],
  templateUrl: './signup.html',
})
export class Signup {
  email: string = '';
  password: string = '';
  repeatPassword = '';
  displayName: string = '';
  code: string = '';

  readonly passwordRule = PASSWORD_RULE_TEXT;
  readonly passwordChecks = passwordChecks;
  readonly step = signal<'form' | 'code'>('form');
  readonly busy = signal(false);
  readonly errorText = signal('');
  readonly showPassword = signal(false);

  // Where the login goes afterwards, e.g. the invitation link that brought the user here
  readonly returnQuery: { returnUrl?: string };

  constructor(public supabase: Supabase, private router: Router, route: ActivatedRoute) {
    const target = safeReturnUrl(route.snapshot.queryParamMap.get('returnUrl'));
    this.returnQuery = target === DEFAULT_PAGE ? {} : { returnUrl: target };
  }

  async handleSignup() {
    const ruleError = passwordRuleError(this.password);
    if (ruleError) {
      this.errorText.set(ruleError);
      return;
    }
    if (this.repeatPassword !== this.password) {
      this.errorText.set('Die beiden Passwörter sind nicht gleich.');
      return;
    }
    await this.run(async () => {
      const result = await this.supabase.client.auth.signUp({
        email: this.email,
        password: this.password,
        options: { data: { display_name: this.displayName } }
      });
      if (result.error) throw new Error(authErrorText(result.error, 'Die Registrierung hat nicht geklappt'));
      if (result.data.session) {
        // Mail confirmation is switched off in Supabase: logged in right away
        await this.done();
      } else {
        this.code = '';
        this.step.set('code');
      }
    });
  }

  async pasteCode() {
    const code = await readCodeFromClipboard();
    if (!code) {
      this.errorText.set('In der Zwischenablage ist kein Code. Kopiere ihn in der E-Mail oder tippe ihn ein.');
      return;
    }
    this.code = code;
    await this.verifyCode();
  }

  async verifyCode() {
    await this.run(async () => {
      const { error } = await this.supabase.client.auth.verifyOtp({ email: this.email, token: this.code.replace(/\s/g, ''), type: 'signup' });
      if (error) throw new Error(codeCheckText(error, 'Der Code stimmt nicht oder ist abgelaufen.'));
      await this.done();
    });
  }

  async resendCode() {
    await this.run(async () => {
      const { error } = await this.supabase.client.auth.resend({ type: 'signup', email: this.email });
      if (error) throw new Error(authErrorText(error, 'Der Code konnte nicht gesendet werden'));
    });
  }

  // The profile row needs a login, so the name is saved only now
  private async done() {
    const userId = await this.supabase.userId();
    if (userId && this.displayName.trim()) {
      await this.supabase.client.from('profiles').update({ display_name: this.displayName.trim() }).eq('id', userId);
    }
    // The login page offers the passkey and then opens the app
    this.router.navigate(['/login'], { queryParams: this.returnQuery });
  }

  private run(action: () => Promise<void>) {
    return runBusy(this.busy, action, this.errorText);
  }
}
