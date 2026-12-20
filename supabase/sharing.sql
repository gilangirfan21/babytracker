-- Berbagi anak antar akun (mis. ibu mengundang ayah).
--
-- Jalankan SETELAH schema.sql, di Supabase → SQL Editor. Aman di-run ulang.
--
-- Model:
--   child_members  siapa saja yang boleh melihat/mencatat seorang anak, plus
--                  apakah orang itu menerima notifikasi (kolom notify).
--   child_invites  undangan via email. Begitu orang dengan email itu login
--                  (dan emailnya sudah terkonfirmasi), undangan otomatis
--                  diterima lewat accept_child_invites().
--
-- Semua RLS anak (children, measurements, child_measurements) berpindah dari
-- "baris milik saya" ke "saya anggota anak ini".

create table if not exists child_members (
  child_id uuid not null references children(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  email text,
  notify boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (child_id, user_id)
);

create index if not exists child_members_user_idx on child_members (user_id);

create table if not exists child_invites (
  id uuid primary key default gen_random_uuid(),
  child_id uuid not null references children(id) on delete cascade,
  email text not null check (email = lower(email) and position('@' in email) > 1),
  invited_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (child_id, email)
);

create index if not exists child_invites_email_idx on child_invites (email);

-- ---------------------------------------------------------------------------
-- Helpers. security definer so policies can call them without recursing into
-- child_members' own RLS.

create or replace function public.is_child_member(p_child uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from child_members where child_id = p_child and user_id = auth.uid());
$$;

create or replace function public.is_child_owner(p_child uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from child_members where child_id = p_child and user_id = auth.uid() and role = 'owner');
$$;

-- Every new child gets its creator as owner.
create or replace function public.children_add_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into child_members (child_id, user_id, role, email)
  values (new.id, new.user_id, 'owner', (select lower(email) from auth.users where id = new.user_id))
  on conflict (child_id, user_id) do update set role = 'owner';
  return new;
end;
$$;

drop trigger if exists children_add_owner on children;
create trigger children_add_owner after insert on children
  for each row execute function public.children_add_owner();

-- Backfill: owners for children created before this script.
insert into child_members (child_id, user_id, role, email)
select c.id, c.user_id, 'owner', lower(u.email)
from children c join auth.users u on u.id = c.user_id
on conflict (child_id, user_id) do nothing;

-- Accept every pending invite for the caller's (confirmed) email.
create or replace function public.accept_child_invites()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_count integer;
begin
  select lower(email) into v_email from auth.users
  where id = auth.uid() and email_confirmed_at is not null;
  if v_email is null then
    return 0;
  end if;

  insert into child_members (child_id, user_id, role, email)
  select i.child_id, auth.uid(), 'member', v_email from child_invites i where i.email = v_email
  on conflict (child_id, user_id) do nothing;
  get diagnostics v_count = row_count;

  delete from child_invites where email = v_email;
  return v_count;
end;
$$;

revoke execute on function public.accept_child_invites() from public, anon;
grant execute on function public.accept_child_invites() to authenticated;

-- ---------------------------------------------------------------------------
-- RLS: child_members & child_invites

alter table child_members enable row level security;
alter table child_invites enable row level security;

drop policy if exists "child_members_select" on child_members;
create policy "child_members_select" on child_members
  for select using (public.is_child_member(child_id));

-- Only the notify flag is client-editable (column grant below), by the owner
-- for anyone, or by a member for themself.
drop policy if exists "child_members_update" on child_members;
create policy "child_members_update" on child_members
  for update using (public.is_child_owner(child_id) or user_id = auth.uid());

revoke update on child_members from authenticated;
grant update (notify) on child_members to authenticated;

-- Owner removes a member; a member may leave. The owner row itself stays.
drop policy if exists "child_members_delete" on child_members;
create policy "child_members_delete" on child_members
  for delete using (role <> 'owner' and (public.is_child_owner(child_id) or user_id = auth.uid()));

-- No insert policy: rows come from the trigger and accept_child_invites().

drop policy if exists "child_invites_select" on child_invites;
create policy "child_invites_select" on child_invites
  for select using (public.is_child_owner(child_id));

drop policy if exists "child_invites_insert" on child_invites;
create policy "child_invites_insert" on child_invites
  for insert with check (public.is_child_owner(child_id) and invited_by = auth.uid());

drop policy if exists "child_invites_delete" on child_invites;
create policy "child_invites_delete" on child_invites
  for delete using (public.is_child_owner(child_id));

-- ---------------------------------------------------------------------------
-- RLS: children → membership

drop policy if exists "children_select_own" on children;
drop policy if exists "children_select" on children;
create policy "children_select" on children
  for select using (public.is_child_member(id));

drop policy if exists "children_insert_own" on children;
drop policy if exists "children_insert" on children;
create policy "children_insert" on children
  for insert with check (auth.uid() = user_id);

-- Any member may edit (e.g. ayah fills in the birth data).
drop policy if exists "children_update_own" on children;
drop policy if exists "children_update" on children;
create policy "children_update" on children
  for update using (public.is_child_member(id)) with check (public.is_child_member(id));

-- Only the owner deletes a child (and with it everything recorded for it).
drop policy if exists "children_delete_own" on children;
drop policy if exists "children_delete" on children;
create policy "children_delete" on children
  for delete using (public.is_child_owner(id));

-- The `select ... returning` after insert runs before the trigger's member row
-- is visible to is_child_member(); let the creator read their own new row.
drop policy if exists "children_select_creator" on children;
create policy "children_select_creator" on children
  for select using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- RLS: measurements (USG) → membership. Legacy rows without child_id stay
-- visible to whoever recorded them.

drop policy if exists "measurements_select_own" on measurements;
drop policy if exists "measurements_select" on measurements;
create policy "measurements_select" on measurements
  for select using (
    (child_id is null and auth.uid() = user_id) or (child_id is not null and public.is_child_member(child_id))
  );

drop policy if exists "measurements_insert_own" on measurements;
drop policy if exists "measurements_insert" on measurements;
create policy "measurements_insert" on measurements
  for insert with check (
    auth.uid() = user_id and (child_id is null or public.is_child_member(child_id))
  );

drop policy if exists "measurements_update_own" on measurements;
drop policy if exists "measurements_update" on measurements;
create policy "measurements_update" on measurements
  for update
  using ((child_id is null and auth.uid() = user_id) or (child_id is not null and public.is_child_member(child_id)))
  with check (child_id is not null and public.is_child_member(child_id));

drop policy if exists "measurements_delete_own" on measurements;
drop policy if exists "measurements_delete" on measurements;
create policy "measurements_delete" on measurements
  for delete using (
    (child_id is null and auth.uid() = user_id) or (child_id is not null and public.is_child_member(child_id))
  );

-- ---------------------------------------------------------------------------
-- RLS: child_measurements (growth) → membership

drop policy if exists "child_measurements_select_own" on child_measurements;
drop policy if exists "child_measurements_select" on child_measurements;
create policy "child_measurements_select" on child_measurements
  for select using (public.is_child_member(child_id));

drop policy if exists "child_measurements_insert_own" on child_measurements;
drop policy if exists "child_measurements_insert" on child_measurements;
create policy "child_measurements_insert" on child_measurements
  for insert with check (auth.uid() = user_id and public.is_child_member(child_id));

drop policy if exists "child_measurements_update_own" on child_measurements;
drop policy if exists "child_measurements_update" on child_measurements;
create policy "child_measurements_update" on child_measurements
  for update using (public.is_child_member(child_id)) with check (public.is_child_member(child_id));

drop policy if exists "child_measurements_delete_own" on child_measurements;
drop policy if exists "child_measurements_delete" on child_measurements;
create policy "child_measurements_delete" on child_measurements
  for delete using (public.is_child_member(child_id));
