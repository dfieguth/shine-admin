# Shine Dance Studio — Staff Management Tool

The internal tool for managing classes, students, families, and enrollments. Replaces the spreadsheets. Reads and writes to a Supabase database that the public site shares.

## What it does

- **Dashboard** — counts of students, families, active classes, and new registrations.
- **Enrollments** — the daily driver. Put a student in a class, move them, waitlist, or drop, each in one click.
- **Classes** — add, edit, or retire classes. Retired classes drop off the public schedule automatically.
- **Students** — every dancer, linked to a family.
- **Families** — parent contacts and emergency info.
- **Registrations** — a log of everyone who registered through the public site. Registering already creates the family, student and enrollment, so nothing here needs approving.
- **Teachers** — your teaching team's contact info in one place. Names entered here appear as suggestions when setting a class instructor.
- **Attendance** — pick a class and a date, check off who's present, save. Tap a row to toggle.
- **Photos** — upload the public site's hero photo and gallery photos right from a phone. No code needed. Each gallery photo is stored three ways under the same name in the `site-photos` bucket: `gallery/` (original, kept), `gallery-thumb/` (small, for grids) and `gallery-large/` (shown on click). New uploads get the small copies automatically; the Optimize button makes them for older photos. Tick boxes choose which photos are main page highlights and which are hidden, and arrows set the order (table `gallery_photos`, migration 45).
- **Announcements** — post breaks/closures with optional start and end dates; they appear as a banner on the public site and expire automatically.
- **Recital** (its own section in the menu):
  - **Tickets & Shows** — reservations, the door list, printed tickets, the shows with their seat counts and access codes, and Seats & Release (per-family limit, capacity, releasing to everyone).
  - **Photos > Slideshow timing** (migration 47) — how long each main page photo shows (3 to 6 seconds) and how long the fade lasts (0.5 to 2 seconds).
  - **Tickets Page** — whether the public page is hidden, coming soon or open, the coming soon page, the wording on the page, and an optional recital banner on the main page (wording and banner need migration 46).
  - **Recital Emails** — confirmation, waitlist and reminder emails, and the automatic reminder before each show. Under "Emails for each show" a show can have its own confirmation and reminder wording (migration 48); a show left unticked uses the general wording.
  - **Tickets:** a family gets one ticket per guest ("Admit 1", "Ticket 2 of 6"), on the website, in the confirmation email, and when printed from Reservations.
- **Teacher Access** — limited logins for teachers, and which screens each one can see.
- **Privacy Settings** — what is allowed to appear on printed rosters and lists.

## First-time setup (about 10 minutes)

### 1. Create the Supabase project
- Go to supabase.com, create a new project. Pick a strong database password and save it.
- When it finishes provisioning, open the **SQL Editor**, paste the entire contents of `schema.sql`, and run it.
- Then run every `migration-N.sql` file in number order, one at a time, **skipping 2, 3, 4 and 9**. Those four are already built into `schema.sql`, and running them again stops with an "already exists" error.
- `schema.sql` on its own is NOT the full database. It is the starting point, and the migrations bring it up to date. (Checked December 2026: this exact sequence, through migration 50, builds the same database as the live one. Migration 50 also adds the attendance `absence_reason` column, which the live database got by hand and no earlier file created.)
- Never edit a migration that has already been run. A change goes in a new, higher-numbered migration file.

### 2. Create your first staff login
- In Supabase, go to **Authentication > Users > Add user**.
- Enter an email and password for the leader. Repeat for each volunteer who needs edit access.
- **Turn off public sign-ups.** In Supabase, go to **Authentication > Sign In / Providers** and switch off "Allow new users to sign up". This matters: any login that is not listed on the Teacher Access screen is a full admin, so sign-ups must be closed. The app has no sign-up screen, but that alone does not close it.
- A teacher's limited login is created here too, then given its limits on the Teacher Access screen right away. Until that row is saved, the new login is a full admin.
- To remove someone, use **Remove** on the Teacher Access screen. It deletes the login itself.

### 3. Connect the app to Supabase
- In Supabase, go to **Project Settings > API**. Copy the **Project URL** and the **anon public** key.
- In this project, copy `.env.example` to a new file named `.env` and paste those two values in.

### 4. Run it
    npm install
    npm run dev

Open the local URL it prints. Sign in with the staff login you created.

## Deploying to Netlify
- Push this folder to a GitHub repo.
- In Netlify, "Add new site" -> "Import an existing project," import that repo.
- Under **Site configuration -> Environment variables**, add:
  - `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, the same values as your .env.
  - `GMAIL_ADDRESS` and `GMAIL_APP_PASSWORD`, for every email this tool sends. If the app password is ever regenerated, update it on BOTH Netlify sites (this one and the public site) at the same time.
  - `SUPABASE_SERVICE_ROLE_KEY`, for the password reset, login removal and meeting reminder functions. This key is a master password for the whole database. Never give it a `VITE_` prefix, never add it to the public site, never commit it, and never paste it into a chat or email.
- Deploy. Vite only bakes environment variables in at build time, so if you add or change one later, trigger a fresh deploy for it to take effect.

## Handoff to a new owner

Moving this to someone else's accounts:
1. They create their own Supabase project and build the database as described in "Create the Supabase project" above (`schema.sql`, then the migrations).
2. Export data from the old project and import to the new one (Supabase's table export, or a pg_dump).
3. They point their .env (and Netlify env vars) at their new project's URL and key.
4. Transfer or re-clone the GitHub repo to their account and redeploy.

No data lives only in the app. The database is the source of truth, and `schema.sql` plus the migrations rebuild its structure anywhere.

## Notes
- This is the free-ministry version: no billing or tuition by design. Recital tickets are free reservations, not sales.
- The `netlify/functions` folder holds the server-side pieces (email, password reset, login removal, meeting reminders, attendance alerts). `send-attendance-alert.mjs` sends the 2nd/3rd tardy and absence emails: it reads the alert period, the counts and the family's email itself, so it works when a teacher login saves attendance (teachers cannot read family contacts or use send-broadcast). It needs no new settings. Only a NEW tardy or absence (blank or Present changed to Tardy or Absent) can send an alert, and only of its own kind; switching a mark between Tardy and Absent is a correction and sends nothing. With migration-50 run, each class day can set off an alert only once (table `attendance_alert_days`, filled by a database trigger the first time a student is saved Tardy or Absent for that day), so unchecking a mark and marking it again sends nothing either. When a student is past two thresholds of the same kind at once, only the higher one is emailed. "Check all students against this period" checks everything. The scheduled meeting reminder runs at 01:00 UTC, which is 5 PM Pacific in winter and 6 PM in summer. The scheduled recital reminder runs at 17:00 UTC, which is 9 AM Pacific in winter and 10 AM in summer.
- The public site is a separate project that shares this same Supabase database.

## Recital: tickets or a head count (migration 49)
Recital > Tickets & Shows > Seats & Release has "Tickets or just a head count?". Reservation only: families reserve a number of seats and give their name at the door (no tickets on screen, in the email or to print; the door list has one box per guest). Printable tickets: one ticket per guest as before. The Reservations tab always opens with "How many are coming" per show (people, families, seats left, waitlist), and the Dashboard shows the total.
