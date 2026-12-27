import { Component, input, output } from '@angular/core';

export type EntryKind = 'event' | 'todo';

// Top of the "new" dialog: a Termin happens at a time, a Todo is ticked off
@Component({
  selector: 'app-kind-switch',
  template: `
    <div class="flex rounded-xl bg-sunken p-1" role="radiogroup" aria-label="Neu">
      @for (option of options; track option.kind) {
        <button type="button" role="radio" class="flex-1 rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors"
                [class]="kind() === option.kind ? 'bg-raised text-fg shadow' : 'text-muted hover:text-fg'"
                [attr.aria-checked]="kind() === option.kind" (click)="kind() !== option.kind && kindChange.emit(option.kind)">{{ option.label }}</button>
      }
    </div>
  `,
})
export class KindSwitch {
  readonly kind = input.required<EntryKind>();
  readonly kindChange = output<EntryKind>();
  readonly options: { kind: EntryKind; label: string }[] = [
    { kind: 'event', label: 'Termin' },
    { kind: 'todo', label: 'Todo' },
  ];
}
