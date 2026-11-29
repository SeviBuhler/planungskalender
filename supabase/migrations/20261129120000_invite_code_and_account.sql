-- Haushalte und Konto (Audit U7, U9):
-- 1. Ein Mitglied kann den Einladungscode seines Haushalts erneuern, z. B. wenn er an die
--    falsche Person ging. Der alte Code gilt danach nicht mehr.
-- 2. Man kann das eigene Konto löschen. Geteilte Sachen gehen wie bisher über den Trigger
--    handover_on_user_delete an ein anderes Mitglied, Privates wird mitgelöscht.
-- Im Supabase-Dashboard unter "SQL Editor" einmal ausführen.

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

revoke execute on function public.renew_invite_code(uuid) from public, anon;
grant execute on function public.renew_invite_code(uuid) to authenticated;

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
    delete from auth.users where id = auth.uid();
end;
$$;

revoke execute on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;
