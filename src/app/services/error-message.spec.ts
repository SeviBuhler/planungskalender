import { errorMessage } from './error-message';

describe('errorMessage', () => {
  it('shows the message of an Error or a Supabase error', () => {
    expect(errorMessage(new Error('Netz weg'))).toBe('Netz weg');
    expect(errorMessage({ message: 'duplicate key', code: '23505' })).toBe('duplicate key');
  });

  it('shows a thrown text as it is', () => {
    expect(errorMessage('kaputt')).toBe('kaputt');
  });

  it('falls back to a general text', () => {
    expect(errorMessage(undefined)).toBe('Unbekannter Fehler');
    expect(errorMessage(42)).toBe('Unbekannter Fehler');
    expect(errorMessage('')).toBe('Unbekannter Fehler');
  });
});
