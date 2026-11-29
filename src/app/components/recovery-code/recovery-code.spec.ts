import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RecoveryCode } from './recovery-code';

@Component({
  imports: [RecoveryCode],
  template: `<app-recovery-code code="ABCD-EFGH-JKLM-NPQR-STUV-WXYZ" [(saved)]="saved" />`,
})
class Host {
  saved = signal(false);
}

describe('RecoveryCode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  const setClipboard = (writeText: (text: string) => Promise<void>) =>
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el: HTMLElement = fixture.nativeElement;
    const buttons = el.querySelectorAll<HTMLButtonElement>('button');
    return { fixture, el, copy: buttons[0], download: buttons[1], box: el.querySelector<HTMLInputElement>('input[type=checkbox]')! };
  }

  it('shows the code and reports the checkbox to the page', () => {
    const { fixture, el, box } = render();
    expect(el.textContent).toContain('ABCD-EFGH-JKLM-NPQR-STUV-WXYZ');
    box.click();
    fixture.detectChanges();
    expect(fixture.componentInstance.saved()).toBe(true);
    box.click();
    expect(fixture.componentInstance.saved()).toBe(false);
  });

  it('copies the code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard(writeText);
    const { fixture, copy } = render();
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith('ABCD-EFGH-JKLM-NPQR-STUV-WXYZ');
    expect(copy.textContent).toContain('Kopiert');
  });

  it('says so when copying is not allowed', async () => {
    setClipboard(vi.fn().mockRejectedValue(new Error('denied')));
    const { fixture, el, copy } = render();
    copy.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(el.querySelector('[role=alert]')?.textContent).toContain('Kopieren ging nicht');
    expect(copy.textContent).toContain('Kopieren');
  });

  it('saves the code as a text file', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { download } = render();
    download.click();
    expect(click).toHaveBeenCalled();
    const blob = createUrl.mock.calls[0][0] as Blob;
    expect(await blob.text()).toContain('ABCD-EFGH-JKLM-NPQR-STUV-WXYZ');
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('ForTwo-Wiederherstellungscode.txt');
  });
});
