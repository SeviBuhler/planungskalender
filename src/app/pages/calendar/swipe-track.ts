import { computed, signal } from '@angular/core';

const SWIPE_MIN_PX = 60;
const FLICK_MIN_PX = 20;
const FLICK_MIN_SPEED = 0.4; // px per ms

// Swipe carousel: previous, current and next page sit side by side and the track follows the
// pointer. Changing the page moves the track by one page width (-100% shows the current page).
// Works with touch and with the mouse: left = forward, right = back.
export class SwipeTrack {
  readonly dragX = signal(0);
  readonly dragging = signal(false);
  readonly shift = signal(0); // extra percent, used to start the slide from where the old page is
  readonly animated = signal(true);
  readonly transform = computed(() => `translateX(calc(${this.shift() - 100}% + ${this.dragX()}px))`);

  private start: { x: number; y: number } | null = null;
  private lastMove: { x: number; time: number; speed: number } | null = null;
  private clickSuppressed = false;

  // `turn` changes the page: -1 back, 1 forward
  constructor(private turn: (direction: -1 | 1) => void) {}

  // The click that follows a drag must not open a day or an event
  get suppressClick(): boolean {
    return this.clickSuppressed;
  }

  down(event: PointerEvent) {
    this.start = { x: event.clientX, y: event.clientY };
    this.lastMove = { x: event.clientX, time: event.timeStamp, speed: 0 };
  }

  move(event: PointerEvent) {
    if (!this.start) return;
    const dx = event.clientX - this.start.x;
    const dy = event.clientY - this.start.y;
    if (this.lastMove && event.timeStamp > this.lastMove.time) {
      const speed = (event.clientX - this.lastMove.x) / (event.timeStamp - this.lastMove.time);
      this.lastMove = { x: event.clientX, time: event.timeStamp, speed };
    }
    if (!this.dragging()) {
      if (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      this.dragging.set(true);
      this.animated.set(false);
      // Keep receiving moves when the mouse leaves the calendar while dragging
      (event.target as Element | null)?.setPointerCapture?.(event.pointerId);
    }
    this.dragX.set(dx);
  }

  up(event: PointerEvent) {
    if (!this.start) return;
    const dx = event.clientX - this.start.x;
    const dy = event.clientY - this.start.y;
    const speed = this.lastMove?.speed ?? 0;
    this.start = null;
    this.lastMove = null;
    this.dragging.set(false);
    const horizontal = Math.abs(dx) >= Math.abs(dy) * 1.5;
    // A long drag or a quick flick in the same direction changes the page
    const flick = Math.abs(dx) >= FLICK_MIN_PX && Math.abs(speed) >= FLICK_MIN_SPEED && Math.sign(speed) === Math.sign(dx);
    if (!horizontal || (Math.abs(dx) < SWIPE_MIN_PX && !flick)) {
      this.snapBack();
      return;
    }
    this.clickSuppressed = true;
    setTimeout(() => (this.clickSuppressed = false));
    this.dragX.set(dx);
    this.turn(dx < 0 ? 1 : -1);
  }

  cancel() {
    this.start = null;
    this.lastMove = null;
    this.dragging.set(false);
    this.snapBack();
  }

  // Called right after the page changed: the track jumps to where the old page was shown
  // (including the distance the finger already dragged) and glides to the new page
  glide(direction: -1 | 1) {
    const dragged = this.dragX();
    this.animated.set(false);
    this.shift.set(direction * 100);
    this.dragX.set(dragged);
    // Two frames: the jump without transition is painted before the glide starts
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this.animated.set(true);
        this.shift.set(0);
        this.dragX.set(0);
      })
    );
  }

  private snapBack() {
    this.animated.set(true);
    this.dragX.set(0);
  }
}
