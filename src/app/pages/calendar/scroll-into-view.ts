import { Directive, ElementRef, afterNextRender, inject, input } from '@angular/core';

// Brings the element into view of its scroll container once it is rendered, e.g. the current
// month in the year view on phones. Only the container scrolls, not the page.
@Directive({ selector: '[appScrollIntoView]' })
export class ScrollIntoView {
  readonly appScrollIntoView = input(false);

  constructor() {
    const element = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
    afterNextRender(() => {
      if (!this.appScrollIntoView()) return;
      const container = element.parentElement;
      if (!container || container.scrollHeight <= container.clientHeight) return;
      container.scrollTop = element.offsetTop - 8; // the container is positioned, so offsetTop counts from it
    });
  }
}
