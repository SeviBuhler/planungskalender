import { Component, input, output } from '@angular/core';

// "… gelöscht · Rückgängig" above the bottom bar on phones, centred at the bottom on larger screens.
// The same look for every delete in the app, so undoing always works the same way.
@Component({
  selector: 'app-undo-toast',
  template: `
    <div role="status" animate.enter="anim-pop-in" animate.leave="anim-fade-out" [class.max-md:mb-14]="aboveField()"
         class="fixed inset-x-3 bottom-[calc(max(1rem,env(safe-area-inset-bottom))+5.25rem)] z-50 flex items-center gap-3 rounded-2xl bg-ink py-2 pl-4 pr-2 text-sm text-white shadow-2xl
                md:inset-x-auto md:bottom-6 md:left-1/2 md:w-max md:max-w-md md:-translate-x-1/2">
      <span class="flex flex-1 min-w-0 gap-1"><b class="min-w-0 truncate">{{ name() }}</b><span class="shrink-0">{{ text() }}</span></span>
      <button type="button" class="shrink-0 rounded-lg px-2 py-1.5 font-semibold text-[#C4B5FD] hover:bg-white/10" (click)="undo.emit()">Rückgängig</button>
    </div>
  `,
})
export class UndoToast {
  readonly name = input('');
  readonly text = input('gelöscht');
  // Phones: an input field sits right above the bar (shopping list), the toast goes above it
  readonly aboveField = input(false);
  readonly undo = output<void>();
}
