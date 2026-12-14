-- Migration 50: attendance alerts can only be set off ONCE per student per
-- class day.
--
-- Safe to run on the live database at any time, and safe to re-run.
-- Running it sends no emails.
--
-- WHAT IT DOES
-- The first time a student is saved as Tardy or Absent for a class day, the
-- database writes that day down in a small table (attendance_alert_days).
-- The alert email function (netlify/functions/send-attendance-alert.mjs)
-- checks that table: a day can set off a 2nd/3rd tardy or absence alert
-- only that first time. After that, any change to the same day sends
-- nothing:
--   * Tardy changed to Absent (or Absent to Tardy)
--   * unchecked (cleared), saved, then marked again
--   * changed to Present and back
-- The tardy and absence COUNTS still follow whatever the sheet says now, so
-- the next new tardy or absence on another day is counted correctly. The
-- "Check all students against this period" button still checks everyone.
--
-- A student saved as Present who is later changed to Tardy (arrived late)
-- is still a first tardy for that day, so that one can send an alert.
--
-- Every tardy and absence already saved before this migration counts as
-- already checked.
--
-- Nobody reads or writes this table from the browser. The database fills
-- it, and only the server-side alert function uses it.

-- The absence reason box on the attendance sheet saves into this column.
-- The live database already has it (it was added by hand at some point),
-- but no earlier migration creates it, so a database rebuilt from these
-- files would refuse to save attendance. On the live database this line
-- does nothing.
alter table attendance add column if not exists absence_reason text;

create table if not exists attendance_alert_days (
  enrollment_id uuid not null references enrollments(id) on delete cascade,
  class_date    date not null,
  first_status  text not null,             -- 'tardy' or 'absent': the first miss saved that day
  alert_checked boolean not null default false,
  created_at    timestamptz not null default now(),
  primary key (enrollment_id, class_date)
);

alter table attendance_alert_days enable row level security;
-- No policies on purpose: browsers can't see or change it. The trigger
-- below and the server (service role) can.
grant select, insert, update, delete on attendance_alert_days to service_role;

-- Writes the day down the first time it is saved as Tardy or Absent. Runs
-- on every save of a mark (new or changed). Once the day is written down it
-- is never changed again, so later changes, clears and re-marks find it
-- already there.
create or replace function record_attendance_alert_day()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  st text := coalesce(new.status, case when new.present then 'present' else 'absent' end);
begin
  if new.enrollment_id is not null and st in ('tardy', 'absent') then
    insert into attendance_alert_days (enrollment_id, class_date, first_status)
    values (new.enrollment_id, new.class_date, st)
    on conflict (enrollment_id, class_date) do nothing;
  end if;
  return new;
end $$;

revoke all on function record_attendance_alert_day() from public;

drop trigger if exists attendance_alert_day on attendance;
create trigger attendance_alert_day
  after insert or update on attendance
  for each row execute function record_attendance_alert_day();

-- Every tardy and absence saved before today counts as already checked.
insert into attendance_alert_days (enrollment_id, class_date, first_status, alert_checked)
select enrollment_id, class_date,
       coalesce(status, case when present then 'present' else 'absent' end), true
from attendance
where enrollment_id is not null
  and coalesce(status, case when present then 'present' else 'absent' end) in ('tardy', 'absent')
on conflict (enrollment_id, class_date) do nothing;

-- Check: the first time you run this, the first two numbers should match
-- (every saved tardy and absence is written down) and waiting_for_check
-- should be 0.
select (select count(*) from attendance
         where enrollment_id is not null
           and coalesce(status, case when present then 'present' else 'absent' end) in ('tardy', 'absent')) as tardies_and_absences_saved,
       count(*) as days_written_down,
       count(*) filter (where not alert_checked) as waiting_for_check
from attendance_alert_days;
