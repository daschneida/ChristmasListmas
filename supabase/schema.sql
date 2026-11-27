-- Household Budget: database schema and row-level security.
-- Run this once in the Supabase SQL editor (Project > SQL Editor > New query).
--
-- Replace the two placeholder emails below with the two accounts that may sign in.
-- Everything else can stay as is.

-- ---------------------------------------------------------------------------
-- 1. Allowed accounts
-- ---------------------------------------------------------------------------
create table if not exists public.household_members (
  email text primary key
);

-- Row-level security with NO policies: the API can never read or change this
-- table. Only the security-definer function below can see it.
alter table public.household_members enable row level security;
revoke all on public.household_members from anon, authenticated;

insert into public.household_members (email) values
  ('YOUR_EMAIL@example.com'),
  ('WIFE_EMAIL@example.com')
on conflict (email) do nothing;

-- Returns true only when the signed-in user's email is in household_members.
create or replace function public.is_household_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.household_members m
    where lower(m.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

revoke all on function public.is_household_member() from public, anon;
grant execute on function public.is_household_member() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Gifts
-- ---------------------------------------------------------------------------
create table if not exists public.gifts (
  id          uuid primary key default gen_random_uuid(),
  recipient   text not null check (recipient in ('Charlotte', 'Ethan', 'Audrey', 'Family')),
  item        text not null check (length(trim(item)) > 0),
  source      text not null check (length(trim(source)) > 0),
  price       numeric(10, 2) not null default 0 check (price >= 0),
  category    text check (category in ('Want', 'Need', 'Wear', 'Read', 'Extra')),
  status      text not null default 'Idea' check (status in ('Idea', 'Ordered', 'Arrived', 'Wrapped')),
  bought_by   text,
  store       text,
  notes       text,
  year        integer not null default extract(year from now())::integer check (year between 2000 and 2100),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  created_by  uuid default auth.uid()
);

-- Category only applies to gifts from Us.
alter table public.gifts drop constraint if exists gifts_category_only_for_us;
alter table public.gifts add constraint gifts_category_only_for_us
  check (category is null or source = 'Us');

create index if not exists gifts_year_recipient_idx on public.gifts (year, recipient);

-- Keep updated_at current.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists gifts_set_updated_at on public.gifts;
create trigger gifts_set_updated_at
  before update on public.gifts
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Row-level security on gifts: household members only, for every operation.
-- ---------------------------------------------------------------------------
alter table public.gifts enable row level security;
revoke all on public.gifts from anon;
grant select, insert, update, delete on public.gifts to authenticated;

drop policy if exists "household can read gifts"   on public.gifts;
drop policy if exists "household can add gifts"    on public.gifts;
drop policy if exists "household can edit gifts"   on public.gifts;
drop policy if exists "household can delete gifts" on public.gifts;

create policy "household can read gifts"
  on public.gifts for select
  to authenticated
  using (public.is_household_member());

create policy "household can add gifts"
  on public.gifts for insert
  to authenticated
  with check (public.is_household_member());

create policy "household can edit gifts"
  on public.gifts for update
  to authenticated
  using (public.is_household_member())
  with check (public.is_household_member());

create policy "household can delete gifts"
  on public.gifts for delete
  to authenticated
  using (public.is_household_member());

-- ---------------------------------------------------------------------------
-- 4. Live updates: both phones see each other's changes without a refresh.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gifts'
  ) then
    alter publication supabase_realtime add table public.gifts;
  end if;
end $$;
