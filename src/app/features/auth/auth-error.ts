// German sentences for the errors Supabase Auth reports while signing up and sending codes.
// Unknown errors keep their technical text in brackets, so a support question can be answered.

export interface AuthErrorLike {
  message: string;
  code?: string;
  status?: number;
  name?: string;
}

const BY_CODE: Record<string, string> = {
  over_email_send_rate_limit: 'Zu viele E-Mails angefordert. Warte ein paar Minuten und versuch es nochmals.',
  over_request_rate_limit: 'Zu viele Versuche. Warte kurz und versuch es nochmals.',
  email_address_invalid: 'Diese E-Mail-Adresse ist ungültig.',
  email_address_not_authorized: 'An diese E-Mail-Adresse kann keine Mail gesendet werden.',
  email_exists: 'Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich an.',
  user_already_exists: 'Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich an.',
  weak_password: 'Das Passwort ist zu schwach.',
  signup_disabled: 'Neue Konten können gerade nicht erstellt werden.',
  otp_disabled: 'Für diese E-Mail-Adresse gibt es kein Konto.',
  user_not_found: 'Für diese E-Mail-Adresse gibt es kein Konto.',
  otp_expired: 'Der Code stimmt nicht oder ist abgelaufen.',
  email_not_confirmed: 'Die E-Mail-Adresse ist noch nicht bestätigt.',
  user_banned: 'Dieses Konto ist gesperrt.',
};

export function authErrorText(error: AuthErrorLike, failed: string): string {
  const known = error.code ? BY_CODE[error.code] : undefined;
  if (known) return known;
  if (/rate|seconds|security purposes/i.test(error.message)) return 'Zu viele Versuche. Warte kurz und versuch es nochmals.';
  // fetch failed: offline or the server is not reachable
  if (error.name === 'AuthRetryableFetchError' || error.status === 0 || /failed to fetch|network/i.test(error.message)) {
    return 'Keine Verbindung zum Server. Prüfe deine Internetverbindung und versuch es nochmals.';
  }
  return `${failed} (${error.message}).`;
}
