-- Migration 49 — recital: printable tickets, or reservation only (a head count).
--
-- Safe to run on the live database at any time, and safe to re-run.
-- It ADDS one on/off setting. It starts ON (tickets), which is exactly how
-- the site works today, so nothing changes until Corrie switches it in
-- Admin > Recital > Tickets & Shows > Seats & Release.
--
--   issue_tickets = true   families get one printable ticket per guest
--   issue_tickets = false  reservation only: families say how many seats,
--                          get a confirmation, and give their name at the
--                          door. No tickets to print, check or collect.
--
-- Either way every reservation is counted, and the Reservations screen
-- shows how many people are coming to each show.

alter table recital_settings add column if not exists issue_tickets boolean not null default true;

-- Check: one row, issue_tickets = true
select id, issue_tickets from recital_settings;
