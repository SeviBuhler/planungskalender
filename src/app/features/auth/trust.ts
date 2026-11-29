// Login rules: a login stays until the user logs out. A second step is only needed
// when the user switched it on in the options (mail code or authenticator app).
// A passkey login counts as complete on its own.

// Second step the user chose in the options
export type SecondFactor = 'none' | 'mail' | 'totp';

export type TrustState = 'trusted' | 'mail-code' | 'totp' | 'none';

export interface AuthMethod {
  method: string;
  // seconds since epoch
  timestamp: number;
}

// Same rules as public.second_step_ok() on the server (migration 20261130100000_second_step_server.sql)
// Methods that only prove the password, the mailbox or nothing
const PASSWORD = 'password';
const MAIL = ['otp', 'magiclink', 'email/signup', 'recovery', 'invite', 'email_change'];
const NOTHING = ['anonymous', 'token_refresh'];
// An app code does not stand in for the mail code: someone with only the password could set up an app
const TOTP = ['totp', 'mfa/totp'];

// amr comes from the session JWT (objects with timestamps or plain strings)
export function trustState(amr: readonly (AuthMethod | string)[] | null, required: SecondFactor): TrustState {
  if (!amr) return 'none';
  const methods = amr.map((m) => (typeof m === 'string' ? m : m.method));
  if (required === 'totp') {
    // Passkey or authenticator app (anything that is not password, mail or nothing)
    const strong = methods.some((m) => m !== PASSWORD && !MAIL.includes(m) && !NOTHING.includes(m));
    return strong ? 'trusted' : 'totp';
  }
  if (required === 'mail') {
    // Mailbox or passkey
    const proven = methods.some((m) => m !== PASSWORD && !NOTHING.includes(m) && !TOTP.includes(m));
    return proven ? 'trusted' : 'mail-code';
  }
  return 'trusted';
}
