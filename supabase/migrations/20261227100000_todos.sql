-- Kalender: Todos. Ein Todo hakt man ab, ein Termin passiert zu einer Zeit.
-- Todos sind privat oder gehören zu einem Haushalt mit Modul Kalender; im Haushalt dürfen alle
-- Mitglieder sie bearbeiten und abhaken. Titel und Notiz sind verschlüsselt wie bei den Terminen
-- (Schlüssel des Moduls Kalender), Datum, Zuweisung und Erledigt-Status nicht.
-- Erledigte Todos werden nach 2 Jahren gelöscht (pg_cron).
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen, bevor die neue App-Version live geht.
-- Danach die Edge Function send-reminders neu deployen (und "Verify JWT" wieder ausschalten),
-- damit auch Todos erinnern.

create table if not exists public.todos (
    id uuid primary key default gen_random_uuid(),
    title text not null check (length(trim(title)) > 0),
    note text,
    due_at timestamptz,                    -- null = "Irgendwann"; ganztägig = Mitternacht des Tages
    all_day boolean not null default true, -- false = mit Uhrzeit
    owner_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
    household_id uuid references public.households (id) on delete cascade, -- null = privat
    assignee_id uuid references auth.users (id) on delete set null,        -- null = egal wer
    alternate boolean not null default false, -- wiederkehrend: abwechselnd unter den Mitgliedern
    recurrence text check (recurrence in ('daily', 'weekly', 'biweekly', 'monthly', 'yearly')),
    reminder_minutes integer check (reminder_minutes between -1440 and 40320),
    done_at timestamptz,
    done_by uuid references auth.users (id) on delete set null,
    follows_id uuid references public.todos (id) on delete set null, -- das erledigte Todo, aus dem dieses entstand
    created_at timestamptz not null default now(),
    check (recurrence is null or due_at is not null)
);

create index if not exists todos_open_idx on public.todos (due_at) where done_at is null;
create index if not exists todos_due_idx on public.todos (due_at);
create index if not exists todos_owner_idx on public.todos (owner_id);
create index if not exists todos_household_idx on public.todos (household_id);
create index if not exists todos_follows_idx on public.todos (follows_id);

alter table public.todos enable row level security;

drop policy if exists "Todos sehen" on public.todos;
create policy "Todos sehen" on public.todos
    for select to authenticated
    using ((household_id is null and owner_id = auth.uid()) or (household_id is not null and public.is_household_member(household_id)));

drop policy if exists "Todos erstellen" on public.todos;
create policy "Todos erstellen" on public.todos
    for insert to authenticated
    with check (owner_id = auth.uid() and (household_id is null or public.is_household_member(household_id)));

drop policy if exists "Todos ändern" on public.todos;
create policy "Todos ändern" on public.todos
    for update to authenticated
    using ((household_id is null and owner_id = auth.uid()) or (household_id is not null and public.is_household_member(household_id)))
    with check (
        (household_id is null and owner_id = auth.uid())
        or (household_id is not null and public.is_household_member(household_id))
    );

drop policy if exists "Todos löschen" on public.todos;
create policy "Todos löschen" on public.todos
    for delete to authenticated
    using ((household_id is null and owner_id = auth.uid()) or (household_id is not null and public.is_household_member(household_id)));

-- Wer ein Todo erstellt hat, bleibt fest
revoke update on public.todos from anon, authenticated;
grant update (title, note, due_at, all_day, household_id, assignee_id, alternate, recurrence, reminder_minutes, done_at, done_by)
    on public.todos to authenticated;

-- Zugewiesen werden kann nur ein Mitglied des Haushalts (bei privaten Todos niemand);
-- nur wer das Todo erstellt hat, macht es privat oder schiebt es in einen anderen Haushalt
create or replace function public.check_todo()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if tg_op = 'UPDATE' and new.household_id is distinct from old.household_id and old.owner_id <> auth.uid() then
        raise exception 'Nur wer das Todo erstellt hat, kann es verschieben oder privat machen';
    end if;
    if new.household_id is null then
        new.assignee_id := null;
        new.alternate := false;
    elsif new.assignee_id is not null and not exists (
        select 1 from public.household_members m where m.household_id = new.household_id and m.user_id = new.assignee_id
    ) then
        raise exception 'Zugewiesen werden kann nur ein Mitglied des Haushalts';
    end if;
    return new;
end;
$$;

drop trigger if exists todos_check on public.todos;
create trigger todos_check
    before insert or update on public.todos
    for each row execute function public.check_todo();

-- Abhaken oder wieder öffnen, in einem Schritt mit der nächsten Wiederholung.
-- Wiederkehrende Todos: beim Abhaken entsteht das nächste (gleicher verschlüsselter Titel), fällig
-- an next_due, bei "abwechselnd" für next_assignee. Wieder öffnen löscht dieses nächste wieder,
-- solange es noch offen ist.
create or replace function public.set_todo_done(target uuid, done boolean, next_due timestamptz default null, next_assignee uuid default null)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
    t public.todos;
begin
    select * into t from public.todos where id = target for update;
    if not found then
        raise exception 'Todo nicht gefunden';
    end if;

    if done then
        if t.done_at is not null then
            return; -- schon erledigt, z.B. gleichzeitig von der anderen Person
        end if;
        update public.todos set done_at = now(), done_by = auth.uid() where id = target;
        if t.recurrence is not null and next_due is not null
           and not exists (select 1 from public.todos f where f.follows_id = target) then
            insert into public.todos (title, note, due_at, all_day, household_id, assignee_id, alternate, recurrence, reminder_minutes, follows_id)
            values (t.title, t.note, next_due, t.all_day, t.household_id,
                    case when t.alternate then coalesce(next_assignee, t.assignee_id) else t.assignee_id end,
                    t.alternate, t.recurrence, t.reminder_minutes, target);
        end if;
    else
        update public.todos set done_at = null, done_by = null where id = target;
        delete from public.todos where follows_id = target and done_at is null;
    end if;
end;
$$;

revoke execute on function public.set_todo_done(uuid, boolean, timestamptz, uuid) from public, anon;
grant execute on function public.set_todo_done(uuid, boolean, timestamptz, uuid) to authenticated;

-- Texte nach einem Schlüsselwechsel (jemand hat den Haushalt verlassen) neu verschlüsselt speichern
create or replace function public.set_todo_texts(items jsonb)
returns integer
language sql
security invoker
set search_path = ''
as $$
    with changed as (
        update public.todos t
        set title = i.title, note = i.note
        from jsonb_to_recordset(items) as i (id uuid, title text, note text)
        where t.id = i.id
        returning 1
    )
    select count(*)::integer from changed;
$$;

revoke execute on function public.set_todo_texts(jsonb) from public, anon;
grant execute on function public.set_todo_texts(jsonb) to authenticated;

-- Wer einen Haushalt verlässt (oder entfernt wird): die Todos bleiben beim Haushalt. Erstellt hat
-- sie danach das am längsten dabei seiende Mitglied; was der Person zugewiesen war, ist wieder
-- "egal wer".
create or replace function public.todos_on_member_leave()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    heir uuid;
begin
    select m.user_id into heir from public.household_members m
    where m.household_id = old.household_id and m.user_id <> old.user_id
    order by m.joined_at limit 1;

    update public.todos set assignee_id = null
    where household_id = old.household_id and assignee_id = old.user_id;

    if heir is not null then
        update public.todos set owner_id = heir
        where household_id = old.household_id and owner_id = old.user_id;
    end if;
    return old;
end;
$$;

revoke all on function public.todos_on_member_leave() from public, anon, authenticated;

drop trigger if exists todos_on_member_leave on public.household_members;
create trigger todos_on_member_leave
    after delete on public.household_members
    for each row execute function public.todos_on_member_leave();

-- Konto gelöscht: Haushalts-Todos gehen vorher an ein anderes Mitglied, damit sie nicht mitgelöscht werden
create or replace function public.handover_todos_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.todos t set owner_id = h.heir
    from (
        select m.household_id, (array_agg(m.user_id order by m.joined_at))[1] as heir
        from public.household_members m
        where m.user_id <> old.id
        group by m.household_id
    ) h
    where t.owner_id = old.id and t.household_id = h.household_id;
    return old;
end;
$$;

revoke all on function public.handover_todos_on_user_delete() from public, anon, authenticated;

drop trigger if exists handover_todos_on_user_delete on auth.users;
create trigger handover_todos_on_user_delete
    before delete on auth.users
    for each row execute function public.handover_todos_on_user_delete();

-- Zweiter Anmeldeschritt wie bei allen anderen Tabellen mit Nutzerdaten (20261130100000)
do $$
begin
    if to_regprocedure('public.second_step_ok()') is not null then
        drop policy if exists "Zweiter Anmeldeschritt" on public.todos;
        create policy "Zweiter Anmeldeschritt" on public.todos as restrictive for all to authenticated
            using ((select public.second_step_ok())) with check ((select public.second_step_ok()));
    end if;
end;
$$;

-- ---- Erinnerungen ----

create table if not exists public.todo_reminder_deliveries (
    todo_id uuid not null references public.todos (id) on delete cascade,
    user_id uuid not null references auth.users (id) on delete cascade,
    remind_at timestamptz not null,
    sent_at timestamptz not null default now(),
    primary key (todo_id, user_id, remind_at)
);

alter table public.todo_reminder_deliveries enable row level security; -- nur der Server

create index if not exists todos_reminder_idx on public.todos (due_at) where reminder_minutes is not null and done_at is null;

-- Fällige Erinnerungen offener Todos: an die zugewiesene Person, sonst bei privaten Todos an die
-- Besitzer:in und bei geteilten an alle Mitglieder (wenn der Haushalt das Modul Kalender nutzt),
-- jeweils nur mit mindestens einem Gerät.
create or replace function public.due_todo_reminders()
returns table (todo_id uuid, user_id uuid, title text, due_at timestamptz, all_day boolean, remind_at timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
    with due as (
        select t.id, t.title, t.due_at, t.all_day, t.owner_id, t.household_id, t.assignee_id,
               t.due_at - make_interval(mins => t.reminder_minutes) as remind_at
        from public.todos t
        where t.reminder_minutes is not null and t.done_at is null
          and t.due_at between now() - interval '1 day 15 minutes' and now() + interval '28 days 1 minute'
    ),
    recipients as (
        select d.*, d.owner_id as recipient from due d where d.household_id is null
        union all
        select d.*, m.user_id from due d
        join public.households h on h.id = d.household_id and 'calendar' = any (h.modules)
        join public.household_members m on m.household_id = h.id
        where d.assignee_id is null or d.assignee_id = m.user_id
    )
    select r.id, r.recipient, r.title, r.due_at, r.all_day, r.remind_at
    from recipients r
    where r.remind_at <= now() and r.remind_at > now() - interval '15 minutes'
      and exists (select 1 from public.push_subscriptions s where s.user_id = r.recipient)
      and not exists (
          select 1 from public.todo_reminder_deliveries x
          where x.todo_id = r.id and x.user_id = r.recipient and x.remind_at = r.remind_at
      );
$$;

revoke execute on function public.due_todo_reminders() from public, anon, authenticated;
grant execute on function public.due_todo_reminders() to service_role;

-- ---- Aufräumen ----

create or replace function public.purge_old_todos()
returns void
language sql
security definer
set search_path = ''
as $$
    delete from public.todos where done_at < now() - interval '2 years';
    delete from public.todo_reminder_deliveries where sent_at < now() - interval '3 days';
$$;

revoke execute on function public.purge_old_todos() from public, anon, authenticated;

do $$
begin
    create extension if not exists pg_cron;
    perform cron.schedule('purge-old-todos', '15 3 * * *', 'select public.purge_old_todos()');
exception when others then
    raise notice 'pg_cron nicht verfügbar (%), alte Todos werden nicht automatisch gelöscht', sqlerrm;
end;
$$;
