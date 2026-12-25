import { CalendarStore } from './calendar-store';
import { Supabase } from '../../services/supabase';
import { Vault } from '../crypto/vault';

// 2500 events in the range; like Supabase, one request returns at most 1000 of them
function row(i: number) {
  return {
    id: `e${String(i).padStart(4, '0')}`, title: `T${i}`, description: null, starts_at: '2026-11-01T09:00:00Z', ends_at: '2026-11-01T10:00:00Z',
    all_day: false, owner_id: 'me', household_id: null, category: null, series_id: null, recurrence: null, recurrence_until: null,
    reminder_minutes: null, birth_year: null, event_participants: [],
  };
}

class FakeSupabase {
  ranges: [number, number][] = [];
  rows = Array.from({ length: 2500 }, (_, i) => row(i));
  async userId() { return null; } // no encryption migration in this test
  client = {
    from: () => {
      const query = {
        select: () => query,
        lt: () => query,
        gte: () => query,
        order: () => query,
        range: async (from: number, to: number) => {
          this.ranges.push([from, to]);
          return { data: this.rows.slice(from, Math.min(to + 1, from + 1000)), error: null };
        },
      };
      return query;
    },
  };
}

const vault = { ready: async () => {}, decrypt: async (_m: string, text: string) => text } as unknown as Vault;

describe('CalendarStore.listRange', () => {
  it('loads all events of the range in pages, not only the first 1000', async () => {
    const supabase = new FakeSupabase();
    const store = new CalendarStore(supabase as unknown as Supabase, vault);
    const events = await store.listRange(new Date(2026, 10, 1), new Date(2026, 11, 1));
    expect(events.length).toBe(2500);
    expect(new Set(events.map((e) => e.id)).size).toBe(2500);
    expect(supabase.ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('stops after one request when the range has few events', async () => {
    const supabase = new FakeSupabase();
    supabase.rows = supabase.rows.slice(0, 3);
    const store = new CalendarStore(supabase as unknown as Supabase, vault);
    expect((await store.listRange(new Date(2026, 10, 1), new Date(2026, 11, 1))).length).toBe(3);
    expect(supabase.ranges).toEqual([[0, 999]]);
  });

  it('asks once more when a page is exactly full', async () => {
    const supabase = new FakeSupabase();
    supabase.rows = supabase.rows.slice(0, 1000);
    const store = new CalendarStore(supabase as unknown as Supabase, vault);
    expect((await store.listRange(new Date(2026, 10, 1), new Date(2026, 11, 1))).length).toBe(1000);
    expect(supabase.ranges).toEqual([[0, 999], [1000, 1999]]);
  });
});

// Records writes per table and answers reads with `rows`
class RecordingSupabase {
  writes: { table: string; op: string; value?: unknown; filters: string[] }[] = [];
  rows: unknown[] = [];
  async userId() { return 'me'; }
  client = {
    from: (table: string) => {
      const write = { table, op: 'select', value: undefined as unknown, filters: [] as string[] };
      const query: Record<string, unknown> = {
        select: () => query,
        lt: () => query,
        gte: () => query,
        order: () => query,
        range: async () => ({ data: this.rows, error: null }),
        update: (value: unknown) => (Object.assign(write, { op: 'update', value }), this.writes.push(write), query),
        delete: () => (Object.assign(write, { op: 'delete' }), this.writes.push(write), query),
        upsert: async (value: unknown) => (this.writes.push({ table, op: 'upsert', value, filters: [] }), { error: null }),
        eq: (column: string, value: string) => (write.filters.push(`${column}=${value}`), query),
        not: (column: string, _op: string, value: string) => (write.filters.push(`${column} not ${value}`), query),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve),
      };
      return query;
    },
  };
}

const plainVault = {
  ready: async () => {}, decrypt: async (_m: string, text: string) => text, encrypt: async (_m: string, _s: string, text: string) => text, personalScope: () => 'me', scopeFor: async (h: string | null) => h ?? 'me', knownScope: (h: string | null) => h ?? 'me',
} as unknown as Vault;

describe('CalendarStore reminders per person', () => {
  it('shows the own reminder of each user, none when not taking part', async () => {
    const supabase = new RecordingSupabase();
    supabase.rows = [
      { ...row(1), household_id: 'h1', reminder_minutes: 60, event_participants: [{ user_id: 'me', reminder_minutes: 1440 }, { user_id: 'partner', reminder_minutes: 60 }] },
      { ...row(2), household_id: 'h1', reminder_minutes: 60, event_participants: [{ user_id: 'partner', reminder_minutes: 60 }] },
      { ...row(3), reminder_minutes: 15, event_participants: [{ user_id: 'me', reminder_minutes: null }] },
    ];
    const store = new CalendarStore(supabase as unknown as Supabase, plainVault);
    const events = await store.listRange(new Date(2026, 10, 1), new Date(2026, 11, 1));
    expect(events.map((e) => e.reminderMinutes)).toEqual([1440, null, null]);
  });

  it('saves the reminder only for the user, not on the event for everyone', async () => {
    const supabase = new RecordingSupabase();
    const store = new CalendarStore(supabase as unknown as Supabase, plainVault);
    await store.update('e1', {
      title: 'Zahnarzt', description: null, locked: false, start: new Date(2026, 10, 3, 9), end: new Date(2026, 10, 3, 10), allDay: false,
      householdId: 'h1', category: null, seriesId: null, recurrence: null, recurrenceUntil: null, reminderMinutes: 1440, birthYear: null,
      participants: ['me', 'partner', 'new'],
    });
    const [event, reminder, , added] = supabase.writes;
    expect(event.table).toBe('calendar_events');
    expect(event.value).not.toHaveProperty('reminder_minutes');
    expect(reminder).toEqual({ table: 'event_participants', op: 'update', value: { reminder_minutes: 1440 }, filters: ['event_id=e1', 'user_id=me'] });
    // People added now start with the creator's reminder; those already there keep theirs (ignoreDuplicates)
    expect(added).toMatchObject({ table: 'event_participants', op: 'upsert', value: [{ event_id: 'e1', user_id: 'partner', reminder_minutes: 1440 }, { event_id: 'e1', user_id: 'new', reminder_minutes: 1440 }] });
  });
});
