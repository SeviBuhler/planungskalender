import { Component, input, model } from '@angular/core';

let nextId = 0;

// One area of the options page: a card with title, short summary and an optional status that
// opens and closes. The icon comes in as projected <svg icon> content.
@Component({
  selector: 'app-option-card',
  host: { class: 'block rounded-xl bg-surface text-fg shadow' },
  template: `
    <h2>
      <button type="button" class="w-full flex items-center gap-3 p-4 text-left rounded-xl hover:bg-sunken/60"
              [id]="id + '-head'" [attr.aria-expanded]="open()" [attr.aria-controls]="id + '-body'" (click)="open.set(!open())">
        <span class="shrink-0 size-10 rounded-full bg-highlight text-link flex items-center justify-center" aria-hidden="true">
          <ng-content select="[icon]" />
        </span>
        <span class="grow min-w-0">
          <span class="block font-semibold text-lg leading-tight">{{ heading() }}</span>
          <span class="block text-sm text-muted">{{ summary() }}<ng-content select="[summaryExtra]" /></span>
        </span>
        @if (status()) {
          <span class="shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold"
                [class]="statusOn() ? 'bg-ok text-ok-ink' : 'bg-raised text-muted'">{{ status() }}</span>
        }
        <svg class="shrink-0 size-5 transition-transform duration-200" [class.rotate-180]="open()" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </h2>
    @if (open()) {
      <div class="px-4 pb-4 flex flex-col gap-5" role="region" [id]="id + '-body'" [attr.aria-labelledby]="id + '-head'"
           animate.enter="anim-drop-in">
        <ng-content />
      </div>
    }
  `,
})
export class OptionCard {
  readonly heading = input.required<string>();
  readonly summary = input('');
  // Short state shown in the closed card, e.g. "An"
  readonly status = input('');
  readonly statusOn = input(false);
  readonly open = model(false);
  readonly id = `option-card-${nextId++}`;
}
