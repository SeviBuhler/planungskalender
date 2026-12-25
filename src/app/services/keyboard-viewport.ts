import { DestroyRef, Injectable, inject } from '@angular/core';

// iOS does not shrink the page when the on-screen keyboard opens: it only shrinks the "visual
// viewport" and lays the keyboard over the bottom of the page. A dialog filling the screen then has
// its lower fields (e.g. the description of an event) behind the keyboard, and they cannot be
// scrolled into view. This keeps the visible part in CSS variables, so dialogs fit into it, and
// scrolls a focused field of a dialog into view once the keyboard is open.
@Injectable({ providedIn: 'root' })
export class KeyboardViewport {
  start() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let wasCovered = false;
    const update = () => {
      // Only while the keyboard (or zoom) takes space; otherwise the CSS keeps its usual sizes
      const covered = window.innerHeight - viewport.height > 1;
      root.style.setProperty('--vv-height', covered ? `${viewport.height}px` : '');
      root.style.setProperty('--vv-top', covered ? `${viewport.offsetTop}px` : '');
      // Only when the keyboard has just opened: on later viewport scrolls the user may be scrolling the card
      if (covered && !wasCovered) this.revealFocused();
      wasCovered = covered;
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    // After the keyboard animation, and only while it is open (not on desktop or for a tapped checkbox)
    const onFocus = () => setTimeout(() => wasCovered && this.revealFocused(), 300);
    document.addEventListener('focusin', onFocus);
    inject(DestroyRef, { optional: true })?.onDestroy(() => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      document.removeEventListener('focusin', onFocus);
    });
  }

  private revealFocused() {
    const field = document.activeElement;
    if (!(field instanceof HTMLElement) || !field.matches('input, textarea, select, [contenteditable]')) return;
    if (!field.closest('.dialog-backdrop')) return;
    field.scrollIntoView({ block: 'nearest' });
  }
}
