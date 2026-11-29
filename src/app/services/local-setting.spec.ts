import { readSetting, writeSetting } from './local-setting';

describe('local settings', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('writes, reads and removes a setting', () => {
    writeSetting('k', 'v');
    expect(readSetting('k')).toBe('v');
    writeSetting('k', null);
    expect(readSetting('k')).toBeNull();
  });

  it('keeps working when the storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => writeSetting('k', 'v')).not.toThrow();
    expect(readSetting('k')).toBeNull();
  });
});
