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
-- Beim Entfernen bleiben die geteilten Termine, Finanzpläne und Einkaufslisten der entfernten
-- Person im Haushalt und gehen an die Person über, die entfernt. Der Einladungscode wird erneuert,
-- damit die entfernte Person nicht mit dem alten Code wieder beitreten kann.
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

-- 4. Verlassen: wie bisher, zusätzlich neuer Schlüssel für die Verbliebenen
create or replace function public.leave_household(target uuid)
returns void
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

    update public.finance_plans set household_id = null
    where household_id = target and owner_id = auth.uid();

    update public.calendar_events set household_id = null
    where household_id = target and owner_id = auth.uid();

    update public.shopping_lists set household_id = null
    where household_id = target and owner_id = auth.uid();

    delete from public.household_members where household_id = target and user_id = auth.uid();
    if not found then
        return;
    end if;

    if not exists (select 1 from public.household_members where household_id = target) then
        delete from public.households where id = target;
    else
        perform public.retire_household_scope(target);
    end if;
end;
$$;

-- 5. Ein anderes Mitglied entfernen. Jedes Mitglied darf das (wie umbenennen und Code erneuern).
create or replace function public.remove_household_member(target uuid, member uuid)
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

    -- Geteiltes bleibt im Haushalt und gehört jetzt der Person, die entfernt
    update public.calendar_events set owner_id = auth.uid()
    where household_id = target and owner_id = member;
    update public.finance_plans set owner_id = auth.uid()
    where household_id = target and owner_id = member;
    update public.shopping_lists set owner_id = auth.uid()
    where household_id = target and owner_id = member;

    -- Nicht mehr bei Haushaltsterminen eingetragen
    delete from public.event_participants p
    using public.calendar_events e
    where p.event_id = e.id and e.household_id = target and p.user_id = member;

    -- Schlüssel der entfernten Person zu diesem Haushalt löschen (Abo-Link und gespeicherte Kopien
    -- auf dem Server). Was sie sich früher selbst gemerkt hat, schützt erst der neue Schlüssel.
    delete from public.scope_keys k
    using public.encryption_scopes s
    where k.scope_id = s.id and s.household_id = target and k.user_id = member;
    delete from public.feed_keys f
    using public.encryption_scopes s
    where f.scope_id = s.id and s.household_id = target and f.user_id = member;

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

revoke execute on function public.remove_household_member(uuid, uuid) from public, anon;
grant execute on function public.remove_household_member(uuid, uuid) to authenticated;

-- 6. Konto gelöscht: die Haushalte, in denen noch jemand ist, bekommen einen neuen Schlüssel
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
