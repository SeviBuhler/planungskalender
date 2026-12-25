import { Directive, ElementRef, afterNextRender, effect, inject, input } from '@angular/core';

const HOUR_PX = 48; // h-12 per hour in the time grids

// Starts a time grid scrolled to the given hour instead of midnight. The hour can change once
// the events have loaded; after the user scrolled the grid themselves it stays where they left it.
@Directive({
  selector: '[appScrollToHour]',
  host: {
    '(pointerdown)': 'touched = true',
    '(wheel)': 'touched = true',
    '(touchstart)': 'touched = true',
    '(keydown)': 'touched = true',
  },
})
export class ScrollToHour {
  readonly appScrollToHour = input(7);
  touched = false;
  private rendered = false;

  constructor() {
    const element = inject(ElementRef<HTMLElement>).nativeElement;
    // A few pixels less so the label of the hour line stays readable
    const scroll = () => {
      if (!this.touched) element.scrollTop = Math.max(0, this.appScrollToHour() * HOUR_PX - 8);
    };
    afterNextRender(() => {
      this.rendered = true;
      scroll();
    });
    effect(() => {
      this.appScrollToHour();
      if (this.rendered) scroll();
    });
  }
}
