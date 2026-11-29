import { Component, OnInit, WritableSignal, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { PasskeyListItem } from '@supabase/supabase-js';
import { PageHeader } from '../../components/page-header/page-header';
import { RecoveryCode } from '../../components/recovery-code/recovery-code';
import { OptionCard } from '../../components/option-card/option-card';
import { readSetting, writeSetting } from '../../services/local-setting';
import { ConfirmService } from '../../components/confirm/confirm';
import { Passkeys } from '../../features/auth/passkeys';
import { PASSWORD_RULE_TEXT, passwordRuleError } from '../../features/auth/password-rule';
import { SecondFactor } from '../../features/auth/trust';
import { Supabase } from '../../services/supabase';
import { ThemeMode, ThemeService } from '../../services/theme';
import { NavSide, NavSideService } from '../../services/nav-side';
import { readCodeFromClipboard } from '../../features/auth/paste-code';
import { Vault } from '../../features/crypto/vault';
import { ShoppingOffline } from '../../features/shopping/shopping-offline';
import { generateRecoveryCode } from '../../features/crypto/e2ee';
import { errorMessage } from '../../services/error-message';
import { runBusy } from '../../services/busy';
import { codeCheckText } from '../../features/auth/auth-error';

// Setting up the authenticator app: QR code to scan, then the first code from the app
interface TotpSetup {
  factorId: string;
  qrCode: string;
  secret: string;
}

// The areas of the options page; which ones are open is remembered on this device
export type OptionArea = 'account' | 'security' | 'encryption' | 'display';
const OPEN_KEY = 'fortwo.optionsOpen';

// Options: encryption (recovery code, titles in feed / reminders), passkeys, second step (mail code / authenticator app), password, light / dark mode,
// side of the phone bar in landscape
@Component({
  selector: 'app-settings',
  imports: [PageHeader, FormsModule, RecoveryCode, OptionCard],
  templateUrl: './settings.html',
})
export class Settings implements OnInit {
  readonly themes: { mode: ThemeMode; label: string }[] = [
    { mode: 'system', label: 'Wie Gerät' },
    { mode: 'light', label: 'Hell' },
    { mode: 'dark', label: 'Dunkel' },
  ];
  readonly navSides: { side: NavSide; label: string }[] = [
    { side: 'left', label: 'Links' },
    { side: 'right', label: 'Rechts' },
  ];
  readonly passwordRule = PASSWORD_RULE_TEXT;

  email = '';

  // Password
  newPassword = '';
  repeatPassword = '';
  passwordNonce = '';
  readonly passwordNeedsCode = signal(false);
  readonly passwordHint = signal(false);
  readonly passwordMessage = signal('');
  readonly passwordError = signal('');

  // Passkeys
  readonly passkeyList = signal<PasskeyListItem[]>([]);
  readonly passkeySupported = signal(false);
  readonly passkeyMessage = signal('');
  readonly passkeyError = signal('');

  // Second step
  totpCode = '';
  readonly secondFactor = signal<SecondFactor>('none');
  // The closed card shows "2FA an/aus" only once the real state is known
  readonly factorLoaded = signal(false);
  readonly totpSetup = signal<TotpSetup | null>(null);
  readonly totpDisabling = signal(false);
  // Switching on the mail code: waiting for the code from the mail
  mailCode = '';
  readonly mailConfirming = signal(false);
  readonly mfaMessage = signal('');
  readonly mfaError = signal('');

  // Encryption
  readonly newRecoveryCode = signal<string | null>(null);
  readonly recoveryCodeSaved = signal(false);
  readonly cryptoMessage = signal('');
  readonly cryptoError = signal('');

  // Account
  displayName = '';
  deleteConfirm = '';
  readonly deleting = signal(false);
  readonly accountMessage = signal('');
  readonly accountError = signal('');

  readonly busy = signal(false);

  readonly openAreas = signal<ReadonlySet<OptionArea>>(readOpenAreas());

  constructor(
    private supabase: Supabase,
    private passkeys: Passkeys,
    private confirm: ConfirmService,
    readonly vault: Vault,
    readonly theme: ThemeService,
    readonly navSide: NavSideService,
    route: ActivatedRoute,
    private router: Router,
    private shoppingOffline: ShoppingOffline,
  ) {
    // Coming from "forgot password" on the login page
    this.passwordHint.set(route.snapshot.queryParamMap.has('password'));
    if (this.passwordHint()) this.setOpen('security', true);
  }

  isOpen(area: OptionArea): boolean {
    return this.openAreas().has(area);
  }

  setOpen(area: OptionArea, open: boolean) {
    const areas = new Set(this.openAreas());
    if (open) areas.add(area);
    else areas.delete(area);
    this.openAreas.set(areas);
    writeSetting(OPEN_KEY, areas.size ? [...areas].join(',') : null);
  }

  async ngOnInit() {
    const { data } = await this.supabase.client.auth.getSession();
    this.email = data.session?.user.email ?? '';
    this.displayName = (data.session?.user.user_metadata?.['display_name'] as string | undefined) ?? '';
    void this.loadName();
    void this.vault.restore();
    this.passkeySupported.set(await this.passkeys.supported());
    this.secondFactor.set(await this.supabase.secondFactor());
    this.factorLoaded.set(true);
    await this.loadPasskeys();
  }

  // --- Account ---

  // The name the household members see comes from the profile
  private async loadName() {
    const userId = await this.supabase.userId();
    if (!userId) return;
    const { data } = await this.supabase.client.from('profiles').select('display_name').eq('id', userId).maybeSingle();
    const name = (data as { display_name: string | null } | null)?.display_name;
    if (name) this.displayName = name;
  }

  async saveName() {
    const name = this.displayName.trim();
    this.accountMessage.set('');
    if (!name) {
      this.accountError.set('Bitte einen Namen eingeben.');
      return;
    }
    await runBusy(this.busy, async () => {
      const userId = await this.supabase.userId();
      if (!userId) throw new Error('Nicht angemeldet');
      // The login data hold the name the members see when there is no profile row
      const meta = await this.supabase.client.auth.updateUser({ data: { display_name: name } });
      if (meta.error) throw meta.error;
      const { data, error } = await this.supabase.client.from('profiles').update({ display_name: name }).eq('id', userId).select('id');
      if (error) throw error;
      if (!data?.length) {
        // Nothing changed: fine without a profile row, an error if the row is there but stays as it was
        const { data: row } = await this.supabase.client.from('profiles').select('display_name').eq('id', userId).maybeSingle();
        if (row) throw new Error('Der Name konnte nicht gespeichert werden.');
      }
      this.displayName = name;
      this.accountMessage.set('Name gespeichert.');
    }, this.accountError);
  }

  cancelDelete() {
    this.deleting.set(false);
    this.deleteConfirm = '';
    this.accountError.set('');
  }

  async deleteAccount() {
    if (this.deleteConfirm.trim().toUpperCase() !== 'LÖSCHEN') return;
    await runBusy(this.busy, async () => {
      const { error } = await this.supabase.client.rpc('delete_own_account');
      if (error) throw new Error(`Das Konto konnte nicht gelöscht werden (${errorMessage(error)}).`);
      // The login no longer exists: only end it on this device (also removes the stored keys)
      await this.supabase.client.auth.signOut({ scope: 'local' });
      this.shoppingOffline.clear();
      this.router.navigate(['/login']);
    }, this.accountError);
  }

  // --- Encryption ---

  async unlockVault() {
    this.cryptoError.set('');
    try {
      await this.vault.ready(true);
    } catch (error) {
      this.cryptoError.set(errorMessage(error));
    }
  }

  async setFeedTitles(on: boolean) {
    if (on && !(await this.confirm.ask(
      'Echte Termintitel im Kalender-Abo und in Erinnerungen zeigen? Dafür bekommt der Server den Schlüssel zu deinen Terminen. Er könnte dann deine Termine und die gemeinsamen Termine deiner Haushalte lesen.',
      'Einschalten'
    ))) return;
    await this.run(this.cryptoError, async () => {
      this.cryptoMessage.set('');
      await this.vault.setFeedTitles(on);
      this.cryptoMessage.set(on
        ? 'Kalender-Abo und Erinnerungen zeigen jetzt die echten Titel deiner Termine.'
        : 'Kalender-Abo und Erinnerungen zeigen wieder nur „Termin“. Der Schlüssel ist vom Server gelöscht.');
    });
  }

  startRecoveryCode() {
    this.cryptoMessage.set('');
    this.recoveryCodeSaved.set(false);
    this.newRecoveryCode.set(generateRecoveryCode());
  }

  async saveRecoveryCode() {
    const code = this.newRecoveryCode();
    if (!code) return;
    await this.run(this.cryptoError, async () => {
      await this.vault.changeRecoveryCode(code);
      this.newRecoveryCode.set(null);
      this.cryptoMessage.set('Gespeichert. Ab sofort gilt nur noch der neue Wiederherstellungscode.');
    });
  }

  // --- Passkeys ---

  async addPasskey() {
    await this.run(this.passkeyError, async () => {
      this.passkeyMessage.set('');
      try {
        await this.passkeys.register();
      } catch (error) {
        throw new Error(`Der Passkey konnte nicht eingerichtet werden (${errorMessage(error)}).`);
      }
      this.passkeyMessage.set('Fertig. Ab jetzt kannst du dich auf diesem Gerät mit dem Passkey anmelden.');
      await this.loadPasskeys();
    });
  }

  async removePasskey(passkey: PasskeyListItem) {
    if (!(await this.confirm.ask(`Passkey „${passkey.friendly_name ?? 'Gerät'}“ entfernen?`, 'Entfernen'))) return;
    await this.run(this.passkeyError, async () => {
      await this.passkeys.remove(passkey.id);
      this.passkeyMessage.set('');
      await this.loadPasskeys();
    });
  }

  private async loadPasskeys() {
    try {
      this.passkeyList.set(await this.passkeys.list());
    } catch (error) {
      this.passkeyError.set(`Die Passkeys konnten nicht geladen werden (${errorMessage(error)}).`);
    }
  }

  // --- Second step ---

  // Switching on confirms the mailbox with a code first: the new login then has the mail code,
  // and nobody locks themselves out with a mailbox they cannot reach
  async setMailCode(on: boolean) {
    await this.run(this.mfaError, async () => {
      this.mfaMessage.set('');
      if (on) {
        const email = await this.ownEmail();
        const { error } = await this.supabase.client.auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
        if (error) throw new Error(`Der Code konnte nicht geschickt werden (${errorMessage(error)}).`);
        this.mailCode = '';
        this.mailConfirming.set(true);
        this.mfaMessage.set(`Wir haben dir einen Code an ${email} geschickt. Gib ihn ein, dann ist der Code per E-Mail eingeschaltet.`);
        return;
      }
      await this.supabase.setMailCode(false);
      // An authenticator app set up meanwhile counts from now on
      this.secondFactor.set(await this.supabase.secondFactor());
      this.mfaMessage.set(this.secondFactor() === 'totp'
        ? 'Der Code per E-Mail ist ausgeschaltet. Für dein Konto ist eine Authenticator-App eingerichtet, sie gilt ab jetzt. Hast du sie nicht selbst eingerichtet, schalte sie mit einem Code aus und ändere dein Passwort.'
        : 'Der Code per E-Mail ist ausgeschaltet.');
    });
  }

  async confirmMailCode() {
    await this.run(this.mfaError, async () => {
      const email = await this.ownEmail();
      const { error } = await this.supabase.client.auth.verifyOtp({ email, token: this.mailCode.replace(/\s/g, ''), type: 'email' });
      if (error) throw new Error(codeCheckText(error, 'Der Code stimmt nicht oder ist abgelaufen.'));
      try {
        await this.supabase.setMailCode(true);
      } catch (error) {
        throw new Error(`Der Code stimmt, aber der Code per E-Mail konnte nicht eingeschaltet werden (${errorMessage(error)}). Lass dir einen neuen Code schicken und versuch es nochmals.`);
      }
      this.mailConfirming.set(false);
      this.secondFactor.set('mail');
      this.mfaMessage.set('Ab jetzt bekommst du nach dem Passwort einen Code per E-Mail, auch nach einer Anmeldung mit Passkey.');
    });
  }

  cancelMailCode() {
    this.mailConfirming.set(false);
    this.mfaMessage.set('');
    this.mfaError.set('');
  }

  private async ownEmail(): Promise<string> {
    const { data } = await this.supabase.client.auth.getSession();
    const email = data.session?.user.email;
    if (!email) throw new Error('Für dein Konto ist keine E-Mail-Adresse hinterlegt.');
    return email;
  }

  async startTotp() {
    await this.run(this.mfaError, async () => {
      this.mfaMessage.set('');
      // An earlier setup that was not finished would block a new one
      const { data: factors } = await this.supabase.client.auth.mfa.listFactors();
      for (const factor of factors?.all ?? []) {
        if (factor.factor_type === 'totp' && factor.status === 'unverified') {
          await this.supabase.client.auth.mfa.unenroll({ factorId: factor.id });
        }
      }
      const { data, error } = await this.supabase.client.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'ForTwo' });
      if (error) throw new Error(`Die Authenticator-App konnte nicht eingerichtet werden (${error.message}).`);
      this.totpCode = '';
      this.totpSetup.set({ factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    });
  }

  async confirmTotp() {
    const setup = this.totpSetup();
    if (!setup) return;
    await this.run(this.mfaError, async () => {
      const { error } = await this.supabase.client.auth.mfa.challengeAndVerify({ factorId: setup.factorId, code: this.totpCode.replace(/\s/g, '') });
      if (error) throw new Error('Der Code stimmt nicht. Nimm den aktuellen Code aus der App.');
      // The app replaces the mail code. If that fails the setup stays open: confirming again turns it off.
      if (this.secondFactor() === 'mail') {
        try {
          await this.supabase.setMailCode(false);
        } catch (error) {
          throw new Error(`Die App ist eingerichtet, aber der Code per E-Mail ist noch eingeschaltet (${errorMessage(error)}). Bestätige nochmals mit dem nächsten Code aus der App.`);
        }
      }
      this.totpSetup.set(null);
      this.secondFactor.set('totp');
      this.mfaMessage.set('Die Authenticator-App ist eingerichtet. Ab jetzt fragt die Anmeldung mit Passwort nach dem Code aus der App.');
    });
  }

  async cancelTotp() {
    const setup = this.totpSetup();
    this.totpSetup.set(null);
    this.totpDisabling.set(false);
    this.mfaError.set('');
    if (setup) await this.supabase.client.auth.mfa.unenroll({ factorId: setup.factorId });
  }

  // Switching the app off needs a current code from it (Supabase only allows it after the app code)
  async disableTotp() {
    await this.run(this.mfaError, async () => {
      const { data: factors } = await this.supabase.client.auth.mfa.listFactors();
      const factor = factors?.totp[0];
      if (!factor) {
        this.secondFactor.set('none');
        return;
      }
      const verify = await this.supabase.client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: this.totpCode.replace(/\s/g, '') });
      if (verify.error) throw new Error('Der Code stimmt nicht. Nimm den aktuellen Code aus der App.');
      const { error } = await this.supabase.client.auth.mfa.unenroll({ factorId: factor.id });
      if (error) throw new Error(error.message);
      this.totpDisabling.set(false);
      this.secondFactor.set('none');
      this.mfaMessage.set('Die Authenticator-App ist ausgeschaltet.');
    });
  }

  async pasteTotp() {
    const code = await readCodeFromClipboard();
    if (!code) {
      this.mfaError.set('In der Zwischenablage ist kein Code.');
      return;
    }
    this.totpCode = code;
    await (this.totpSetup() ? this.confirmTotp() : this.disableTotp());
  }

  // --- Password ---

  async changePassword() {
    this.passwordMessage.set('');
    this.passwordError.set('');
    const ruleError = passwordRuleError(this.newPassword);
    if (ruleError) {
      this.passwordError.set(ruleError);
      return;
    }
    if (this.newPassword !== this.repeatPassword) {
      this.passwordError.set('Die beiden Passwörter sind nicht gleich.');
      return;
    }
    await this.run(this.passwordError, async () => {
      const nonce = this.passwordNeedsCode() ? this.passwordNonce.trim() : undefined;
      const { error } = await this.supabase.client.auth.updateUser({ password: this.newPassword, nonce });
      if (error?.code === 'reauthentication_needed') {
        // Supabase wants a fresh confirmation by mail before the password changes
        const result = await this.supabase.client.auth.reauthenticate();
        if (result.error) throw new Error(result.error.message);
        this.passwordNeedsCode.set(true);
        this.passwordMessage.set(`Zur Sicherheit haben wir dir einen Code an ${this.email} geschickt. Gib ihn unten ein und speichere nochmals.`);
        return;
      }
      if (error) throw new Error(passwordError(error.code, error.message));
      this.newPassword = this.repeatPassword = this.passwordNonce = '';
      this.passwordNeedsCode.set(false);
      this.passwordHint.set(false);
      this.passwordMessage.set('Dein Passwort ist geändert.');
    });
  }

  formatDate(value: string | null | undefined): string {
    return value ? new Date(value).toLocaleDateString('de-CH') : '–';
  }

  private run(errorTarget: WritableSignal<string>, action: () => Promise<void>) {
    return runBusy(this.busy, action, errorTarget);
  }
}

function readOpenAreas(): Set<OptionArea> {
  const known: OptionArea[] = ['account', 'security', 'encryption', 'display'];
  const stored = (readSetting(OPEN_KEY) ?? '').split(',');
  return new Set(known.filter((area) => stored.includes(area)));
}

function passwordError(code: string | undefined, message: string): string {
  if (code === 'same_password') return 'Das neue Passwort ist gleich wie das alte.';
  if (code === 'weak_password') return `Das Passwort ist zu schwach. ${PASSWORD_RULE_TEXT}`;
  return `Das Passwort konnte nicht geändert werden (${message}).`;
}
