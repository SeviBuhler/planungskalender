// Login rules: a login stays until the user logs out. A second step is only needed
// when the user switched it on in the options (mail code or authenticator app).
// Without a second step a passkey login is complete on its own; with one, the passkey
// replaces only the password (a passkey can be added with the password alone).

// Second step the user chose in the options
export type SecondFactor = 'none' | 'mail' | 'totp';

export type TrustState = 'trusted' | 'mail-code' | 'totp' | 'none';

export interface AuthMethod {
  method: string;
  // seconds since epoch
  timestamp: number;
}

// Same rules as public.second_step_ok() on the server (migration 20261130100000_second_step_server.sql):
// only a method that proves the chosen step counts. An app code or a passkey does not stand in for
// the mail code, and a passkey not for the app code: both can be set up with the password alone.
const MAIL = ['otp', 'magiclink', 'email/signup', 'recovery', 'invite', 'email_change'];
const TOTP = ['totp', 'mfa/totp'];

// amr comes from the session JWT (objects with timestamps or plain strings)
export function trustState(amr: readonly (AuthMethod | string)[] | null, required: SecondFactor): TrustState {
  if (!amr) return 'none';
  const methods = amr.map((m) => (typeof m === 'string' ? m : m.method));
  if (required === 'totp') return methods.some((m) => TOTP.includes(m)) ? 'trusted' : 'totp';
  if (required === 'mail') return methods.some((m) => MAIL.includes(m)) ? 'trusted' : 'mail-code';
  return 'trusted';
}
