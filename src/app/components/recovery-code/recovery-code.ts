import { Component, input, model, signal } from '@angular/core';

// A new recovery code: shown large, with copy, save as file and the confirmation that it is stored
// safely. Used when setting up encryption and when creating a new code in the options.
@Component({
  selector: 'app-recovery-code',
  host: { class: 'flex flex-col gap-3' },
  template: `
    <p class="p-3 rounded-lg bg-white font-mono text-base sm:text-lg text-center whitespace-nowrap overflow-x-auto select-all">{{ code() }}</p>
    <div class="flex flex-wrap gap-2">
      <button type="button" class="px-4 py-2 rounded-lg shadow bg-white hover:bg-gray-200" (click)="copy()">{{ copied() ? 'Kopiert' : 'Kopieren' }}</button>
      <button type="button" class="px-4 py-2 rounded-lg shadow bg-white hover:bg-gray-200" (click)="download()">Als Datei speichern</button>
    </div>
    @if (copyFailed()) {
      <p class="error-box" role="alert">Kopieren ging nicht. Markiere den Code und kopiere ihn von Hand.</p>
    }
    <label class="flex items-start gap-2 text-sm">
      <input type="checkbox" class="mt-1" [checked]="saved()" (change)="saved.set($any($event.target).checked)" />
      Ich habe den Code sicher aufbewahrt.
    </label>
  `,
})
export class RecoveryCode {
  readonly code = input.required<string>();
  // The user confirmed that the code is stored safely
  readonly saved = model(false);
  readonly copied = signal(false);
  readonly copyFailed = signal(false);

  async copy() {
    try {
      await navigator.clipboard.writeText(this.code());
      this.copied.set(true);
      this.copyFailed.set(false);
    } catch {
      this.copyFailed.set(true);
    }
  }

  download() {
    const text = `ForTwo Wiederherstellungscode\n\n${this.code()}\n\nMit diesem Code entsperrst du deine verschlüsselten ForTwo-Daten auf einem neuen Gerät.\n`;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = 'ForTwo-Wiederherstellungscode.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}
