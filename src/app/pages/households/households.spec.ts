import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';

import { Households } from './households';
import { Household, HouseholdMember, HouseholdModule, HouseholdStore } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { Supabase } from '../../services/supabase';
import { Vault } from '../../features/crypto/vault';

class FakeHouseholdStore {
  households: Household[] = [];
  left: string[] = [];
  removed: [string, string, unknown][] = [];
  names = new Map<string, HouseholdMember[]>();
  namesFail = false;

  async memberNames() {
    if (this.namesFail) throw new Error('rpc missing');
    return this.names;
  }
  async renewInviteCode(id: string) {
    this.households = this.households.map((h) => (h.id === id ? { ...h, inviteCode: 'NEU12345' } : h));
    return 'NEU12345';
  }

  async list() { return structuredClone(this.households); }
  async create(name: string, modules: HouseholdModule[]) {
    const household = { id: `h${this.households.length + 1}`, name, inviteCode: 'CODE1234', memberCount: 1, modules };
    this.households.push(household);
    return household;
  }
  async join(code: string) {
    if (code !== 'ABCD1234') throw new Error('Einladungscode ungültig');
    const household = { id: 'joined', name: 'Familie', inviteCode: code, memberCount: 7, modules: ['calendar'] as HouseholdModule[] };
    this.households.push(household);
    return household;
  }
  async update(id: string, changes: Partial<Household>) {
    this.households = this.households.map((h) => (h.id === id ? { ...h, ...changes } : h));
  }
  async removeMember(id: string, memberId: string, keep: { household: boolean; member: boolean }) {
    this.removed.push([id, memberId, keep]);
    this.names.set(id, (this.names.get(id) ?? []).filter((m) => m.id !== memberId));
    this.households = this.households.map((h) => (h.id === id ? { ...h, memberCount: h.memberCount - 1, inviteCode: 'NEU12345' } : h));
  }
  leftWith: unknown[] = [];
  async leave(id: string, keep?: unknown) {
    this.left.push(id);
    this.leftWith.push(keep);
    this.households = this.households.filter((h) => h.id !== id);
  }
}

describe('Households', () => {
  let store: FakeHouseholdStore;
  let fixture: ComponentFixture<Households>;
  let component: Households;

  async function create(query: Record<string, string> = {}) {
    await TestBed.configureTestingModule({
      imports: [Households],
      providers: [
        provideRouter([]),
        { provide: HouseholdStore, useValue: store },
        { provide: Supabase, useValue: { userId: async () => 'me' } },
        { provide: Vault, useValue: {} },
        { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap(query) } } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Households);
    component = fixture.componentInstance;
    await fixture.whenStable();
  }

  beforeEach(async () => {
    store = new FakeHouseholdStore();
    await create();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (navigator as { clipboard?: unknown }).clipboard;
    delete (navigator as { share?: unknown }).share;
  });

  async function twoPeople() {
    await store.create('Wir zwei', ['finance', 'calendar']);
    store.households[0].memberCount = 2;
    store.names = new Map([['h1', [{ id: 'me', name: 'Sevi' }, { id: 'u2', name: 'Dana' }]]]);
    await component.reload();
    fixture.detectChanges();
    return store.households[0];
  }

  it('creates a household with the chosen modules', async () => {
    component.newName = 'Wir zwei';
    component.toggleNewModule('calendar');
    await component.create();

    expect(store.households).toEqual([{ id: 'h1', name: 'Wir zwei', inviteCode: 'CODE1234', memberCount: 1, modules: ['finance', 'shopping'] }]);
    expect(component.households().length).toBe(1);
    expect(component.newName).toBe('');
  });

  it('creates a household only once when the button is tapped twice', async () => {
    component.newName = 'Wir zwei';
    await Promise.all([component.create(), component.create()]);
    expect(store.households.length).toBe(1);
    expect(component.busy()).toBe(false);
  });

  it('requires a name', async () => {
    await component.create();
    expect(component.errorText()).toBe('Bitte einen Namen eingeben');
    expect(store.households.length).toBe(0);
  });

  it('joins with an invite code and shows errors', async () => {
    component.inviteCode = 'FALSCH';
    await component.join();
    expect(component.errorText()).toBe('Einladungscode ungültig');

    component.inviteCode = 'ABCD1234';
    await component.join();
    expect(component.errorText()).toBe('');
    expect(component.households().map((h) => h.memberCount)).toEqual([7]);
  });

  it('shows the members by name', async () => {
    await twoPeople();
    const items = [...fixture.nativeElement.querySelectorAll('[aria-label=Mitglieder] li > span')].map((li: Element) => li.textContent?.trim());
    expect(items).toEqual(['Sevi', 'Dana']);
  });

  it('still shows the households when the names cannot be loaded', async () => {
    store.namesFail = true;
    await twoPeople();
    expect(component.households().length).toBe(1);
    expect(component.errorText()).toBe('');
  });

  it('fills in the code from an invitation link', async () => {
    TestBed.resetTestingModule();
    await create({ code: ' abcd1234 ' });
    expect(component.inviteCode).toBe('ABCD1234');
  });

  it('asks before switching a shared module off and keeps it on for "no"', async () => {
    await twoPeople();
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
    await component.toggleModule(component.households()[0], 'calendar');
    expect(ask.mock.calls[0][0]).toContain('Kalender für „Wir zwei“ ausschalten?');
    expect(store.households[0].modules).toEqual(['finance', 'calendar']);

    // The checkbox the user unticked is ticked again
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = false;
    await component.toggleModule(component.households()[0], 'calendar', box);
    expect(box.checked).toBe(true);

    ask.mockResolvedValue(true);
    await component.toggleModule(component.households()[0], 'calendar');
    expect(store.households[0].modules).toEqual(['finance']);
    // Switching on needs no question
    ask.mockClear();
    await component.toggleModule(component.households()[0], 'calendar');
    expect(ask).not.toHaveBeenCalled();
  });

  it('shares the invitation with the share sheet', async () => {
    await twoPeople();
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    await component.shareCode(component.households()[0]);
    expect(share.mock.calls[0][0].text).toContain('CODE1234');
    expect(share.mock.calls[0][0].url).toMatch(/\/households\?code=CODE1234$/);
  });

  it('copies the invitation when there is no share sheet, or names the code if that fails', async () => {
    await twoPeople();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await component.shareCode(component.households()[0]);
    expect(writeText.mock.calls[0][0]).toContain('CODE1234');
    expect(component.copiedId()).toBe('h1');

    writeText.mockRejectedValue(new Error('denied'));
    await component.shareCode(component.households()[0]);
    expect(component.errorText()).toBe('Kopieren ging nicht. Der Code lautet CODE1234.');
  });

  it('does nothing when the share sheet is closed', async () => {
    await twoPeople();
    const abort = Object.assign(new Error('closed'), { name: 'AbortError' });
    Object.defineProperty(navigator, 'share', { value: vi.fn().mockRejectedValue(abort), configurable: true });
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await component.shareCode(component.households()[0]);
    expect(writeText).not.toHaveBeenCalled();
    expect(component.errorText()).toBe('');
  });

  it('renews the invite code after confirming', async () => {
    await twoPeople();
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
    await component.renewCode(component.households()[0]);
    expect(component.households()[0].inviteCode).toBe('CODE1234');
    ask.mockResolvedValue(true);
    await component.renewCode(component.households()[0]);
    expect(component.households()[0].inviteCode).toBe('NEU12345');
  });

  it('puts the checkbox back when the change cannot be saved', async () => {
    await store.create('Wir zwei', ['finance']);
    await component.reload();
    vi.spyOn(store, 'update').mockRejectedValue(new Error('offline'));
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = true; // the user just ticked it
    await component.toggleModule(component.households()[0], 'calendar', box);
    expect(box.checked).toBe(false);
    expect(component.errorText()).toBe('offline');
  });

  it('switches modules on and off', async () => {
    await store.create('Wir zwei', ['finance']);
    await component.reload();

    await component.toggleModule(component.households()[0], 'calendar');
    expect(store.households[0].modules).toEqual(['finance', 'calendar']);
    await component.toggleModule(component.households()[0], 'finance');
    expect(store.households[0].modules).toEqual(['calendar']);
  });

  it('leaves a household after confirming', async () => {
    await store.create('Wir zwei', ['finance']);
    await component.reload();
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);

    await component.leave(component.households()[0]);
    expect(store.left).toEqual(['h1']);
    expect(component.households().length).toBe(0);
  });

  it('offers to remove the other members, not oneself', async () => {
    await twoPeople();
    const buttons = [...fixture.nativeElement.querySelectorAll('[aria-label=Mitglieder] li button')].map((b: Element) => b.getAttribute('aria-label'));
    expect(buttons).toEqual(['Dana entfernen']);
  });

  it('removes a member only after confirming, with where the entries stay', async () => {
    const household = await twoPeople();
    const choose = vi.spyOn(TestBed.inject(ConfirmService), 'choose').mockResolvedValue(null);
    const dana = { id: 'u2', name: 'Dana' };

    await component.remove(component.households()[0], dana);
    expect(store.removed).toEqual([]);

    choose.mockResolvedValue([true, false]);
    await component.remove(component.households()[0], dana);
    expect(store.removed).toEqual([[household.id, 'u2', { household: true, member: false }]]);
    expect(component.members().get(household.id)?.map((m) => m.name)).toEqual(['Sevi']);
    expect(component.households()[0].inviteCode).toBe('NEU12345');
    expect(choose.mock.calls[0][0]).toContain('neuen Schlüssel');
    // Both are ticked at first: household and the removed person keep the entries
    expect(choose.mock.calls[0][1].map((c) => c.checked)).toEqual([true, true]);
  });

  it('shows why a member could not be removed', async () => {
    await twoPeople();
    vi.spyOn(TestBed.inject(ConfirmService), 'choose').mockResolvedValue([true, true]);
    vi.spyOn(store, 'removeMember').mockRejectedValue(new Error('Du bist nicht Mitglied dieses Haushalts'));
    await component.remove(component.households()[0], { id: 'u2', name: 'Dana' });
    expect(component.errorText()).toBe('Du bist nicht Mitglied dieses Haushalts');
  });

  it('asks where the entries stay when leaving a shared household', async () => {
    await twoPeople();
    const choose = vi.spyOn(TestBed.inject(ConfirmService), 'choose').mockResolvedValue([false, true]);
    await component.leave(component.households()[0]);
    expect(choose.mock.calls[0][1].map((c) => c.checked)).toEqual([true, true]);
    expect(store.leftWith).toEqual([{ household: false, mine: true }]);
  });

  it('folds creating and joining away once there is a household, renames with the pencil and keeps rare actions behind ⋯', async () => {
    const el = () => fixture.nativeElement as HTMLElement;
    const button = (text: string) => [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
    fixture.detectChanges();
    expect(el().textContent).toContain('Haushalt erstellen'); // none yet: open right away

    const household = await twoPeople();
    expect(el().textContent).not.toContain('Haushalt erstellen');
    button('+ Weiterer Haushalt')!.click();
    fixture.detectChanges();
    expect(el().textContent).toContain('Haushalt beitreten');

    expect(button('Haushalt verlassen')).toBeUndefined();
    (el().querySelector('[aria-haspopup=menu][aria-label^="Weitere Aktionen"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(button('Haushalt verlassen')).toBeDefined();
    document.dispatchEvent(new Event('pointerdown'));
    fixture.detectChanges();
    expect(button('Haushalt verlassen')).toBeUndefined();

    const update = vi.spyOn(store, 'update');
    component.startRename(component.households()[0]);
    fixture.detectChanges();
    const input = el().querySelector('input[aria-label="Name des Haushalts"]') as HTMLInputElement;
    input.value = 'Zuhause';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    input.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(update.mock.calls).toEqual([[household.id, { name: 'Zuhause' }]]);
    expect(component.editingName()).toBeNull();
  });

  it('opens the join form from an invitation link even with a household, and folds it after joining', async () => {
    await store.create('Wir zwei', ['finance']);
    TestBed.resetTestingModule();
    await create({ code: 'abcd1234' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.households().length).toBe(1);
    expect(component.addOpen()).toBe(true);
    expect(component.inviteCode).toBe('ABCD1234');
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Haushalt beitreten');
    await component.join();
    expect(component.addOpen()).toBe(false);
  });

  it('cancels a rename with Escape without saving', async () => {
    const household = await twoPeople();
    const update = vi.spyOn(store, 'update');
    component.startRename(component.households()[0]);
    fixture.detectChanges();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input[aria-label="Name des Haushalts"]') as HTMLInputElement;
    input.value = 'Anders';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    input.dispatchEvent(new Event('blur'));
    await fixture.whenStable();
    expect(update).not.toHaveBeenCalled();
    expect(component.editingName()).toBeNull();
    expect(household.name).not.toBe('Anders');
  });

  it('gives focus back to the pencil after a slow rename with Enter, but not after a blur', async () => {
    document.body.appendChild(fixture.nativeElement);
    const household = await twoPeople();
    let finish!: () => void;
    const original = store.update.bind(store);
    vi.spyOn(store, 'update').mockImplementation((id, change) => new Promise<void>((resolve) => (finish = resolve)).then(() => original(id, change)));
    const el = fixture.nativeElement as HTMLElement;
    component.startRename(household);
    fixture.detectChanges();
    await fixture.whenStable();
    const input = el.querySelector('input[aria-label="Name des Haushalts"]') as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    expect(input.selectionEnd! - input.selectionStart!).toBe(household.name.length);
    input.value = 'Zuhause';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect((el.querySelector('[data-rename-button]') as HTMLButtonElement).disabled).toBe(false); // stays tappable while saving
    await new Promise((resolve) => setTimeout(resolve));
    expect(component.busy()).toBe(true);
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(el.querySelector('[data-rename-button]'));

    // Blur: tapping into another field keeps the focus there
    component.startRename(component.households()[0]);
    fixture.detectChanges();
    await fixture.whenStable();
    (el.querySelector('input[aria-label="Name des Haushalts"]') as HTMLInputElement).value = 'Daheim';
    const other = el.querySelector('input[type=checkbox]') as HTMLInputElement;
    other.focus();
    await new Promise((resolve) => setTimeout(resolve, 60)); // the queued save starts
    expect(store.update).toHaveBeenCalledTimes(2);
    other.blur(); // what the browser does when the box is disabled during the save
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(other);
    fixture.nativeElement.remove();
  });

  it('saves renames in the order they were finished, also while an earlier one is still saving', async () => {
    await store.create('Zweiter', ['finance']);
    await twoPeople();
    const [a, b] = component.households();
    const calls: string[] = [];
    const original = store.update.bind(store);
    vi.spyOn(store, 'update').mockImplementation(async (id, change) => {
      calls.push(change.name!);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return original(id, change);
    });
    component.editingName.set(b.id);
    const first = component.finishRename(b, 'B2');
    component.editingName.set(a.id);
    void component.finishRename(a, 'A2');
    component.editingName.set(a.id);
    const last = component.finishRename(a, 'A3');
    await first;
    await last;
    expect(calls).toEqual(['B2', 'A2', 'A3']);
    expect(store.households.find((h) => h.id === a.id)!.name).toBe('A3');
  });

  it('shows a new name at once and goes back to the saved one when saving fails', async () => {
    const household = await twoPeople();
    vi.spyOn(store, 'update').mockRejectedValue(new Error('offline'));
    component.editingName.set(household.id);
    const done = component.finishRename(household, 'Neu');
    expect(component.households()[0].name).toBe('Neu');
    await done;
    expect(component.households()[0].name).toBe('Wir zwei');
    expect(component.errorText()).toContain('offline');
  });

  it('keeps names waiting to be saved over reloads and the error of a failed one', async () => {
    await store.create('Zweiter', ['finance']);
    await twoPeople();
    const [a, b] = component.households();
    const original = store.update.bind(store);
    vi.spyOn(store, 'update').mockImplementation(async (id, change) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      if (id === a.id) throw new Error('offline');
      return original(id, change);
    });
    component.editingName.set(a.id);
    void component.finishRename(a, 'A2');
    component.editingName.set(b.id);
    const last = component.finishRename(b, 'B2');
    await new Promise((resolve) => setTimeout(resolve, 30)); // A2 failed and reloaded, B2 still waiting
    expect(component.households().map((h) => h.name)).toEqual([a.name, 'B2']);
    await last;
    expect(component.households().map((h) => h.name)).toEqual([a.name, 'B2']);
    expect(component.errorText()).toContain('offline');
  });

  it('runs a confirmed change after a rename that is still saving instead of dropping it', async () => {
    const household = await twoPeople();
    const original = store.update.bind(store);
    vi.spyOn(store, 'update').mockImplementation(async (id, change) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return original(id, change);
    });
    const renew = vi.spyOn(store, 'renewInviteCode');
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    component.editingName.set(household.id);
    const rename = component.finishRename(household, 'Neu');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(component.busy()).toBe(true);
    await component.renewCode(component.households()[0]);
    await rename;
    expect(renew).toHaveBeenCalledTimes(1);
    expect(renew.mock.invocationCallOrder[0]).toBeGreaterThan((store.update as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]);
  });

  it('keeps the error of a failed rename when a waiting change runs after it', async () => {
    const household = await twoPeople();
    vi.spyOn(store, 'update').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw new Error('offline');
    });
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    component.editingName.set(household.id);
    const rename = component.finishRename(household, 'Neu');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await component.renewCode(component.households()[0]);
    await rename;
    expect(component.errorText()).toContain('offline');
    expect(component.households()[0].name).toBe('Wir zwei');
  });

  it('creates once and folds the form after waiting for a rename, and drops older unrelated errors', async () => {
    const household = await twoPeople();
    component.addOpen.set(true);
    await component.create(); // no name: "Bitte einen Namen eingeben"
    expect(component.errorText()).toBeTruthy();
    vi.spyOn(store, 'update').mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const create = vi.spyOn(store, 'create');
    component.editingName.set(household.id);
    const rename = component.finishRename(household, 'Neu');
    await new Promise((resolve) => setTimeout(resolve, 5));
    component.newName = 'Zweiter';
    await Promise.all([component.create(), component.create()]);
    await rename;
    expect(create).toHaveBeenCalledTimes(1);
    expect(component.addOpen()).toBe(false);
    expect(component.errorText()).toBe('');
  });

  it('does not bring back the error of an earlier rename after a later one worked', async () => {
    const household = await twoPeople();
    const update = vi.spyOn(store, 'update').mockRejectedValueOnce(new Error('offline'));
    component.editingName.set(household.id);
    await component.finishRename(household, 'Neu');
    expect(component.errorText()).toContain('offline');
    component.errorText.set(''); // e.g. "Einladen" worked meanwhile
    update.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    component.editingName.set(household.id);
    const rename = component.finishRename(component.households()[0], 'Neu2');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await component.renewCode(component.households()[0]);
    await rename;
    expect(component.errorText()).toBe('');
  });
});
