import { authErrorText, codeCheckText } from './auth-error';

describe('authErrorText', () => {
  it('names known errors in German', () => {
    expect(authErrorText({ code: 'email_exists', message: 'User already registered' }, 'X')).toBe('Für diese E-Mail-Adresse gibt es schon ein Konto. Melde dich an.');
    expect(authErrorText({ code: 'weak_password', message: 'weak' }, 'X')).toBe('Das Passwort ist zu schwach.');
    expect(authErrorText({ code: 'otp_disabled', message: 'Signups not allowed for otp' }, 'X')).toBe('Für diese E-Mail-Adresse gibt es kein Konto.');
  });

  it('recognises rate limits by their text when there is no code', () => {
    expect(authErrorText({ message: 'For security purposes, you can only request this after 42 seconds.' }, 'X')).toBe('Zu viele Versuche. Warte kurz und versuch es nochmals.');
  });

  it('says when the server cannot be reached', () => {
    const offline = 'Keine Verbindung zum Server. Prüfe deine Internetverbindung und versuch es nochmals.';
    expect(authErrorText({ name: 'AuthRetryableFetchError', message: 'Load failed' }, 'X')).toBe(offline);
    expect(authErrorText({ status: 0, message: '{}' }, 'X')).toBe(offline);
    expect(authErrorText({ message: 'Failed to fetch' }, 'X')).toBe(offline);
  });

  it('keeps the technical text of unknown errors', () => {
    expect(authErrorText({ code: 'unexpected_failure', message: 'Database error' }, 'Die Registrierung hat nicht geklappt')).toBe('Die Registrierung hat nicht geklappt (Database error).');
  });

  it('does not take every message with "rate" in it for a rate limit', () => {
    expect(authErrorText({ message: 'Failed to generate token' }, 'Fehlgeschlagen')).toBe('Fehlgeschlagen (Failed to generate token).');
  });

  it('tells a wrong code from a missing connection', () => {
    expect(codeCheckText({ message: 'Token has expired or is invalid', code: 'otp_expired' }, 'falsch')).toBe('falsch');
    expect(codeCheckText({ message: 'Failed to fetch', name: 'AuthRetryableFetchError' }, 'falsch')).toContain('Keine Verbindung');
  });
});
