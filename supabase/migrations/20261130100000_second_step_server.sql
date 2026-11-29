-- Zweiter Anmeldeschritt auch auf dem Server (Audit A7). Bisher prüfte nur die App, ob nach dem
-- Passwort der Code per E-Mail oder aus der Authenticator-App eingegeben wurde. Wer das Passwort
-- kannte, kam über die Schnittstelle direkt an die Daten. Und der Schalter «Code per E-Mail» lag
-- in user_metadata, das jede angemeldete Person selbst ändern kann.
-- Neu:
-- 1. public.second_step_ok() prüft die Anmeldung der laufenden Anfrage nach denselben Regeln wie
--    die App (src/app/features/auth/trust.ts).
-- 2. Jede Tabelle mit Nutzerdaten hat eine zusätzliche, einschränkende Regel: ohne den zweiten
--    Schritt ist nichts lesbar oder änderbar. Die RPCs, die an RLS vorbeigehen (security definer),
--    prüfen dasselbe.
-- 3. Der Schalter «Code per E-Mail» liegt in app_metadata (raw_app_meta_data) und lässt sich nur
--    über public.set_mail_code() ändern, und das nur mit abgeschlossenem zweiten Schritt.
-- Voraussetzung: alle früheren Migrationen sind ausgeführt.
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen, bevor die neue App-Version live geht.

-- Die Anmeldung der laufenden Anfrage genügt dem zweiten Schritt, den die Person gewählt hat.
-- amr im JWT: Objekte mit method (Supabase) oder einfache Strings. Gezählt wird nur, was den
-- gewählten Schritt wirklich belegt:
--   Kein zweiter Schritt gewählt: jede Anmeldung genügt.
--   Code per E-Mail: ein Nachweis über das Postfach (Code, Link, Bestätigung, «Passwort vergessen»).
--     Weder ein App-Code noch ein Passkey zählt: wer nur das Passwort kennt, könnte selbst eine
--     App oder einen Passkey einrichten und damit an der E-Mail vorbei.
--   Authenticator-App (bestätigt): der App-Code (totp in amr). Ein Passkey zählt aus demselben Grund
--     nicht, und Postfach oder Passwort genügen nicht.
-- Ohne Anmeldung (anon) entscheiden die übrigen Regeln.
create or replace function public.second_step_ok()
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    claims jsonb := auth.jwt();
    methods text[];
begin
    if auth.uid() is null then
        return true;
    end if;

    select coalesce(array_agg(case jsonb_typeof(m) when 'string' then m #>> '{}' else m ->> 'method' end), '{}')
    into methods
    from jsonb_array_elements(case when jsonb_typeof(claims -> 'amr') = 'array' then claims -> 'amr' else '[]'::jsonb end) m;

    if exists (select 1 from auth.users u where u.id = auth.uid() and u.raw_app_meta_data -> 'mfa_mail' = 'true'::jsonb) then
        return methods && array['otp', 'magiclink', 'email/signup', 'recovery', 'invite', 'email_change'];
    end if;

    if exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.factor_type = 'totp' and f.status = 'verified'
    ) then
        return methods && array['totp', 'mfa/totp'];
    end if;

    return true;
end;
$$;

revoke execute on function public.second_step_ok() from public, anon;
grant execute on function public.second_step_ok() to authenticated, service_role;

-- Einschränkende Regel auf allen Tabellen mit Nutzerdaten. (select …) wertet die Prüfung einmal
-- pro Anfrage aus, nicht pro Zeile. products (Produktkatalog) und reminder_deliveries (nur der
-- Server) bleiben aussen vor.
do $$
declare
    t text;
begin
    foreach t in array array[
        'calendar_events', 'calendar_feeds', 'encryption_scopes', 'event_participants', 'feed_keys',
        'finance_plans', 'household_members', 'households', 'month_budgets', 'push_subscriptions',
        'scope_keys', 'shopping_items', 'shopping_lists', 'store_preferences', 'user_keys', 'profiles'
    ] loop
        if to_regclass('public.' || t) is null then
            continue;
        end if;
        if not (select c.relrowsecurity from pg_class c where c.oid = to_regclass('public.' || t)) then
            raise notice 'RLS ist auf public.% ausgeschaltet, die Regel wirkt dort nicht', t;
        end if;
        execute format('drop policy if exists "Zweiter Anmeldeschritt" on public.%I', t);
        execute format(
            'create policy "Zweiter Anmeldeschritt" on public.%I as restrictive for all to authenticated '
            'using ((select public.second_step_ok())) with check ((select public.second_step_ok()))', t);
    end loop;
end;
$$;

-- Der Schalter «Code per E-Mail» zieht von user_metadata nach app_metadata um. Wer schon eine
-- Authenticator-App hat, behält sie: in der App galt sie bisher vor dem Mail-Code.
update auth.users u
set raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || '{"mfa_mail": true}'::jsonb
where u.raw_user_meta_data ->> 'mfa_mail' = 'true'
  -- Nur wer den Schalter dort noch nicht hat: ein zweiter Lauf überschreibt nichts, was neu gesetzt wurde
  and not (coalesce(u.raw_app_meta_data, '{}'::jsonb) ? 'mfa_mail')
  and not exists (
      select 1 from auth.mfa_factors f
      where f.user_id = u.id and f.factor_type = 'totp' and f.status = 'verified'
  );

-- Ein- und Ausschalten nur mit abgeschlossenem zweiten Schritt, sonst könnte ein Login mit dem
-- Passwort allein ihn abschalten oder die Authenticator-App durch den Mail-Code ersetzen. Die App
-- bestätigt beim Einschalten zuerst das Postfach mit einem Code, so bleibt die laufende Anmeldung
-- gültig und niemand sperrt sich mit einem unerreichbaren Postfach aus.
create or replace function public.set_mail_code(enabled boolean)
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
    -- Einschalten nur mit bestätigtem Postfach (die App schickt dafür zuerst einen Code)
    if coalesce(enabled, false) and not exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) m
        where (case jsonb_typeof(m) when 'string' then m #>> '{}' else m ->> 'method' end)
              in ('otp', 'magiclink', 'email/signup', 'recovery', 'invite', 'email_change')
    ) then
        raise exception 'Zuerst das Postfach mit einem Code bestätigen' using errcode = '42501';
    end if;
    update auth.users
    set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('mfa_mail', coalesce(enabled, false))
    where id = auth.uid();
end;
$$;

revoke execute on function public.set_mail_code(boolean) from public, anon;
grant execute on function public.set_mail_code(boolean) to authenticated;

-- Die RPCs mit security definer gehen an RLS vorbei und prüfen den zweiten Schritt selbst.
-- Bis auf die Prüfung unverändert (jeweils die letzte Fassung aus den früheren Migrationen).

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
    if household is not null and (household <> scope or not public.is_household_member(household)) then
        raise exception 'Kein Mitglied dieses Haushalts';
    end if;

    insert into public.encryption_scopes (id, household_id, created_by)
    values (scope, household, auth.uid())
    on conflict (id) do nothing;
    if not found then
        return false;
    end if;

    insert into public.scope_keys (scope_id, user_id, sealed_key) values (scope, auth.uid(), sealed);
    return true;
end;
$$;

create or replace function public.create_household(household_name text, household_modules text[] default array['finance', 'calendar'])
returns public.households
language plpgsql
security definer
set search_path = ''
as $$
declare
    result public.households;
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;

    insert into public.households (name, modules, created_by)
    values (coalesce(nullif(trim(household_name), ''), 'Haushalt'), household_modules, auth.uid())
    returning * into result;
    insert into public.household_members (household_id, user_id) values (result.id, auth.uid());
    return result;
end;
$$;

create or replace function public.delete_own_account()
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
    delete from auth.users where id = auth.uid();
end;
$$;

create or replace function public.household_member_names()
returns table (household_id uuid, user_id uuid, display_name text)
language sql
stable
security definer
set search_path = ''
as $$
    select m.household_id, m.user_id,
           coalesce(
               nullif(trim(p.display_name), ''),
               nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
               split_part(u.email, '@', 1)
           )
    from public.household_members m
    join auth.users u on u.id = m.user_id
    left join public.profiles p on p.id = m.user_id
    where public.is_household_member(m.household_id)
      and (select public.second_step_ok())
    order by m.joined_at;
$$;

create or replace function public.join_household(code text)
returns public.households
language plpgsql
security definer
set search_path = ''
as $$
declare
    result public.households;
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;

    select * into result from public.households where invite_code = upper(trim(code));
    if not found then
        raise exception 'Einladungscode ungültig';
    end if;

    if exists (select 1 from public.household_members where user_id = auth.uid() and household_id = result.id) then
        return result;
    end if;

    -- Sperrt den Haushalt, damit gleichzeitige Beitritte die Obergrenze nicht überschreiten
    perform 1 from public.households where id = result.id for update;
    if (select count(*) from public.household_members where household_id = result.id) >= 50 then
        raise exception 'Dieser Haushalt hat bereits 50 Mitglieder';
    end if;

    insert into public.household_members (household_id, user_id) values (result.id, auth.uid());
    return result;
end;
$$;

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

    if not exists (select 1 from public.household_members where household_id = target) then
        delete from public.households where id = target;
    end if;
end;
$$;

create or replace function public.missing_scope_keys()
returns table (scope_id uuid, user_id uuid, public_key text)
language sql
stable
security definer
set search_path = ''
as $$
    select s.id, m.user_id, u.public_key
    from public.scope_keys mine
    join public.encryption_scopes s on s.id = mine.scope_id and s.household_id is not null
    join public.household_members me on me.household_id = s.household_id and me.user_id = auth.uid()
    join public.household_members m on m.household_id = s.household_id and m.user_id <> auth.uid()
    join public.user_keys u on u.user_id = m.user_id
    where mine.user_id = auth.uid()
      and (select public.second_step_ok())
      and not exists (select 1 from public.scope_keys k where k.scope_id = s.id and k.user_id = m.user_id);
$$;

create or replace function public.renew_calendar_feed()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    new_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
    if auth.uid() is null then
        raise exception 'Nicht angemeldet';
    end if;
    if not coalesce(public.second_step_ok(), false) then
        raise exception 'Zweiter Anmeldeschritt fehlt' using errcode = '42501';
    end if;

    insert into public.calendar_feeds (user_id, token) values (auth.uid(), new_token)
    on conflict (user_id) do update set token = excluded.token, created_at = now(), last_fetched_at = null;
    return new_token;
end;
$$;

create or replace function public.renew_invite_code(target uuid)
returns text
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
    if not public.is_household_member(target) then
        raise exception 'Du bist nicht Mitglied dieses Haushalts';
    end if;
    loop
        code := upper(substr(md5(gen_random_uuid()::text), 1, 8));
        begin
            update public.households set invite_code = code where id = target;
            return code;
        exception when unique_violation then
            -- extrem selten: der Code ist schon vergeben, neuer Versuch
        end;
    end loop;
end;
$$;

create or replace function public.save_push_subscription(sub_endpoint text, sub_p256dh text, sub_auth text, sub_device_name text default null)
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

    insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, device_name)
    values (auth.uid(), sub_endpoint, sub_p256dh, sub_auth, sub_device_name)
    on conflict (endpoint) do update
        set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
            device_name = excluded.device_name, created_at = now();
end;
$$;
