import { WritableSignal } from '@angular/core';
import { errorMessage } from './error-message';

// Runs one action at a time: a second tap while `busy` is set does nothing (no double saves).
// With `errorText`, an error is shown there and cleared at the start; without, it is thrown on.
export async function runBusy(busy: WritableSignal<boolean>, action: () => Promise<unknown>, errorText?: WritableSignal<string>): Promise<void> {
  if (busy()) return;
  busy.set(true);
  errorText?.set('');
  try {
    await action();
  } catch (error) {
    if (!errorText) throw error;
    errorText.set(errorMessage(error));
  } finally {
    busy.set(false);
  }
}
