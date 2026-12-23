-- Mitglieder aus einem Haushalt entfernen, mit neuem Haushaltsschlüssel.
--
-- Bisher hatte jeder Haushalt genau einen Schlüsselbereich (encryption_scopes.id = Haushalts-id).
-- Wer einmal Mitglied war, kennt diesen Schlüssel für immer. Neu kann ein Haushalt mehrere
-- Bereiche haben: alte bleiben zum Lesen, nur einer ist aktuell (retired_at is null) und wird
-- für Neues verwendet. Sobald jemand den Haushalt verlässt, entfernt wird oder sein Konto löscht,
-- wird der aktuelle Bereich stillgelegt. Die App des nächsten Mitglieds legt dann einen neuen
-- Bereich mit neuer id an und verschliesst ihn für alle verbliebenen Mitglieder (wie bisher beim
-- ersten Mitglied eines Haushalts). Was danach gespeichert wird, kann die Person nicht mehr lesen.
--
-- Beim Entfernen und beim Verlassen wird gefragt, wo die geteilten Termine, Finanzpläne und
-- Einkaufslisten der Person bleiben: im Haushalt, bei der Person (als private Kopie) oder bei
-- beiden. Beim Entfernen wird der Einladungscode erneuert, damit die Person nicht mit dem alten
-- Code wieder beitreten kann.
--
-- Voraussetzung: alle früheren Migrationen sind ausgeführt.
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen, bevor die neue App-Version live geht.

-- 1. Mehrere Bereiche pro Haushalt, höchstens einer aktuell
do $$
declare
    name text;
begin
    for name in
        select c.conname from pg_constraint c
        where c.conrelid = 'public.encryption_scopes'::regclass and c.contype = 'c'
          and pg_get_constraintdef(c.oid) like '%household_id = id%'
    loop
        execute format('alter table public.encryption_scopes drop constraint %I', name);
    end loop;
end;
$$;

alter table public.encryption_scopes add column if not exists retired_at timestamptz;

create unique index if not exists encryption_scopes_current_idx
    on public.encryption_scopes (household_id)
    where household_id is not null and retired_at is null;

-- 2. Bereich anlegen: Haushaltsbereiche dürfen eine eigene id haben. Gibt false zurück, wenn ein
--    anderes Mitglied schon einen aktuellen Bereich für den Haushalt angelegt hat.
create or replace function public.create_encryption_scope(scope uuid, household uuid, sealed text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;
    if household is not null and not public.is_household_member(household) then
        raise exception 'Kein Mitglied dieses Haushalts';
    end if;

    -- Ohne Ziel: greift sowohl bei gleicher id als auch bei einem schon vorhandenen aktuellen Bereich
    insert into public.encryption_scopes (id, household_id, created_by)
    values (scope, household, auth.uid())
    on conflict do nothing;
    if not found then
        return false;
    end if;

    insert into public.scope_keys (scope_id, user_id, sealed_key) values (scope, auth.uid(), sealed);
    return true;
end;
$$;

-- 3. Aktuellen Bereich eines Haushalts stilllegen (nur intern)
create or replace function public.retire_household_scope(target uuid)
returns void
language sql
security definer
set search_path = ''
as $$
    update public.encryption_scopes set retired_at = now()
    where household_id = target and retired_at is null;
$$;

revoke execute on function public.retire_household_scope(uuid) from public, anon, authenticated;

-- 4. Geteilte Einträge einer Person, die den Haushalt verlässt oder entfernt wird (nur intern).
--    keep_household: Termine, Finanzpläne und Einkaufslisten bleiben im Haushalt und gehen an heir.
--    keep_member: die Person bekommt eine private Kopie (bei beidem: beide haben sie).
--    Die Kopien sind noch mit dem alten Haushaltsschlüssel verschlüsselt, den die Person hat;
--    ihre App verschlüsselt sie beim nächsten Öffnen mit ihrem persönlichen Schlüssel neu.
create or replace function public.move_out_entries(target uuid, member uuid, heir uuid, keep_household boolean, keep_member boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if not keep_household and not keep_member then
        raise exception 'Die Einträge müssen im Haushalt oder bei der Person bleiben';
    end if;
    if keep_household and heir is null then
        raise exception 'Niemand im Haushalt kann die Einträge übernehmen';
    end if;

    -- Stand vor den Änderungen festhalten, die Kopien entstehen daraus
    drop table if exists pg_temp.mo_events, pg_temp.mo_series, pg_temp.mo_plans, pg_temp.mo_months, pg_temp.mo_lists, pg_temp.mo_items;
    create temp table mo_events on commit drop as
        select e.*, gen_random_uuid() as new_id from public.calendar_events e where e.household_id = target and e.owner_id = member;
    create temp table mo_series on commit drop as
        select series_id, gen_random_uuid() as new_id
        from (select distinct series_id from pg_temp.mo_events where series_id is not null) s;
    create temp table mo_plans on commit drop as
        select p.*, gen_random_uuid() as new_id from public.finance_plans p where p.household_id = target and p.owner_id = member;
    create temp table mo_lists on commit drop as
        select l.*, gen_random_uuid() as new_id from public.shopping_lists l where l.household_id = target and l.owner_id = member;
    create temp table mo_months on commit drop as
        select m.* from public.month_budgets m where m.plan_id in (select id from pg_temp.mo_plans);
    create temp table mo_items on commit drop as
        select i.* from public.shopping_items i where i.list_id in (select id from pg_temp.mo_lists);

    if keep_household then
        -- Ein gleicher Import-Schlüssel bei der neuen Besitzer:in würde kollidieren: dann ohne
        update public.calendar_events e set owner_id = heir,
            import_key = case when exists (
                select 1 from public.calendar_events o where o.owner_id = heir and o.import_key = e.import_key
            ) then null else e.import_key end
        where e.id in (select id from pg_temp.mo_events);
        update public.finance_plans set owner_id = heir where id in (select id from pg_temp.mo_plans);
        update public.shopping_lists set owner_id = heir where id in (select id from pg_temp.mo_lists);
        -- Die bisherige Besitzer:in nimmt an diesen Terminen nicht mehr teil
        delete from public.event_participants where user_id = member and event_id in (select id from pg_temp.mo_events);
    else
        -- Kopien unten ersetzen sie; Monate und Artikel gehen über die Fremdschlüssel mit
        delete from public.calendar_events where id in (select id from pg_temp.mo_events);
        delete from public.finance_plans where id in (select id from pg_temp.mo_plans);
        delete from public.shopping_lists where id in (select id from pg_temp.mo_lists);
    end if;

    if keep_member then
        insert into public.calendar_events (id, title, description, starts_at, ends_at, all_day, owner_id, household_id,
                                            category, series_id, recurrence, recurrence_until, import_key, reminder_minutes, birth_year)
        select e.new_id, e.title, e.description, e.starts_at, e.ends_at, e.all_day, member, null,
               e.category, s.new_id, e.recurrence, e.recurrence_until,
               e.import_key, e.reminder_minutes, e.birth_year
        from pg_temp.mo_events e left join pg_temp.mo_series s on s.series_id = e.series_id;

        insert into public.finance_plans (id, name, owner_id, household_id, created_at)
        select new_id, name, member, null, created_at from pg_temp.mo_plans;
        insert into public.month_budgets (plan_id, month, data, updated_by)
        select p.new_id, m.month, m.data, member
        from pg_temp.mo_months m join pg_temp.mo_plans p on p.id = m.plan_id;

        insert into public.shopping_lists (id, name, owner_id, household_id, created_at)
        select new_id, name, member, null, created_at from pg_temp.mo_lists;
        insert into public.shopping_items (list_id, name, quantity, checked, created_by, created_at, checked_at, product_code, image_url)
        select l.new_id, i.name, i.quantity, i.checked, i.created_by, i.created_at, i.checked_at, i.product_code, i.image_url
        from pg_temp.mo_items i join pg_temp.mo_lists l on l.id = i.list_id;
    end if;
end;
$$;

revoke execute on function public.move_out_entries(uuid, uuid, uuid, boolean, boolean) from public, anon, authenticated;

-- 5. Verlassen. Ohne Angaben wie bisher: die eigenen geteilten Einträge werden privat.
--    Neu wählbar: sie bleiben zusätzlich (oder nur) im Haushalt, beim am längsten dabei seienden
--    Mitglied. Danach bekommt der Haushalt einen neuen Schlüssel.
drop function if exists public.leave_household(uuid);

create or replace function public.leave_household(target uuid, keep_household boolean default false, keep_mine boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    heir uuid;
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;
    if not public.is_household_member(target) then
        return;
    end if;

    perform 1 from public.households where id = target for update;
    select m.user_id into heir from public.household_members m
    where m.household_id = target and m.user_id <> auth.uid()
    order by m.joined_at limit 1;

    -- Letztes Mitglied: der Haushalt verschwindet, also bleibt alles bei der Person
    if heir is null then
        keep_household := false;
        keep_mine := true;
    end if;

    delete from public.household_members where household_id = target and user_id = auth.uid();
    perform public.move_out_entries(target, auth.uid(), heir, keep_household, keep_mine);

    if heir is null then
        delete from public.households where id = target;
    else
        perform public.retire_household_scope(target);
    end if;
end;
$$;

revoke execute on function public.leave_household(uuid, boolean, boolean) from public, anon;
grant execute on function public.leave_household(uuid, boolean, boolean) to authenticated;

-- 6. Ein anderes Mitglied entfernen. Jedes Mitglied darf das (wie umbenennen und Code erneuern).
--    Seine geteilten Einträge bleiben im Haushalt (bei der Person, die entfernt) und/oder gehen als
--    private Kopie an die entfernte Person, je nach Wahl. Danach neuer Schlüssel und neuer Code.
create or replace function public.remove_household_member(target uuid, member uuid, keep_household boolean default true, keep_member boolean default true)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    code text;
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;
    if member = auth.uid() then
        raise exception 'Um selbst zu gehen, verlasse den Haushalt';
    end if;
    if not public.is_household_member(target) then
        raise exception 'Du bist nicht Mitglied dieses Haushalts';
    end if;

    -- Gleichzeitiges Entfernen im selben Haushalt nacheinander abarbeiten
    perform 1 from public.households where id = target for update;

    delete from public.household_members where household_id = target and user_id = member;
    if not found then
        return; -- schon entfernt (z. B. doppelt getippt oder auf einem anderen Gerät)
    end if;

    perform public.move_out_entries(target, member, auth.uid(), keep_household, keep_member);

    -- Nicht mehr bei Haushaltsterminen eingetragen
    delete from public.event_participants p
    using public.calendar_events e
    where p.event_id = e.id and e.household_id = target and p.user_id = member;

    -- Die alten Haushaltsschlüssel behält die Person (sie kannte sie ohnehin, und ihre Kopien sind
    -- damit verschlüsselt). Was ab jetzt gespeichert wird, schützt der neue Schlüssel.
    perform public.retire_household_scope(target);

    -- Neuer Einladungscode, sonst käme die Person mit dem alten gleich wieder herein
    loop
        code := upper(substr(md5(gen_random_uuid()::text), 1, 8));
        begin
            update public.households set invite_code = code where id = target;
            exit;
        exception when unique_violation then
            -- extrem selten: der Code ist schon vergeben, neuer Versuch
        end;
    end loop;
end;
$$;

revoke execute on function public.remove_household_member(uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.remove_household_member(uuid, uuid, boolean, boolean) to authenticated;

-- 7. Konto gelöscht: die Haushalte, in denen noch jemand ist, bekommen einen neuen Schlüssel
create or replace function public.retire_scopes_on_user_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.encryption_scopes s set retired_at = now()
    where s.retired_at is null
      and s.household_id in (select m.household_id from public.household_members m where m.user_id = old.id)
      and exists (select 1 from public.household_members m where m.household_id = s.household_id and m.user_id <> old.id);
    return old;
end;
$$;

revoke all on function public.retire_scopes_on_user_delete() from public, anon, authenticated;

drop trigger if exists retire_scopes_on_user_delete on auth.users;
create trigger retire_scopes_on_user_delete
    before delete on auth.users
    for each row execute function public.retire_scopes_on_user_delete();
