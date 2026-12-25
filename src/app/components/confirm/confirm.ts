import { Component, Injectable, signal } from '@angular/core';

export interface Choice {
  label: string;
  checked: boolean;
}

interface Question {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  // Optional checkboxes; at least one must stay ticked
  choices: ReturnType<typeof signal<Choice[]>> | null;
  resolve: (answer: boolean) => void;
}

// Replaces window.confirm with an animated dialog
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  readonly question = signal<Question | null>(null);
  // Where the focus was before the question: it goes back there with the answer, before the dialog
  // fades out (otherwise it drops to the page when the clicked button is removed)
  private opener: HTMLElement | null = null;

  private open(question: Question) {
    if (!this.question()) this.opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    this.question.set(question);
  }

  // Escape, a tap next to the dialog and the cancel button answer false
  ask(message: string, confirmLabel = 'OK', cancelLabel = 'Abbrechen'): Promise<boolean> {
    this.question()?.resolve(false);
    return new Promise((resolve) => this.open({ message, confirmLabel, cancelLabel, choices: null, resolve }));
  }

  // Asks with checkboxes: resolves with the ticked state of each, or null when cancelled
  async choose(message: string, choices: Choice[], confirmLabel = 'OK', cancelLabel = 'Abbrechen'): Promise<boolean[] | null> {
    this.question()?.resolve(false);
    const state = signal(choices.map((c) => ({ ...c })));
    const ok = await new Promise<boolean>((resolve) => this.open({ message, confirmLabel, cancelLabel, choices: state, resolve }));
    return ok ? state().map((c) => c.checked) : null;
  }

  toggle(index: number) {
    this.question()?.choices?.update((list) => list.map((c, i) => (i === index ? { ...c, checked: !c.checked } : c)));
  }

  // The confirm button is off while every checkbox is cleared
  canConfirm(): boolean {
    const choices = this.question()?.choices?.();
    return !choices || choices.some((c) => c.checked);
  }

  answer(value: boolean) {
    const question = this.question();
    question?.resolve(value);
    this.question.set(null);
    // Also on a second tap while the dialog fades out: the tap moved focus into the leaving dialog
    if (this.opener?.isConnected) this.opener.focus();
    const opener = this.opener;
    if (question) setTimeout(() => this.opener === opener && !this.question() && (this.opener = null), 1000);
  }
}

@Component({
  selector: 'app-confirm',
  host: { '(document:keydown.escape)': 'onEscape($event)' },
  template: `
    @if (confirm.question(); as q) {
      <div class="dialog-backdrop dialog-top fixed inset-0 flex items-center justify-center bg-black/40 p-3"
           animate.enter="anim-fade-in" animate.leave="anim-fade-out" (click)="confirm.answer(false)">
        <section class="w-full max-w-sm rounded-2xl bg-surface text-fg shadow-2xl p-5 flex flex-col gap-4"
                 role="alertdialog" aria-modal="true" animate.enter="anim-dialog-in" animate.leave="anim-dialog-out" (click)="$event.stopPropagation()">
          <p>{{ q.message }}</p>
          @if (q.choices) {
            <div class="flex flex-col gap-2">
              @for (c of q.choices(); track $index) {
                <label class="flex items-start gap-2">
                  <input type="checkbox" class="mt-1" [checked]="c.checked" (change)="confirm.toggle($index)" />
                  <span>{{ c.label }}</span>
                </label>
              }
            </div>
          }
          <div class="flex justify-end gap-2">
            <button class="px-4 py-2 rounded-lg hover:bg-deep transition-colors" (click)="confirm.answer(false)">{{ q.cancelLabel }}</button>
            <button class="px-4 py-2 rounded-lg shadow bg-red-600 hover:bg-red-500 text-white transition-colors disabled:opacity-50" [disabled]="!confirm.canConfirm()" (click)="confirm.answer(true)">{{ q.confirmLabel }}</button>
          </div>
        </section>
      </div>
    }
  `,
})
export class ConfirmDialog {
  constructor(public confirm: ConfirmService) {}

  // Marks the key as handled, so a dialog below does not close on the same Escape
  onEscape(event: Event) {
    if (!this.confirm.question()) return;
    event.preventDefault();
    this.confirm.answer(false);
  }
}
