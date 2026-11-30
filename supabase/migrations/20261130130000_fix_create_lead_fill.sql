-- Fix: `text[] || 'email'` made Postgres parse 'email' as an array literal (error 22P02), so a repeat
-- submission that filled an empty field failed. array_append adds one element. Same function otherwise;
-- create or replace keeps the execute rights set in the init migration.

create or replace function public.create_lead(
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

  if v_lead.email is null and p_email is not null then v_filled := array_append(v_filled, 'email'); end if;
  if v_lead.budget is null and p_budget is not null then v_filled := array_append(v_filled, 'budget'); end if;
  if v_lead.looking_for is null and p_looking_for is not null then v_filled := array_append(v_filled, 'looking_for'); end if;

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
