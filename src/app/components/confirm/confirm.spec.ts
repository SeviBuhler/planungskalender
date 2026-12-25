import { TestBed } from '@angular/core/testing';
import { ConfirmDialog, ConfirmService } from './confirm';

describe('ConfirmDialog', () => {
  it('resolves with the button the user presses', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const service = TestBed.inject(ConfirmService);
    const answer = service.ask('Wirklich löschen?', 'Löschen');
    fixture.detectChanges();
    await fixture.whenStable();

    const el: HTMLElement = fixture.nativeElement;
    expect(el.textContent).toContain('Wirklich löschen?');
    const buttons = el.querySelectorAll('button');
    expect(buttons[1].textContent).toContain('Löschen');
    buttons[1].click();
    expect(await answer).toBe(true);
    expect(service.question()).toBeNull();
  });

  it('answers no on Escape and when a new question replaces an open one', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const service = TestBed.inject(ConfirmService);
    const first = service.ask('Erste Frage?');
    const second = service.ask('Zweite Frage?');
    expect(await first).toBe(false);

    fixture.detectChanges();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(await second).toBe(false);
  });

  it('marks the Escape it answers as handled and leaves other Escapes alone', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const service = TestBed.inject(ConfirmService);
    fixture.detectChanges();
    const idle = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    const answer = service.ask('Frage?');
    const handled = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    document.dispatchEvent(handled);
    expect(handled.defaultPrevented).toBe(true);
    expect(await answer).toBe(false);
  });

  it('shows the given cancel label', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const service = TestBed.inject(ConfirmService);
    const answer = service.ask('Welche Version?', 'Neue laden', 'Meine behalten');
    fixture.detectChanges();
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll('button');
    expect([...buttons].map((b) => b.textContent?.trim())).toEqual(['Meine behalten', 'Neue laden']);
    buttons[0].click();
    expect(await answer).toBe(false);
  });

  it('asks with checkboxes and keeps at least one ticked', async () => {
    const fixture = TestBed.createComponent(ConfirmDialog);
    const service = TestBed.inject(ConfirmService);
    const answer = service.choose('Wo bleiben die Einträge?', [
      { label: 'Im Haushalt', checked: true },
      { label: 'Bei Dana', checked: true },
    ], 'Entfernen');
    fixture.detectChanges();
    await fixture.whenStable();

    const el: HTMLElement = fixture.nativeElement;
    const boxes = el.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    expect(boxes.length).toBe(2);
    const confirmButton = () => [...el.querySelectorAll('button')].find((b) => b.textContent?.includes('Entfernen'))!;
    boxes[0].click();
    boxes[1].click();
    fixture.detectChanges();
    expect(confirmButton().disabled).toBe(true);
    boxes[1].click();
    fixture.detectChanges();
    expect(confirmButton().disabled).toBe(false);
    confirmButton().click();
    expect(await answer).toEqual([false, true]);
  });

  it('answers null when the checkbox question is cancelled', async () => {
    const service = TestBed.inject(ConfirmService);
    const answer = service.choose('Frage?', [{ label: 'A', checked: true }]);
    service.answer(false);
    expect(await answer).toBeNull();
  });

  it('gives the focus back to the button that asked, as soon as there is an answer', async () => {
    const service = TestBed.inject(ConfirmService);
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    const answer = service.ask('Sicher?');
    const other = document.createElement('button');
    document.body.appendChild(other);
    other.focus(); // the dialog's own button
    service.answer(false);
    expect(await answer).toBe(false);
    expect(document.activeElement).toBe(opener);
    other.focus(); // a second tap on the fading dialog
    service.answer(false);
    expect(document.activeElement).toBe(opener);
    opener.remove();
    other.remove();
  });
});
