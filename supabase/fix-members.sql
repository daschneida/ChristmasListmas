-- Fix "This account is not part of the household".
-- Run in Supabase: SQL Editor > New query > paste > Run.
--
-- It replaces whatever is in household_members with the emails of the users that
-- exist in Authentication > Users, so the allowed list always matches the real
-- accounts. Run it again any time you add a user there.

delete from public.household_members;

insert into public.household_members (email)
select lower(email) from auth.users
where email is not null
on conflict (email) do nothing;

-- Shows the allowed list so you can confirm both emails are there.
select email from public.household_members order by email;
