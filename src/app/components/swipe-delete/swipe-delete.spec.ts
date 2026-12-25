import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwipeDelete } from './swipe-delete';

@Component({
  imports: [SwipeDelete],
  template: `<div style="width: 300px" (appSwipeDelete)="deleted.set(deleted() + 1)"><button (click)="clicks.set(clicks() + 1)">Milch</button></div>`,
})
class Host {
  deleted = signal(0);
  clicks = signal(0);
}

function pointer(el: Element, type: string, x: number, y = 0, pointerType = 'touch') {
  const event = new Event(type, { bubbles: true }) as PointerEvent;
  Object.assign(event, { clientX: x, clientY: y, pointerType, isPrimary: true });
  el.dispatchEvent(event);
}

describe('SwipeDelete', () => {
  it('deletes after a long left swipe, snaps back after a short one and ignores vertical moves and the mouse', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('div') as HTMLElement;
    Object.defineProperty(row, 'offsetWidth', { value: 300 });
    const swipe = (to: number, y = 0, type = 'touch') => {
      pointer(row, 'pointerdown', 200, 0, type);
      pointer(row, 'pointermove', 200 + to / 2, y / 2, type);
      pointer(row, 'pointermove', 200 + to, y, type);
      pointer(row, 'pointerup', 200 + to, y, type);
    };

    swipe(-50);
    expect(fixture.componentInstance.deleted()).toBe(0);
    expect(row.style.transform).toBe('');
    swipe(-150);
    expect(fixture.componentInstance.deleted()).toBe(1);
    swipe(-20, 120);
    swipe(-150, 0, 'mouse');
    expect(fixture.componentInstance.deleted()).toBe(1);

    // The click that follows a swipe does not reach the button
    swipe(-150);
    (row.querySelector('button') as HTMLButtonElement).click();
    expect(fixture.componentInstance.clicks()).toBe(0);
    (row.querySelector('button') as HTMLButtonElement).click();
    expect(fixture.componentInstance.clicks()).toBe(1);
  });

  it('shows a red "Löschen" in the space the row leaves, and "Loslassen" once letting go deletes', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('div') as HTMLElement;
    Object.defineProperty(row, 'offsetWidth', { value: 300 });
    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 150);
    const under = row.querySelector('.swipe-delete-under') as HTMLElement;
    expect(under.textContent).toBe('Löschen');
    expect(under.style.width).toBe('50px');
    expect(under.classList.contains('past')).toBe(false);
    pointer(row, 'pointermove', 80);
    expect(under.textContent).toBe('Loslassen');
    expect(under.classList.contains('past')).toBe(true);
    pointer(row, 'pointerup', 80);
    expect(fixture.componentInstance.deleted()).toBe(1);
  });

  it('lets the list clip only while the red field is there, also when the row is removed on delete', async () => {
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const list = fixture.nativeElement as HTMLElement;
    const row = list.querySelector('div') as HTMLElement;
    Object.defineProperty(row, 'offsetWidth', { value: 300 });
    pointer(row, 'pointerdown', 200);
    pointer(row, 'pointermove', 80);
    expect(list.style.overflowX).toBe('clip');
    pointer(row, 'pointerup', 80);
    row.remove(); // the list drops the deleted row at once
    vi.advanceTimersByTime(200);
    expect(list.style.overflowX).toBe('');
    vi.useRealTimers();
  });
});
