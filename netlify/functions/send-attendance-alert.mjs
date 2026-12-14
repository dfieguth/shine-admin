// Shine — 2nd/3rd tardy and absence alert emails.
//
// WHY THIS IS A SERVER FUNCTION NOW:
// These alerts used to be sent from the browser of whoever saved the
// attendance, through send-broadcast. Two things stopped that from working
// for teacher logins, who are the people who normally take attendance:
//   1. send-broadcast refuses teacher logins (on purpose: a teacher must
//      not be able to send any email they like through the Shine Gmail),
//   2. teacher logins cannot read family contact details at all, so the
//      browser never even had the parent's address.
// So when a teacher saved attendance, the alert quietly did not go out,
// and it was only sent later if an admin happened to save that sheet again
// or press "Check all students against this period".
//
// This function does the whole check itself, with the database's own data:
// it reads the alert period from Site Content, counts that student's
// tardies and absences in that one class, and emails the family only when
// a 2nd or 3rd threshold has really been reached. The caller only says
// WHICH enrollment to check, so a signed-in teacher can trigger it but can
// never choose who gets emailed or what it says.
//
// Each alert still goes out once per student, per class, per threshold,
// per period: the attendance_alerts_sent row is the lock. If the email
// fails, the lock is removed so the next save (or the "Check all students"
// button) tries again.
//
// Environment variables (all already set on the shine-admin site):
//   VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY,
//   GMAIL_ADDRESS, GMAIL_APP_PASSWORD

import { createClient } from '@supabase/supabase-js'
import nodemailer from 'nodemailer'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const SAFE_EMAIL = /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
const isSafeEmail = (e) => typeof e === 'string' && e.length <= 254 && SAFE_EMAIL.test(e)

// The thresholds that send an alert, and the words used in the email.
export const CHECKS = [
  { type: 'tardy_2', word: 'tardy', n: 2 },
  { type: 'tardy_3', word: 'tardy', n: 3 },
  { type: 'absent_2', word: 'absent', n: 2 },
  { type: 'absent_3', word: 'absent', n: 3 },
]

// Same wording the browser used before, now with the blank lines between
// paragraphs kept (the old version dropped them).
export function alertEmail({ parentFirstName, studentName, className, ord, word, n, periodStart, periodEnd }) {
  const subject = `Attendance alert: ${studentName} — ${ord} ${word} in ${className || 'class'}`
  const message = [
    `Hi ${parentFirstName || 'there'},`, '',
    `This is a note that ${studentName} has reached their ${ord} ${word} in ${className || 'class'} for the current period (${periodStart} to ${periodEnd}).`,
    n === 3 ? '' : null,
    n === 3 ? 'Please reach out if there is anything we can help with.' : null,
    '', 'Grace and Peace,', 'Corrie / Shine Dance Studio',
  ].filter((l) => l !== null).join('\n')
  return { subject, message }
}

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'Method not allowed' })

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL
  const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  const gmailAddress = process.env.GMAIL_ADDRESS
  const gmailAppPassword = process.env.GMAIL_APP_PASSWORD
  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey || !gmailAddress || !gmailAppPassword) {
    console.error('send-attendance-alert: missing VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, GMAIL_ADDRESS or GMAIL_APP_PASSWORD')
    return json(500, { ok: false, error: 'Not configured' })
  }

  // Any signed-in staff login (admin or teacher) may ask for the check.
  const authHeader = event.headers.authorization || event.headers.Authorization || ''
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : ''
  if (!token) return json(401, { ok: false, error: 'Not signed in' })
  try {
    const check = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: supabaseAnonKey, Authorization: `Bearer ${token}` } })
    if (!check.ok) return json(401, { ok: false, error: 'Sign-in expired, refresh and try again' })
    if (!(await check.json())?.id) return json(401, { ok: false, error: 'Not signed in' })
  } catch (e) {
    console.error('send-attendance-alert: could not verify the caller —', e)
    return json(500, { ok: false, error: 'Could not verify your sign-in' })
  }

  let enrollmentId
  try { enrollmentId = JSON.parse(event.body || '{}').enrollment_id } catch { return json(400, { ok: false, error: 'Bad request body' }) }
  if (typeof enrollmentId !== 'string' || !UUID.test(enrollmentId)) return json(400, { ok: false, error: 'Bad enrollment id' })

  const admin = createClient(supabaseUrl, serviceRoleKey)

  // The alert period, from Admin > Attendance (stored in Site Content).
  const { data: periodRows, error: periodErr } = await admin.from('site_content').select('key, value').in('key', ['attendance_period_start', 'attendance_period_end'])
  if (periodErr) { console.error('send-attendance-alert: could not read the alert period —', periodErr); return json(500, { ok: false, error: 'Could not read the alert period' }) }
  const period = Object.fromEntries((periodRows || []).map((r) => [r.key, String(r.value || '').trim()]))
  const start = period.attendance_period_start, end = period.attendance_period_end
  if (!DATE.test(start || '') || !DATE.test(end || '')) return json(200, { ok: true, sent: 0, failed: 0, reason: 'no_period' })

  const { data: enr, error: enrErr } = await admin.from('enrollments')
    .select('id, status, students(first_name, last_name, families(email, parent_first_name)), classes(name)')
    .eq('id', enrollmentId).maybeSingle()
  if (enrErr) { console.error('send-attendance-alert: could not read the enrollment —', enrErr); return json(500, { ok: false, error: 'Could not read the enrollment' }) }
  if (!enr || !enr.students) return json(200, { ok: true, sent: 0, failed: 0, reason: 'no_enrollment' })

  const { data: att, error: attErr } = await admin.from('attendance').select('status')
    .eq('enrollment_id', enrollmentId).gte('class_date', start).lte('class_date', end)
  if (attErr) { console.error('send-attendance-alert: could not count attendance —', attErr); return json(500, { ok: false, error: 'Could not count attendance' }) }
  const counts = { tardy: 0, absent: 0 }
  for (const a of att || []) if (a.status === 'tardy' || a.status === 'absent') counts[a.status]++

  const due = CHECKS.filter((c) => counts[c.word] >= c.n)
  if (!due.length) return json(200, { ok: true, sent: 0, failed: 0 })

  const studentName = `${enr.students.first_name || ''} ${enr.students.last_name || ''}`.trim() || 'Your dancer'
  const fam = enr.students.families || {}
  const parentEmail = isSafeEmail(String(fam.email || '').trim()) ? String(fam.email).trim() : ''
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: gmailAddress, pass: gmailAppPassword },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 8000,
  })

  let sent = 0, failed = 0
  const problems = []
  for (const c of due) {
    // The lock. A duplicate means this alert already went out: skip it.
    const { error: lockErr } = await admin.from('attendance_alerts_sent').insert({ enrollment_id: enrollmentId, alert_type: c.type, period_start: start })
    if (lockErr) {
      if (lockErr.code !== '23505') { failed++; problems.push(`tracking table error: ${lockErr.message}`); console.error(`send-attendance-alert: could not record "${c.type}" —`, lockErr) }
      continue
    }
    const { subject, message } = alertEmail({ parentFirstName: fam.parent_first_name, studentName, className: enr.classes?.name, ord: c.n === 2 ? '2nd' : '3rd', word: c.word, n: c.n, periodStart: start, periodEnd: end })
    try {
      await transporter.sendMail({
        from: `"Shine Dance Studio" <${gmailAddress}>`,
        to: gmailAddress,                       // the studio keeps a copy
        bcc: parentEmail ? [parentEmail] : [],  // the family, when there is a usable address
        replyTo: gmailAddress,
        subject: subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
        text: message,
        html: `<div style="font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#222">
          ${escapeHtml(message).replace(/\n/g, '<br>')}
          <hr style="border:none;border-top:1px solid #ddd;margin:22px 0">
          <p style="font-size:13px;color:#666;margin:0">Shine Dance Studio &middot; a ministry of Granada Heights Friends Church</p>
        </div>`,
      })
      sent++
    } catch (e) {
      console.error(`send-attendance-alert: email failed for "${c.type}" (enrollment ${enrollmentId}), releasing the lock so it is retried —`, e)
      await admin.from('attendance_alerts_sent').delete().eq('enrollment_id', enrollmentId).eq('alert_type', c.type).eq('period_start', start)
      failed++
      problems.push(String(e?.message || e))
    }
  }
  return json(failed ? 500 : 200, { ok: !failed, sent, failed, problems })
}

function json(statusCode, payload) {
  return { statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
