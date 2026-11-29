-- Kalender: einen Termin oder eine Serie in einem Schritt ersetzen.
-- Bisher löschte die App zuerst die alten Termine und legte danach die neuen an. Scheiterte das
-- Anlegen (Netz weg, Schlüssel fehlt), waren die Termine verloren. Diese Funktion macht beides
-- in einer Transaktion: klappt das Anlegen nicht, bleibt auch das Löschen aus.
-- Sie läuft mit den Rechten der aufrufenden Person (security invoker), RLS gilt wie bisher.
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen.

create or replace function public.replace_calendar_events(
    remove_id uuid,          -- einzelner Termin, der ersetzt wird (oder null)
    remove_series uuid,      -- Serie, deren Termine ab remove_from ersetzt werden (oder null)
    remove_from timestamptz,
    events jsonb             -- neue Termine wie die Tabellenspalten, dazu participants: [user_id, …]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
    event jsonb;
    new_id uuid;
    created integer := 0;
begin
    if remove_series is not null then
        delete from public.calendar_events where series_id = remove_series and starts_at >= remove_from;
    elsif remove_id is not null then
        delete from public.calendar_events where id = remove_id;
    end if;

    for event in select value from jsonb_array_elements(coalesce(events, '[]'::jsonb)) loop
        insert into public.calendar_events (
            title, description, starts_at, ends_at, all_day, household_id, category,
            series_id, recurrence, recurrence_until, reminder_minutes, birth_year
        )
        select r.title, r.description, r.starts_at, r.ends_at, r.all_day, r.household_id, r.category,
               r.series_id, r.recurrence, r.recurrence_until, r.reminder_minutes, r.birth_year
        from jsonb_populate_record(null::public.calendar_events, event) r
        returning id into new_id;

        -- Die Besitzer:in trägt der Trigger ein, hier kommen die übrigen Teilnehmenden dazu
        insert into public.event_participants (event_id, user_id)
        select new_id, p::uuid from jsonb_array_elements_text(coalesce(event -> 'participants', '[]'::jsonb)) p
        on conflict do nothing;

        created := created + 1;
    end loop;
    return created;
end;
$$;

revoke execute on function public.replace_calendar_events(uuid, uuid, timestamptz, jsonb) from public, anon;
grant execute on function public.replace_calendar_events(uuid, uuid, timestamptz, jsonb) to authenticated;
