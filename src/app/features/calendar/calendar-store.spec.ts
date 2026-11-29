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
