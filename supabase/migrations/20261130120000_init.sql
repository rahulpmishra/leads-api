-- Leads API schema. Apply with `npx supabase db push`.
-- Statuses and sources are also listed in lib/statuses.ts; change both together.

-- ---------------------------------------------------------------- tables

create table public.leads (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity unique, -- internal paging order, never returned
  name        text not null check (char_length(name) between 1 and 200),
  phone       text not null check (phone ~ '^\+1[0-9]{10}$'),
  email       text check (char_length(email) <= 254),
  source      text not null check (source in ('website', 'instagram', 'facebook', 'phone', 'referral')),
  budget      integer check (budget between 1 and 1000000000),
  looking_for text check (char_length(looking_for) <= 1000),
  status      text not null default 'new'
              check (status in ('new', 'contacted', 'qualified', 'closed_won', 'closed_lost')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One lead per person: this index is what makes duplicate handling safe under concurrent requests.
create unique index leads_phone_key on public.leads (phone);
create index leads_status_seq_idx on public.leads (status, seq desc);
create index leads_source_seq_idx on public.leads (source, seq desc);

-- Append-only timeline: creation, notes, status changes, repeat submissions.
create table public.lead_events (
  id           bigint generated always as identity primary key,
  lead_id      uuid not null references public.leads (id) on delete cascade,
  type         text not null check (type in ('created', 'note', 'status_change', 'repeat_submission')),
  note         text check (char_length(note) <= 5000),
  from_status  text,
  to_status    text,
  data         jsonb,
  api_key_name text not null,
  created_at   timestamptz not null default now()
);

create index lead_events_lead_id_idx on public.lead_events (lead_id, id);

-- Only the SHA-256 of each key is stored. Revoke a key by setting revoked_at.
create table public.api_keys (
  id         bigint generated always as identity primary key,
  name       text not null unique,
  key_hash   text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- ---------------------------------------------------------------- access

-- RLS on with no policies: the publishable key can read and write nothing.
-- The server uses the secret key (service_role), which bypasses RLS.
alter table public.leads enable row level security;
alter table public.lead_events enable row level security;
alter table public.api_keys enable row level security;

revoke all on public.leads, public.lead_events, public.api_keys from anon, authenticated;

-- History is never edited, not even by the server.
revoke update on public.lead_events from service_role;

-- ---------------------------------------------------------------- create_lead
-- Inserts a new lead, or, if the phone is already on file, fills that lead's empty fields
-- and records a repeat submission. One transaction either way.

create function public.create_lead(
  p_name         text,
  p_phone        text,
  p_email        text,
  p_source       text,
  p_budget       integer,
  p_looking_for  text,
  p_notes        text,
  p_api_key_name text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_lead   public.leads;
  v_filled text[] := '{}';
begin
  -- If another request is inserting the same phone right now, this waits for it, then does nothing.
  insert into public.leads (name, phone, email, source, budget, looking_for)
  values (p_name, p_phone, p_email, p_source, p_budget, p_looking_for)
  on conflict (phone) do nothing
  returning * into v_lead;

  if found then
    insert into public.lead_events (lead_id, type, to_status, data, api_key_name)
    values (v_lead.id, 'created', v_lead.status, jsonb_build_object('source', p_source), p_api_key_name);

    if p_notes is not null then
      insert into public.lead_events (lead_id, type, note, api_key_name)
      values (v_lead.id, 'note', p_notes, p_api_key_name);
    end if;

    return jsonb_build_object('lead', to_jsonb(v_lead), 'duplicate', false);
  end if;

  -- Phone already on file: lock the lead, fill only empty fields, never overwrite.
  select * into v_lead from public.leads where phone = p_phone for update;

  if v_lead.email is null and p_email is not null then v_filled := v_filled || 'email'; end if;
  if v_lead.budget is null and p_budget is not null then v_filled := v_filled || 'budget'; end if;
  if v_lead.looking_for is null and p_looking_for is not null then v_filled := v_filled || 'looking_for'; end if;

  update public.leads
     set email       = coalesce(email, p_email),
         budget      = coalesce(budget, p_budget),
         looking_for = coalesce(looking_for, p_looking_for),
         updated_at  = now()
   where id = v_lead.id
  returning * into v_lead;

  insert into public.lead_events (lead_id, type, data, api_key_name)
  values (
    v_lead.id,
    'repeat_submission',
    jsonb_build_object(
      'submitted', jsonb_strip_nulls(jsonb_build_object(
        'name', p_name, 'phone', p_phone, 'email', p_email, 'source', p_source,
        'budget', p_budget, 'looking_for', p_looking_for, 'notes', p_notes)),
      'filled', to_jsonb(v_filled)),
    p_api_key_name
  );

  if p_notes is not null then
    insert into public.lead_events (lead_id, type, note, api_key_name)
    values (v_lead.id, 'note', p_notes, p_api_key_name);
  end if;

  return jsonb_build_object('lead', to_jsonb(v_lead), 'duplicate', true);
end;
$$;

-- ---------------------------------------------------------------- update_lead
-- Applies a status change and/or a note in one transaction. The transition rules live in
-- lib/statuses.ts; this function only guards against the status changing since the API read it.
-- Returns {result: 'ok' | 'not_found' | 'status_conflict', lead}.

create function public.update_lead(
  p_id              uuid,
  p_expected_status text,
  p_new_status      text,
  p_note            text,
  p_api_key_name    text
) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_lead public.leads;
begin
  if p_new_status is not null and p_new_status is distinct from p_expected_status then
    update public.leads
       set status = p_new_status, updated_at = now()
     where id = p_id and status = p_expected_status
    returning * into v_lead;

    if not found then
      select * into v_lead from public.leads where id = p_id;
      if not found then
        return jsonb_build_object('result', 'not_found');
      end if;
      return jsonb_build_object('result', 'status_conflict', 'lead', to_jsonb(v_lead));
    end if;

    insert into public.lead_events (lead_id, type, from_status, to_status, api_key_name)
    values (p_id, 'status_change', p_expected_status, p_new_status, p_api_key_name);

  elsif p_note is not null then
    update public.leads set updated_at = now() where id = p_id returning * into v_lead;
    if not found then
      return jsonb_build_object('result', 'not_found');
    end if;

  else
    -- same status and no note: nothing to change
    select * into v_lead from public.leads where id = p_id;
    if not found then
      return jsonb_build_object('result', 'not_found');
    end if;
  end if;

  if p_note is not null then
    insert into public.lead_events (lead_id, type, note, api_key_name)
    values (p_id, 'note', p_note, p_api_key_name);
  end if;

  return jsonb_build_object('result', 'ok', 'lead', to_jsonb(v_lead));
end;
$$;

-- Postgres lets everyone execute new functions, and Supabase exposes public functions over its
-- REST API. Lock both down to the server's role.
revoke execute on function public.create_lead(text, text, text, text, integer, text, text, text)
  from public, anon, authenticated;
revoke execute on function public.update_lead(uuid, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.create_lead(text, text, text, text, integer, text, text, text) to service_role;
grant execute on function public.update_lead(uuid, text, text, text, text) to service_role;
