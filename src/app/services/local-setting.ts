// Small settings of this device (chosen view, last plan, theme …). The storage can be missing or
// blocked (private mode, full disk): then nothing is remembered and nothing breaks.

export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

// null removes the setting
export function writeSetting(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}
