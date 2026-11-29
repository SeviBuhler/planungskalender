import { safeReturnUrl } from './return-url';

describe('safeReturnUrl', () => {
  it('keeps paths inside the app', () => {
    expect(safeReturnUrl('/shopping')).toBe('/shopping');
    expect(safeReturnUrl('/finance?plan=3#x')).toBe('/finance?plan=3#x');
  });

  it('falls back to the calendar for missing, foreign or login addresses', () => {
    for (const url of [null, undefined, '', 'https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/', '/login', '/login?returnUrl=/x', '/signup']) {
      expect(safeReturnUrl(url)).toBe('/calendar');
    }
  });
});
