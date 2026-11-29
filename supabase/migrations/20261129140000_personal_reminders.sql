-- Kalender: Erinnerung pro Person. Bisher galt die Erinnerung eines geteilten Termins für alle
-- Teilnehmenden: wählte eine Person «1 Tag vorher», galt das auch für die andere.
-- Neu hat jede teilnehmende Person ihre eigene Erinnerung in event_participants.reminder_minutes.
-- calendar_events.reminder_minutes ist nur noch der Vorschlag beim Erstellen: alle, die dann
-- teilnehmen, bekommen ihn; danach ändert jede Person nur ihre eigene.
-- Bestehende Termine: alle Teilnehmenden behalten die bisherige Erinnerung des Termins.
-- Voraussetzung: 20261129100000_replace_calendar_events.sql ist ausgeführt.
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen, bevor die neue App-Version live geht.

alter table public.event_participants
    add column if not exists reminder_minutes integer check (reminder_minutes between -1440 and 40320);

update public.event_participants p
set reminder_minutes = e.reminder_minutes
from public.calendar_events e
where e.id = p.event_id and e.reminder_minutes is not null and p.reminder_minutes is null;

create index if not exists event_participants_reminder_idx
    on public.event_participants (event_id) where reminder_minutes is not null;

-- Die eigene Erinnerung darf jede teilnehmende Person ändern, sonst nichts an der Zeile
grant update (reminder_minutes) on public.event_participants to authenticated;

drop policy if exists "Eigene Erinnerung ändern" on public.event_participants;
create policy "Eigene Erinnerung ändern" on public.event_participants
    for update to authenticated
    using (user_id = auth.uid())
    with check (user_id = auth.uid());

-- Die Besitzer:in nimmt immer teil; beim Erstellen mit der Erinnerung des Termins
create or replace function public.sync_event_owner_participant()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if tg_op = 'UPDATE' and new.household_id is distinct from old.household_id then
        delete from public.event_participants where event_id = new.id and user_id <> new.owner_id;
    end if;
    insert into public.event_participants (event_id, user_id, reminder_minutes)
    values (new.id, new.owner_id, case when tg_op = 'INSERT' then new.reminder_minutes end)
    on conflict do nothing;
    return null;
end;
$$;

-- Ersetzen (Serie ab hier ändern, ein Termin einer Serie): die anderen Teilnehmenden behalten
-- ihre eigene Erinnerung, die Person, die speichert, bekommt die gewählte.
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
    kept jsonb;
begin
    -- Eigene Erinnerungen der anderen, vom ersten ersetzten Termin (auch "keine" bleibt so)
    select coalesce(jsonb_object_agg(k.user_id, k.reminder_minutes), '{}'::jsonb) into kept
    from (
        select distinct on (p.user_id) p.user_id, p.reminder_minutes
        from public.event_participants p
        join public.calendar_events e on e.id = p.event_id
        where p.user_id <> auth.uid()
          and ((remove_series is not null and e.series_id = remove_series and e.starts_at >= remove_from)
               or (remove_series is null and e.id = remove_id))
        order by p.user_id, e.starts_at
    ) k;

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
        insert into public.event_participants (event_id, user_id, reminder_minutes)
        select new_id, p::uuid,
               case when kept ? p then (kept ->> p)::integer else (event ->> 'reminder_minutes')::integer end
        from jsonb_array_elements_text(coalesce(event -> 'participants', '[]'::jsonb)) p
        on conflict do nothing;

        created := created + 1;
    end loop;
    return created;
end;
$$;

revoke execute on function public.replace_calendar_events(uuid, uuid, timestamptz, jsonb) from public, anon;
grant execute on function public.replace_calendar_events(uuid, uuid, timestamptz, jsonb) to authenticated;

-- Fällige Erinnerungen: jede teilnehmende Person mit ihrer eigenen Erinnerung. Private Termine
-- erinnern nur die Besitzer:in, geteilte nur Teilnehmende, die noch Mitglied sind (und nur,
-- wenn der Haushalt das Modul Kalender nutzt), jeweils nur mit mindestens einem Gerät.
create or replace function public.due_reminders()
returns table (event_id uuid, user_id uuid, title text, starts_at timestamptz, all_day boolean, remind_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    with due as (
        select e.id, e.title, e.starts_at, e.all_day, e.owner_id, e.household_id, p.user_id as recipient,
               e.starts_at - make_interval(mins => p.reminder_minutes) as remind_at
        from public.calendar_events e
        join public.event_participants p on p.event_id = e.id and p.reminder_minutes is not null
        where e.starts_at between now() - interval '1 day 15 minutes' and now() + interval '28 days 1 minute'
    )
    select d.id, d.recipient, d.title, d.starts_at, d.all_day, d.remind_at
    from due d
    where ((d.household_id is null and d.recipient = d.owner_id)
           or exists (
               select 1 from public.households h
               join public.household_members m on m.household_id = h.id
               where h.id = d.household_id and 'calendar' = any (h.modules) and m.user_id = d.recipient
           ))
      and d.remind_at <= now() and d.remind_at > now() - interval '15 minutes'
      and exists (select 1 from public.push_subscriptions s where s.user_id = d.recipient)
      and not exists (
          select 1 from public.reminder_deliveries x
          where x.event_id = d.id and x.user_id = d.recipient and x.remind_at = d.remind_at
      );
$$;

revoke execute on function public.due_reminders() from public, anon, authenticated;
grant execute on function public.due_reminders() to service_role;
