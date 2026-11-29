import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { OptionCard } from './option-card';

@Component({
  imports: [OptionCard],
  template: `<app-option-card heading="Konto" summary="Dein Name" status="An" [statusOn]="true" [(open)]="open">
    <svg icon></svg><p class="inside">Inhalt</p></app-option-card>`,
})
class Host {
  readonly open = signal(false);
}

describe('OptionCard', () => {
  it('shows title, summary and status, and opens and closes its content with the header button', async () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    await fixture.whenStable();
    const el: HTMLElement = fixture.nativeElement;
    const button = el.querySelector('h2 button') as HTMLButtonElement;
    expect(button.textContent).toContain('Konto');
    expect(button.textContent).toContain('Dein Name');
    expect(button.textContent).toContain('An');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(el.querySelector('.inside')).toBeNull();

    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    const region = el.querySelector('[role=region]') as HTMLElement;
    expect(region.querySelector('.inside')?.textContent).toBe('Inhalt');
    expect(region.getAttribute('aria-labelledby')).toBe(button.id);
    expect(button.getAttribute('aria-controls')).toBe(region.id);

    button.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.componentInstance.open()).toBe(false);
  });
});
