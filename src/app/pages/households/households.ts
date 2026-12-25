import { Component, signal } from '@angular/core';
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
})
export class Households {
  readonly modules = MODULES;
  readonly households = signal<Household[]>([]);
  readonly loading = signal(true);
  readonly errorText = signal('');
  readonly busy = signal(false);
  readonly members = signal(new Map<string, HouseholdMember[]>());
  // Household whose code was just copied or shared, for the short "Kopiert" note
  readonly copiedId = signal<string | null>(null);
  readonly userId = signal<string | null>(null);

  newName = '';
  newModules = new Set<HouseholdModule>(['finance', 'calendar', 'shopping']);
  inviteCode = '';

  constructor(private store: HouseholdStore, private confirm: ConfirmService, supabase: Supabase, route: ActivatedRoute) {
    void supabase.userId().then((id) => this.userId.set(id));
    // An invitation link fills in the code: /households?code=ABCD1234
    this.inviteCode = route.snapshot.queryParamMap.get('code')?.trim().toUpperCase() ?? '';
    this.reload();
  }

  // One change at a time: the buttons are locked meanwhile, so a double tap does not run it twice
  private run(action: () => Promise<unknown>) {
    return runBusy(this.busy, async () => {
      await action();
      await this.reload();
    }, this.errorText);
  }

  async reload() {
    try {
      this.households.set(await this.store.list());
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
    await this.run(() => this.store.create(this.newName.trim(), [...this.newModules]));
    if (!this.errorText()) this.newName = '';
  }

  async join() {
    if (!this.inviteCode.trim()) return;
    await this.run(() => this.store.join(this.inviteCode));
    if (!this.errorText()) this.inviteCode = '';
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
    await this.run(() => this.store.update(household.id, { modules }));
    if (box && this.errorText()) box.checked = on; // not saved: show the state that still holds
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
    if (ok) await this.run(() => this.store.renewInviteCode(household.id));
  }

  async rename(household: Household, name: string) {
    if (!name.trim() || name.trim() === household.name) return;
    await this.run(() => this.store.update(household.id, { name: name.trim() }));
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
    if (household.memberCount === 1) {
      const ok = await this.confirm.ask(
        `Haushalt „${household.name}“ verlassen? Du bist das letzte Mitglied, der Haushalt wird gelöscht. Deine geteilten Finanzpläne, Termine und Einkaufslisten darin werden wieder privat.`,
        'Verlassen'
      );
      if (ok) await this.run(() => this.store.leave(household.id));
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
  }
}
