import { Injectable } from '@angular/core';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';
import { Recurrence } from '../calendar/calendar-layout';
import { Todo, TodoInput } from './todo';

interface TodoRow {
  id: string;
  title: string;
  note: string | null;
  due_at: string | null;
  all_day: boolean;
  owner_id: string;
  household_id: string | null;
  assignee_id: string | null;
  alternate: boolean;
  recurrence: Recurrence | null;
  reminder_minutes: number | null;
  done_at: string | null;
  done_by: string | null;
}

const COLUMNS = 'id, title, note, due_at, all_day, owner_id, household_id, assignee_id, alternate, recurrence, reminder_minutes, done_at, done_by';
const LOCKED_TITLE = '🔒 Verschlüsselt';
const PAGE_SIZE = 1000;
const MIGRATE_CHUNK = 200;

// Title and note are encrypted with the calendar key of the household (or the personal key),
// like the events; dates, who does it and whether it is done stay readable for the server
async function toTodo(row: TodoRow, vault: Vault): Promise<Todo> {
  const title = await vault.decrypt('calendar', row.title);
  const note = row.note === null ? null : await vault.decrypt('calendar', row.note);
  return {
    id: row.id,
    title: title ?? LOCKED_TITLE,
    note: title === null ? null : note,
    locked: title === null,
    due: row.due_at ? new Date(row.due_at) : null,
    allDay: row.all_day,
    ownerId: row.owner_id,
    householdId: row.household_id,
    assigneeId: row.assignee_id,
    alternate: row.alternate,
    recurrence: row.recurrence,
    reminderMinutes: row.reminder_minutes,
    doneAt: row.done_at ? new Date(row.done_at) : null,
    doneBy: row.done_by,
  };
}

async function toRow(input: TodoInput, vault: Vault) {
  const scope = await vault.scopeFor(input.householdId);
  return {
    title: await vault.encrypt('calendar', scope, input.title),
    note: input.note === null ? null : await vault.encrypt('calendar', scope, input.note),
    due_at: input.due ? input.due.toISOString() : null,
    all_day: input.allDay,
    household_id: input.householdId,
    assignee_id: input.householdId ? input.assigneeId : null,
    alternate: input.householdId ? input.alternate : false,
    recurrence: input.due ? input.recurrence : null,
    reminder_minutes: input.due ? input.reminderMinutes : null,
  };
}

// Todos live in Supabase; RLS returns private todos and those of the user's households
@Injectable({
  providedIn: 'root'
})
export class TodoStore {
  private migration: { key: string; done: Promise<void> } | null = null;

  constructor(private supabase: Supabase, private vault: Vault) {}

  // All open todos (the overdue and undated ones show up whatever page is shown), the done ones
  // due in the range, and undated ones done since `doneSince` (they stay ticked for the day)
  async list(from: Date, to: Date, doneSince: Date): Promise<Todo[]> {
    await this.vault.ready();
    void this.encryptOnce();
    const q = (d: Date) => `"${d.toISOString()}"`;
    const rows: TodoRow[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await this.supabase.client
        .from('todos')
        .select(COLUMNS)
        .or(`done_at.is.null,and(due_at.gte.${q(from)},due_at.lt.${q(to)}),and(due_at.is.null,done_at.gte.${q(doneSince)})`)
        .order('id')
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw error;
      rows.push(...(data as TodoRow[]));
      if (data.length < PAGE_SIZE) break;
    }
    return Promise.all(rows.map((row) => toTodo(row, this.vault)));
  }

  async create(input: TodoInput): Promise<void> {
    await this.vault.ready(true);
    const { error } = await this.supabase.client.from('todos').insert(await toRow(input, this.vault));
    if (error) throw error;
  }

  async update(id: string, input: TodoInput): Promise<void> {
    await this.vault.ready(true);
    const { error } = await this.supabase.client.from('todos').update(await toRow(input, this.vault)).eq('id', id);
    if (error) throw error;
  }

  // Ticks or unticks; a repeating todo gets its next one at `nextDue` in the same step
  async setDone(id: string, done: boolean, next: { due: Date | null; assigneeId: string | null } = { due: null, assigneeId: null }): Promise<void> {
    const { error } = await this.supabase.client.rpc('set_todo_done', {
      target: id,
      done,
      next_due: next.due ? next.due.toISOString() : null,
      next_assignee: next.assigneeId,
    });
    if (error) throw error;
  }

  async delete(id: string): Promise<void> {
    const { error } = await this.supabase.client.from('todos').delete().eq('id', id);
    if (error) throw error;
  }

  // Once per login and app start, and again when new keys arrived
  private encryptOnce(): Promise<void> {
    return (async () => {
      const userId = await this.supabase.userId();
      if (!userId) return;
      const key = `${userId}|${this.vault.keysVersion()}`;
      if (this.migration?.key !== key) {
        const migration = {
          key,
          done: this.encryptExisting(userId).catch((error) => {
            console.error('Todos verschlüsseln fehlgeschlagen', error);
            if (this.migration === migration) this.migration = null;
          }),
        };
        this.migration = migration;
      }
      await this.migration.done;
    })();
  }

  // Todos of a household saved with an older key (before someone left or was removed) move to the
  // current one, so whoever left cannot read the new ones
  private async encryptExisting(userId: string): Promise<void> {
    const { data: memberships, error } = await this.supabase.client.from('household_members').select('household_id').eq('user_id', userId);
    if (error) throw error;
    const scopes = [null, ...(memberships ?? []).map((m) => m.household_id as string)]
      .map((household) => ({ scope: this.vault.knownScope(household), household }))
      .filter((s): s is { scope: string; household: string | null } => s.scope !== null);
    for (const { scope, household } of scopes) {
      let query = this.supabase.client.from('todos').select('id, title, note').not('title', 'like', `e1:${scope}:%`).limit(PAGE_SIZE);
      query = household ? query.eq('household_id', household) : query.is('household_id', null).eq('owner_id', userId);
      const { data, error: listError } = await query;
      if (listError) throw listError;
      const items = [];
      for (const row of data as { id: string; title: string; note: string | null }[]) {
        const title = await this.vault.decrypt('calendar', row.title);
        const note = row.note === null ? null : await this.vault.decrypt('calendar', row.note);
        if (title === null || (row.note !== null && note === null)) continue; // key missing
        items.push({
          id: row.id,
          title: await this.vault.encrypt('calendar', scope, title),
          note: note === null ? null : await this.vault.encrypt('calendar', scope, note),
        });
      }
      for (let i = 0; i < items.length; i += MIGRATE_CHUNK) {
        const { error: saveError } = await this.supabase.client.rpc('set_todo_texts', { items: items.slice(i, i + MIGRATE_CHUNK) });
        if (saveError) throw saveError;
      }
    }
  }
}
