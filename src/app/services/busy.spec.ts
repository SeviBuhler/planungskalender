import { signal } from '@angular/core';
import { runBusy } from './busy';

describe('runBusy', () => {
  it('ignores a second call while the first runs', async () => {
    const busy = signal(false);
    let calls = 0;
    let finish!: () => void;
    const first = runBusy(busy, () => { calls++; return new Promise<void>((resolve) => (finish = resolve)); });
    await runBusy(busy, async () => { calls++; });
    expect(busy()).toBe(true);
    finish();
    await first;
    expect(calls).toBe(1);
    expect(busy()).toBe(false);
  });

  it('shows the error in errorText and clears it on the next run', async () => {
    const busy = signal(false);
    const errorText = signal('');
    await runBusy(busy, async () => { throw new Error('Netz weg'); }, errorText);
    expect(errorText()).toBe('Netz weg');
    expect(busy()).toBe(false);
    await runBusy(busy, async () => {}, errorText);
    expect(errorText()).toBe('');
  });

  it('throws the error on without errorText', async () => {
    const busy = signal(false);
    await expect(runBusy(busy, async () => { throw new Error('kaputt'); })).rejects.toThrow('kaputt');
    expect(busy()).toBe(false);
  });
});
