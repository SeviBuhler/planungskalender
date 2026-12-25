import { Component, ElementRef, Injector, afterNextRender, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { Household, HouseholdMember, HouseholdModule, HouseholdStore, MODULES } from '../../features/households/household-store';
import { ConfirmService } from '../../components/confirm/confirm';
import { PageHeader } from '../../components/page-header/page-header';
import { errorMessage } from '../../services/error-message';
import { runBusy } from '../../services/busy';
import { Supabase } from '../../services/supabase';

@Component({
  selector: 'app-households',
  imports: [PageHeader, FormsModule],
  templateUrl: './households.html',
  host: { '(document:pointerdown)': 'onDocumentPointerDown($event)', '(document:keydown.escape)': 'closeMenu()' },
})
export class Households {
  readonly modules = MODULES;
  readonly households = signal<Household[]>([]);
  readonly loading = signal(true);
  readonly errorText = signal('');
  readonly busy = signal(false);
  // Household whose name is being edited, whose ⋯ menu is open; whether "+ Weiterer Haushalt" was opened
  readonly editingName = signal<string | null>(null);
  readonly menuId = signal<string | null>(null);
  readonly addOpen = signal(false);
  readonly members = signal(new Map<string, HouseholdMember[]>());
  // Household whose code was just copied or shared, for the short "Kopiert" note
  readonly copiedId = signal<string | null>(null);
  readonly userId = signal<string | null>(null);

  newName = '';
  newModules = new Set<HouseholdModule>(['finance', 'calendar', 'shopping']);
  inviteCode = '';

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  constructor(private store: HouseholdStore, private confirm: ConfirmService, supabase: Supabase, route: ActivatedRoute) {
    void supabase.userId().then((id) => this.userId.set(id));
    // An invitation link fills in the code: /households?code=ABCD1234
    this.inviteCode = route.snapshot.queryParamMap.get('code')?.trim().toUpperCase() ?? '';
    // ... and shows the join form even when the user already has a household
    if (this.inviteCode) this.addOpen.set(true);
    this.reload();
  }

  // One change at a time: the buttons are locked meanwhile, so a double tap does not run it twice
  // The buttons are disabled meanwhile, and the browser drops the focus of a disabled button: once the
  // change is done, the focus goes back to where it was (or to `focusAfter`), unless the user moved on.
  private async run(action: () => Promise<unknown>, focusAfter: Element | null | (() => Element | null) = document.activeElement): Promise<boolean> {
    // A rename saving in the background is not a double tap: wait for it instead of dropping this change,
    // and keep its error message (runBusy clears the message when it starts)
    let waited = false;
    if (this.renameSaving && this.waiting) return false; // a second tap while the first one waits
    while (this.renameSaving) {
      if (!waited) this.renameError = ''; // only renames that fail while this change waits count
      waited = this.waiting = true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (waited) this.waiting = false;
    const renameError = waited ? this.renameError : '';
    this.renameError = '';
    let done = false;
    await runBusy(this.busy, async () => {
      await action();
      done = true;
      await this.reload();
    }, this.errorText);
    if (renameError && !this.errorText()) this.errorText.set(renameError);
    this.refocus(typeof focusAfter === 'function' ? focusAfter : () => focusAfter);
    return done;
  }

  // Focuses the element after the next render, only if focus was lost (it sits on body)
  private refocus(target: () => Element | null | undefined) {
    afterNextRender(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const element = target();
      if (element instanceof HTMLElement && element.isConnected) element.focus();
    }, { injector: this.injector });
  }

  private byData(name: string, id: string) {
    return this.host.nativeElement.querySelector<HTMLElement>(`[data-${name}="${id}"]`);
  }

  async reload() {
    try {
      // Names still waiting to be saved stay shown instead of the older saved ones
      const pending = this.pendingNames;
      this.households.set((await this.store.list()).map((h) => (pending.has(h.id) ? { ...h, name: pending.get(h.id)! } : h)));
      // The names are a nice extra: without them the page still works
      this.members.set(await this.store.memberNames().catch(() => new Map()));
    } catch (error) {
      this.errorText.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  toggleNewModule(module: HouseholdModule) {
    if (!this.newModules.delete(module)) this.newModules.add(module);
  }

  async create() {
    if (!this.newName.trim()) {
      this.errorText.set('Bitte einen Namen eingeben');
      return;
    }
    if (await this.run(() => this.store.create(this.newName.trim(), [...this.newModules]))) {
      this.newName = '';
      this.addOpen.set(false);
    }
  }

  async join() {
    if (!this.inviteCode.trim()) return;
    if (await this.run(() => this.store.join(this.inviteCode))) {
      this.inviteCode = '';
      this.addOpen.set(false);
    }
  }

  async toggleModule(household: Household, module: HouseholdModule, box?: HTMLInputElement) {
    const on = household.modules.includes(module);
    // Switching off hides the shared content for every member, so ask first
    if (on && household.memberCount > 1) {
      const label = MODULES.find((m) => m.id === module)?.label ?? module;
      const ok = await this.confirm.ask(
        `${label} für „${household.name}“ ausschalten? Die gemeinsamen Einträge sind dann für alle Mitglieder ausgeblendet, bis jemand das Modul wieder einschaltet.`,
        'Ausschalten'
      );
      if (!ok) {
        if (box) box.checked = true; // the data did not change, so Angular would leave the box unticked
        return;
      }
    }
    const modules = on ? household.modules.filter((m) => m !== module) : [...household.modules, module];
    // The box is disabled while saving and may have lost focus to the dialog: it gets the focus back
    const saved = await this.run(() => this.store.update(household.id, { modules }), box ?? document.activeElement);
    if (box && !saved) box.checked = on; // not saved: show the state that still holds
  }

  // Shares an invitation with the phone's share sheet, otherwise copies it
  async shareCode(household: Household) {
    const link = `${location.origin}/households?code=${household.inviteCode}`;
    const text = `Komm in meinen Haushalt „${household.name}“ bei ForTwo: Einladungscode ${household.inviteCode}`;
    this.errorText.set('');
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'ForTwo', text, url: link });
        return;
      } catch (error) {
        if ((error as Error).name === 'AbortError') return; // closed the share sheet
      }
    }
    try {
      await navigator.clipboard.writeText(`${text}\n${link}`);
      this.copiedId.set(household.id);
      setTimeout(() => this.copiedId.set(null), 2000);
    } catch {
      this.errorText.set(`Kopieren ging nicht. Der Code lautet ${household.inviteCode}.`);
    }
  }

  async renewCode(household: Household) {
    const ok = await this.confirm.ask(
      `Neuen Einladungscode für „${household.name}“ erzeugen? Der bisherige Code ${household.inviteCode} funktioniert danach nicht mehr. Wer schon Mitglied ist, bleibt es.`,
      'Neuer Code'
    );
    if (ok) await this.run(() => this.store.renewInviteCode(household.id), () => this.byData('menu-button', household.id));
    else this.refocus(() => this.byData('menu-button', household.id));
  }

  startRename(household: Household) {
    this.editingName.set(household.id);
    afterNextRender(() => {
      const input = this.host.nativeElement.querySelector<HTMLInputElement>(`[data-rename="${household.id}"]`);
      // Set once: a reload while typing does not overwrite the field
      if (input) input.value = this.households().find((h) => h.id === household.id)?.name ?? household.name;
      input?.focus();
      input?.select();
    }, { injector: this.injector });
  }

  // Enter saves, Escape cancels (name null): focus goes straight back to the pencil (it stays enabled
  // while saving). A blur keeps the control the user went to. Renames are saved one after the other in
  // the order they were finished, so a newer name never gets overwritten by an older one.
  finishRename(household: Household, name: string | null, event?: FocusEvent) {
    if (this.editingName() !== household.id) return Promise.resolve(); // Enter already saved, the blur that follows does nothing
    this.editingName.set(null);
    if (!event) this.refocus(() => this.byData('rename-button', household.id));
    const trimmed = name?.trim();
    if (!trimmed || trimmed === household.name) return this.renames;
    // Shown at once (also over reloads until saved): reopening the field during the save starts from it
    const id = household.id;
    this.pendingNames.set(id, trimmed);
    this.households.update((list) => list.map((h) => (h.id === id ? { ...h, name: trimmed } : h)));
    const focusAfter = event ? (event.relatedTarget as Element | null) : () => this.byData('rename-button', id);
    this.renames = this.renames.then(async () => {
      while (this.busy()) await new Promise((resolve) => setTimeout(resolve, 50)); // another change is running
      // Not through run(): a queued save must not clear the error of the one before
      this.busy.set(true);
      this.renameSaving = true;
      try {
        await this.store.update(id, { name: trimmed });
      } catch (error) {
        this.errorText.set(errorMessage(error));
        this.renameError = this.errorText();
        if (this.pendingNames.get(id) === trimmed) this.pendingNames.delete(id); // back to the saved name
      } finally {
        if (this.pendingNames.get(id) === trimmed) this.pendingNames.delete(id);
      }
      await this.reload();
      this.renameSaving = false;
      this.busy.set(false);
      this.refocus(typeof focusAfter === 'function' ? focusAfter : () => focusAfter);
    });
    return this.renames;
  }
  private renames: Promise<void> = Promise.resolve();
  private readonly pendingNames = new Map<string, string>();
  private renameSaving = false;
  private waiting = false; // a change waits for a rename
  private renameError = ''; // the message of a failed rename, kept when a waiting change runs after it
  private leftIndex = 0;

  // Escape closes the ⋯ menu and gives focus back to its button
  closeMenu() {
    const id = this.menuId();
    if (!id) return;
    this.menuId.set(null);
    this.host.nativeElement.querySelector<HTMLElement>(`[data-menu-button="${id}"]`)?.focus();
  }

  openMenu(household: Household) {
    const open = this.menuId() !== household.id;
    this.menuId.set(open ? household.id : null);
    if (open) afterNextRender(() => this.host.nativeElement.querySelector<HTMLElement>(`[data-menu="${household.id}"] [role=menuitem]`)?.focus(), { injector: this.injector });
  }

  // Arrow keys move between the entries of the ⋯ menu
  menuKey(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=menuitem]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
  }

  // A tap outside closes the ⋯ menu
  onDocumentPointerDown(event: Event) {
    if (this.menuId() && !(event.target as Element | null)?.closest?.('[data-household-menu]')) this.menuId.set(null);
  }

  async remove(household: Household, member: HouseholdMember) {
    const keep = await this.confirm.choose(
      `${member.name} aus „${household.name}“ entfernen? Der Haushalt bekommt einen neuen Schlüssel und einen neuen Einladungscode, damit ${member.name} nichts Neues mehr lesen und nicht einfach wieder beitreten kann. Wo sollen die Termine, Finanzpläne und Einkaufslisten bleiben, die ${member.name} hier geteilt hat?`,
      [
        { label: 'Im Haushalt (sie gehören dann dir)', checked: true },
        { label: `Bei ${member.name}, als private Kopie`, checked: true },
      ],
      'Entfernen'
    );
    if (keep) await this.run(() => this.store.removeMember(household.id, member.id, { household: keep[0], member: keep[1] }));
  }

  async leave(household: Household) {
    this.leftIndex = this.households().findIndex((h) => h.id === household.id);
    if (household.memberCount === 1) {
      const ok = await this.confirm.ask(
        `Haushalt „${household.name}“ verlassen? Du bist das letzte Mitglied, der Haushalt wird gelöscht. Deine geteilten Finanzpläne, Termine und Einkaufslisten darin werden wieder privat.`,
        'Verlassen'
      );
      if (ok) await this.run(() => this.store.leave(household.id));
      this.refocusAfterLeave(household);
      return;
    }
    const keep = await this.confirm.choose(
      `Haushalt „${household.name}“ verlassen? Wo sollen die Termine, Finanzpläne und Einkaufslisten bleiben, die du hier geteilt hast?`,
      [
        { label: 'Im Haushalt (sie gehen an das Mitglied, das am längsten dabei ist)', checked: true },
        { label: 'Bei mir, als private Kopie', checked: true },
      ],
      'Verlassen'
    );
    if (keep) await this.run(() => this.store.leave(household.id, { household: keep[0], mine: keep[1] }));
    this.refocusAfterLeave(household);
  }

  // Back to ⋯, or after leaving (the card is gone) to the next household's ⋯ or the first visible control
  private refocusAfterLeave(household: Household) {
    // The pencil and ⋯ stay enabled while saving (a tap on them must not get lost), so they can take focus
    const visible = (e: Element) => e.getClientRects().length > 0;
    const first = (selector: string) => [...this.host.nativeElement.querySelectorAll(selector)].find(visible);
    const menus = () => [...this.host.nativeElement.querySelectorAll('[data-menu-button]')].filter(visible);
    // The household that took its place, or the one before when it was the last
    const neighbour = () => menus()[Math.min(this.leftIndex, menus().length - 1)];
    this.refocus(() => this.byData('menu-button', household.id) ?? neighbour() ?? first('[data-add-household]') ?? first('section input, section button') ?? null);
  }
}
