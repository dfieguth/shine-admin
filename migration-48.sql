-- Migration 48 — each show can have its own confirmation and reminder email.
--
-- Safe to run on the live database at any time, and safe to re-run.
-- It ADDS four empty columns to recital_shows and updates one function.
-- Empty means "use the general wording from Recital Emails", which is what
-- every show does today, so nothing changes until Corrie writes wording
-- for a particular show.
--
--   confirm_subject / confirm_body    the email a family gets right after
--                                     reserving for THIS show
--   reminder_subject / reminder_body  the reminder for THIS show's families
--
-- The waitlist emails stay shared by all shows.

alter table recital_shows add column if not exists confirm_subject text;
alter table recital_shows add column if not exists confirm_body text;
alter table recital_shows add column if not exists reminder_subject text;
alter table recital_shows add column if not exists reminder_body text;

-- Same as migration 40, except the confirmation wording now comes from the
-- show the family picked when that show has its own, and from the general
-- settings otherwise.
create or replace function claim_ticket_confirmation(p_ids uuid[])
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s recital_settings%rowtype;
  sh recital_shows%rowtype;
  v_email text; v_parent text; v_show uuid; v_confirmed integer; v_wait integer; v_n integer;
begin
  select * into s from recital_settings where id = 1;
  if not found or not coalesce(s.emails_enabled, false) then return jsonb_build_object('send', false, 'reason', 'emails_off'); end if;
  if p_ids is null or array_length(p_ids, 1) is null or array_length(p_ids, 1) > 2 then return jsonb_build_object('send', false, 'reason', 'bad_request'); end if;

  select count(*), count(distinct lower(email)), count(distinct show_id) into v_n, v_confirmed, v_wait
  from ticket_reservations
  where id = any(p_ids) and confirmation_sent_at is null and created_at > now() - interval '15 minutes';
  -- Every id must be a fresh, un-emailed row, all for one family and one show.
  if v_n <> array_length(p_ids, 1) or v_confirmed <> 1 or v_wait <> 1 then return jsonb_build_object('send', false, 'reason', 'not_claimable'); end if;

  select min(lower(email)), min(parent_name), min(show_id::text)::uuid,
         coalesce(sum(ticket_count) filter (where status = 'confirmed'), 0),
         coalesce(sum(ticket_count) filter (where status = 'waitlist'), 0)
    into v_email, v_parent, v_show, v_confirmed, v_wait
  from ticket_reservations where id = any(p_ids);

  update ticket_reservations set confirmation_sent_at = now() where id = any(p_ids);
  select * into sh from recital_shows where id = v_show;

  return jsonb_build_object(
    'send', true, 'email', v_email, 'parent_name', v_parent,
    'show_name', sh.name, 'show_date', sh.show_date, 'show_time', sh.show_time,
    'confirmed', v_confirmed, 'waitlisted', v_wait,
    'subject', coalesce(nullif(btrim(sh.confirm_subject), ''), s.confirm_subject),
    'body', coalesce(nullif(btrim(sh.confirm_body), ''), s.confirm_body),
    'waitlist_subject', s.waitlist_subject, 'waitlist_body', s.waitlist_body, 'waitlist_note', s.waitlist_note
  );
end $$;

revoke all on function claim_ticket_confirmation(uuid[]) from public;
grant execute on function claim_ticket_confirmation(uuid[]) to anon, authenticated;

-- Check: one row per show, with the four new columns empty, and each
-- show's date. The day of the week is shown so a wrong year is easy to spot.
select name, show_date, to_char(show_date, 'FMDay') as weekday, show_time, active,
       confirm_subject, reminder_subject
from recital_shows order by sort_order, show_date;
