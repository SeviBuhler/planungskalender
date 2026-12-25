import { Directive, ElementRef, inject, input, output } from '@angular/core';

// Share of the row width a left swipe has to travel to delete
const THRESHOLD = 0.35;
// Movement before the gesture counts as a swipe and not as a tap or a scroll
const SLOP_PX = 10;

// Swipe a row to the left to delete it, like in mail apps. Vertical moves stay scrolling;
// a short or vertical move snaps back. The × on the row stays for mouse and keyboard.
// The space the row leaves shows a red "Löschen"; once letting go deletes, it turns darker and
// says "Loslassen" (short enough to fit the field at that point).
@Directive({
  selector: '[appSwipeDelete]',
  host: {
    style: 'touch-action: pan-y',
    '(pointerdown)': 'down($event)',
    '(pointermove)': 'move($event)',
    '(pointerup)': 'up()',
    '(pointercancel)': 'reset()',
  },
})
export class SwipeDelete {
  readonly appSwipeDeleteDisabled = input(false);
  readonly appSwipeDelete = output<void>();

  private readonly el = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private start: { x: number; y: number } | null = null;
  private dx = 0;
  private swiping = false;
  private justSwiped = false;
  private under: HTMLElement | null = null;
  private clipped: HTMLElement | null = null; // kept: after a delete the row is no longer in the list

  constructor() {
    // Capture phase: the click reaches the row before the buttons inside it
    this.el.addEventListener('click', (event) => this.swallowClick(event), true);
  }

  down(event: PointerEvent) {
    if (this.appSwipeDeleteDisabled() || event.pointerType === 'mouse' || !event.isPrimary) return;
    this.justSwiped = false;
    this.start = { x: event.clientX, y: event.clientY };
    this.dx = 0;
    this.swiping = false;
  }

  move(event: PointerEvent) {
    if (!this.start) return;
    const dx = event.clientX - this.start.x;
    const dy = event.clientY - this.start.y;
    if (!this.swiping) {
      if (Math.abs(dy) > SLOP_PX && Math.abs(dy) > Math.abs(dx)) return this.reset(); // scrolling
      if (dx > -SLOP_PX) return;
      this.swiping = true;
      this.el.style.transition = 'none';
      this.showUnder();
    }
    this.dx = Math.min(0, dx);
    this.el.style.transform = `translateX(${this.dx}px)`;
    if (this.under) {
      const past = -this.dx > this.el.offsetWidth * THRESHOLD;
      this.under.style.width = `${-this.dx}px`;
      this.under.classList.toggle('past', past);
      this.under.lastElementChild!.textContent = past ? 'Loslassen' : 'Löschen';
    }
  }

  // The red field sits right of the row and moves with it, so it fills exactly the space it leaves
  private showUnder() {
    if (getComputedStyle(this.el).position === 'static') this.el.style.position = 'relative';
    this.clipped = this.el.parentElement;
    if (this.clipped) this.clipped.style.overflowX = 'clip';
    const under = document.createElement('span');
    under.className = 'swipe-delete-under';
    under.setAttribute('aria-hidden', 'true');
    under.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg><span>Löschen</span>';
    this.el.appendChild(under);
    this.under = under;
  }

  up() {
    if (!this.start) return;
    const done = this.swiping && -this.dx > this.el.offsetWidth * THRESHOLD;
    this.justSwiped = this.swiping;
    // Only the click right after the swipe is swallowed, not a later tap, key press or mouse click
    if (this.justSwiped) setTimeout(() => (this.justSwiped = false), 400);
    this.reset();
    if (done) this.appSwipeDelete.emit();
  }

  reset() {
    this.start = null;
    this.swiping = false;
    this.el.style.transition = 'transform 150ms ease-out';
    this.el.style.transform = '';
    const under = this.under;
    this.under = null;
    const list = this.clipped;
    if (under) {
      setTimeout(() => {
        under.remove();
        // The list clips only while a red field is there (it would also clip focus rings)
        if (list && !list.querySelector('.swipe-delete-under')) list.style.overflowX = '';
      }, 150); // after sliding back
    }
  }

  // The tap that ends a swipe must not also open the item for editing
  swallowClick(event: Event) {
    if (!this.justSwiped) return;
    this.justSwiped = false;
    event.stopPropagation();
    event.preventDefault();
  }
}
