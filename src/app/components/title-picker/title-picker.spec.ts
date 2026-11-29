import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TitleOption, TitlePicker } from './title-picker';

@Component({
  imports: [TitlePicker],
  template: `<app-title-picker ariaLabel="Liste" [options]="options" [value]="value()" [newLabel]="newLabel()"
                               (valueChange)="value.set($event)" (create)="created = created + 1" />`,
})
class Host {
  options: TitleOption[] = [
    { value: 'a', label: 'Wocheneinkauf', sub: 'Privat', shared: false },
    { value: 'b', label: 'Party', sub: 'Wir zwei', shared: true },
  ];
  value = signal('a');
  newLabel = signal<string | null>('Neue Liste');
  created = 0;
}

describe('TitlePicker', () => {
  async function open() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('button[aria-haspopup]')!.click();
    fixture.detectChanges();
    await fixture.whenStable();
    return { fixture, el };
  }

  it('offers the "new" entry last and closes the menu when it is chosen', async () => {
    const { fixture, el } = await open();
    const items = [...el.querySelectorAll<HTMLButtonElement>('[role=menu] button')];
    expect(items.length).toBe(3);
    expect(items[0].textContent).toContain('Wocheneinkauf');
    expect(items[1].textContent).toContain('Party');
    expect(items[2].textContent!.trim()).toBe('Neue Liste');
    expect(items[2].getAttribute('role')).toBe('menuitem');
    items[2].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.created).toBe(1);
    expect(fixture.componentInstance.value()).toBe('a');
    expect(el.querySelector('[role=menu]')).toBeNull();
  });

  it('shows no "new" entry without a label', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.componentInstance.newLabel.set(null);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    el.querySelector<HTMLButtonElement>('button[aria-haspopup]')!.click();
    fixture.detectChanges();
    expect(el.querySelectorAll('[role=menu] button').length).toBe(2);
    expect(el.querySelector('[role=separator]')).toBeNull();
  });

  it('switches to another option', async () => {
    const { fixture, el } = await open();
    el.querySelectorAll<HTMLButtonElement>('[role=menu] button')[1].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.value()).toBe('b');
    expect(fixture.componentInstance.created).toBe(0);
  });
});
