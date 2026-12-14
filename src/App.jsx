import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase } from './supabaseClient'

/* ============================================================
   Shine Dance Studio — internal management tool
   One file on purpose: easy to read top to bottom and hand off.
   ============================================================ */

// Sends a BCC email from the Shine Gmail account.
//
// This calls a Netlify Function, NOT a Supabase Edge Function. Supabase's
// edge runtime blocks outbound SMTP ports (25/465/587) at the platform
// level, so Gmail sending could never work from there — the function would
// hang and get killed with no error. Netlify does not block those ports.
//
// The logged-in user's Supabase access token is passed along so the
// function can confirm the request came from a real staff login before it
// sends anything (this replaces the "Verify JWT" setting the old edge
// function had, which Netlify functions don't do automatically).
async function sendFromShine({ subject, message, emails }) {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return { ok: false, error: 'Not signed in' }
    const res = await fetch('/.netlify/functions/send-broadcast', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ subject, message, emails }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data?.ok === false) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

// Deletes a staff login completely (Teacher Access > Remove). See
// netlify/functions/delete-staff-login.mjs for why removing only the
// permissions row was unsafe.
async function deleteStaffLogin(userId) {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return { ok: false, error: 'Not signed in' }
    const res = await fetch('/.netlify/functions/delete-staff-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ user_id: userId }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data?.ok === false) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

// Sets a staff login's password directly, bypassing Supabase's email-link
// reset flow entirely. Built after that flow failed in practice — a reset
// link opened by Gmail's own background link-scanning before the real
// person clicked it, burning the single-use token in about two minutes.
// This has no link, no token, no expiration to race against.
async function resetStaffPassword({ userId, newPassword }) {
  try {
    const { data: { session } } = await supabase.auth.getSession()
    if (!session?.access_token) return { ok: false, error: 'Not signed in' }
    const res = await fetch('/.netlify/functions/reset-staff-password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${session.access_token}`,
      },
      body: JSON.stringify({ user_id: userId, new_password: newPassword }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data?.ok === false) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e?.message || e) }
  }
}

function Modal({ title, onClose, children, onSave, saving, saveLabel = 'Save' }) {
  return (
    <div className="overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head"><h2>{title}</h2></div>
        <div className="modal-body">{children}</div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={onSave} disabled={saving}>{saving ? 'Saving…' : saveLabel}</button>
        </div>
      </div>
    </div>
  )
}

// Click-to-sort table headers, reused across every list screen. Click once
// for ascending, click the same column again to flip to descending.
function useSort(initialKey, initialDir = 'asc') {
  const [key, setKey] = useState(initialKey)
  const [dir, setDir] = useState(initialDir)
  function requestSort(k) {
    if (k === key) setDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else { setKey(k); setDir('asc') }
  }
  return { key, dir, requestSort }
}
function SortTh({ label, sortKey, sort }) {
  const active = sort.key === sortKey
  return (
    <th onClick={() => sort.requestSort(sortKey)} style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }} title="Click to sort">
      {label}<span style={{ color: active ? 'var(--brass)' : 'var(--line)', marginLeft: 4 }}>{active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}</span>
    </th>
  )
}
// getters: { columnKey: (row) => sortableValue }. Rows with no getter for
// the current key pass through unsorted (safe no-op).
// A calendar date (YYYY-MM-DD) in the BROWSER'S OWN timezone.
//
// The obvious-looking new Date().toISOString().slice(0, 10) does NOT do
// this — it converts to UTC first. Pacific is 7-8 hours behind UTC, so
// from 5:00 PM onward (4:00 PM in winter) that returns TOMORROW'S date.
// Shine's classes run into the evening, so attendance marked after a
// late class was defaulting to the next day, and the "next date for this
// class's weekday" helper was computing a day ahead too. That put sheets
// on dates the class doesn't even meet — including a Tuesday class
// showing up with a Wednesday sheet.
function localDateString(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Escapes text before it's written into a print window's HTML.
//
// Every print feature here (rosters, the active list, the door list)
// builds an HTML string and writes it into a new window. Student and
// parent names come from the PUBLIC registration form, so anyone on the
// internet can put anything they like in a name field. Written in raw, a
// name like <img src=x onerror=...> becomes live code the moment staff
// click Print — and that window shares the admin site's origin, so it
// could reach the signed-in session. React escapes text automatically
// everywhere else in the app; these hand-built strings did not.
function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

// The next `count` weekly meeting dates (as M/D) for a class that meets on
// `dayName`, starting on or after `startStr` (YYYY-MM-DD). The start date is
// split into parts and built as a LOCAL date on purpose: parsing it as an
// ISO string would be read as UTC and could land a day early (the same
// timezone trap that put attendance sheets on the wrong date). Returns []
// if the class has no recognizable weekday, so the caller can fall back to
// blank date boxes instead of printing wrong dates.
function classDatesFrom(dayName, startStr, count) {
  const target = CLASS_DAY_ORDER.indexOf(dayName)
  if (target === -1 || !startStr) return []
  const [y, m, d] = startStr.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  const jsTarget = (target + 1) % 7 // JS getDay(): 0=Sunday; CLASS_DAY_ORDER: 0=Monday
  dt.setDate(dt.getDate() + ((jsTarget - dt.getDay() + 7) % 7))
  const out = []
  for (let i = 0; i < count; i++) {
    out.push(`${dt.getMonth() + 1}/${dt.getDate()}`)
    dt.setDate(dt.getDate() + 7)
  }
  return out
}

function rosterByLastName(a, b) {
  const an = `${a.students?.last_name || ''} ${a.students?.first_name || ''}`.trim().toLowerCase()
  const bn = `${b.students?.last_name || ''} ${b.students?.first_name || ''}`.trim().toLowerCase()
  return an.localeCompare(bn)
}

const ROSTER_PRINT_CSS = `
  body{font-family:Georgia,serif;margin:24px;color:#222}
  .cls{page-break-after:always}
  .cls:last-child{page-break-after:auto}
  h1{font-size:19px;margin:0 0 2px} .sub{font-size:13px;color:#555;margin:0 0 12px}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th,td{border:1px solid #999;padding:6px 8px;text-align:left;height:24px}
  th{background:#eee;font-size:11px}
  thead{display:table-header-group}
  tr{page-break-inside:avoid}
  td.n{width:26px;text-align:center;color:#777}
  th.x,td.x{font-size:11px;max-width:110px;overflow-wrap:anywhere}
  th.wk,th.io{text-align:center}
  th.io{font-weight:600}
  td.box{min-width:34px;height:30px;padding:0}
  .wl{margin-top:14px;font-size:13px} .wl b{display:block;margin-bottom:4px}
  .line{margin-top:14px;font-size:13px}
  @media print { body{margin:10mm} }
`

// One class's printable roster section, shared by "Print roster" and
// "Print all class rosters" so the two can never drift apart again.
// opts.layout: 'signin' = In/Out boxes to initial for each week, with the
//   date above each week either filled in automatically or left blank to
//   write in; 'plain' = the original blank date columns.
// The old "Present ✓ / Tardy T / Absent ○" key is gone from both: printed
// rosters are now initialed by students and parents, not marked by
// teachers, so the key only confused people.
function rosterSectionHtml({ cls, enrolled, waitlist, priv, opts }) {
  const showAge = !priv?.hide_student_ages
  const showEmg = !!priv?.show_emergency_contact
  // "Hide waitlisted students" in Privacy Settings. Waitlisted families'
  // names have no business on a sheet that gets passed around a room.
  const showWait = !priv?.hide_waitlist && waitlist.length > 0
  const nm = (r) => (r.students ? esc(`${r.students.first_name} ${r.students.last_name}`) : '—')
  // "Show teacher names" in Privacy Settings (on unless switched off).
  const teacher = priv?.show_teacher_names === false ? '' : (cls.teachers?.name || cls.instructor_name || '')
  const room = cls.rooms?.name || cls.location || ''
  const signin = opts.layout === 'signin'
  const weeks = signin ? opts.weeks : 8
  const dates = signin && opts.dates === 'auto' ? classDatesFrom(cls.day_of_week, opts.startDate, weeks) : []
  // Optional extra columns picked in the print dialog (sizes, contacts…),
  // filtered through Privacy Settings. Cell text is escaped like names are.
  const extras = resolvePrintFields(opts.extraFields, priv, 'roster')
  const lead = (showAge ? 1 : 0) + (showEmg ? 1 : 0) + extras.length
  const exHead = (rowspan) => extras.map((f) => `<th class="x"${rowspan ? ' rowspan="2"' : ''}>${esc(f.label)}</th>`).join('')

  let head
  if (signin) {
    const wkHeads = Array.from({ length: weeks }, (_, i) => `<th class="wk" colspan="2">${dates[i] ? esc(dates[i]) : '&nbsp;&nbsp;&nbsp;/&nbsp;&nbsp;&nbsp;'}</th>`).join('')
    const ioHeads = '<th class="io">In</th><th class="io">Out</th>'.repeat(weeks)
    head = `<thead><tr><th rowspan="2"></th><th rowspan="2">Student</th>${showAge ? '<th rowspan="2">Grade</th>' : ''}${showEmg ? '<th rowspan="2">Emergency</th>' : ''}${exHead(true)}${wkHeads}</tr><tr>${ioHeads}</tr></thead>`
  } else {
    head = `<thead><tr><th></th><th>Student</th>${showAge ? '<th>Grade</th>' : ''}${showEmg ? '<th>Emergency</th>' : ''}${exHead(false)}${'<th>&nbsp;/&nbsp;</th>'.repeat(weeks)}</tr></thead>`
  }
  const cell = signin ? '<td class="box"></td>' : '<td>&nbsp;</td>'
  const blanks = cell.repeat(signin ? weeks * 2 : weeks)
  // The Emergency column used to print empty for every student. It now
  // shows the family's emergency contact (name, relationship, phone).
  const emg = (r) => { const f = r.students?.families; return f ? [f.emergency_contact_name, f.emergency_contact_relationship && `(${f.emergency_contact_relationship})`, f.emergency_contact_phone].filter(Boolean).join(' ') : '' }
  const studentRows = enrolled.map((r, i) =>
    `<tr><td class="n">${i + 1}</td><td>${nm(r)}</td>${showAge ? `<td>${esc(r.students?.grade || '')}</td>` : ''}${showEmg ? `<td class="x">${esc(emg(r))}</td>` : ''}${extras.map((f) => `<td class="x">${esc(f.get(r.students || {}) || '')}</td>`).join('')}${blanks}</tr>`).join('')
  // Two spare rows at the bottom for a late add. (The old version tried to
  // repeat the whole row but only repeated the closing tag, which printed
  // one malformed row instead of two.)
  const spare = `<tr><td class="n">&nbsp;</td><td>&nbsp;</td>${'<td>&nbsp;</td>'.repeat(lead)}${blanks}</tr>`.repeat(2)

  return `<section class="cls">
    <h1>${esc(cls.name)}${cls.level ? ` — ${esc(cls.level)}` : ''}</h1>
    <p class="sub">${esc(cls.day_of_week || '')} ${esc(cls.start_time || '')}${cls.end_time ? `–${esc(cls.end_time)}` : ''}${teacher ? ` · ${esc(teacher)}` : ''}${room ? ` · ${esc(room)}` : ''} · Printed ${new Date().toLocaleDateString()}</p>
    <table>${head}<tbody>${studentRows}${spare}</tbody></table>
    <p class="line">Class Helper: ______________________________ &nbsp;&nbsp; Greeter/Lobby Host: ______________________________ &nbsp;&nbsp; TA: ______________________________</p>
    ${showWait ? `<div class="wl"><b>Waitlist</b>${waitlist.map(nm).join('<br>')}</div>` : ''}
  </section>`
}

// Every email address on a family record: primary parent, 2nd parent, and
// the additional family member/guardian contact. Group email buttons used
// to read only the primary `email` field, so 2nd parents and extra
// contacts were silently left off every "Copy emails" / bulk send even
// though their addresses were on file.
function familyEmails(fam) {
  if (!fam) return []
  return [fam.email, fam.secondary_parent_email, fam.tertiary_parent_email]
    .map((e) => (e || '').trim())
    .filter(Boolean)
}

// ---------------------------------------------------------------------
// Optional "extra info" columns for printed rosters, the printed student
// list, and the copy / Excel export. One catalog drives all three so the
// checkboxes, the printout and the spreadsheet can never disagree.
//
// `priv` ties a field to a Privacy Settings switch. Anything printed or
// exported honors those switches, so a setting like "Hide parent phone
// number" can't be bypassed by ticking a box here. `listOnly` fields are
// offered for the student list but not class rosters (they only make sense
// across students). Rosters already have a built-in Grade column, so the
// roster picker leaves Grade out rather than printing it twice.
const PRINT_FIELD_GROUPS = [
  { title: 'Student', fields: [
    { key: 'grade', label: 'Grade', priv: 'ages', get: (s) => s.grade },
    { key: 'age', label: 'Age', priv: 'ages', get: (s) => s.age },
    { key: 'family', label: 'Family (parent name)', get: (s) => s.families ? `${s.families.parent_first_name || ''} ${s.families.parent_last_name || ''}`.trim() : '' },
    { key: 'classes', label: 'Classes enrolled in', listOnly: true, get: (s, ctx) => ((ctx?.classes || {})[s.id] || []).join(', ') },
    { key: 'status', label: 'Season status', listOnly: true, get: (s) => s.season_status || 'active' },
    { key: 'registered', label: 'Registered on', listOnly: true, get: (s) => s.registered_at ? new Date(s.registered_at).toLocaleDateString() : '' },
    { key: 'medical', label: 'Medical / allergies', priv: 'medical', get: (s) => s.medical_notes },
  ] },
  { title: 'Sizes & measurements', fields: [
    { key: 'size_tshirt', label: 'T-shirt size', get: (s) => s.size_tshirt },
    { key: 'size_leotard', label: 'Leotard size', get: (s) => s.size_leotard },
    { key: 'size_dress', label: 'Dress size', get: (s) => s.size_dress },
    { key: 'size_shoe', label: 'Shoe size', get: (s) => s.size_shoe },
    { key: 'size_girth', label: 'Girth', get: (s) => s.size_girth },
    { key: 'size_height', label: 'Height', get: (s) => s.size_height },
    { key: 'size_waist', label: 'Waist', get: (s) => s.size_waist },
    { key: 'size_bust', label: 'Bust', get: (s) => s.size_bust },
    { key: 'size_hips', label: 'Hips', get: (s) => s.size_hips },
    { key: 'size_inseam', label: 'Inseam', get: (s) => s.size_inseam },
    { key: 'size_measured_on', label: 'Last measured', get: (s) => s.size_measured_on },
    { key: 'size_notes', label: 'Size notes', get: (s) => s.size_notes },
  ] },
  { title: 'Family contact', fields: [
    { key: 'parent_phone', label: 'Parent phone', priv: 'phone', get: (s) => s.families?.phone },
    { key: 'parent_email', label: 'Parent email', get: (s) => s.families?.email },
    { key: 'parent2', label: '2nd parent (name, phone, email)', priv: 'phone', get: (s) => { const f = s.families; return f ? [f.secondary_parent_name, f.secondary_parent_phone, f.secondary_parent_email].filter(Boolean).join(' · ') : '' } },
    { key: 'parent3', label: 'Additional contact (name, phone, email)', priv: 'phone', get: (s) => { const f = s.families; return f ? [f.tertiary_parent_name, f.tertiary_parent_phone, f.tertiary_parent_email].filter(Boolean).join(' · ') : '' } },
    { key: 'emergency', label: 'Emergency contact (name, phone)', priv: 'emergency', get: (s) => { const f = s.families; return f ? [f.emergency_contact_name, f.emergency_contact_phone].filter(Boolean).join(' · ') : '' } },
  ] },
]
const PRINT_FIELDS_ALL = PRINT_FIELD_GROUPS.flatMap((g) => g.fields)
const PRINT_FIELD_KEYS = new Set(PRINT_FIELDS_ALL.map((f) => f.key))

// Why a field is switched off by Privacy Settings, or '' if it is allowed.
// With no settings loaded (null) nothing is blocked here — every printing
// path loads the settings itself first and refuses to print without them.
function printFieldBlockedReason(f, priv) {
  if (!priv || !f.priv) return ''
  if (f.priv === 'ages' && priv.hide_student_ages) return 'hidden by "Hide student ages"'
  if (f.priv === 'phone' && priv.hide_parent_phone) return 'hidden by "Hide parent phone number"'
  if (f.priv === 'emergency' && !priv.show_emergency_contact) return 'off in "Show emergency contact info"'
  if (f.priv === 'medical' && !priv.show_medical_info) return 'off in "Show medical info on rosters"'
  return ''
}

// Selected keys -> the fields that will really appear, in catalog order.
function resolvePrintFields(keys, priv, context) {
  const want = new Set(keys || [])
  return PRINT_FIELDS_ALL.filter((f) => want.has(f.key)
    && !printFieldBlockedReason(f, priv)
    && !(context === 'roster' && (f.listOnly || f.key === 'grade')))
}

// Remembers each picker's ticks in this browser, so the boxes stay the way
// Corrie last set them. Browser storage can be unavailable (private
// windows), so every read and write is wrapped and the page works without.
function usePrintFields(storeKey, defaults) {
  const [sel, setSel] = useState(() => {
    try {
      const v = JSON.parse(localStorage.getItem(storeKey))
      if (Array.isArray(v)) return v.filter((k) => PRINT_FIELD_KEYS.has(k))
    } catch { /* fall through to defaults */ }
    return defaults
  })
  function set(next) {
    setSel(next)
    try { localStorage.setItem(storeKey, JSON.stringify(next)) } catch { /* not saved, still works */ }
  }
  return [sel, set]
}

// Privacy settings for the picker's "switched off" notes. Display only: the
// real enforcement happens again at print / export time.
function usePrivacyForPicker(active) {
  const [priv, setPriv] = useState(null)
  useEffect(() => {
    if (!active) return
    let live = true
    supabase.from('privacy_settings').select('*').eq('id', 1).single().then(({ data }) => { if (live) setPriv(data || null) })
    return () => { live = false }
  }, [active])
  return priv
}

function PrintFieldPicker({ context, selected, onChange, priv }) {
  const groups = PRINT_FIELD_GROUPS
    .map((g) => ({ ...g, fields: g.fields.filter((f) => !(context === 'roster' && (f.listOnly || f.key === 'grade'))) }))
    .filter((g) => g.fields.length)
  const toggle = (k) => onChange(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k])
  function setGroup(g, on) {
    const keys = g.fields.filter((f) => !printFieldBlockedReason(f, priv)).map((f) => f.key)
    onChange(on ? [...new Set([...selected, ...keys])] : selected.filter((k) => !keys.includes(k)))
  }
  const linkBtn = { background: 'none', border: 'none', padding: 0, color: 'var(--brass-dark, #a3741f)', cursor: 'pointer', fontSize: 12.5 }
  return (
    <div style={{ marginTop: 6 }}>
      <p style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--brass-dark, #a3741f)', fontWeight: 600, margin: '14px 0 4px' }}>Extra columns to include</p>
      <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '0 0 6px' }}>
        Tick what you need — your choices are remembered. Anything marked off here is switched off in Privacy Settings.
      </p>
      {groups.map((g) => (
        <div key={g.title} style={{ marginTop: 10 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'baseline' }}>
            <strong style={{ fontSize: 13 }}>{g.title}</strong>
            <button type="button" style={linkBtn} onClick={() => setGroup(g, true)}>all</button>
            <button type="button" style={linkBtn} onClick={() => setGroup(g, false)}>none</button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '4px 14px', marginTop: 4 }}>
            {g.fields.map((f) => {
              const blocked = printFieldBlockedReason(f, priv)
              return (
                <label key={f.key} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13.5, cursor: blocked ? 'not-allowed' : 'pointer', opacity: blocked ? 0.55 : 1 }}>
                  <input type="checkbox" disabled={!!blocked} checked={!blocked && selected.includes(f.key)} onChange={() => toggle(f.key)} style={{ marginTop: 3 }} />
                  <span>{f.label}{blocked && <><br /><span style={{ fontSize: 11.5, color: 'var(--ink-soft)' }}>{blocked}</span></>}</span>
                </label>
              )
            })}
          </div>
        </div>
      ))}
      {context === 'roster' && (
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: 12 }}>
          Printed rosters get passed around a room — only tick contact details you are comfortable with everyone seeing.
        </p>
      )}
    </div>
  )
}

// Spreadsheet-safe text. Names and notes come from public forms, and a
// cell that starts with = or @ is run as a formula when the file or the
// pasted text is opened in Excel, so those get a leading apostrophe.
// Phone numbers like "+1 (555) 123-4567" are left alone.
function sheetText(v) {
  let s = String(v ?? '').replace(/[\r\n\t]+/g, ' ').trim()
  if (/^[=@]/.test(s) || (/^[+-]/.test(s) && !/^[+-][\d\s().-]*$/.test(s))) s = `'${s}`
  return s
}
function toCsv(headers, rows) {
  const q = (v) => `"${sheetText(v).replace(/"/g, '""')}"`
  return '﻿' + [headers, ...rows].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n'
}
function toTsv(headers, rows) {
  return [headers, ...rows].map((r) => r.map(sheetText).join('\t')).join('\n')
}
function downloadTextFile(filename, text, mime) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function applySort(rows, sort, getters) {
  const get = getters[sort.key]
  if (!get) return rows
  return [...rows].sort((a, b) => {
    const av = get(a); const bv = get(b)
    const an = av === null || av === undefined
    const bn = bv === null || bv === undefined
    if (an && bn) return 0
    if (an) return 1 // blanks sort last regardless of direction
    if (bn) return -1
    const cmp = (typeof av === 'number' && typeof bv === 'number') ? av - bv : String(av).localeCompare(String(bv))
    return sort.dir === 'asc' ? cmp : -cmp
  })
}

function Field({ label, ...props }) {
  return (
    <div className="field">
      <label>{label}</label>
      {props.options
        ? <select {...props}>{props.options.map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}</select>
        : props.textarea
          ? <textarea {...props} />
          : <input {...props} />}
    </div>
  )
}

function AuthScreen() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  async function signIn() {
    setBusy(true); setErr('')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) setErr(error.message)
    setBusy(false)
  }
  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="brand">Shine<small>Dance Studio · Staff</small></div>
        <p className="auth-sub">Sign in to manage classes and rosters.</p>
        {err && <div className="auth-err">{err}</div>}
        <div className="field"><label>Email</label>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && signIn()} /></div>
        <div className="field"><label>Password</label>
          <div style={{ position: 'relative' }}>
            <input
              type={showPw ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && signIn()}
              style={{ paddingRight: 56, width: '100%' }}
            />
            <button
              type="button"
              onClick={() => setShowPw((s) => !s)}
              style={{ position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--ink-soft)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', padding: '4px 6px' }}
            >
              {showPw ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>
        <button className="btn" onClick={signIn} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </div>
    </div>
  )
}

function Dashboard({ go }) {
  const [stats, setStats] = useState(null)
  useEffect(() => {
    (async () => {
      // The student number here used to be a raw count of EVERY student
      // row, inactive ones included — so it kept counting dancers who had
      // left, and drifted further from reality every season. It's now
      // active-only, which is what "how many students do we have" actually
      // means. Pulling the rows (rather than a head-count) is what makes
      // the "needs a class" number possible too, since that one depends on
      // whether each student has any enrolled class.
      const [students, families, classes, regs, enr, recital] = await Promise.all([
        supabase.from('students').select('id, season_status, notes'),
        supabase.from('families').select('id', { count: 'exact', head: true }),
        supabase.from('classes').select('id', { count: 'exact', head: true }).eq('active', true),
        // Registrations are saved as already processed (they enroll right
        // away), so the old "processed = false" count was always 0. This is
        // the number that means something: how many came in this week.
        supabase.from('registrations').select('id', { count: 'exact', head: true }).gte('submitted_date', new Date(Date.now() - 7 * 86400000).toISOString()),
        supabase.from('enrollments').select('student_id').eq('status', 'enrolled'),
        // Recital head count (confirmed seats across all shows).
        supabase.rpc('ticket_counts_by_show'),
      ])
      const studentRows = students.data || []
      const hasClass = new Set((enr.data || []).map((e) => e.student_id))
      const activeStudents = studentRows.filter((s) => (s.season_status || 'active') === 'active').length
      // Same definition the Needs a Class screen uses, so the two numbers
      // always agree.
      const needsClass = studentRows.filter((s) => (s.season_status || 'active') === 'inactive' && !hasClass.has(s.id) && !isMergedDuplicate(s)).length
      setStats({
        students: activeStudents,
        needsClass,
        families: families.count ?? 0,
        classes: classes.count ?? 0,
        newReg: regs.count ?? 0,
        recitalPeople: (recital.data || []).reduce((n, r) => n + (Number(r.confirmed_count) || 0), 0),
      })
    })()
  }, [])
  if (!stats) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head"><div><h1>Dashboard</h1><p>A quick read on where things stand.</p></div></div>
      <div className="stat-grid">
        <div className="stat"><div className="num">{stats.students}</div><div className="label">Active students</div></div>
        <div className="stat" style={{ cursor: 'pointer' }} onClick={() => go('needs-class')}>
          <div className="num">{stats.needsClass}</div><div className="label">Needs a class</div></div>
        <div className="stat"><div className="num">{stats.families}</div><div className="label">Families</div></div>
        <div className="stat"><div className="num">{stats.classes}</div><div className="label">Active classes</div></div>
        <div className="stat accent" style={{ cursor: 'pointer' }} onClick={() => go('registrations')}>
          <div className="num">{stats.newReg}</div><div className="label">Registrations this week</div></div>
        {stats.recitalPeople > 0 && (
          <div className="stat" style={{ cursor: 'pointer' }} onClick={() => go('recital')}>
            <div className="num">{stats.recitalPeople}</div><div className="label">Coming to the recital</div></div>
        )}
      </div>
      {stats.newReg > 0 && (
        <div className="card card-pad">
          <strong>{stats.newReg} registration{stats.newReg > 1 ? 's' : ''} in the last 7 days.</strong>{' '}
          <button className="btn small" style={{ marginLeft: 8 }} onClick={() => go('registrations')}>See them</button>
        </div>
      )}
    </>
  )
}

const BLANK_CLASS = { name: '', level: 'Beginner', day_of_week: 'Monday', start_time: '', end_time: '', location: '', capacity: '', instructor_name: '', min_age: '', max_age: '', room_id: '', teacher_id: '', class_mom: '', assistant_name: '', ta_name: '', in_recital: false, active: true }
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const LEVELS = ['Beginner', 'Intermediate', 'Advanced', 'All levels']

const CLASS_DAY_ORDER = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function Classes({ onOpenRoster }) {
  const [rows, setRows] = useState(null)
  const [teachers, setTeachers] = useState([])
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [seasonFilter, setSeasonFilter] = useState('')
  const sort = useSort('class')
  const [clsErr, setClsErr] = useState('')
  const [viewingClass, setViewingClass] = useState(null)
  const [rooms, setRooms] = useState([])
  const [enrollCounts, setEnrollCounts] = useState({})
  const [waitlistCounts, setWaitlistCounts] = useState({})
  const load = useCallback(async () => {
    const [c, t, rm, enr] = await Promise.all([
      supabase.from('classes').select('*, rooms(name), teachers(name)').order('season', { ascending: false }).order('active', { ascending: false }).order('day_of_week'),
      supabase.from('teachers').select('id, name').order('name'),
      supabase.from('rooms').select('id, name').order('name'),
      // Admin can read enrollments directly, so counting both enrolled AND
      // waitlisted per class in one pass, no separate DB function needed.
      supabase.from('enrollments').select('class_id, status').in('status', ['enrolled', 'waitlist']),
    ])
    setRows(c.data || []); setTeachers(t.data || []); setRooms(rm.data || [])
    const em = {}, wm = {}
    for (const e of enr.data || []) {
      if (e.status === 'enrolled') em[e.class_id] = (em[e.class_id] || 0) + 1
      else if (e.status === 'waitlist') wm[e.class_id] = (wm[e.class_id] || 0) + 1
    }
    setEnrollCounts(em); setWaitlistCounts(wm)
    if (!seasonFilter && c.data?.length) setSeasonFilter(c.data[0].season || '')
  }, [seasonFilter])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true)
    const payload = {
      ...edit,
      capacity: edit.capacity === '' ? null : Number(edit.capacity),
      min_age: edit.min_age === '' ? null : Number(edit.min_age),
      max_age: edit.max_age === '' ? null : Number(edit.max_age),
      room_id: edit.room_id || null,
      teacher_id: edit.teacher_id || null,
    }
    delete payload.rooms; delete payload.teachers
    const { error } = edit.id
      ? await supabase.from('classes').update(payload).eq('id', edit.id)
      : await supabase.from('classes').insert(payload)
    setSaving(false)
    if (error) { setClsErr(error.message || 'Could not save. Make sure the database is up to date (run the latest SQL).'); return }
    setEdit(null); load()
  }
  async function toggleActive(c) {
    const { error } = await supabase.from('classes').update({ active: !c.active }).eq('id', c.id)
    if (error) { console.error('Classes: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  async function openDeleteConfirm(c) {
    const [{ count: enrollCount }, { data: enrIds }] = await Promise.all([
      supabase.from('enrollments').select('id', { count: 'exact', head: true }).eq('class_id', c.id),
      supabase.from('enrollments').select('id').eq('class_id', c.id),
    ])
    let attendanceCount = 0
    if (enrIds && enrIds.length) {
      const { count } = await supabase.from('attendance').select('id', { count: 'exact', head: true }).in('enrollment_id', enrIds.map((e) => e.id))
      attendanceCount = count || 0
    }
    setConfirmDelete({ ...c, enrollCount: enrollCount || 0, attendanceCount })
  }
  async function doDelete() {
    setDeleting(true)
    const { error } = await supabase.from('classes').delete().eq('id', confirmDelete.id)
    setDeleting(false)
    if (error) { console.error('Classes: delete failed —', error); alert(`Could not delete: ${error.message}`); return }
    setConfirmDelete(null); setEdit(null); load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  const allSeasons = [...new Set(rows.map((c) => c.season || 'unlabeled'))]
  // A class added while "All seasons" is showing used to get the database's
  // old default season ("2025-2026"), and the public schedule only shows the
  // newest season, so the new class never appeared there.
  const newestSeason = rows.map((c) => c.season).filter(Boolean).sort().reverse()[0] || ''
  let visible = seasonFilter ? rows.filter((c) => (c.season || 'unlabeled') === seasonFilter) : rows
  visible = applySort(visible, sort, {
    // Compound sort keys: primary field first, then a zero-padded day index
    // as a tiebreaker, so classes with the same name group together in
    // calendar day order instead of database-insert order. This is the fix
    // for "classes aren't in any particular order" — sorting by Name is now
    // the default view.
    day: (c) => `${String(CLASS_DAY_ORDER.indexOf(c.day_of_week)).padStart(2, '0')}__${(c.name || '').toLowerCase()}`,
    class: (c) => `${(c.name || '').toLowerCase()}__${String(CLASS_DAY_ORDER.indexOf(c.day_of_week)).padStart(2, '0')}`,
    level: (c) => (c.level || '').toLowerCase(),
    room: (c) => (c.rooms?.name || '').toLowerCase(),
    teacher: (c) => (c.teachers?.name || c.instructor_name || '').toLowerCase(),
    status: (c) => c.active ? 0 : 1,
  })
  visible = [...visible].sort((x, y) => (x.active === y.active) ? 0 : (x.active ? -1 : 1))
  return (
    <>
      <div className="page-head">
        <div><h1>Classes</h1><p>Add or edit a class. Retire pauses a class (and can be restored); delete removes it permanently, from the Edit screen.</p></div>
        <button className="btn" onClick={() => { setClsErr(''); setEdit({ ...BLANK_CLASS, season: seasonFilter || newestSeason || currentSeasonLabel() }) }}>Add class</button>
      </div>
      {allSeasons.length > 1 && (
        <div className="toolbar">
          <select value={seasonFilter} onChange={(e) => setSeasonFilter(e.target.value)}>
            <option value="">All seasons</option>
            {allSeasons
              .map((s) => ({ label: s, count: rows.filter((c) => (c.season || 'unlabeled') === s).length }))
              .sort((a, b) => b.label.localeCompare(a.label))
              .map(({ label, count }) => <option key={label} value={label}>{label} ({count} class{count !== 1 ? 'es' : ''})</option>)}
          </select>
          <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>Showing {visible.length} of {rows.length} classes</span>
        </div>
      )}
      <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 8 }}>Click any column heading below to sort by it.</p>
      {visible.length === 0 ? (
        <div className="card"><div className="empty"><h3>No classes yet</h3><p>Add your first class to start building the schedule.</p><button className="btn" onClick={() => setEdit({ ...BLANK_CLASS, season: seasonFilter || newestSeason || currentSeasonLabel() })}>Add class</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><SortTh label="Class" sortKey="class" sort={sort} /><SortTh label="Level" sortKey="level" sort={sort} /><SortTh label="When" sortKey="day" sort={sort} /><SortTh label="Room" sortKey="room" sort={sort} /><SortTh label="Instructor" sortKey="teacher" sort={sort} /><SortTh label="Status" sortKey="status" sort={sort} /><th></th></tr></thead>
          <tbody>
            {visible.map((c) => (
              <tr key={c.id}>
                <td data-label="Class">
                  <button className="link-like" onClick={() => onOpenRoster && onOpenRoster(c.id)}>{c.name}</button>
                  <br /><span style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>
                    {enrollCounts[c.id] || 0}{c.capacity ? `/${c.capacity}` : ''} enrolled
                    {c.capacity && (enrollCounts[c.id] || 0) >= c.capacity && <span className="pill waitlist" style={{ marginLeft: 6 }}>FULL</span>}
                    {(waitlistCounts[c.id] || 0) > 0 && <span style={{ marginLeft: 6, color: 'var(--brass-dark, #a3741f)', fontWeight: 500 }}>· {waitlistCounts[c.id]} waitlisted</span>}
                  </span>
                </td>
                <td data-label="Level">{c.level}{(c.min_age || c.max_age) && <><br /><span style={{ color: 'var(--ink-soft)', fontSize: 12.5 }}>Ages {c.min_age || '0'}{c.max_age ? `–${c.max_age}` : '+'}</span></>}</td>
                <td data-label="When">{c.day_of_week}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{c.start_time}{c.end_time ? `–${c.end_time}` : ''}</span></td>
                <td data-label="Room">{c.rooms?.name || '—'}</td>
                <td data-label="Instructor">{c.teachers?.name || c.instructor_name || '—'}</td>
                <td data-label="Status"><span className={`pill ${c.active ? 'enrolled' : 'inactive'}`}>{c.active ? 'Active' : 'Retired'}</span></td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setViewingClass(c)}>View</button>
                  <button className="btn ghost small" onClick={() => { setClsErr(''); setEdit(c) }}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(c)}>{c.active ? 'Retire' : 'Restore'}</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit class' : 'Add class'} onClose={() => setEdit(null)} onSave={save} saving={saving}>
          {clsErr && <div className="auth-err" style={{ marginBottom: 4 }}>{clsErr}</div>}
          <Field label="Class name (type anything — add as many classes as you need)" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Tuesday Beginner Ballet" />
          <div className="field row2">
            <Field label="Level" value={edit.level} options={LEVELS} onChange={(e) => setEdit({ ...edit, level: e.target.value })} />
            <Field label="Day" value={edit.day_of_week} options={DAYS} onChange={(e) => setEdit({ ...edit, day_of_week: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Start time" value={edit.start_time} onChange={(e) => setEdit({ ...edit, start_time: e.target.value })} placeholder="4:00 PM" />
            <Field label="End time" value={edit.end_time} onChange={(e) => setEdit({ ...edit, end_time: e.target.value })} placeholder="5:00 PM" />
          </div>
          <Field label="Location" value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value })} placeholder="Fellowship Hall" />
          <div className="field row2">
            <Field label="Teacher" value={edit.teacher_id || ''} options={[{ value: '', label: '— choose —' }, ...teachers.map((t) => ({ value: t.id, label: t.name }))]} onChange={(e) => setEdit({ ...edit, teacher_id: e.target.value })} />
            <Field label="Room" value={edit.room_id || ''} options={[{ value: '', label: '— choose —' }, ...rooms.map((r) => ({ value: r.id, label: r.name }))]} onChange={(e) => setEdit({ ...edit, room_id: e.target.value })} />
          </div>
          <Field label="Capacity (optional)" type="number" value={edit.capacity ?? ''} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} />
          <div className="field row2">
            <Field label="Min age (optional)" type="number" value={edit.min_age ?? ''} onChange={(e) => setEdit({ ...edit, min_age: e.target.value })} placeholder="e.g. 7" />
            <Field label="Max age (optional)" type="number" value={edit.max_age ?? ''} onChange={(e) => setEdit({ ...edit, max_age: e.target.value })} placeholder="e.g. 9, blank = no max" />
          </div>
          <div className="field row2">
            {/* Internal field names (class_mom, assistant_name) kept as-is
                on purpose — only the labels shown to staff changed, per
                Devin's request. Renaming the underlying columns would mean
                a migration for zero real benefit. */}
            <Field label="Class Helper" value={edit.class_mom || ''} onChange={(e) => setEdit({ ...edit, class_mom: e.target.value })} placeholder="Parent helper for this class" />
            <Field label="Greeter/Lobby Host" value={edit.assistant_name || ''} onChange={(e) => setEdit({ ...edit, assistant_name: e.target.value })} placeholder="Greets families, lobby help" />
          </div>
          <Field label="TA" value={edit.ta_name || ''} onChange={(e) => setEdit({ ...edit, ta_name: e.target.value })} placeholder="Teaching assistant" />
          <label className="check" style={{ marginTop: 4 }}>
            <input type="checkbox" checked={!!edit.in_recital} onChange={(e) => setEdit({ ...edit, in_recital: e.target.checked })} />
            <span>This class will be in the recital</span>
          </label>
          {edit.id && (
            <div style={{ marginTop: 6, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
              <button className="btn danger small" onClick={() => openDeleteConfirm(edit)}>Delete this class permanently</button>
              <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: 6 }}>
                For a class pausing between seasons, use <strong>Retire</strong> instead (in the class list) — it can be restored later. Delete is only for classes that are truly done and won't come back.
              </p>
            </div>
          )}
        </Modal>
      )}
      {viewingClass && (
        <div className="overlay" onClick={() => setViewingClass(null)}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>{viewingClass.name}</h2></div>
            <div className="modal-body view-profile">
              <div className="vp-row"><span>Level</span><span>{viewingClass.level || '—'}</span></div>
              <div className="vp-row"><span>When</span><span>{viewingClass.day_of_week} {viewingClass.start_time}{viewingClass.end_time ? `–${viewingClass.end_time}` : ''}</span></div>
              <div className="vp-row"><span>Ages</span><span>{(viewingClass.min_age || viewingClass.max_age) ? `${viewingClass.min_age || 0}${viewingClass.max_age ? `–${viewingClass.max_age}` : '+'}` : '—'}</span></div>
              <div className="vp-row"><span>Room</span><span>{viewingClass.rooms?.name || '—'}</span></div>
              <div className="vp-row"><span>Teacher</span><span>{viewingClass.teachers?.name || viewingClass.instructor_name || '—'}</span></div>
              <div className="vp-row"><span>Greeter/Lobby Host</span><span>{viewingClass.assistant_name || '—'}</span></div>
              <div className="vp-row"><span>Class Helper</span><span>{viewingClass.class_mom || '—'}</span></div>
              <div className="vp-row"><span>TA</span><span>{viewingClass.ta_name || '—'}</span></div>
              <div className="vp-row"><span>Capacity</span><span>{viewingClass.capacity || 'No limit'}</span></div>
              <div className="vp-row"><span>Season</span><span>{viewingClass.season || '—'}</span></div>
              <div className="vp-row"><span>In recital</span><span>{viewingClass.in_recital ? 'Yes' : 'No'}</span></div>
              <div className="vp-row"><span>Status</span><span>{viewingClass.active ? 'Active' : 'Retired'}</span></div>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setViewingClass(null)}>Close</button>
              <button className="btn" onClick={() => { const c = viewingClass; setViewingClass(null); setEdit(c) }}>Edit this class</button>
            </div>
          </div>
        </div>
      )}
      {confirmDelete && (
        <div className="overlay" onClick={() => setConfirmDelete(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>Delete "{confirmDelete.name}"?</h2></div>
            <div className="modal-body">
              <p style={{ fontSize: 14.5 }}>This permanently deletes the class and cannot be undone. It will also permanently erase:</p>
              <ul style={{ margin: '10px 0 10px 20px', fontSize: 14.5 }}>
                <li><strong>{confirmDelete.enrollCount}</strong> enrollment record{confirmDelete.enrollCount !== 1 ? 's' : ''} (current and past students in this class)</li>
                <li><strong>{confirmDelete.attendanceCount}</strong> attendance record{confirmDelete.attendanceCount !== 1 ? 's' : ''} taken for this class</li>
              </ul>
              <p style={{ fontSize: 13.5, color: 'var(--ink-soft)' }}>
                If this class might come back next season, click Cancel and use <strong>Retire</strong> instead — that keeps all of this history safe.
              </p>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setConfirmDelete(null)}>Cancel</button>
              <button className="btn danger" onClick={doDelete} disabled={deleting} style={{ background: 'var(--danger)', color: '#fff', border: 'none' }}>
                {deleting ? 'Deleting…' : 'Yes, permanently delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

const BLANK_FAMILY = {
  parent_first_name: '', parent_last_name: '', email: '', phone: '',
  secondary_parent_name: '', secondary_parent_email: '', secondary_parent_phone: '',
  tertiary_parent_name: '', tertiary_parent_email: '', tertiary_parent_phone: '',
  emergency_contact_name: '', emergency_contact_relationship: '', emergency_contact_phone: '',
  notes: '',
}
function Families() {
  const [rows, setRows] = useState(null)
  const [studentCounts, setStudentCounts] = useState({}) // family_id -> [student names]
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState('active') // active | archived | all
  const [showDupes, setShowDupes] = useState(false)
  const [merging, setMerging] = useState(null) // { groupKey, survivorId }
  const [mergeBusy, setMergeBusy] = useState(false)
  const sort = useSort('parent')

  const load = useCallback(async () => {
    const [{ data: fams }, { data: studs }] = await Promise.all([
      supabase.from('families').select('*').order('parent_last_name'),
      supabase.from('students').select('id, first_name, last_name, family_id'),
    ])
    setRows(fams || [])
    const map = {}
    for (const s of studs || []) {
      if (!s.family_id) continue
      ;(map[s.family_id] = map[s.family_id] || []).push(`${s.first_name} ${s.last_name}`)
    }
    setStudentCounts(map)
  }, [])
  useEffect(() => { load() }, [load])

  async function save() {
    setSaving(true); setSaveErr('')
    const { error } = edit.id
      ? await supabase.from('families').update(edit).eq('id', edit.id)
      : await supabase.from('families').insert(edit)
    setSaving(false)
    if (error) { console.error('Families: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function toggleArchived(f) {
    const { error } = await supabase.from('families').update({ archived: !f.archived }).eq('id', f.id)
    if (error) { console.error('Families: toggleArchived failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }

  // Possible-duplicate detection: same normalized parent name appearing on
  // more than one non-archived family record. Client-side, same logic as
  // the SQL diagnostic from before — just built into the screen now.
  const dupeGroups = (() => {
    if (!rows) return []
    const groups = {}
    for (const f of rows.filter((f) => !f.archived)) {
      const key = `${(f.parent_first_name || '').trim().toLowerCase()} ${(f.parent_last_name || '').trim().toLowerCase()}`
      if (!key.trim()) continue
      ;(groups[key] = groups[key] || []).push(f)
    }
    return Object.values(groups).filter((g) => g.length > 1)
  })()

  const [mergeErr, setMergeErr] = useState('')
  async function runMerge(group, survivorId) {
    setMergeBusy(true); setMergeErr('')
    const others = group.filter((f) => f.id !== survivorId)
    const failed = []
    for (const loser of others) {
      // Move every student off the record being retired onto the survivor —
      // this is what preserves their enrollment/attendance history instead
      // of losing it, which is the whole reason this isn't just a delete.
      //
      // THE FIX: the archive step used to run unconditionally, even if the
      // student re-pointing failed. That's a real data-integrity risk this
      // feature was specifically built to avoid — a failed re-point
      // followed by an unconditional archive would leave a student
      // attached to a family_id that just got hidden, with no obvious way
      // to find them again. Archiving now only happens if the re-point for
      // that record actually succeeded.
      const { error: repointErr } = await supabase.from('students').update({ family_id: survivorId }).eq('family_id', loser.id)
      if (repointErr) {
        console.error('Families merge: re-pointing students failed for', loser.id, repointErr)
        failed.push(`${loser.parent_first_name} ${loser.parent_last_name}`)
        continue // do NOT archive this one — its students may not have moved
      }
      const { error: archiveErr } = await supabase.from('families').update({ archived: true }).eq('id', loser.id)
      if (archiveErr) {
        console.error('Families merge: archiving failed for', loser.id, archiveErr)
        failed.push(`${loser.parent_first_name} ${loser.parent_last_name}`)
      }
    }
    setMergeBusy(false)
    if (failed.length) {
      setMergeErr(`Students were moved, but couldn't fully complete for: ${failed.join(', ')}. Nothing was lost — just re-check these records and try again.`)
      load()
      return
    }
    setMerging(null); load()
  }

  // Bulk shortcut: run every group's merge at once, always keeping whichever
  // record in that group has the most recent created_at. This is exactly
  // "keep today's registration" in practice, since a fresh registration is
  // always the newest record — but it's phrased as "newest," not "today,"
  // so it stays correct even if this gets run on a different day.
  const [bulkPreview, setBulkPreview] = useState(false)
  const [bulkBusy, setBulkBusy] = useState(false)
  // Only records that share an email or phone with the one kept are merged
  // here. Two different families with the same parent name (it happens)
  // are left alone for Corrie to review by hand.
  function familyBulkPlan() {
    return dupeGroups.map((group) => {
      const sorted = group.slice().sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
      const survivor = sorted[0]
      const losers = sorted.slice(1)
      return { survivor, merge: losers.filter((l) => sameFamilyContact(l, survivor)), skip: losers.filter((l) => !sameFamilyContact(l, survivor)) }
    })
  }
  async function runBulkMergeAll() {
    setBulkBusy(true)
    const failed = []
    const skipped = []
    for (const plan of familyBulkPlan()) {
      const survivor = plan.survivor
      for (const l of plan.skip) skipped.push(`${l.parent_first_name} ${l.parent_last_name}`)
      for (const loser of plan.merge) {
        const { error: repointErr } = await supabase.from('students').update({ family_id: survivor.id }).eq('family_id', loser.id)
        if (repointErr) {
          console.error('Families bulk merge: re-pointing students failed for', loser.id, repointErr)
          failed.push(`${loser.parent_first_name} ${loser.parent_last_name}`)
          continue // do NOT archive — same reasoning as the single-merge fix above
        }
        const { error: archiveErr } = await supabase.from('families').update({ archived: true }).eq('id', loser.id)
        if (archiveErr) {
          console.error('Families bulk merge: archiving failed for', loser.id, archiveErr)
          failed.push(`${loser.parent_first_name} ${loser.parent_last_name}`)
        }
      }
    }
    setBulkBusy(false); setBulkPreview(false)
    const msgs = []
    if (failed.length) msgs.push(`These need a second look: ${failed.join(', ')}.`)
    if (skipped.length) msgs.push(`Not merged because the email and phone are different, so they may be different families: ${[...new Set(skipped)].join(', ')}. Use Review to merge them by hand if they are the same family.`)
    if (msgs.length) alert(msgs.join('\n\n'))
    load()
  }

  if (!rows) return <div className="loading">Loading…</div>
  const filtered = applySort(
    rows
      .filter((f) => statusFilter === 'all' ? true : statusFilter === 'archived' ? f.archived : !f.archived)
      .filter((f) => `${f.parent_first_name} ${f.parent_last_name} ${f.email}`.toLowerCase().includes(q.toLowerCase())),
    sort,
    {
      parent: (f) => `${f.parent_last_name} ${f.parent_first_name}`.toLowerCase(),
      contact: (f) => (f.email || f.phone || '').toLowerCase(),
      emergency: (f) => (f.emergency_contact_name || '').toLowerCase(),
      created: (f) => f.created_at || '',
    }
  )
  return (
    <>
      <div className="page-head">
        <div><h1>Families</h1><p>Parent contacts and emergency info.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_FAMILY })}>Add family</button>
      </div>

      {dupeGroups.length > 0 && (
        <div className="card" style={{ marginBottom: 18, borderColor: '#e8cf9f', background: '#fdf9f0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <strong style={{ fontSize: 14.5 }}>{dupeGroups.length} possible duplicate famil{dupeGroups.length > 1 ? 'ies' : 'y'} found</strong>
              <span style={{ color: 'var(--ink-soft)', fontSize: 13, marginLeft: 6 }}>— same parent name appears more than once</span>
            </div>
            <button className="btn ghost small" onClick={() => setShowDupes((s) => !s)}>{showDupes ? 'Hide' : 'Review'}</button>
            <button className="btn small" onClick={() => setBulkPreview(true)}>Keep newest in every group</button>
          </div>
          {showDupes && (
            <div style={{ marginTop: 16 }}>
              {dupeGroups.map((group, gi) => (
                <div key={gi} className="card" style={{ marginBottom: 12, background: '#fff' }}>
                  <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 10 }}>
                    Pick which record to KEEP. Every student on the others gets moved onto the one you pick, then the others are archived (hidden, not deleted — reversible from the Archived filter).
                  </p>
                  {group.slice().sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0)).map((f) => (
                    <div key={f.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 8, marginBottom: 8 }}>
                      <div style={{ fontSize: 13.5 }}>
                        <strong>{f.parent_first_name} {f.parent_last_name}</strong>
                        <span style={{ color: 'var(--ink-soft)' }}> · {f.email || 'no email'} · {f.phone || 'no phone'}</span>
                        <br />
                        <span style={{ color: 'var(--ink-soft)', fontSize: 12.5 }}>
                          Created {f.created_at ? new Date(f.created_at).toLocaleDateString() : 'unknown'} ·{' '}
                          {(studentCounts[f.id] || []).length} student{(studentCounts[f.id] || []).length === 1 ? '' : 's'}
                          {(studentCounts[f.id] || []).length > 0 && `: ${studentCounts[f.id].join(', ')}`}
                        </span>
                      </div>
                      <button
                        className="btn small"
                        disabled={mergeBusy}
                        onClick={() => setMerging({ group, survivorId: f.id, survivorLabel: `${f.parent_first_name} ${f.parent_last_name}` })}
                      >
                        Keep this one
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="toolbar">
        <input placeholder="Search families…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="active">Active only</option>
          <option value="archived">Archived only</option>
          <option value="all">All families</option>
        </select>
      </div>
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No families found</h3><p>Add a family, or adjust your search/filter.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><SortTh label="Parent" sortKey="parent" sort={sort} /><SortTh label="Contact" sortKey="contact" sort={sort} /><SortTh label="Emergency" sortKey="emergency" sort={sort} /><th>Students</th><SortTh label="Created" sortKey="created" sort={sort} /><th></th></tr></thead>
          <tbody>
            {filtered.map((f) => (
              <tr key={f.id} style={f.archived ? { opacity: 0.55 } : undefined}>
                <td data-label="Parent"><strong>{f.parent_first_name} {f.parent_last_name}</strong>{f.archived && <span className="pill waitlist" style={{ marginLeft: 6 }}>Archived</span>}</td>
                <td data-label="Contact">
                  {f.email || '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{f.phone}</span>
                  {(f.secondary_parent_name || f.tertiary_parent_name) && (
                    <div style={{ marginTop: 3 }}>
                      {f.secondary_parent_name && <span className="pill enrolled" style={{ marginRight: 4 }}>+2nd parent</span>}
                      {f.tertiary_parent_name && <span className="pill enrolled">+3rd contact</span>}
                    </div>
                  )}
                </td>
                <td data-label="Emergency">{f.emergency_contact_name || '—'}{f.emergency_contact_relationship && ` (${f.emergency_contact_relationship})`}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{f.emergency_contact_phone}</span></td>
                <td data-label="Students">{(studentCounts[f.id] || []).length || '—'}</td>
                <td data-label="Created">{f.created_at ? new Date(f.created_at).toLocaleDateString() : '—'}</td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setEdit(f)}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleArchived(f)}>{f.archived ? 'Unarchive' : 'Archive'}</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit family' : 'Add family'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          {edit.id && (
            <div style={{ background: 'var(--sand)', border: '1px solid var(--line)', borderRadius: 8, padding: '10px 12px', fontSize: 13.5, marginBottom: 16 }}>
              <strong>Student{(studentCounts[edit.id] || []).length === 1 ? '' : 's'}:</strong>{' '}
              {(studentCounts[edit.id] || []).length ? studentCounts[edit.id].join(', ') : 'None linked to this family yet.'}
            </div>
          )}
          <div className="field row2">
            <Field label="Parent first name" value={edit.parent_first_name} onChange={(e) => setEdit({ ...edit, parent_first_name: e.target.value })} />
            <Field label="Parent last name" value={edit.parent_last_name} onChange={(e) => setEdit({ ...edit, parent_last_name: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
            <Field label="Phone" value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
          </div>

          <p className="form-section-label" style={{ marginTop: 18 }}>2nd Parent (optional)</p>
          <Field label="2nd parent name" value={edit.secondary_parent_name || ''} onChange={(e) => setEdit({ ...edit, secondary_parent_name: e.target.value })} />
          <div className="field row2">
            <Field label="2nd parent email" value={edit.secondary_parent_email || ''} onChange={(e) => setEdit({ ...edit, secondary_parent_email: e.target.value })} />
            <Field label="2nd parent phone number" value={edit.secondary_parent_phone || ''} onChange={(e) => setEdit({ ...edit, secondary_parent_phone: e.target.value })} />
          </div>

          <p className="form-section-label" style={{ marginTop: 18 }}>Additional Family Member / Guardian (optional)</p>
          <Field label="Name" value={edit.tertiary_parent_name || ''} onChange={(e) => setEdit({ ...edit, tertiary_parent_name: e.target.value })} />
          <div className="field row2">
            <Field label="Email" value={edit.tertiary_parent_email || ''} onChange={(e) => setEdit({ ...edit, tertiary_parent_email: e.target.value })} />
            <Field label="Phone number" value={edit.tertiary_parent_phone || ''} onChange={(e) => setEdit({ ...edit, tertiary_parent_phone: e.target.value })} />
          </div>

          <p className="form-section-label" style={{ marginTop: 18 }}>Emergency Contact</p>
          <div className="field row2">
            <Field label="Emergency contact" value={edit.emergency_contact_name} onChange={(e) => setEdit({ ...edit, emergency_contact_name: e.target.value })} />
            <Field label="Relationship" value={edit.emergency_contact_relationship || ''} onChange={(e) => setEdit({ ...edit, emergency_contact_relationship: e.target.value })} placeholder="e.g. Grandparent, neighbor" />
          </div>
          <Field label="Emergency phone" value={edit.emergency_contact_phone} onChange={(e) => setEdit({ ...edit, emergency_contact_phone: e.target.value })} />

          <Field label="Notes" textarea value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} style={{ marginTop: 18 }} />
        </Modal>
      )}
      {merging && (
        <Modal
          title="Merge these families?"
          onClose={() => { setMerging(null); setMergeErr('') }}
          onSave={() => runMerge(merging.group, merging.survivorId)}
          saving={mergeBusy}
          saveLabel={mergeBusy ? 'Merging…' : `Keep "${merging.survivorLabel}"`}
        >
          {mergeErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{mergeErr}</div>}
          <p style={{ fontSize: 14.5 }}>
            Every student currently on the other record{merging.group.length > 2 ? 's' : ''} will be moved onto{' '}
            <strong>{merging.survivorLabel}</strong>. The other record{merging.group.length > 2 ? 's' : ''} will be archived
            (hidden, not deleted) — you can undo this from the Archived filter if it turns out to be wrong.
          </p>
          <p style={{ fontSize: 13, color: 'var(--ink-soft)' }}>
            This does NOT copy contact info between records — {merging.survivorLabel}'s own email/phone/emergency contact stay
            exactly as they are. Edit them by hand afterward if the other record actually had the more current info.
          </p>
        </Modal>
      )}
      {bulkPreview && (
        <Modal
          title={`Merge all ${dupeGroups.length} duplicate group${dupeGroups.length > 1 ? 's' : ''}?`}
          onClose={() => setBulkPreview(false)}
          onSave={runBulkMergeAll}
          saving={bulkBusy}
          saveLabel={bulkBusy ? 'Merging…' : `Merge all ${dupeGroups.length}`}
        >
          <p style={{ fontSize: 14.5, marginBottom: 12 }}>
            In every group below, the record with the most recent "Created" date is kept, and the students on the others move onto
            it. Only records with the same email or phone are merged; same name with different contact details is left for you to
            review by hand. Review the list before confirming:
          </p>
          <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8 }}>
            {familyBulkPlan().map(({ survivor, merge, skip }, gi, all) => (
              <div key={gi} style={{ padding: '10px 12px', borderBottom: gi < all.length - 1 ? '1px solid var(--line)' : 'none', fontSize: 13 }}>
                <span style={{ color: '#2f7d5b', fontWeight: 600 }}>KEEP</span> {survivor.parent_first_name} {survivor.parent_last_name}
                {' '}({survivor.created_at ? new Date(survivor.created_at).toLocaleDateString() : 'unknown'})
                <br />
                <span style={{ color: 'var(--ink-soft)' }}>
                  {merge.length ? `archives ${merge.length} older record${merge.length > 1 ? 's' : ''} with the same email or phone` : 'nothing merged'}
                  {skip.length ? ` · leaves ${skip.length} alone (different email and phone)` : ''}
                </span>
              </div>
            ))}
          </div>
          <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginTop: 12 }}>
            As before, this doesn't copy contact info — it only moves students and archives the older records. Everything here
            is reversible from the Archived filter afterward.
          </p>
        </Modal>
      )}
    </>
  )
}

// A student record retired by the duplicate merge. It is tagged in its
// notes so it never shows up on "Needs a Class" (it has no classes because
// they were moved onto the record that was kept, not because it needs one).
const MERGED_TAG = '[Merged duplicate]'
function isMergedDuplicate(s) { return String(s?.notes || '').includes(MERGED_TAG) }
// Two student records are safe to merge without asking only when they are
// clearly the same child: same family, same parent email, or same birthday.
function sameChild(a, b) {
  if (a.family_id && a.family_id === b.family_id) return true
  const ea = String(a.families?.email || '').trim().toLowerCase(), eb = String(b.families?.email || '').trim().toLowerCase()
  if (ea && ea === eb) return true
  return !!(a.birthday && a.birthday === b.birthday)
}
// Two family records are safe to merge without asking only when they share
// an email address or a phone number, not just a name.
function sameFamilyContact(a, b) {
  const ea = String(a.email || '').trim().toLowerCase(), eb = String(b.email || '').trim().toLowerCase()
  if (ea && ea === eb) return true
  const pa = String(a.phone || '').replace(/\D/g, '').slice(-10), pb = String(b.phone || '').replace(/\D/g, '').slice(-10)
  return pa.length >= 7 && pa === pb
}

const BLANK_STUDENT = { first_name: '', last_name: '', grade: '', level: 'Beginner', family_id: '', season_status: 'inactive', medical_notes: '', notes: '' }
// A student's all-time tardy/absence totals plus a chronological list —
// the "counter/tracker synced with the student record" Corrie asked for.
// Deliberately all-time, not scoped to the current alert period: this is a
// general reference on the student's own record, separate from the
// period-scoped count that decides whether a 2nd/3rd-threshold alert email
// fires. The two numbers can legitimately differ once a new period starts.
function StudentAttendanceSummary({ studentId }) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    setRows(null)
    ;(async () => {
      const { data: enr } = await supabase.from('enrollments').select('id, classes(name)').eq('student_id', studentId)
      const enrMap = {}
      for (const e of enr || []) enrMap[e.id] = e.classes?.name || 'Unknown class'
      const enrIds = Object.keys(enrMap)
      if (!enrIds.length) { setRows([]); return }
      const { data: att } = await supabase.from('attendance').select('class_date, status, absence_reason, enrollment_id').in('enrollment_id', enrIds).order('class_date', { ascending: false })
      setRows((att || []).map((a) => ({ ...a, className: enrMap[a.enrollment_id] })))
    })()
  }, [studentId])
  if (rows === null) return <p style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Loading attendance…</p>
  const tardyCount = rows.filter((r) => r.status === 'tardy').length
  const absentCount = rows.filter((r) => r.status === 'absent').length
  return (
    <>
      <div style={{ display: 'flex', gap: 24, margin: '4px 0 12px' }}>
        <span><strong style={{ fontSize: 20 }}>{tardyCount}</strong> <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>tard{tardyCount === 1 ? 'y' : 'ies'} (all time)</span></span>
        <span><strong style={{ fontSize: 20 }}>{absentCount}</strong> <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>absence{absentCount === 1 ? '' : 's'} (all time)</span></span>
      </div>
      {rows.length === 0 ? (
        <p style={{ fontSize: 13, color: 'var(--ink-soft)' }}>No attendance recorded yet.</p>
      ) : (
        <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8, marginBottom: 4 }}>
          {rows.map((r, i) => (
            <div key={i} style={{ padding: '6px 10px', borderBottom: i < rows.length - 1 ? '1px solid var(--line)' : 'none', fontSize: 13, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <span>{new Date(r.class_date + 'T00:00').toLocaleDateString()} · {r.className}</span>
              <span className={`pill ${r.status === 'present' ? 'enrolled' : r.status === 'tardy' ? 'waitlist' : 'dropped'}`}>{r.status}{r.absence_reason ? ` — ${r.absence_reason}` : ''}</span>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function Students({ needsClassOnly = false } = {}) {
  const [rows, setRows] = useState(null)
  const [families, setFamilies] = useState([])
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState(needsClassOnly ? 'inactive' : 'active')
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [bulkBusy, setBulkBusy] = useState(false)
  const sort = useSort('name')
  const [photoUrls, setPhotoUrls] = useState({})
  const [busyPhoto, setBusyPhoto] = useState('')
  const [viewing, setViewing] = useState(null)
  const [enrollMap, setEnrollMap] = useState({})
  const [enrollIdsByStudent, setEnrollIdsByStudent] = useState({})
  const [showDupes, setShowDupes] = useState(false)
  const [merging, setMerging] = useState(null) // { group, survivorId, survivorLabel }
  const [mergeBusy, setMergeBusy] = useState(false)
  const [mergeErr, setMergeErr] = useState('')
  const [bulkPreview, setBulkPreview] = useState(false)
  const [bulkMergeBusy, setBulkMergeBusy] = useState(false)
  const [enrolling, setEnrolling] = useState(null) // student being enrolled
  const [currentEnrollments, setCurrentEnrollments] = useState([])
  const [availableClasses, setAvailableClasses] = useState([])
  const [pickedClassIds, setPickedClassIds] = useState([])
  const [enrollBusy, setEnrollBusy] = useState(false)
  const [enrollNote, setEnrollNote] = useState('')
  const load = useCallback(async () => {
    const [s, f, enr] = await Promise.all([
      supabase.from('students').select('*, families(*)').order('last_name'),
      supabase.from('families').select('id, parent_first_name, parent_last_name').order('parent_last_name'),
      supabase.from('enrollments').select('id, student_id, class_id, status, classes(name)'),
    ])
    setRows(s.data || []); setFamilies(f.data || [])
    const em = {}
    const eids = {} // student_id -> ALL their enrollments (id, class, status), used by the duplicate merge below
    for (const e of enr.data || []) {
      (eids[e.student_id] = eids[e.student_id] || []).push({ id: e.id, class_id: e.class_id, status: e.status })
      if (e.status !== 'enrolled' || !e.classes) continue
      if (!em[e.student_id]) em[e.student_id] = []
      em[e.student_id].push(e.classes.name)
    }
    setEnrollMap(em)
    setEnrollIdsByStudent(eids)
    // Student photos live in a PRIVATE bucket; signed URLs are staff-only and expire.
    const paths = (s.data || []).map((r) => r.photo_path).filter(Boolean)
    if (paths.length) {
      const { data: signed } = await supabase.storage.from('student-photos').createSignedUrls(paths, 3600)
      const map = {}
      for (const it of signed || []) if (it.signedUrl) map[it.path] = it.signedUrl
      setPhotoUrls(map)
    } else setPhotoUrls({})
  }, [])
  useEffect(() => { load() }, [load])

  // Possible-duplicate detection: same normalized first+last name — the
  // exact scenario Devin described, where a parent logging back in to add
  // a class re-did the whole registration instead of finding their
  // existing one, creating a second student record. Same pattern already
  // used for duplicate Families, adapted for students: the real risk here
  // is different, though — a duplicate family often has nothing attached
  // and is safe to just archive, but BOTH duplicate student records here
  // are likely to have REAL, DIFFERENT enrollments (the original classes
  // on one, the newly-added class on the other), so the merge needs to
  // actually move enrollments over, not just hide an empty leftover.
  const dupeGroups = (() => {
    if (!rows) return []
    const groups = {}
    // THE FIX: this used to group every student regardless of status —
    // so after a successful merge (the loser correctly marked Inactive),
    // that same record kept showing up in this exact same group forever,
    // since nothing here checked status at all. It looked exactly like
    // the merge silently did nothing, even when it had genuinely worked.
    // Families already filters out archived records the same way; this
    // just brings Students in line with that.
    for (const s of rows.filter((s) => (s.season_status || 'active') === 'active')) {
      const key = `${(s.first_name || '').trim().toLowerCase()} ${(s.last_name || '').trim().toLowerCase()}`
      if (!key.trim()) continue
      ;(groups[key] = groups[key] || []).push(s)
    }
    return Object.values(groups).filter((g) => g.length > 1)
  })()

  // Moves one duplicate record's classes onto the record being kept.
  // A class the kept record is ALREADY in is not moved (that would list the
  // child twice on the roster and count them twice against capacity); that
  // copy is marked Dropped instead, so its attendance history is kept.
  // The retired record is then marked Inactive and tagged as a merged
  // duplicate, which keeps it off "Needs a Class". Returns an error message,
  // or '' on success.
  async function mergeOneStudent(loser, survivor, survivorClassIds) {
    const loserEnr = enrollIdsByStudent[loser.id] || []
    const move = loserEnr.filter((e) => !survivorClassIds.has(e.class_id))
    const dup = loserEnr.filter((e) => survivorClassIds.has(e.class_id) && e.status !== 'dropped')
    if (move.length) {
      const { error } = await supabase.from('enrollments').update({ student_id: survivor.id }).in('id', move.map((e) => e.id))
      if (error) { console.error('Students merge: moving enrollments failed for', loser.id, error); return error.message }
      for (const e of move) if (e.status !== 'dropped') survivorClassIds.add(e.class_id)
    }
    if (dup.length) {
      const { error } = await supabase.from('enrollments').update({ status: 'dropped' }).in('id', dup.map((e) => e.id))
      if (error) { console.error('Students merge: dropping same-class enrollments failed for', loser.id, error); return error.message }
    }
    const note = `${MERGED_TAG} Merged into ${survivor.first_name} ${survivor.last_name} on ${new Date().toLocaleDateString()}.`
    const { error: statusErr } = await supabase.from('students').update({ season_status: 'inactive', notes: loser.notes ? `${note}\n${loser.notes}` : note }).eq('id', loser.id)
    if (statusErr) { console.error('Students merge: marking inactive failed for', loser.id, statusErr); return statusErr.message }
    return ''
  }
  const activeClassIds = (studentId) => new Set((enrollIdsByStudent[studentId] || []).filter((e) => e.status !== 'dropped').map((e) => e.class_id))

  async function runStudentMerge(group, survivorId) {
    setMergeBusy(true); setMergeErr('')
    const survivor = group.find((s) => s.id === survivorId)
    const keep = activeClassIds(survivorId)
    const failed = []
    for (const loser of group.filter((s) => s.id !== survivorId)) {
      if (await mergeOneStudent(loser, survivor, keep)) failed.push(`${loser.first_name} ${loser.last_name}`)
    }
    setMergeBusy(false)
    if (failed.length) {
      setMergeErr(`Couldn't fully complete for: ${failed.join(', ')}. Nothing was lost. Re-check these records and try again.`)
      load()
      return
    }
    setMerging(null); load()
  }

  // "Keep newest in every group" only merges records that are clearly the
  // same child (same family, same parent email or same birthday). Two
  // different children who happen to share a name are left alone for
  // Corrie to look at by hand.
  function bulkPlan() {
    return dupeGroups.map((group) => {
      const sorted = group.slice().sort((a, b) => new Date(b.registered_at || b.created_at || 0) - new Date(a.registered_at || a.created_at || 0))
      const survivor = sorted[0]
      const losers = sorted.slice(1)
      return { survivor, merge: losers.filter((l) => sameChild(l, survivor)), skip: losers.filter((l) => !sameChild(l, survivor)) }
    })
  }
  async function runBulkStudentMerge() {
    setBulkMergeBusy(true)
    const failed = []
    const skipped = []
    for (const plan of bulkPlan()) {
      const keep = activeClassIds(plan.survivor.id)
      for (const loser of plan.merge) {
        if (await mergeOneStudent(loser, plan.survivor, keep)) failed.push(`${loser.first_name} ${loser.last_name}`)
      }
      for (const l of plan.skip) skipped.push(`${l.first_name} ${l.last_name}`)
    }
    setBulkMergeBusy(false); setBulkPreview(false)
    const msgs = []
    if (failed.length) msgs.push(`These need a second look: ${failed.join(', ')}.`)
    if (skipped.length) msgs.push(`Not merged because they may be different children (different family, email and birthday): ${[...new Set(skipped)].join(', ')}. Use Review to merge them by hand if they are the same child.`)
    if (msgs.length) alert(msgs.join('\n\n'))
    load()
  }

  // Print / copy / export the student list with whatever columns are ticked.
  // One alphabetized list of students (NOT grouped by class). Scope is
  // chosen in the dialog; the columns come from the shared catalog, and
  // Privacy Settings are applied at the moment of printing or exporting.
  const [listAsk, setListAsk] = useState(false)
  const [listScope, setListScope] = useState('active')
  const [listFields, setListFields] = usePrintFields('shine_print_fields_list', ['grade', 'family'])
  const [listNote, setListNote] = useState('')
  const listPriv = usePrivacyForPicker(listAsk)
  function listScopeRows() {
    let r = rows
    if (listScope === 'active') r = rows.filter((s) => (s.season_status || 'active') === 'active')
    else if (listScope === 'shown') r = filtered
    else if (listScope === 'selected') r = rows.filter((s) => selectedIds.has(s.id))
    return r.slice().sort((a, b) => `${a.last_name} ${a.first_name}`.toLowerCase().localeCompare(`${b.last_name} ${b.first_name}`.toLowerCase()))
  }
  // Same privacy guard the roster print uses: if the settings can't be
  // read, nothing is produced rather than guessing.
  async function buildList() {
    const { data: priv, error } = await supabase.from('privacy_settings').select('*').eq('id', 1).single()
    if (error || !priv) {
      console.error('Student list: could not load privacy settings —', error)
      alert('Could not load the privacy settings, so nothing was produced (it could show details you have chosen to hide). Please try again.')
      return null
    }
    const fields = resolvePrintFields(listFields, priv, 'list')
    const list = listScopeRows()
    return { fields, list, ctx: { classes: enrollMap } }
  }
  function flashListNote(msg) { setListNote(msg); setTimeout(() => setListNote(''), 3500) }
  async function printStudentList() {
    const b = await buildList(); if (!b) return
    const { fields, list, ctx } = b
    const wide = fields.length > 5
    const w = window.open('', '_blank')
    if (!w) { alert('Your browser blocked the print window. Allow pop-ups for this site and try again.'); return }
    w.document.write(`<!doctype html><html><head><title>Student list</title><style>
      body{font-family:Georgia,serif;margin:28px;color:#222}
      h1{font-size:19px;margin:0 0 2px} .sub{font-size:13px;color:#555;margin:0 0 14px}
      table{width:100%;border-collapse:collapse;font-size:${wide ? 11.5 : 13}px}
      th,td{border:1px solid #999;padding:${wide ? 5 : 7}px 7px;text-align:left;overflow-wrap:anywhere;vertical-align:top}
      th{background:#eee;font-size:11px} td:first-child{width:34px;text-align:center;color:#777}
      thead{display:table-header-group} tr{page-break-inside:avoid}
      @page{size:${fields.length > 7 ? 'landscape' : 'portrait'}}
      @media print { body{margin:10mm} }
    </style></head><body>
      <h1>Students</h1>
      <p class="sub">${list.length} student${list.length === 1 ? '' : 's'} · alphabetical by last name · Printed ${new Date().toLocaleDateString()}</p>
      <table><thead><tr><th></th><th>Student</th>${fields.map((f) => `<th>${esc(f.label)}</th>`).join('')}</tr></thead><tbody>
      ${list.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(`${s.first_name} ${s.last_name}`)}</td>${fields.map((f) => `<td>${esc(f.get(s, ctx) || '')}</td>`).join('')}</tr>`).join('')}
      </tbody></table>
    </body></html>`)
    w.document.close(); w.focus(); w.print()
  }
  // Spreadsheet columns: last and first name split so it sorts and filters
  // properly in Excel, then the ticked fields.
  function listTable(b) {
    const headers = ['Last name', 'First name', ...b.fields.map((f) => f.label)]
    const data = b.list.map((s) => [s.last_name, s.first_name, ...b.fields.map((f) => f.get(s, b.ctx) || '')])
    return { headers, data }
  }
  async function copyStudentList() {
    const b = await buildList(); if (!b) return
    const { headers, data } = listTable(b)
    try {
      await navigator.clipboard.writeText(toTsv(headers, data))
      flashListNote(`Copied ${data.length} student${data.length === 1 ? '' : 's'} ✓ — paste into Excel or Google Sheets`)
    } catch (e) {
      console.error('Student list: copy failed —', e)
      flashListNote('Could not copy — your browser blocked it. Try "Download for Excel" instead.')
    }
  }
  async function downloadStudentList() {
    const b = await buildList(); if (!b) return
    const { headers, data } = listTable(b)
    downloadTextFile(`shine-students-${localDateString()}.csv`, toCsv(headers, data), 'text/csv;charset=utf-8')
    flashListNote(`Downloaded ${data.length} student${data.length === 1 ? '' : 's'} ✓ — opens in Excel`)
  }

  const [confirmDelete, setConfirmDelete] = useState(null)
  const [deleting, setDeleting] = useState(false)
  async function openDeleteConfirm(s) {
    const [{ count: enrollCount }, { data: enrIds }] = await Promise.all([
      supabase.from('enrollments').select('id', { count: 'exact', head: true }).eq('student_id', s.id),
      supabase.from('enrollments').select('id').eq('student_id', s.id),
    ])
    let attendanceCount = 0
    if (enrIds && enrIds.length) {
      const { count } = await supabase.from('attendance').select('id', { count: 'exact', head: true }).in('enrollment_id', enrIds.map((e) => e.id))
      attendanceCount = count || 0
    }
    setConfirmDelete({ ...s, enrollCount: enrollCount || 0, attendanceCount })
  }
  async function doDelete() {
    setDeleting(true)
    const { error } = await supabase.from('students').delete().eq('id', confirmDelete.id)
    setDeleting(false)
    if (error) { console.error('Students: delete failed —', error); alert(`Could not delete: ${error.message}`); return }
    setConfirmDelete(null); setEdit(null); load()
  }
  function toggleSelect(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }
  function toggleSelectAll(visibleIds) {
    setSelectedIds((prev) => {
      const allSelected = visibleIds.every((id) => prev.has(id))
      if (allSelected) {
        const next = new Set(prev)
        visibleIds.forEach((id) => next.delete(id))
        return next
      }
      return new Set([...prev, ...visibleIds])
    })
  }
  async function bulkSetStatus(status) {
    if (!selectedIds.size) return
    setBulkBusy(true)
    const { error } = await supabase.from('students').update({ season_status: status }).in('id', [...selectedIds])
    setBulkBusy(false)
    if (error) { console.error('Students: bulkSetStatus failed —', error); alert(`Could not update: ${error.message}`); return }
    setSelectedIds(new Set()); load()
  }
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(null)
  const [bulkDeleting, setBulkDeleting] = useState(false)
  function selectAllInactive() {
    setSelectedIds(new Set((rows || []).filter((r) => r.season_status === 'inactive').map((r) => r.id)))
  }
  async function openBulkDeleteConfirm() {
    if (!selectedIds.size) return
    const ids = [...selectedIds]
    const { count: enrollCount } = await supabase.from('enrollments').select('id', { count: 'exact', head: true }).in('student_id', ids)
    const { data: enrIds } = await supabase.from('enrollments').select('id').in('student_id', ids)
    let attendanceCount = 0
    if (enrIds && enrIds.length) {
      const { count } = await supabase.from('attendance').select('id', { count: 'exact', head: true }).in('enrollment_id', enrIds.map((e) => e.id))
      attendanceCount = count || 0
    }
    setBulkDeleteConfirm({ count: ids.length, enrollCount: enrollCount || 0, attendanceCount })
  }
  async function doBulkDelete() {
    setBulkDeleting(true)
    const { error } = await supabase.from('students').delete().in('id', [...selectedIds])
    setBulkDeleting(false)
    if (error) { console.error('Students: bulk delete failed —', error); alert(`Could not delete: ${error.message}`); return }
    setBulkDeleteConfirm(null); setSelectedIds(new Set()); load()
  }
  async function uploadPhoto(s, e) {
    const file = e.target.files?.[0]; if (!file) return
    setBusyPhoto(s.id)
    const path = `students/${s.id}-${Date.now()}.jpg`
    const { error: uploadErr } = await supabase.storage.from('student-photos').upload(path, file, { upsert: true, contentType: file.type })
    if (uploadErr) {
      console.error('Students: photo upload failed —', uploadErr)
      setBusyPhoto('')
      alert(`Could not upload photo: ${uploadErr.message}`)
      return
    }
    const { error: updateErr } = await supabase.from('students').update({ photo_path: path }).eq('id', s.id)
    setBusyPhoto('')
    if (updateErr) { console.error('Students: saving photo_path failed —', updateErr); alert(`Photo uploaded but could not save: ${updateErr.message}`); return }
    load()
  }
  // Pulls the SAME active classes shown on the Classes page — nothing
  // separate to keep in sync. Also loads this student's CURRENT
  // enrollments (any non-dropped status) so they can be dropped/removed
  // right here, not just added to.
  async function openEnroll(s) {
    setEnrolling(s); setPickedClassIds([]); setEnrollNote('')
    await refreshEnrollModal(s)
  }
  async function refreshEnrollModal(s) {
    const [{ data: cls }, { data: existing }] = await Promise.all([
      supabase.from('classes').select('id, name, day_of_week, start_time, capacity').eq('active', true).order('name'),
      supabase.from('enrollments').select('id, class_id, status, classes(name, day_of_week, start_time)').eq('student_id', s.id).neq('status', 'dropped'),
    ])
    setCurrentEnrollments(existing || [])
    const already = new Set((existing || []).map((e) => e.class_id))
    setAvailableClasses((cls || []).map((c) => ({ ...c, alreadyEnrolled: already.has(c.id) })))
  }
  function togglePickClass(id) {
    setPickedClassIds((ids) => ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])
  }
  async function confirmEnroll() {
    if (!pickedClassIds.length) { setEnrollNote('Pick at least one class.'); return }
    setEnrollBusy(true)
    let waitlistedCount = 0
    let errorCount = 0
    for (const classId of pickedClassIds) {
      const cls = availableClasses.find((c) => c.id === classId)
      const status = await enrollStudentInClass(enrolling.id, classId, cls?.capacity)
      if (status === 'waitlist') waitlistedCount++
      if (status === 'error') errorCount++
    }
    setEnrollBusy(false); setPickedClassIds([])
    setEnrollNote(
      errorCount ? `${errorCount} class${errorCount > 1 ? 'es' : ''} could NOT be saved — check the console and try again.`
      : waitlistedCount ? `Enrolled — ${waitlistedCount} class${waitlistedCount > 1 ? 'es' : ''} full, added to waitlist instead.`
      : 'Enrolled ✓'
    )
    await refreshEnrollModal(enrolling)
    setTimeout(() => setEnrollNote(''), errorCount ? 6000 : 2500)
    load()
  }
  // Drop = keep the history (attendance stays attached), just marks them
  // no longer active in that class. Remove = permanently delete the
  // enrollment row. Same distinction the Enrollments screen already uses.
  async function unenrollDrop(enr) {
    const { error } = await supabase.from('enrollments').update({ status: 'dropped' }).eq('id', enr.id)
    if (error) { console.error('Students: unenrollDrop failed —', error); alert(`Could not drop: ${error.message}`); return }
    await refreshEnrollModal(enrolling); load()
  }
  async function unenrollRemove(enr) {
    if (!(await confirmRemoveEnrollment(enr.id))) return
    const { error } = await supabase.from('enrollments').delete().eq('id', enr.id)
    if (error) { console.error('Students: unenrollRemove failed —', error); alert(`Could not remove: ${error.message}`); return }
    await refreshEnrollModal(enrolling); load()
  }
  const [saveErr, setSaveErr] = useState('')
  async function save() {
    setSaving(true); setSaveErr('')
    const payload = { ...edit, family_id: edit.family_id || null }
    delete payload.families
    const { error } = edit.id
      ? await supabase.from('students').update(payload).eq('id', edit.id)
      : await supabase.from('students').insert(payload)
    setSaving(false)
    if (error) { setSaveErr(error.message || 'Could not save. Make sure the database is up to date.'); return }
    setEdit(null); load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  const famOptions = [{ value: '', label: '— none —' }, ...families.map((f) => ({ value: f.id, label: `${f.parent_first_name} ${f.parent_last_name}` }))]
  const filtered = applySort(
    rows
      .filter((s) => `${s.first_name} ${s.last_name}`.toLowerCase().includes(q.toLowerCase()))
      .filter((s) => statusFilter === 'all' ? true : (s.season_status || 'active') === statusFilter)
      // This is what makes this view actually mean "needs a class," not
      // just "inactive" — someone who registered, picked "Not sure yet,"
      // and hasn't been placed anywhere shows up here. An inactive student
      // who WAS placed and later dropped everything would too, which is
      // arguably still useful (they also need attention), but the primary
      // case this solves is Corrie's: a real registration with nowhere to
      // land except the raw Registrations log.
      .filter((s) => !needsClassOnly || (!(enrollMap[s.id] && enrollMap[s.id].length) && !isMergedDuplicate(s))),
    sort,
    {
      name: (s) => `${s.last_name} ${s.first_name}`.toLowerCase(),
      grade: (s) => s.grade || '',
      age: (s) => s.age || '',
      family: (s) => s.families ? `${s.families.parent_last_name} ${s.families.parent_first_name}`.toLowerCase() : '',
      registered: (s) => s.registered_at || '',
    }
  )

  // Counts are computed from the full `rows` list, NOT from `filtered` —
  // they're meant to answer "how many students do we have," which
  // shouldn't change just because someone typed in the search box or
  // flipped to the Inactive filter.
  //
  // "Needs a class" deliberately uses the exact same definition as the
  // Needs a Class screen itself (inactive AND no enrolled classes). If
  // these two ever used different rules, the number here wouldn't match
  // the number of rows on that screen, which is worse than showing no
  // number at all.
  const activeCount = rows.filter((s) => (s.season_status || 'active') === 'active').length
  const needsClassCount = rows.filter((s) =>
    (s.season_status || 'active') === 'inactive' && !(enrollMap[s.id] && enrollMap[s.id].length) && !isMergedDuplicate(s)
  ).length
  // On "Needs a Class": a record with the same name as an ACTIVE student is
  // most likely a duplicate left behind by an older merge, not a child who
  // still needs placing. Flagged so Corrie can check and delete it.
  const activeNames = new Set(rows.filter((s) => (s.season_status || 'active') === 'active').map((s) => `${(s.first_name || '').trim().toLowerCase()} ${(s.last_name || '').trim().toLowerCase()}`))
  const looksLikeOldDuplicate = (s) => needsClassOnly && activeNames.has(`${(s.first_name || '').trim().toLowerCase()} ${(s.last_name || '').trim().toLowerCase()}`)

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{needsClassOnly ? 'Needs a Class' : 'Students'}</h1>
          <p>{needsClassOnly
            ? `Registered but not placed in a class yet — usually because they picked "Not sure yet" at registration, or a class they picked no longer exists. ${filtered.length} right now.`
            : `${activeCount} active student${activeCount === 1 ? '' : 's'}${needsClassCount > 0 ? ` · ${needsClassCount} still need${needsClassCount === 1 ? 's' : ''} a class` : ''}${filtered.length !== activeCount ? ` · showing ${filtered.length}` : ''}`}</p>
        </div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_STUDENT })}>Add student</button>
      </div>
      {!needsClassOnly && dupeGroups.length > 0 && (
        <div className="card" style={{ marginBottom: 18, borderColor: '#e8cf9f', background: '#fdf9f0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <strong style={{ fontSize: 14.5 }}>{dupeGroups.length} possible duplicate student{dupeGroups.length > 1 ? 's' : ''} found</strong>
              <span style={{ color: 'var(--ink-soft)', fontSize: 13, marginLeft: 6 }}>— same name appears more than once, most often from a parent registering twice to add a second class</span>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn ghost small" onClick={() => setShowDupes((s) => !s)}>{showDupes ? 'Hide' : 'Review'}</button>
              <button className="btn small" onClick={() => setBulkPreview(true)}>Keep newest in every group</button>
            </div>
          </div>
          {showDupes && (
            <div style={{ marginTop: 16 }}>
              {dupeGroups.map((group, gi) => (
                <div key={gi} className="card" style={{ marginBottom: 12, background: '#fff' }}>
                  <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 10 }}>
                    Pick which record to KEEP. Every class enrollment on the others gets moved onto the one you pick, then the others are marked Inactive (hidden from the default view, not deleted — reversible from the Inactive filter).
                  </p>
                  {group.slice().sort((a, b) => new Date(b.registered_at || 0) - new Date(a.registered_at || 0)).map((s) => (
                    <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 8, marginBottom: 8 }}>
                      <div style={{ fontSize: 13.5 }}>
                        <strong>{s.first_name} {s.last_name}</strong>
                        <span style={{ color: 'var(--ink-soft)' }}> · Family: {s.families ? `${s.families.parent_first_name} ${s.families.parent_last_name}` : 'none linked'}</span>
                        <br />
                        <span style={{ color: 'var(--ink-soft)', fontSize: 12.5 }}>
                          Registered {s.registered_at ? new Date(s.registered_at).toLocaleDateString() : 'unknown'} · Status: {s.season_status || 'active'} ·{' '}
                          {(enrollMap[s.id] || []).length ? `Classes: ${enrollMap[s.id].join(', ')}` : 'No enrolled classes'}
                        </span>
                      </div>
                      <button
                        className="btn small"
                        disabled={mergeBusy}
                        onClick={() => setMerging({ group, survivorId: s.id, survivorLabel: `${s.first_name} ${s.last_name}` })}
                      >
                        Keep this one
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="toolbar">
        <input placeholder="Search students…" value={q} onChange={(e) => setQ(e.target.value)} />
        {!needsClassOnly && (
          <>
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
              <option value="all">All students</option>
            </select>
            <button className="btn ghost small" onClick={selectAllInactive}>Select all Inactive</button>
            <button className="btn ghost small" onClick={() => setListAsk(true)}>Print / Export list</button>
          </>
        )}
        {selectedIds.size > 0 && (
          <>
            <div className="spacer" />
            <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{selectedIds.size} selected</span>
            {!needsClassOnly && (
              <>
                <button className="btn ghost small" disabled={bulkBusy} onClick={() => bulkSetStatus('inactive')}>Mark Inactive</button>
                <button className="btn ghost small" disabled={bulkBusy} onClick={() => bulkSetStatus('active')}>Mark Active</button>
                <button className="btn danger small" disabled={bulkBusy} onClick={openBulkDeleteConfirm}>Delete selected</button>
              </>
            )}
            <EmailGroupButton
              emails={[...new Set(rows.filter((s) => selectedIds.has(s.id)).flatMap((s) => familyEmails(s.families)))]}
              label={`${selectedIds.size} selected famil${selectedIds.size === 1 ? 'y' : 'ies'}`}
            />
            <button className="btn ghost small" onClick={() => setSelectedIds(new Set())}>Clear</button>
          </>
        )}
      </div>
      {bulkDeleteConfirm && (
        <Modal
          title="Delete selected students?"
          onClose={() => setBulkDeleteConfirm(null)}
          onSave={doBulkDelete}
          saving={bulkDeleting}
          saveLabel={bulkDeleting ? 'Deleting…' : `Delete ${bulkDeleteConfirm.count} student${bulkDeleteConfirm.count > 1 ? 's' : ''}`}
        >
          <p style={{ fontSize: 14.5 }}>
            This permanently deletes <strong>{bulkDeleteConfirm.count}</strong> student{bulkDeleteConfirm.count > 1 ? 's' : ''},
            along with <strong>{bulkDeleteConfirm.enrollCount}</strong> enrollment{bulkDeleteConfirm.enrollCount === 1 ? '' : 's'} and{' '}
            <strong>{bulkDeleteConfirm.attendanceCount}</strong> attendance record{bulkDeleteConfirm.attendanceCount === 1 ? '' : 's'} tied to them.
            This cannot be undone.
          </p>
          <p style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Family records for these students are NOT deleted — only the student records themselves.</p>
        </Modal>
      )}
      {merging && (
        <Modal
          title="Merge these students?"
          onClose={() => { setMerging(null); setMergeErr('') }}
          onSave={() => runStudentMerge(merging.group, merging.survivorId)}
          saving={mergeBusy}
          saveLabel={mergeBusy ? 'Merging…' : `Keep "${merging.survivorLabel}"`}
        >
          {mergeErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{mergeErr}</div>}
          <p style={{ fontSize: 14.5 }}>
            Every class enrollment currently on the other record{merging.group.length > 2 ? 's' : ''} will be moved onto{' '}
            <strong>{merging.survivorLabel}</strong> (a class they are both in is kept once, and the extra copy is marked Dropped so its attendance history stays). The other record{merging.group.length > 2 ? 's' : ''} will be marked Inactive and noted as a merged duplicate,
            so {merging.group.length > 2 ? 'they do' : 'it does'} not show on Needs a Class. Nothing is deleted.
          </p>
        </Modal>
      )}
      {bulkPreview && (
        <Modal
          title={`Merge all ${dupeGroups.length} duplicate group${dupeGroups.length > 1 ? 's' : ''}?`}
          onClose={() => setBulkPreview(false)}
          onSave={runBulkStudentMerge}
          saving={bulkMergeBusy}
          saveLabel={bulkMergeBusy ? 'Merging…' : `Merge all ${dupeGroups.length}`}
        >
          <p style={{ fontSize: 14.5, marginBottom: 12 }}>
            In every group below, the record with the most recent "Registered" date is kept, and the classes from the others
            move onto it. Only records that are clearly the same child (same family, parent email or birthday) are merged.
            Review before confirming:
          </p>
          <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 8 }}>
            {bulkPlan().map(({ survivor, merge, skip }, gi, all) => (
              <div key={gi} style={{ padding: '10px 12px', borderBottom: gi < all.length - 1 ? '1px solid var(--line)' : 'none', fontSize: 13 }}>
                <span style={{ color: '#2f7d5b', fontWeight: 600 }}>KEEP</span> {survivor.first_name} {survivor.last_name}
                {' '}({survivor.registered_at ? new Date(survivor.registered_at).toLocaleDateString() : 'unknown'})
                <br />
                <span style={{ color: 'var(--ink-soft)' }}>
                  {merge.length ? `merges ${merge.length} older record${merge.length > 1 ? 's' : ''} into it` : 'nothing merged'}
                  {skip.length ? ` · leaves ${skip.length} alone (may be a different child)` : ''}
                </span>
              </div>
            ))}
          </div>
        </Modal>
      )}
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No students found</h3><p>Add a student, or adjust your search.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th style={{ width: 32 }}><input type="checkbox" checked={filtered.length > 0 && filtered.every((s) => selectedIds.has(s.id))} onChange={() => toggleSelectAll(filtered.map((s) => s.id))} /></th><SortTh label="Student" sortKey="name" sort={sort} /><SortTh label="Grade" sortKey="grade" sort={sort} /><SortTh label="Age" sortKey="age" sort={sort} /><th>Classes</th><SortTh label="Family" sortKey="family" sort={sort} /><SortTh label="Registered" sortKey="registered" sort={sort} /><th></th></tr></thead>
          <tbody>
            {filtered.map((s) => (
              <tr key={s.id}>
                <td><input type="checkbox" checked={selectedIds.has(s.id)} onChange={() => toggleSelect(s.id)} /></td>
                <td data-label="Student">
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    {s.photo_path && photoUrls[s.photo_path]
                      ? <img src={photoUrls[s.photo_path]} alt="" style={{ width: 40, height: 40, borderRadius: '50%', objectFit: 'cover' }} />
                      : <div style={{ width: 40, height: 40, borderRadius: '50%', background: 'var(--pine-soft)', display: 'grid', placeItems: 'center', color: 'var(--pine)', fontWeight: 600, fontSize: 14 }}>{(s.first_name || '?')[0]}{(s.last_name || '')[0] || ''}</div>}
                    <strong>{s.first_name} {s.last_name}</strong>
                    {looksLikeOldDuplicate(s) && <span className="pill waitlist" title="An active student has the same name. This is probably a leftover duplicate.">Same name as an active student</span>}
                  </div>
                </td>
                <td data-label="Grade">{s.grade || '—'}</td>
                <td data-label="Age">{s.age || '—'}</td>
                <td data-label="Classes" style={{ fontSize: 13 }}>{(enrollMap[s.id] || []).length ? enrollMap[s.id].join(', ') : <span style={{ color: 'var(--ink-soft)' }}>—</span>}</td>
                <td data-label="Family">{s.families ? `${s.families.parent_first_name} ${s.families.parent_last_name}` : '—'}</td>
                <td data-label="Registered">{s.registered_at ? new Date(s.registered_at).toLocaleDateString() : '—'}</td>
                <td><div className="row-actions">
                  <label className="btn ghost small" style={{ cursor: 'pointer' }}>
                    {busyPhoto === s.id ? 'Uploading…' : 'Photo'}
                    <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => uploadPhoto(s, e)} />
                  </label>
                  <button className="btn ghost small" onClick={() => openEnroll(s)}>Classes</button>
                  <button className="btn ghost small" onClick={() => setViewing(s)}>View</button>
                  <button className="btn ghost small" onClick={() => setEdit(s)}>Edit</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit student' : 'Add student'} onClose={() => setEdit(null)} onSave={save} saving={saving}>
          {saveErr && <div className="auth-err" style={{ marginBottom: 4 }}>{saveErr}</div>}
          <div className="field row2">
            <Field label="First name" value={edit.first_name} onChange={(e) => setEdit({ ...edit, first_name: e.target.value })} />
            <Field label="Last name" value={edit.last_name} onChange={(e) => setEdit({ ...edit, last_name: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Grade" value={edit.grade || ''} onChange={(e) => setEdit({ ...edit, grade: e.target.value })} placeholder="e.g. 4th" />
            <Field label="Age" value={edit.age || ''} onChange={(e) => setEdit({ ...edit, age: e.target.value })} placeholder="e.g. 8" />
            <Field label="Level" value={edit.level} options={LEVELS} onChange={(e) => setEdit({ ...edit, level: e.target.value })} />
          </div>
          <Field label="Status" value={edit.season_status || 'active'} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }]} onChange={(e) => setEdit({ ...edit, season_status: e.target.value })} />
          <div className="field row2">
            <Field label="Birthday" type="date" value={edit.birthday || ''} onChange={(e) => setEdit({ ...edit, birthday: e.target.value })} />
            <Field label="Family" value={edit.family_id || ''} options={famOptions} onChange={(e) => setEdit({ ...edit, family_id: e.target.value })} />
          </div>
          <Field label="Medical / allergies (staff only)" textarea value={edit.medical_notes || ''} onChange={(e) => setEdit({ ...edit, medical_notes: e.target.value })} placeholder="Allergies, conditions, medications leaders should know about" />
          <Field label="Notes" textarea value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
          <div style={{ marginTop: 10, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
            <p style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--brass-dark, #a3741f)', fontWeight: 600, marginBottom: 10 }}>Costume &amp; T-shirt sizing</p>
            <div className="field row2">
              <Field label="T-shirt size" value={edit.size_tshirt || ''} onChange={(e) => setEdit({ ...edit, size_tshirt: e.target.value })} placeholder="e.g. Youth M" />
              <Field label="Leotard size" value={edit.size_leotard || ''} onChange={(e) => setEdit({ ...edit, size_leotard: e.target.value })} />
            </div>
            <div className="field row2">
              <Field label="Dress size" value={edit.size_dress || ''} onChange={(e) => setEdit({ ...edit, size_dress: e.target.value })} />
              <Field label="Shoe size" value={edit.size_shoe || ''} onChange={(e) => setEdit({ ...edit, size_shoe: e.target.value })} />
            </div>
            <div className="field row2">
              <Field label="Girth" value={edit.size_girth || ''} onChange={(e) => setEdit({ ...edit, size_girth: e.target.value })} />
              <Field label="Height" value={edit.size_height || ''} onChange={(e) => setEdit({ ...edit, size_height: e.target.value })} />
            </div>
            <div className="field row2">
              <Field label="Waist" value={edit.size_waist || ''} onChange={(e) => setEdit({ ...edit, size_waist: e.target.value })} />
              <Field label="Bust" value={edit.size_bust || ''} onChange={(e) => setEdit({ ...edit, size_bust: e.target.value })} />
            </div>
            <div className="field row2">
              <Field label="Hips" value={edit.size_hips || ''} onChange={(e) => setEdit({ ...edit, size_hips: e.target.value })} />
              <Field label="Inseam" value={edit.size_inseam || ''} onChange={(e) => setEdit({ ...edit, size_inseam: e.target.value })} />
            </div>
            <Field label="Last measured" type="date" value={edit.size_measured_on || ''} onChange={(e) => setEdit({ ...edit, size_measured_on: e.target.value })} />
            <Field label="Size notes" textarea value={edit.size_notes || ''} onChange={(e) => setEdit({ ...edit, size_notes: e.target.value })} />
          </div>
          {edit.id && (
            <div style={{ marginTop: 10, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
              <button className="btn danger small" onClick={() => openDeleteConfirm(edit)}>Delete this student permanently</button>
            </div>
          )}
        </Modal>
      )}
      {listAsk && (
        <Modal title="Print / export student list" onClose={() => setListAsk(false)} onSave={() => { setListAsk(false); printStudentList() }} saveLabel="Print">
          <div className="field">
            <label>Which students</label>
            <select value={listScope} onChange={(e) => setListScope(e.target.value)}>
              <option value="active">Active students ({rows.filter((s) => (s.season_status || 'active') === 'active').length})</option>
              <option value="all">Everyone, including inactive ({rows.length})</option>
              <option value="shown">Whatever the table is showing now ({filtered.length})</option>
              <option value="selected" disabled={selectedIds.size === 0}>Only the students I ticked ({selectedIds.size})</option>
            </select>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '-4px 0 0' }}>One list, alphabetical by last name — not split up by class.</p>
          <PrintFieldPicker context="list" selected={listFields} onChange={setListFields} priv={listPriv} />
          <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--line)' }}>
            <p style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--brass-dark, #a3741f)', fontWeight: 600, margin: '0 0 8px' }}>Or take the same list with you</p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn ghost small" onClick={copyStudentList}>Copy list</button>
              <button type="button" className="btn ghost small" onClick={downloadStudentList}>Download for Excel (.csv)</button>
              {listNote && <span style={{ fontSize: 13, color: listNote.startsWith('Could not') ? '#b23838' : 'var(--ok)', fontWeight: 500 }}>{listNote}</span>}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '8px 0 0' }}>
              Copy pastes straight into Excel or Google Sheets. The download is a .csv file, which Excel opens as a normal spreadsheet. Both use the same columns ticked above, with last and first name in separate columns.
            </p>
          </div>
        </Modal>
      )}
      {confirmDelete && (
        <div className="overlay" onClick={() => setConfirmDelete(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>Delete "{confirmDelete.first_name} {confirmDelete.last_name}"?</h2></div>
            <div className="modal-body">
              <p style={{ fontSize: 14.5 }}>This permanently deletes the student and cannot be undone. It will also permanently erase:</p>
              <ul style={{ margin: '10px 0 10px 20px', fontSize: 14.5 }}>
                <li><strong>{confirmDelete.enrollCount}</strong> enrollment record{confirmDelete.enrollCount !== 1 ? 's' : ''} (current and past classes)</li>
                <li><strong>{confirmDelete.attendanceCount}</strong> attendance record{confirmDelete.attendanceCount !== 1 ? 's' : ''}</li>
              </ul>
              <p style={{ fontSize: 13.5, color: 'var(--ink-soft)' }}>If this student is just taking a season off, use <strong>Status: Inactive</strong> instead — that keeps all of this history safe and they can come back later.</p>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setConfirmDelete(null)}>Cancel</button>
              <button className="btn danger" onClick={doDelete} disabled={deleting} style={{ background: 'var(--danger)', color: '#fff', border: 'none' }}>
                {deleting ? 'Deleting…' : 'Yes, permanently delete'}
              </button>
            </div>
          </div>
        </div>
      )}
      {viewing && (
        <div className="overlay" onClick={() => setViewing(null)}>
          <div className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              {viewing.photo_path && photoUrls[viewing.photo_path]
                ? <img src={photoUrls[viewing.photo_path]} alt="" style={{ width: 48, height: 48, borderRadius: '50%', objectFit: 'cover' }} />
                : <div style={{ width: 48, height: 48, borderRadius: '50%', background: 'var(--pine-soft)', display: 'grid', placeItems: 'center', color: 'var(--pine)', fontWeight: 600 }}>{(viewing.first_name || '?')[0]}{(viewing.last_name || '')[0] || ''}</div>}
              <h2 style={{ marginBottom: 0 }}>{viewing.first_name} {viewing.last_name}</h2>
            </div>
            <div className="modal-body view-profile">
              <div className="vp-row"><span>Grade</span><span>{viewing.grade || '—'}</span></div>
              <div className="vp-row"><span>Status</span><span>{(viewing.season_status || 'active') === 'active' ? 'Active' : 'Inactive'}</span></div>
              <div className="vp-row"><span>Level</span><span>{viewing.level || '—'}</span></div>
              <div className="vp-row"><span>Birthday</span><span>{viewing.birthday || '—'}</span></div>
              <div className="vp-row"><span>Classes</span><span>{(enrollMap[viewing.id] || []).join(', ') || '—'}</span></div>
              <div className="vp-row"><span>Registered</span><span>{viewing.registered_at ? new Date(viewing.registered_at).toLocaleDateString() : '—'}</span></div>

              <p className="vp-section">Attendance</p>
              <StudentAttendanceSummary studentId={viewing.id} />

              <p className="vp-section">Family</p>
              {viewing.families ? (
                <>
                  <div className="vp-row"><span>Primary parent</span><span>{viewing.families.parent_first_name} {viewing.families.parent_last_name}</span></div>
                  <div className="vp-row"><span>Email</span><span>{viewing.families.email || '—'}</span></div>
                  <div className="vp-row"><span>Phone</span><span>{viewing.families.phone || '—'}</span></div>
                  {viewing.families.secondary_parent_name && (
                    <>
                      <div className="vp-row"><span>2nd parent</span><span>{viewing.families.secondary_parent_name}</span></div>
                      <div className="vp-row"><span>2nd parent email</span><span>{viewing.families.secondary_parent_email || '—'}</span></div>
                      <div className="vp-row"><span>2nd parent phone number</span><span>{viewing.families.secondary_parent_phone || '—'}</span></div>
                    </>
                  )}
                  {viewing.families.tertiary_parent_name && (
                    <>
                      <div className="vp-row"><span>Additional contact</span><span>{viewing.families.tertiary_parent_name}</span></div>
                      <div className="vp-row"><span>Additional contact email</span><span>{viewing.families.tertiary_parent_email || '—'}</span></div>
                      <div className="vp-row"><span>Additional contact phone</span><span>{viewing.families.tertiary_parent_phone || '—'}</span></div>
                    </>
                  )}
                  <div className="vp-row"><span>Emergency contact</span><span>{viewing.families.emergency_contact_name || '—'} {viewing.families.emergency_contact_relationship && `(${viewing.families.emergency_contact_relationship})`}</span></div>
                  <div className="vp-row"><span>Emergency phone</span><span>{viewing.families.emergency_contact_phone || '—'}</span></div>
                </>
              ) : <p style={{ color: 'var(--ink-soft)', fontSize: 14 }}>No family linked.</p>}

              <p className="vp-section">Medical / Allergies (staff only)</p>
              <p style={{ fontSize: 14 }}>{viewing.medical_notes || '—'}</p>

              <p className="vp-section">Notes</p>
              <p style={{ fontSize: 14 }}>{viewing.notes || '—'}</p>

              <p className="vp-section">Costume &amp; T-shirt Sizing</p>
              <div className="vp-row"><span>T-shirt</span><span>{viewing.size_tshirt || '—'}</span></div>
              <div className="vp-row"><span>Leotard</span><span>{viewing.size_leotard || '—'}</span></div>
              <div className="vp-row"><span>Dress</span><span>{viewing.size_dress || '—'}</span></div>
              <div className="vp-row"><span>Shoe</span><span>{viewing.size_shoe || '—'}</span></div>
              <div className="vp-row"><span>Girth / Height / Waist</span><span>{[viewing.size_girth, viewing.size_height, viewing.size_waist].filter(Boolean).join(' / ') || '—'}</span></div>
              <div className="vp-row"><span>Bust / Hips / Inseam</span><span>{[viewing.size_bust, viewing.size_hips, viewing.size_inseam].filter(Boolean).join(' / ') || '—'}</span></div>
              <div className="vp-row"><span>Last measured</span><span>{viewing.size_measured_on || '—'}</span></div>
              {viewing.size_notes && <p style={{ fontSize: 14, marginTop: 6 }}>{viewing.size_notes}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setViewing(null)}>Close</button>
              <button className="btn" onClick={() => { setViewing(null); setEdit(viewing) }}>Edit this student</button>
            </div>
          </div>
        </div>
      )}
      {enrolling && (
        <Modal title={`${enrolling.first_name}'s classes`} onClose={() => setEnrolling(null)} onSave={confirmEnroll} saving={enrollBusy} saveLabel="Enroll in checked classes">
          {currentEnrollments.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <p style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Currently in:</p>
              {currentEnrollments.map((e) => (
                <div key={e.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '9px 12px', border: '1px solid var(--line)', borderRadius: 8, marginBottom: 6 }}>
                  <span style={{ fontSize: 14 }}>
                    <strong>{e.classes?.name || '—'}</strong> <span className={`pill ${e.status}`} style={{ marginLeft: 6 }}>{e.status}</span>
                    <br /><span style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>{e.classes?.day_of_week} {e.classes?.start_time}</span>
                  </span>
                  <div className="row-actions">
                    <button className="btn ghost small" onClick={() => unenrollDrop(e)}>Drop</button>
                    <button className="btn danger small" onClick={() => unenrollRemove(e)}>Remove</button>
                  </div>
                </div>
              ))}
              <p style={{ fontSize: 12, color: 'var(--ink-soft)', marginTop: 4 }}>Drop keeps their history (e.g. past attendance) but marks them no longer active. Remove deletes the enrollment entirely.</p>
            </div>
          )}
          <p style={{ fontSize: 13.5, color: 'var(--ink-soft)', marginBottom: 10 }}>Add to another class — these are the same active classes shown on the Classes page.</p>
          {availableClasses.length === 0 ? (
            <p style={{ fontSize: 14 }}>No active classes yet — add one on the Classes screen first.</p>
          ) : (
            <div className="class-check-list" style={{ maxHeight: 220, overflowY: 'auto' }}>
              {availableClasses.map((c) => (
                <label key={c.id} className="class-check-row" style={{ opacity: c.alreadyEnrolled ? 0.5 : 1 }}>
                  <input type="checkbox" disabled={c.alreadyEnrolled} checked={pickedClassIds.includes(c.id)} onChange={() => togglePickClass(c.id)} />
                  <span>
                    <strong>{c.name}</strong>{c.alreadyEnrolled && <span style={{ marginLeft: 6, fontSize: 12, color: 'var(--ink-soft)' }}>(already in this class)</span>}
                    <br /><span style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>{c.day_of_week} {c.start_time}{c.capacity ? ` · capacity ${c.capacity}` : ''}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          {enrollNote && <p style={{ fontSize: 13.5, marginTop: 10, color: enrollNote.startsWith('Enrolled') ? 'var(--ok)' : 'var(--danger)' }}>{enrollNote}</p>}
        </Modal>
      )}
    </>
  )
}

function Enrollments({ initialClassFilter, onConsumeInitialFilter }) {
  const [rows, setRows] = useState(null)
  const [statusFilter, setStatusFilter] = useState('')
  const [students, setStudents] = useState([])
  const [classes, setClasses] = useState([])
  const [adding, setAdding] = useState(null)
  const [saving, setSaving] = useState(false)
  const [filterClass, setFilterClass] = useState('')
  useEffect(() => {
    if (initialClassFilter) { setFilterClass(initialClassFilter); if (onConsumeInitialFilter) onConsumeInitialFilter() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialClassFilter])
  const load = useCallback(async () => {
    const [e, s, c] = await Promise.all([
      supabase.from('enrollments').select('*, students(*, families(*)), classes(name, day_of_week)').order('created_at', { ascending: false }),
      supabase.from('students').select('id, first_name, last_name').order('last_name'),
      // Room and linked teacher too: printed rosters show them, and "Email
      // a whole group by Teacher" needs the linked teacher's name.
      supabase.from('classes').select('id, name, capacity, day_of_week, start_time, end_time, instructor_name, level, location, rooms(name), teachers(name)').eq('active', true).order('name'),
    ])
    setRows(e.data || []); setStudents(s.data || []); setClasses(c.data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function addEnrollment() {
    if (!adding.student_id || !adding.class_id) { alert('Choose a student and a class.'); return }
    const already = (rows || []).find((r) => r.student_id === adding.student_id && r.class_id === adding.class_id && r.status !== 'dropped')
    if (already) { alert(`That student is already in this class (${already.status}). Use the buttons in the list to change their status instead.`); return }
    setSaving(true)
    // Deliberately no capacity check here — this is the manual admin-side
    // add, and staff should be able to enroll over capacity on purpose if
    // they choose to (confirmed explicitly by Corrie). Only fixing the
    // missing error handling, not the intentional lack of a capacity gate.
    const { error: enrollErr } = await supabase.from('enrollments').insert({ student_id: adding.student_id, class_id: adding.class_id, status: 'enrolled' })
    if (enrollErr) {
      console.error('Enrollments: addEnrollment failed —', enrollErr)
      setSaving(false)
      alert(`Could not add enrollment: ${enrollErr.message}`)
      return
    }
    const activated = await markStudentActive(adding.student_id)
    setSaving(false)
    if (!activated) { alert('Enrolled, but could not mark the student Active — check Students and update manually if needed.') }
    setAdding(null); load()
  }
  async function setStatus(id, status) {
    const { error } = await supabase.from('enrollments').update({ status }).eq('id', id)
    if (error) { console.error('Enrollments: setStatus failed —', error); alert(`Could not update status: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!(await confirmRemoveEnrollment(id))) return
    const { error } = await supabase.from('enrollments').delete().eq('id', id)
    if (error) { console.error('Enrollments: remove failed —', error); alert(`Could not remove: ${error.message}`); return }
    load()
  }
  const [copied, setCopied] = useState('')
  async function copyEmails() {
    const { data } = await supabase.from('enrollments').select('students(families(email, secondary_parent_email, tertiary_parent_email))').eq('class_id', filterClass).eq('status', 'enrolled')
    const emails = [...new Set((data || []).flatMap((r) => familyEmails(r.students?.families)))]
    if (!emails.length) { setCopied('No emails found'); setTimeout(() => setCopied(''), 2500); return }
    try { await navigator.clipboard.writeText(emails.join('; ')) } catch { setCopied('Could not copy, your browser blocked it'); setTimeout(() => setCopied(''), 3500); return }
    setCopied(`Copied ${emails.length} email${emails.length > 1 ? 's' : ''} ✓`)
    setTimeout(() => setCopied(''), 2500)
  }
  const enrolledCountFor = (cid) => (rows || []).filter((r) => r.class_id === cid && r.status === 'enrolled').length
  const [groupBy, setGroupBy] = useState('')
  const [groupValue, setGroupValue] = useState('')
  const [broadcast, setBroadcast] = useState(null)
  const [bcSubject, setBcSubject] = useState('')
  const [bcMessage, setBcMessage] = useState('')
  const [bcSending, setBcSending] = useState(false)
  const [bcNote, setBcNote] = useState('')
  async function openBroadcast() {
    const { data } = await supabase.from('enrollments').select('students(families(email, secondary_parent_email, tertiary_parent_email))').eq('class_id', filterClass).eq('status', 'enrolled')
    const emails = [...new Set((data || []).flatMap((r) => familyEmails(r.students?.families)))]
    const cls = classes.find((c) => c.id === filterClass)
    setBcSubject(''); setBcMessage(''); setBcNote('')
    setBroadcast({ emails, className: cls?.name || 'class' })
  }
  function classGroupVal(c, by) {
    if (by === 'class') return c.name || ''
    if (by === 'day') return c.day_of_week || ''
    if (by === 'teacher') return c.teachers?.name || c.instructor_name || ''
    return ''
  }
  const [groupCopied, setGroupCopied] = useState('')
  async function copyGroupEmails() {
    const groupClasses = classes.filter((c) => classGroupVal(c, groupBy) === groupValue)
    const ids = groupClasses.map((c) => c.id)
    const { data } = await supabase.from('enrollments').select('students(families(email, secondary_parent_email, tertiary_parent_email))').in('class_id', ids).eq('status', 'enrolled')
    const emails = [...new Set((data || []).flatMap((r) => familyEmails(r.students?.families)))]
    if (!emails.length) { setGroupCopied('No emails found'); setTimeout(() => setGroupCopied(''), 2500); return }
    try { await navigator.clipboard.writeText(emails.join('; ')) } catch { setGroupCopied('Could not copy, your browser blocked it'); setTimeout(() => setGroupCopied(''), 3500); return }
    setGroupCopied(`Copied ${emails.length} email${emails.length > 1 ? 's' : ''} ✓`)
    setTimeout(() => setGroupCopied(''), 2500)
  }
  async function openGroupBroadcast() {
    const groupClasses = classes.filter((c) => classGroupVal(c, groupBy) === groupValue)
    const ids = groupClasses.map((c) => c.id)
    const { data } = await supabase.from('enrollments').select('students(families(email, secondary_parent_email, tertiary_parent_email))').in('class_id', ids).eq('status', 'enrolled')
    const emails = [...new Set((data || []).flatMap((r) => familyEmails(r.students?.families)))]
    setBcSubject(''); setBcMessage(''); setBcNote('')
    setBroadcast({ emails, className: `${groupValue} (${groupClasses.length} classes)` })
  }
  function openInEmailApp() {
    window.location.href = `mailto:?bcc=${encodeURIComponent(broadcast.emails.join(','))}&subject=${encodeURIComponent(bcSubject)}&body=${encodeURIComponent(bcMessage)}`
  }
  async function sendViaShine() {
    setBcSending(true); setBcNote('')
    const r = await sendFromShine({ subject: bcSubject, message: bcMessage, emails: broadcast.emails })
    setBcSending(false)
    if (!r.ok) setBcNote(`Could not send from Shine (${r.error}) — "Open in my email app" always works.`)
    else { setBcNote('Sent ✓'); setTimeout(() => setBroadcast(null), 1400) }
  }
  // Roster print options, asked for each time you print. 'one' = the class
  // currently filtered, 'all' = every class.
  const [printAsk, setPrintAsk] = useState(null)
  const [printOpts, setPrintOpts] = useState(() => ({ layout: 'signin', weeks: 4, dates: 'auto', startDate: localDateString() }))
  const [rosterFields, setRosterFields] = usePrintFields('shine_print_fields_roster', [])
  const rosterPriv = usePrivacyForPicker(!!printAsk)
  // Loads the privacy settings a printout depends on. If they can't be
  // read, the print is REFUSED rather than going ahead with defaults: the
  // defaults show ages and the waitlist, so a failed load would have
  // printed exactly the details the settings are there to hide.
  async function loadPrivacyForPrint() {
    const { data, error } = await supabase.from('privacy_settings').select('*').eq('id', 1).single()
    if (error || !data) {
      console.error('Roster print: could not load privacy settings —', error)
      alert('Could not load the privacy settings, so nothing was printed (printing without them could show details you have chosen to hide). Please try again.')
      return null
    }
    return data
  }
  function openPrintWindow(title, bodyHtml, landscape) {
    const w = window.open('', '_blank')
    if (!w) { alert('Your browser blocked the print window. Allow pop-ups for this site and try again.'); return }
    w.document.write(`<!doctype html><html><head><title>${esc(title)}</title><style>${ROSTER_PRINT_CSS}${landscape ? '@page{size:landscape}' : ''}</style></head><body>${bodyHtml}</body></html>`)
    w.document.close(); w.focus(); w.print()
  }
  async function printRoster(opts) {
    const cls = classes.find((c) => c.id === filterClass)
    if (!cls) return
    const priv = await loadPrivacyForPrint()
    if (!priv) return
    const enrolled = rows.filter((r) => r.class_id === filterClass && r.status === 'enrolled').slice().sort(rosterByLastName)
    const waitlist = rows.filter((r) => r.class_id === filterClass && r.status === 'waitlist').slice().sort(rosterByLastName)
    openPrintWindow(`${cls.name} roster`, rosterSectionHtml({ cls, enrolled, waitlist, priv, opts }), opts.layout === 'signin')
  }
  async function printAllRosters(opts) {
    const priv = await loadPrivacyForPrint()
    if (!priv) return
    const activeClasses = classes.slice().sort((x, y) => (x.day_of_week || '').localeCompare(y.day_of_week || ''))
    const sections = activeClasses.map((cls) => {
      const enrolled = rows.filter((r) => r.class_id === cls.id && r.status === 'enrolled').slice().sort(rosterByLastName)
      const waitlist = rows.filter((r) => r.class_id === cls.id && r.status === 'waitlist').slice().sort(rosterByLastName)
      return rosterSectionHtml({ cls, enrolled, waitlist, priv, opts })
    }).join('')
    openPrintWindow('All class rosters', sections, opts.layout === 'signin')
  }
  if (!rows) return <div className="loading">Loading…</div>
  const filtered = rows
    .filter((r) => filterClass ? r.class_id === filterClass : true)
    .filter((r) => statusFilter ? r.status === statusFilter : true)
    // Alphabetized by last name — this used to just follow the raw
    // load order (most-recently-registered first), which isn't how
    // anyone actually wants to read a class roster.
    .sort((a, b) => {
      const an = `${a.students?.last_name || ''} ${a.students?.first_name || ''}`.trim().toLowerCase()
      const bn = `${b.students?.last_name || ''} ${b.students?.first_name || ''}`.trim().toLowerCase()
      return an.localeCompare(bn)
    })
  return (
    <>
      <div className="page-head">
        <div><h1>Enrollments</h1><p>Who is in which class. Add, move, or drop in one click.</p></div>
        <button className="btn" onClick={() => setAdding({ student_id: '', class_id: filterClass || '' })}>Enroll a student</button>
      </div>
      <div className="toolbar">
        <select value={filterClass} onChange={(e) => setFilterClass(e.target.value)}>
          <option value="">All classes</option>
          {classes.map((c) => {
            const n = enrolledCountFor(c.id)
            const cap = c.capacity ? ` (${n}/${c.capacity}${n >= c.capacity ? ' FULL' : ''})` : ''
            return <option key={c.id} value={c.id}>{c.name}{cap}</option>
          })}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">All statuses</option>
          <option value="enrolled">Enrolled only</option>
          <option value="waitlist">Waitlist only</option>
          <option value="dropped">Dropped only</option>
        </select>
        {filterClass && <button className="btn ghost small" onClick={copyEmails}>{copied || 'Copy parent emails'}</button>}
        {filterClass && <button className="btn ghost small" onClick={() => setPrintAsk('one')}>Print roster</button>}
        {filterClass && <button className="btn ghost small" onClick={openBroadcast}>Email class</button>}
        <div className="spacer" />
        <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{filtered.length} {statusFilter || 'total'}{statusFilter ? '' : ' enrollment'}{filtered.length !== 1 && !statusFilter ? 's' : ''}</span>
      </div>
      <div className="toolbar">
        <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Email a whole group — pick by:</span>
        <select value={groupBy} onChange={(e) => { setGroupBy(e.target.value); setGroupValue('') }}>
          <option value="">— none —</option>
          <option value="class">Class</option>
          <option value="day">Day of week</option>
          <option value="teacher">Teacher</option>
        </select>
        {groupBy && (
          <select value={groupValue} onChange={(e) => setGroupValue(e.target.value)}>
            <option value="">— pick —</option>
            {[...new Set(classes.map((c) => classGroupVal(c, groupBy)).filter(Boolean))].sort().map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        )}
        {groupBy && groupValue && <button className="btn ghost small" onClick={copyGroupEmails}>{groupCopied || 'Copy these emails'}</button>}
        {groupBy && groupValue && <button className="btn" onClick={openGroupBroadcast}>Email this group</button>}
        <div className="spacer" />
        <button className="btn ghost small" onClick={() => setPrintAsk('all')}>Print all class rosters</button>
      </div>
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No enrollments here</h3><p>Enroll a student to get started.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Student</th><th>Class</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {[...filtered].sort((x, y) => {
              // Enrolled first, then waitlisted, then dropped — within each
              // group, alphabetical by student name.
              const statusOrder = { enrolled: 0, waitlist: 1, dropped: 2 }
              const so = (statusOrder[x.status] ?? 3) - (statusOrder[y.status] ?? 3)
              if (so !== 0) return so
              const nx = x.students ? `${x.students.last_name} ${x.students.first_name}` : ''
              const ny = y.students ? `${y.students.last_name} ${y.students.first_name}` : ''
              return nx.localeCompare(ny)
            }).map((r, i, arr) => {
              const nm = r.students ? `${r.students.first_name} ${r.students.last_name}` : '—'
              const prev = i > 0 && arr[i - 1].students ? `${arr[i - 1].students.first_name} ${arr[i - 1].students.last_name}` : null
              const repeat = nm === prev
              return (
              <tr key={r.id}>
                <td data-label="Student">{repeat
                  ? <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>↳ same student</span>
                  : <strong>{nm}</strong>}</td>
                <td data-label="Class">{r.classes ? r.classes.name : '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{r.classes?.day_of_week}</span></td>
                <td data-label="Status"><span className={`pill ${r.status}`}>{r.status}</span></td>
                <td><div className="row-actions">
                  {r.status !== 'enrolled' && <button className="btn ghost small" onClick={() => setStatus(r.id, 'enrolled')}>Enroll</button>}
                  {r.status !== 'waitlist' && <button className="btn ghost small" onClick={() => setStatus(r.id, 'waitlist')}>Waitlist</button>}
                  {r.status !== 'dropped' && <button className="btn ghost small" onClick={() => setStatus(r.id, 'dropped')}>Drop</button>}
                  <button className="btn danger small" onClick={() => remove(r.id)}>Remove</button>
                </div></td>
              </tr>
            )})}
          </tbody>
        </table></div>
      )}
      {printAsk && (
        <Modal
          title={printAsk === 'one' ? 'Print roster' : 'Print all class rosters'}
          onClose={() => setPrintAsk(null)}
          onSave={() => { const which = printAsk; setPrintAsk(null); const o = { ...printOpts, extraFields: rosterFields }; if (which === 'one') printRoster(o); else printAllRosters(o) }}
          saveLabel="Print"
        >
          <div className="field">
            <label>Layout</label>
            <select value={printOpts.layout} onChange={(e) => setPrintOpts({ ...printOpts, layout: e.target.value })}>
              <option value="signin">Sign-in sheet — In and Out boxes to initial each week</option>
              <option value="plain">Plain roster — blank date columns</option>
            </select>
          </div>
          {printOpts.layout === 'signin' && (
            <>
              <div className="field row2">
                <div className="field">
                  <label>Weeks on the sheet</label>
                  <select value={printOpts.weeks} onChange={(e) => setPrintOpts({ ...printOpts, weeks: Number(e.target.value) })}>
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n} week{n === 1 ? '' : 's'}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Dates above each week</label>
                  <select value={printOpts.dates} onChange={(e) => setPrintOpts({ ...printOpts, dates: e.target.value })}>
                    <option value="auto">Fill in class dates automatically</option>
                    <option value="blank">Leave blank to write in</option>
                  </select>
                </div>
              </div>
              {printOpts.dates === 'auto' && (
                <>
                  <Field label="First week on or after" type="date" value={printOpts.startDate} onChange={(e) => setPrintOpts({ ...printOpts, startDate: e.target.value })} />
                  <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -6 }}>
                    Each class counts forward from this date on its own meeting day. Dates run every week without skipping, so for a week with no class (a holiday, say), choose "Leave blank to write in" instead.
                  </p>
                </>
              )}
            </>
          )}
          <PrintFieldPicker context="roster" selected={rosterFields} onChange={setRosterFields} priv={rosterPriv} />
        </Modal>
      )}
      {broadcast && (
        <div className="overlay" onClick={() => setBroadcast(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>Email {broadcast.className}</h2></div>
            <div className="modal-body">
              <p style={{ fontSize: 13.5, color: 'var(--ink-soft)' }}>
                {broadcast.emails.length} parent email{broadcast.emails.length !== 1 ? 's' : ''}, sent as BCC so families never see each other's addresses.
              </p>
              <Field label="Subject" value={bcSubject} onChange={(e) => setBcSubject(e.target.value)} placeholder="No class this Monday" />
              <Field label="Message" textarea value={bcMessage} onChange={(e) => setBcMessage(e.target.value)} style={{ minHeight: 130 }} />
              {bcNote && <p style={{ fontSize: 13, color: bcNote.startsWith('Sent') ? 'var(--ok)' : 'var(--danger)' }}>{bcNote}</p>}
            </div>
            <div className="modal-foot" style={{ flexWrap: 'wrap' }}>
              <button className="btn ghost" onClick={() => setBroadcast(null)}>Cancel</button>
              <button className="btn ghost" onClick={openInEmailApp} disabled={!broadcast.emails.length || !bcSubject.trim()}>Open in my email app</button>
              <button className="btn" onClick={sendViaShine} disabled={bcSending || !bcSubject.trim() || !bcMessage.trim() || !broadcast.emails.length}>{bcSending ? 'Sending…' : 'Send from Shine'}</button>
            </div>
          </div>
        </div>
      )}
      {adding && (
        <Modal title="Enroll a student" onClose={() => setAdding(null)} onSave={addEnrollment} saving={saving} saveLabel="Enroll">
          <Field label="Student" value={adding.student_id} options={[{ value: '', label: '— choose —' }, ...students.map((s) => ({ value: s.id, label: `${s.first_name} ${s.last_name}` }))]} onChange={(e) => setAdding({ ...adding, student_id: e.target.value })} />
          <Field label="Class" value={adding.class_id} options={[{ value: '', label: '— choose —' }, ...classes.map((c) => ({ value: c.id, label: c.name }))]} onChange={(e) => setAdding({ ...adding, class_id: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

// Students start Inactive by default (DB column default — see
// migration-15.sql) and are moved to Active automatically the moment a
// real enrollment (enrolled OR waitlisted — both mean "part of this
// season") is created for them. Called from every place an enrollment
// gets inserted, so nothing slips through.
// Asks before permanently deleting an enrollment. Deleting it also deletes
// every attendance mark taken for it, so the count is shown first. Drop is
// offered as the safer choice.
async function confirmRemoveEnrollment(enrollmentId) {
  const { count } = await supabase.from('attendance').select('id', { count: 'exact', head: true }).eq('enrollment_id', enrollmentId)
  const n = count || 0
  return confirm(`Permanently remove this enrollment?${n ? `\n\nThis also deletes ${n} attendance mark${n === 1 ? '' : 's'} taken for it.` : ''}\n\nTo keep the history, press Cancel and use Drop instead.`)
}

async function markStudentActive(studentId) {
  const { error } = await supabase.from('students').update({ season_status: 'active' }).eq('id', studentId)
  if (error) console.error('markStudentActive failed for', studentId, error)
  return !error
}

// Same capacity-aware enrolling logic used by the public registration
// form, but by real class ID rather than fuzzy text matching — used when
// the class is picked directly from a list (e.g. the Students screen's
// "Enroll in class" button). Uses class_enrollment_counts(), the same
// security-definer RPC the public form uses, rather than a raw count
// query — staff sessions do have SELECT on enrollments so a raw count
// would likely work here too, but this project has repeatedly found
// permissions documented as granted that weren't actually live, so the
// RPC (confirmed working) is the safer default either way.
async function enrollStudentInClass(studentId, classId, capacity) {
  let status = 'enrolled'
  if (capacity) {
    const { data: counts, error: countErr } = await supabase.rpc('class_enrollment_counts')
    if (countErr) console.error('enrollStudentInClass: capacity check failed, proceeding as enrolled —', countErr)
    const count = (counts || []).find((r) => r.class_id === classId)?.enrolled || 0
    if (count >= capacity) status = 'waitlist'
  }
  const { error: enrollErr } = await supabase.from('enrollments').insert({ student_id: studentId, class_id: classId, status })
  if (enrollErr) {
    console.error('enrollStudentInClass: enrollment insert failed —', enrollErr)
    return 'error'
  }
  const activated = await markStudentActive(studentId)
  if (!activated) return 'error'
  return status
}

// A small, curated set of public-site text fields Corrie can edit herself —
// deliberately NOT an open page-builder. Each field here maps to one
// specific hardcoded default in shine-public's code; if a key is ever
// missing from the database, the public site falls back to that default
// automatically, so this screen can never take the site down or leave a
// section blank.
const SITE_CONTENT_FIELDS = [
  { key: 'hero_headline', label: 'Homepage headline', where: 'Homepage — top banner' },
  { key: 'hero_subtext', label: 'Homepage subheading', where: 'Homepage — top banner', textarea: true },
  { key: 'hero_verse', label: 'Bible verse under the headline', where: 'Homepage — top banner', textarea: true },
  { key: 'donation_badge', label: 'Donation callout text', where: 'Homepage — top banner', textarea: true },
  { key: 'mission_headline', label: 'Mission section headline', where: 'Homepage — "Why Shine" section' },
  { key: 'mission_body', label: 'Mission section paragraph', where: 'Homepage — "Why Shine" section', textarea: true },
  { key: 'mission_chip_level', label: 'Skill-level chip (e.g. "Beginning to advanced")', where: 'Homepage — "Why Shine" section' },
  { key: 'registration_open', label: 'Is registration open?', where: 'Registration form', yesno: true, help: 'Set to No to close registration. The form is replaced by the message below. Families who are already enrolled are not affected.' },
  { key: 'registration_closed_message', label: 'Message shown while registration is closed', where: 'Registration form', textarea: true, help: 'Leave blank to use the standard message, which points families to "Just have questions?" at the top of the page.' },
  { key: 'meetings_required', label: 'Ask families to choose a mandatory parent meeting?', where: 'Registration form', yesno: true, help: 'Set to No once the meetings have passed. The meeting section then disappears from the form and from the confirmation email, so a family registering mid-season is not told to attend a meeting that is already over.' },
  { key: 'registration_intro', label: 'Registration form intro paragraph', where: 'Registration form', textarea: true },
  { key: 'class_select_label', label: 'Class selection instructions', where: 'Registration form' },
  { key: 'not_sure_label', label: '"I\'m not sure" checkbox text', where: 'Registration form' },
  { key: 'meeting_aug28_label', label: 'First parent meeting — date, time, room', where: 'Registration form + confirmation email', textarea: true },
  { key: 'meeting_sep3_label', label: 'Second parent meeting — date, time, room', where: 'Registration form + confirmation email', textarea: true },
  { key: 'meeting_aug28_date', label: 'First meeting — actual calendar date', where: 'Meeting reminder emails', type: 'date' },
  { key: 'meeting_sep3_date', label: 'Second meeting — actual calendar date', where: 'Meeting reminder emails', type: 'date' },
  { key: 'parent_meeting_reminder_template', label: 'Reminder email wording (sent automatically the evening before each meeting)', where: 'Meeting reminder emails', textarea: true },
]

function SiteContent() {
  const [values, setValues] = useState(null)
  const [saving, setSaving] = useState(false)
  const [savedNote, setSavedNote] = useState('')
  const [testMeeting, setTestMeeting] = useState('aug28')
  const [testEmail, setTestEmail] = useState('')
  const [testBusy, setTestBusy] = useState(false)
  const [testErr, setTestErr] = useState('')
  const [testResult, setTestResult] = useState(null) // { subject, body, sent }
  const load = useCallback(async () => {
    const { data } = await supabase.from('site_content').select('key, value')
    const map = {}
    for (const row of data || []) map[row.key] = row.value
    setValues(map)
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    // Pre-fills the test-send field with whoever's actually signed in —
    // the obvious default for "send a test to myself."
    (async () => {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user?.email) setTestEmail(session.user.email)
    })()
  }, [])
  async function runReminderTest(send) {
    setTestBusy(true); setTestErr(''); setTestResult(null)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) { setTestErr('Not signed in'); setTestBusy(false); return }
      const res = await fetch('/.netlify/functions/send-test-meeting-reminder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ meeting_key: testMeeting, test_email: testEmail, send }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data?.ok === false) { setTestErr(data?.error || `HTTP ${res.status}`); setTestBusy(false); return }
      setTestResult({ subject: data.subject, body: data.body, sent: !!data.sent })
    } catch (e) {
      setTestErr(String(e?.message || e))
    }
    setTestBusy(false)
  }
  async function saveAll() {
    setSaving(true); setSavedNote('')
    const rows = SITE_CONTENT_FIELDS.map((f) => ({ key: f.key, value: values[f.key] ?? '', updated_at: new Date().toISOString() }))
    const { error } = await supabase.from('site_content').upsert(rows, { onConflict: 'key' })
    setSaving(false)
    if (error) {
      console.error('SiteContent: save failed —', error)
      setSavedNote(`Could not save: ${error.message}`)
      return
    }
    setSavedNote('Saved ✓')
    setTimeout(() => setSavedNote((n) => n === 'Saved ✓' ? '' : n), 2500)
  }
  if (!values) return <div className="loading">Loading…</div>
  const grouped = SITE_CONTENT_FIELDS.reduce((acc, f) => {
    (acc[f.where] = acc[f.where] || []).push(f)
    return acc
  }, {})
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Site Content</h1>
          <p>A curated set of text on the public site you can edit yourself, no code push needed. Meeting dates/times here are the SAME text used in the confirmation email — change it once here and both places update together.</p>
        </div>
        <button className="btn" onClick={saveAll} disabled={saving}>{saving ? 'Saving…' : 'Save all changes'}</button>
      </div>
      {savedNote && <div style={{ color: savedNote.startsWith('Could not') ? '#b23838' : 'var(--brass)', fontWeight: 600, marginBottom: 14 }}>{savedNote}</div>}
      {Object.entries(grouped).map(([where, fields]) => (
        <div className="card" key={where} style={{ marginBottom: 18 }}>
          <h3 style={{ marginTop: 0, marginBottom: 14, fontSize: 15 }}>{where}</h3>
          {fields.map((f) => (
            <div key={f.key}>
              {f.yesno ? (
                // A switch stored as "yes" or "no". Blank counts as yes, so a
                // switch nobody has touched behaves the way the site always has.
                <div className="field">
                  <label>{f.label}</label>
                  <select value={String(values[f.key] || '').trim().toLowerCase() === 'no' ? 'no' : 'yes'} onChange={(e) => setValues({ ...values, [f.key]: e.target.value })} style={{ maxWidth: 220 }}>
                    <option value="yes">Yes</option>
                    <option value="no">No</option>
                  </select>
                </div>
              ) : (
                <Field
                  label={f.label}
                  textarea={f.textarea}
                  type={f.type}
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                  style={f.textarea ? { minHeight: 70 } : undefined}
                />
              )}
              {f.help && <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -6, marginBottom: 14 }}>{f.help}</p>}
              {f.key === 'parent_meeting_reminder_template' && (
                <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -6, marginBottom: 14 }}>
                  Use <code>{'{{greeting}}'}</code> (fills in "Good morning" or "Good evening" automatically), <code>{'{{parent_name}}'}</code>, <code>{'{{student_name}}'}</code>, and <code>{'{{meeting_details}}'}</code> (pulls the date/time/room from the label above) — these get replaced automatically for each family.
                </p>
              )}
              {(f.key === 'meeting_aug28_date' || f.key === 'meeting_sep3_date') && (
                <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -6, marginBottom: 14 }}>
                  This is what actually triggers the reminder email the evening before — separate from the text label above, which is just what parents read. Set this whenever you set a new meeting date.
                </p>
              )}
            </div>
          ))}
        </div>
      ))}
      <div className="card" style={{ marginBottom: 18, borderColor: '#e8cf9f', background: '#fdf9f0' }}>
        <h3 style={{ marginTop: 0, marginBottom: 6, fontSize: 15 }}>Test the meeting reminder</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 14 }}>
          Uses the REAL saved label and template above, exactly like a real send would — this is what proves it's pulling the right information before anything real is at stake. Preview shows the text with no email sent; Send actually delivers a real copy to whatever address you type in. Neither option touches real parents or the real "already sent" tracking, no matter which meetings currently have registrations.
        </p>
        <div className="field row2">
          <div className="field">
            <label>Which meeting</label>
            <select value={testMeeting} onChange={(e) => { setTestMeeting(e.target.value); setTestResult(null) }}>
              <option value="aug28">First meeting</option>
              <option value="sep3">Second meeting</option>
            </select>
          </div>
          <Field label="Send test to (only used if you click Send)" value={testEmail} onChange={(e) => setTestEmail(e.target.value)} placeholder="you@email.com" />
        </div>
        {testErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{testErr}</div>}
        <div style={{ display: 'flex', gap: 10, marginBottom: testResult ? 14 : 0 }}>
          <button className="btn ghost small" onClick={() => runReminderTest(false)} disabled={testBusy}>{testBusy ? 'Loading…' : 'Preview only (no email sent)'}</button>
          <button className="btn small" onClick={() => runReminderTest(true)} disabled={testBusy || !testEmail}>{testBusy ? 'Sending…' : 'Send test email to me'}</button>
        </div>
        {testResult && (
          <div style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 8, padding: 14 }}>
            {testResult.sent && <p style={{ color: '#2f7d5b', fontWeight: 600, fontSize: 13.5, marginTop: 0 }}>Sent to {testEmail} ✓ — go check that inbox.</p>}
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 4 }}>SUBJECT</p>
            <p style={{ fontWeight: 600, marginTop: 0 }}>{testResult.subject}</p>
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginBottom: 4, marginTop: 14 }}>BODY — exactly what a real parent's version would say, with their real name in place of "Test Parent" / "Test Student"</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, margin: 0 }}>{testResult.body}</pre>
          </div>
        )}
      </div>
    </>
  )
}

// Simple RSVP roster for the two Mandatory Parent Meeting dates. Reads off
// the same registrations already logged — no new data collection, just a
// dedicated view Corrie can sort and print/screenshot before each meeting.
// If this grows into recital ticket reservations or other one-off event
// forms later, this is the natural first screen of a broader "Events"
// section — kept small and single-purpose for now on purpose.
function ParentMeetings() {
  const [rows, setRows] = useState(null)
  // These labels are the SAME live source the registration form and the
  // confirmation email already read from (Admin -> Site Content). Reading
  // them here too — instead of hardcoding "Fri, Aug 28" the way this
  // screen used to — is what makes this screen automatically correct
  // whenever Corrie updates meeting dates for a future season. No code
  // change needed on this end when that happens.
  const [labels, setLabels] = useState({
    meeting_aug28_label: 'Friday, August 28th, 6:00–7:00pm (Lindley Hall)',
    meeting_sep3_label: 'Wednesday, September 2nd, 7:00–8:00pm (Joy Hall)',
  })
  const [filter, setFilter] = useState('all') // 'all' | 'aug28' | 'sep3'
  const sort = useSort('date')
  useEffect(() => {
    (async () => {
      const [reg, sc] = await Promise.all([
        supabase.from('registrations')
          .select('id, parent_name, student_name, email, phone, meeting_aug28, meeting_sep3')
          .or('meeting_aug28.eq.true,meeting_sep3.eq.true')
          .order('submitted_date', { ascending: false }),
        supabase.from('site_content').select('key, value').in('key', ['meeting_aug28_label', 'meeting_sep3_label']),
      ])
      setRows(reg.data || [])
      if (sc.data?.length) {
        setLabels((prev) => {
          const merged = { ...prev }
          for (const row of sc.data) if (row.value) merged[row.key] = row.value
          return merged
        })
      }
    })()
  }, [])
  if (!rows) return <div className="loading">Loading…</div>
  // One row per meeting date selected — a family who checked both meetings
  // appears once under each date, since that's genuinely two RSVPs.
  const attendees = []
  for (const r of rows) {
    if (r.meeting_aug28) attendees.push({ ...r, dateLabel: labels.meeting_aug28_label, meetingKey: 'aug28', dateSort: 1 })
    if (r.meeting_sep3) attendees.push({ ...r, dateLabel: labels.meeting_sep3_label, meetingKey: 'sep3', dateSort: 2 })
  }
  const filtered = filter === 'all' ? attendees : attendees.filter((a) => a.meetingKey === filter)
  const sorted = applySort(filtered, sort, {
    date: (a) => a.dateSort,
    parent: (a) => a.parent_name?.toLowerCase(),
    student: (a) => a.student_name?.toLowerCase(),
  })
  const countAug28 = attendees.filter((a) => a.meetingKey === 'aug28').length
  const countSep2 = attendees.filter((a) => a.meetingKey === 'sep3').length
  const emails = [...new Set(filtered.map((a) => a.email).filter(Boolean))]
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Parent Meetings</h1>
          <p>Who's coming to each Mandatory Parent Meeting, pulled straight from registrations. {countAug28} for the first meeting · {countSep2} for the second.</p>
        </div>
      </div>
      <div className="toolbar">
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Both meetings</option>
          <option value="aug28">{labels.meeting_aug28_label}</option>
          <option value="sep3">{labels.meeting_sep3_label}</option>
        </select>
        {filter !== 'all' && <EmailGroupButton emails={emails} label={filter === 'aug28' ? 'parents attending the first meeting' : 'parents attending the second meeting'} />}
      </div>
      {sorted.length === 0 ? (
        <div className="card"><div className="empty"><h3>No RSVPs yet</h3><p>Meeting selections from registration will show up here.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><SortTh label="Meeting date" sortKey="date" sort={sort} /><SortTh label="Parent" sortKey="parent" sort={sort} /><SortTh label="Student" sortKey="student" sort={sort} /><th>Contact</th></tr></thead>
          <tbody>
            {sorted.map((a, i) => (
              <tr key={`${a.id}-${a.dateSort}-${i}`}>
                <td data-label="Meeting date"><span className="pill enrolled">{a.dateLabel}</span></td>
                <td data-label="Parent">{a.parent_name}</td>
                <td data-label="Student">{a.student_name}</td>
                <td data-label="Contact"><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{a.email} {a.phone}</span></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  )
}
function Registrations() {
  // Registrations are now processed INSTANTLY at signup — the real family,
  // student, and enrollment records already exist by the time a row shows
  // up here. This screen is a LOG of what came in, not a queue needing
  // approval. (If a registration ever fails to create real records — e.g.
  // a network hiccup mid-submission — the fix is just to add that student
  // manually via Students -> Add student, using the info shown here.)
  const [rows, setRows] = useState(null)
  const [q, setQ] = useState('')
  const [selectedIds, setSelectedIds] = useState(new Set())
  const [clearing, setClearing] = useState(false)
  const load = useCallback(async () => {
    const { data } = await supabase.from('registrations').select('*').order('submitted_date', { ascending: false }).limit(200)
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  function toggleSelect(id) {
    setSelectedIds((s) => { const next = new Set(s); if (next.has(id)) next.delete(id); else next.add(id); return next })
  }
  function toggleSelectAll(visibleIds) {
    setSelectedIds((s) => (visibleIds.every((id) => s.has(id)) ? new Set() : new Set(visibleIds)))
  }
  async function clearSelected() {
    if (!selectedIds.size) return
    if (!confirm(`Clear ${selectedIds.size} registration${selectedIds.size > 1 ? 's' : ''} from this log? This only removes the log entry — it does NOT touch any student, family, or enrollment record already created.`)) return
    setClearing(true)
    const { error } = await supabase.from('registrations').delete().in('id', [...selectedIds])
    setClearing(false)
    if (error) { console.error('Registrations: clearSelected failed —', error); alert(`Could not clear: ${error.message}`); return }
    setSelectedIds(new Set())
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  const filtered = rows.filter((r) => `${r.parent_name} ${r.student_name}`.toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <div className="page-head"><div><h1>Registrations</h1><p>Everyone who's registered through the website — already enrolled automatically. This is a log, not a queue; nothing here needs approval. Clearing entries here only tidies this log — it never touches the actual student, family, or enrollment records.</p></div></div>
      <div className="toolbar">
        <input placeholder="Search by parent or student name…" value={q} onChange={(e) => setQ(e.target.value)} />
        {selectedIds.size > 0 && (
          <>
            <span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{selectedIds.size} selected</span>
            <button className="btn danger small" onClick={clearSelected} disabled={clearing}>{clearing ? 'Clearing…' : 'Clear selected'}</button>
          </>
        )}
      </div>
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No registrations yet</h3><p>Signups from the website show up here automatically.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th style={{ width: 32 }}><input type="checkbox" checked={filtered.length > 0 && filtered.every((r) => selectedIds.has(r.id))} onChange={() => toggleSelectAll(filtered.map((r) => r.id))} /></th><th>Parent</th><th>Student</th><th>Classes selected</th><th>Heard about us</th><th>Meeting</th><th>Submitted</th></tr></thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td><input type="checkbox" checked={selectedIds.has(r.id)} onChange={() => toggleSelect(r.id)} /></td>
                <td data-label="Parent"><strong>{r.parent_name}</strong><br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{r.email} {r.phone}</span></td>
                <td data-label="Student">{r.student_name}<br /><span className={`pill ${r.is_returning ? 'waitlist' : 'enrolled'}`} style={{ marginTop: 3, display: 'inline-block' }}>{r.is_returning ? 'Returning' : 'New'}</span></td>
                <td data-label="Classes selected">{r.interested_class || '—'}</td>
                <td data-label="Heard about us">{r.heard_about || '—'}</td>
                <td data-label="Meeting">
                  {r.meeting_aug28 && <span className="pill enrolled" style={{ marginRight: 4 }}>Aug 28</span>}
                  {r.meeting_sep3 && <span className="pill enrolled">Sep 3</span>}
                  {!r.meeting_aug28 && !r.meeting_sep3 && '—'}
                  {r.wants_donation && <><br /><span className="pill waitlist" style={{ marginTop: 4, display: 'inline-block' }} title="Checked the donation interest box at registration — this does not confirm a payment was made.">Donation interest</span></>}
                </td>
                <td data-label="Submitted">{new Date(r.submitted_date).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  )
}
const BLANK_TEACHER = { name: '', email: '', phone: '', specialties: '', notes: '' }
// Reusable "copy emails / email this group" control — same behavior as
// Enrollments' group email (BCC, copy-to-clipboard, or send via Shine),
// packaged so Teachers and Volunteers can use it too without duplicating
// the whole broadcast flow.
function EmailGroupButton({ emails, label }) {
  const [open, setOpen] = useState(false)
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  async function copyEmails() {
    if (!emails.length) { setNote('No emails found'); setTimeout(() => setNote(''), 2500); return }
    try { await navigator.clipboard.writeText(emails.join('; ')) } catch { setNote('Could not copy, your browser blocked it'); setTimeout(() => setNote(''), 3500); return }
    setNote(`Copied ${emails.length} email${emails.length !== 1 ? 's' : ''} ✓`); setTimeout(() => setNote(''), 2500)
  }
  function openInEmailApp() {
    window.location.href = `mailto:?bcc=${encodeURIComponent(emails.join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message)}`
  }
  async function sendViaShine() {
    setBusy(true)
    const r = await sendFromShine({ subject, message, emails })
    setBusy(false)
    if (!r.ok) setNote(`Could not send from Shine (${r.error}) — "Open in my email app" always works.`)
    else { setNote('Sent ✓'); setTimeout(() => setOpen(false), 1200) }
  }
  return (
    <>
      <button className="btn ghost small" onClick={copyEmails}>{note && !open ? note : `Copy ${label} emails`}</button>
      <button className="btn ghost small" onClick={() => { setOpen(true); setSubject(''); setMessage(''); setNote('') }}>Email {label}</button>
      {open && (
        <div className="overlay" onClick={() => setOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h2>Email {label}</h2></div>
            <div className="modal-body">
              <p style={{ fontSize: 13.5, color: 'var(--ink-soft)' }}>{emails.length} email{emails.length !== 1 ? 's' : ''}, sent as BCC so no one sees anyone else's address.</p>
              <Field label="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
              <Field label="Message" textarea value={message} onChange={(e) => setMessage(e.target.value)} style={{ minHeight: 120 }} />
              {note && <p style={{ fontSize: 13, color: note.startsWith('Sent') ? 'var(--ok)' : 'var(--danger)' }}>{note}</p>}
            </div>
            <div className="modal-foot" style={{ flexWrap: 'wrap' }}>
              <button className="btn ghost" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn ghost" onClick={openInEmailApp} disabled={!emails.length || !subject.trim()}>Open in my email app</button>
              <button className="btn" onClick={sendViaShine} disabled={busy || !subject.trim() || !message.trim() || !emails.length}>{busy ? 'Sending…' : 'Send from Shine'}</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function Teachers() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const sort = useSort('name')
  const load = useCallback(async () => {
    const { data } = await supabase.from('teachers').select('*').order('name')
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true); setSaveErr('')
    const { error } = edit.id
      ? await supabase.from('teachers').update(edit).eq('id', edit.id)
      : await supabase.from('teachers').insert(edit)
    setSaving(false)
    if (error) { console.error('Teachers: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  const sortedRows = applySort(rows, sort, {
    name: (t) => (t.name || '').toLowerCase(),
    teaches: (t) => (t.specialties || '').toLowerCase(),
    contact: (t) => (t.email || t.phone || '').toLowerCase(),
  })
  const teacherEmails = rows.map((t) => t.email).filter(Boolean)
  return (
    <>
      <div className="page-head">
        <div><h1>Teachers</h1><p>Your teaching team. Names entered here appear as suggestions when you set a class instructor.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_TEACHER })}>Add teacher</button>
      </div>
      <div className="toolbar">
        <EmailGroupButton emails={teacherEmails} label="teachers" />
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No teachers yet</h3><p>Add your teaching team to keep their contact info in one place.</p><button className="btn" onClick={() => setEdit({ ...BLANK_TEACHER })}>Add teacher</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><SortTh label="Name" sortKey="name" sort={sort} /><SortTh label="Teaches" sortKey="teaches" sort={sort} /><SortTh label="Contact" sortKey="contact" sort={sort} /><th></th></tr></thead>
          <tbody>
            {sortedRows.map((t) => (
              <tr key={t.id}>
                <td data-label="Name"><strong>{t.name}</strong></td>
                <td data-label="Teaches">{t.specialties || '—'}</td>
                <td data-label="Contact">{t.email || '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{t.phone}</span></td>
                <td><div className="row-actions"><button className="btn ghost small" onClick={() => setEdit(t)}>Edit</button></div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit teacher' : 'Add teacher'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <div className="field row2">
            <Field label="Email" value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
            <Field label="Phone" value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
          </div>
          <Field label="Teaches (specialties)" value={edit.specialties || ''} onChange={(e) => setEdit({ ...edit, specialties: e.target.value })} placeholder="e.g. Ballet, Tap" />
          <Field label="Notes" textarea value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

function Attendance({ myTeacherId }) {
  const [classes, setClasses] = useState([])
  // THE FIX for the "edited yesterday's sheet, it saved to today instead"
  // report: this component fully resets classId/date to blank/today every
  // time it mounts — including just clicking to a different admin page and
  // back. Someone who opened a specific sheet to edit, then briefly
  // navigated elsewhere before saving, would come back to a blank Mark
  // tab with no signal they'd lost their place — re-picking the class and
  // saving would land on a different date entirely, not the sheet they
  // meant to edit. Restoring from sessionStorage means coming back to
  // Attendance shows the exact same sheet you were just on, not a reset.
  // Wrapped in try/catch since sessionStorage can be unavailable in some
  // restrictive browser contexts (private browsing, etc.) — falls back
  // to the original blank/today behavior rather than crashing the page.
  const [classId, setClassId] = useState(() => {
    try { return sessionStorage.getItem('shine_attendance_classId') || '' } catch { return '' }
  })
  const [date, setDate] = useState(() => {
    try { return sessionStorage.getItem('shine_attendance_date') || localDateString() } catch { return localDateString() }
  })
  useEffect(() => {
    try { if (classId) sessionStorage.setItem('shine_attendance_classId', classId); else sessionStorage.removeItem('shine_attendance_classId') } catch { /* ignore — not critical */ }
  }, [classId])
  useEffect(() => {
    try { sessionStorage.setItem('shine_attendance_date', date) } catch { /* ignore — not critical */ }
  }, [date])
  const [dateErr, setDateErr] = useState('')
  const [roster, setRoster] = useState(null)
  const [saving, setSaving] = useState(false)
  const [savedMsg, setSavedMsg] = useState('')
  // Shows a message next to Save for a few seconds. Only the newest
  // message's timer can clear it, so an older save never wipes a newer
  // save's message early.
  const msgTimer = useRef(null)
  function flashMsg(msg, ms) {
    clearTimeout(msgTimer.current)
    setSavedMsg(msg)
    msgTimer.current = setTimeout(() => setSavedMsg((m) => m === msg ? '' : m), ms)
  }
  const [period, setPeriod] = useState({ start: '', end: '' })
  const [editingPeriod, setEditingPeriod] = useState(false)
  const [existingSheet, setExistingSheet] = useState(false) // true when the selected class+date already has saved marks — makes clear this is an EDIT, not a fresh sheet

  // Finds the nearest date (on/after `from`) that falls on `dayName` — used
  // both to auto-suggest a sensible date the moment a class is picked, and
  // to validate a manually-typed date actually falls on the right weekday
  // for that class. Native <input type="date"> can't restrict which
  // weekdays are pickable on its own, so this is enforced in JS instead.
  function nextDateForDay(dayName, from = new Date()) {
    const target = CLASS_DAY_ORDER.indexOf(dayName)
    if (target === -1) return localDateString(from)
    const d = new Date(from)
    // JS getDay(): 0=Sunday...6=Saturday. CLASS_DAY_ORDER: 0=Monday...6=Sunday.
    const jsTarget = (target + 1) % 7
    let diff = (jsTarget - d.getDay() + 7) % 7
    d.setDate(d.getDate() + diff)
    return localDateString(d)
  }
  function dateMatchesDay(dateStr, dayName) {
    if (!dayName || !dateStr) return true
    const target = CLASS_DAY_ORDER.indexOf(dayName)
    if (target === -1) return true
    const jsTarget = (target + 1) % 7
    // Parse as local date, not UTC, so this matches what the date picker
    // actually shows — new Date('2026-09-01') parses as UTC midnight,
    // which can land on the wrong day depending on timezone.
    const [y, m, d] = dateStr.split('-').map(Number)
    return new Date(y, m - 1, d).getDay() === jsTarget
  }

  useEffect(() => {
    (async () => {
      let q = supabase.from('classes').select('id, name, day_of_week').eq('active', true).order('name')
      if (myTeacherId) q = q.eq('teacher_id', myTeacherId)
      const { data } = await q
      setClasses(data || [])
    })()
  }, [myTeacherId])

  const loadPeriod = useCallback(async () => {
    const { data } = await supabase.from('site_content').select('key, value').in('key', ['attendance_period_start', 'attendance_period_end'])
    const map = {}
    for (const row of data || []) map[row.key] = row.value
    setPeriod({ start: map.attendance_period_start || '', end: map.attendance_period_end || '' })
  }, [])
  useEffect(() => { loadPeriod() }, [loadPeriod])
  async function savePeriod() {
    const { error } = await supabase.from('site_content').upsert([
      { key: 'attendance_period_start', value: period.start },
      { key: 'attendance_period_end', value: period.end },
    ], { onConflict: 'key' })
    if (error) {
      console.error('Attendance: savePeriod failed —', error)
      alert(`Could not save the alert period: ${error.message}`)
      return // leave the editor open — don't imply it saved when it didn't
    }
    setEditingPeriod(false)
  }

  const [rechecking, setRechecking] = useState(false)
  const [recheckMsg, setRecheckMsg] = useState('')
  // THE FIX for "I set the period but no alerts sent": the alert check
  // only ever ran at the exact moment attendance was saved. It never
  // looked backward at data that already existed BEFORE a period was set
  // or changed — so setting a period today does nothing for attendance
  // marked last week, no matter how many thresholds it already crossed.
  // This runs every current student through the same check used at save
  // time, against whatever period is set right now. Safe to run as many
  // times as needed — attendance_alerts_sent still guarantees each alert
  // only ever goes out once per student per threshold per period, so this
  // can never cause a duplicate email.
  async function recheckAllAlerts() {
    if (!period.start || !period.end) { alert('Set the alert period first — there\'s nothing to check it against yet.'); return }
    setRechecking(true); setRecheckMsg('')
    // Scoped to actual ENROLLMENTS now, not students broadly — this is
    // what makes the fix real. Checking once per student (the old way)
    // is exactly what combined a student's classes together in the first
    // place; checking once per enrollment keeps each class separate.
    const { data: enrs, error } = await supabase.from('enrollments').select('id, students(id)').eq('status', 'enrolled')
    if (error) {
      console.error('Attendance: recheckAllAlerts could not load enrollments —', error)
      setRechecking(false)
      setRecheckMsg(`Could not run the check: ${error.message}`)
      return
    }
    let totalSent = 0, totalFailed = 0
    for (const e of enrs || []) {
      if (!e.students) continue
      const result = await checkAlertsForEnrollment({ enrollment_id: e.id })
      totalSent += result?.sent || 0
      totalFailed += result?.failed || 0
    }
    setRechecking(false)
    setRecheckMsg(
      totalFailed > 0
        ? `Checked ${(enrs || []).length} enrollment${(enrs || []).length === 1 ? '' : 's'}. ${totalSent} alert${totalSent === 1 ? '' : 's'} sent, but ${totalFailed} FAILED to send and will need another try — check the browser console for the real error.`
        : totalSent > 0
          ? `Checked ${(enrs || []).length} enrollment${(enrs || []).length === 1 ? '' : 's'} — ${totalSent} alert${totalSent === 1 ? '' : 's'} sent successfully.`
          : `Checked ${(enrs || []).length} enrollment${(enrs || []).length === 1 ? '' : 's'} — nobody is currently due for a new alert.`
    )
  }

  const [rosterErr, setRosterErr] = useState('')
  const loadRoster = useCallback(async () => {
    if (!classId || !date) { setRoster(null); return }
    setRosterErr('')
    const { data: enr, error: enrErr } = await supabase.from('enrollments').select('id, students(id, first_name, last_name, families(email, parent_first_name, parent_last_name))').eq('class_id', classId).eq('status', 'enrolled')
    if (enrErr) {
      console.error('Attendance: loading roster failed —', enrErr)
      setRosterErr(`Could not load the roster: ${enrErr.message}`)
      setRoster([])
      return
    }
    const ids = (enr || []).map((e) => e.id)
    const existing = {}
    if (ids.length) {
      const { data: att, error: attErr } = await supabase.from('attendance').select('enrollment_id, present, status, absence_reason').eq('class_date', date).in('enrollment_id', ids)
      if (attErr) {
        // The roster itself loaded fine here — only the "who's already
        // marked" lookup failed. Still surfaced, since otherwise this would
        // silently show everyone as unmarked even if they'd already been
        // saved for this date, which risks a real duplicate/overwrite.
        console.error('Attendance: loading existing marks failed —', attErr)
        setRosterErr(`Loaded the roster, but couldn't check for already-saved marks: ${attErr.message}. Saving now could overwrite existing data — reload before continuing.`)
      }
      for (const a of att || []) existing[a.enrollment_id] = { status: a.status || (a.present ? 'present' : 'absent'), reason: a.absence_reason || '' }
      setExistingSheet(Object.keys(existing).length > 0)
    } else {
      setExistingSheet(false)
    }
    setRoster((enr || []).map((e) => ({
      enrollment_id: e.id,
      student_id: e.students?.id,
      name: e.students ? `${e.students.first_name} ${e.students.last_name}` : '—',
      parentEmail: e.students?.families?.email || '',
      // The query already fetched this, it just wasn't being carried
      // through — which is why attendance alert emails to parents used to
      // open by greeting the STUDENT by name instead of the parent.
      parentFirstName: e.students?.families?.parent_first_name || '',
      status: existing[e.id]?.status ?? '',
      reason: existing[e.id]?.reason ?? '',
      // What is saved in the database right now. Used on Save to tell a
      // NEW tardy or absence (which can send a parent alert) from a
      // correction between Tardy and Absent (which never does).
      savedStatus: existing[e.id]?.status ?? '',
    })))
  }, [classId, date])
  useEffect(() => { loadRoster() }, [loadRoster])

  // Tap cycles: unmarked → present → tardy → absent → unmarked
  const NEXT = { '': 'present', present: 'tardy', tardy: 'absent', absent: '' }
  function toggle(id) { setRoster(roster.map((r) => r.enrollment_id === id ? { ...r, status: NEXT[r.status], reason: NEXT[r.status] === 'absent' ? r.reason : '' } : r)) }
  function setReason(id, reason) { setRoster(roster.map((r) => r.enrollment_id === id ? { ...r, reason } : r)) }

  // Checks one student's tardy/absent counts for the current period against
  // the 2nd/3rd thresholds. attendance_alerts_sent guarantees each alert
  // fires exactly once per student per threshold per period, no matter how
  // many times attendance gets corrected — the insert is the lock: if a row
  // for this (student, alert_type, period) already exists, the insert fails
  // on the unique constraint and no duplicate email goes out.
  // THE FIX: this used to count a student's tardies/absences COMBINED
  // across every class they're enrolled in — so a student absent once
  // each in three different classes incorrectly triggered a "3rd
  // absence" alert, despite not having hit even a 1st-absence threshold
  // in any single class. Now scoped to exactly one enrollment (one
  // student, one specific class) per call — the caller is responsible
  // for calling this once per class, not once per student.
  // The check and the email now happen on the server
  // (netlify/functions/send-attendance-alert.mjs), which reads the period,
  // the counts and the family's address itself. Before, this ran in the
  // browser through send-broadcast, which refuses teacher logins, and
  // teachers cannot read family contacts, so a teacher's save never sent
  // the parent an alert. One call per enrollment keeps each class separate.
  // kind and classDate are sent for a mark just saved on the sheet: the
  // server then checks only that kind, and lets each class day set off an
  // alert only once (migration-50). "Check all students" sends neither.
  async function checkAlertsForEnrollment(r, kind, classDate) {
    if (!period.start || !period.end || !r.enrollment_id) return { sent: 0, failed: 0 }
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) return { sent: 0, failed: 1, problems: ['Not signed in'] }
      const body = { enrollment_id: r.enrollment_id }
      if (kind) body.kind = kind
      if (classDate) body.class_date = classDate
      const res = await fetch('/.netlify/functions/send-attendance-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok && !data.failed) return { sent: data.sent || 0, failed: 1, problems: [data.error || `HTTP ${res.status}`] }
      if (data.failed) console.error(`Attendance alert: problem for enrollment ${r.enrollment_id} —`, data.problems)
      return { sent: data.sent || 0, failed: data.failed || 0, problems: data.problems || [], skipped: data.skipped === 'already_marked' }
    } catch (e) {
      console.error('Attendance alert: could not reach send-attendance-alert —', e)
      return { sent: 0, failed: 1, problems: [String(e?.message || e)] }
    }
  }

  async function save() {
    // Last-line-of-defense check, on top of switchClass/switchDate already
    // blocking a mismatched date in the normal flow. A stray sheet showed
    // up for a class on the wrong day of the week despite that — every
    // path into this state was checked and each looked correct on its
    // own, so rather than keep chasing exactly which combination of clicks
    // slipped through, this makes it structurally impossible to actually
    // WRITE a mismatched sheet no matter how the state got here.
    const currentClass = classes.find((c) => c.id === classId)
    if (currentClass && !dateMatchesDay(date, currentClass.day_of_week)) {
      console.error(`Attendance: refused to save — ${currentClass.name} meets on ${currentClass.day_of_week}s, but the selected date was ${date}.`)
      setSavedMsg(`Could not save: ${currentClass.name} meets on ${currentClass.day_of_week}s — this date doesn't match. Please re-select a valid date.`)
      return
    }
    setSaving(true)
    // THE FIX for "I changed Absent to Tardy on yesterday's sheet and now
    // the student shows BOTH": this used to delete every mark for the
    // sheet and re-insert the current ones. If that delete removed nothing
    // (a blocked or mismatched delete still reports success with zero rows
    // affected), the re-insert added a second mark for the same student on
    // the same date, and the old one never went away.
    //
    // Now each mark is UPSERTED on (enrollment, date): an existing mark for
    // that student on that day is updated in place, never duplicated. The
    // database enforces this with a unique rule (migration-35), so a
    // duplicate is impossible no matter what path saves it.
    const marked = roster.filter((r) => r.status)
    const cleared = roster.filter((r) => !r.status).map((r) => r.enrollment_id)
    if (marked.length) {
      const { error: upsertErr } = await supabase.from('attendance').upsert(marked.map((r) => ({
        enrollment_id: r.enrollment_id, class_date: date, status: r.status,
        present: r.status === 'present' || r.status === 'tardy',
        absence_reason: r.status === 'absent' ? (r.reason || null) : null,
      })), { onConflict: 'enrollment_id,class_date' })
      if (upsertErr) {
        console.error('Attendance: saving marks failed —', upsertErr)
        setSaving(false)
        setSavedMsg(`Could not save: ${upsertErr.message}`)
        return
      }
    }
    // Only students whose mark was removed (set back to blank) need a
    // delete now — everyone else was handled by the upsert above.
    if (cleared.length) {
      const { error: deleteErr } = await supabase.from('attendance').delete().eq('class_date', date).in('enrollment_id', cleared)
      if (deleteErr) {
        console.error('Attendance: clearing removed marks failed —', deleteErr)
        setSaving(false)
        setSavedMsg(`Could not save: ${deleteErr.message}`)
        return
      }
    }
    setSaving(false); clearTimeout(msgTimer.current); setSavedMsg('Saved ✓')
    // Alert checks run after the save confirms, so the "Saved" message
    // never waits on email, and the outcome shows up next to Save.
    //
    // ONLY NEW marks can send an alert: a student who was blank or Present
    // and is now Tardy or Absent. Re-saving a sheet, or fixing a mark
    // between Tardy and Absent (say a teacher tapped the wrong one), sends
    // nothing. Before, every save re-checked every tardy and absent student
    // on the sheet, so correcting a sheet could set off a burst of emails
    // to parents and to Corrie. A new mark only checks its own kind (a new
    // tardy checks tardy alerts, a new absence checks absence alerts).
    //
    // On top of that, the server lets each class day set off an alert only
    // ONCE (migration-50). So a mark that was cleared and saved, then
    // marked again, sends nothing either: the server answers "already
    // marked" and it is counted as a change below.
    const currentClassName = currentClass?.name || ''
    const savedDate = date
    const isMiss = (st) => st === 'tardy' || st === 'absent'
    const due = roster.filter((r) => isMiss(r.status) && !isMiss(r.savedStatus))
    let changes = roster.filter((r) => isMiss(r.status) && isMiss(r.savedStatus) && r.status !== r.savedStatus).length
    // What is in the database now matches the sheet.
    setRoster((list) => (list || []).map((r) => ({ ...r, savedStatus: r.status })))
    const changesMsg = (n) => `Saved ✓ — ${n} change${n === 1 ? '' : 's'} to a mark already saved for this day, no alert emails sent.`
    if (!due.length) {
      if (changes) flashMsg(changesMsg(changes), 6000)
      else flashMsg('Saved ✓', 2500)
      return
    }
    ;(async () => {
      let sent = 0, failed = 0
      const problems = []
      for (const r of due) {
        const res = await checkAlertsForEnrollment({ ...r, className: currentClassName }, r.status, savedDate)
        sent += res?.sent || 0
        failed += res?.failed || 0
        if (res?.skipped) changes++
        if (res?.problems) problems.push(...res.problems)
      }
      if (failed) {
        clearTimeout(msgTimer.current)
        setSavedMsg(`Saved ✓ — but ${failed} attendance alert email${failed === 1 ? '' : 's'} could not be sent (${problems[0] || 'see browser console'}).`)
      } else if (sent) {
        flashMsg(`Saved ✓ — ${sent} attendance alert email${sent === 1 ? '' : 's'} sent.${changes ? ` ${changes} change${changes === 1 ? '' : 's'} to a mark already saved for this day sent nothing.` : ''}`, 6000)
      } else if (changes) {
        flashMsg(changesMsg(changes), 6000)
      } else {
        flashMsg('Saved ✓', 2500)
      }
    })()
  }

  // Auto-saves whatever's currently marked before switching class or date —
  // this is what makes "I changed some statuses, then clicked to a
  // different date without hitting Save" behave the way you'd expect
  // instead of quietly discarding the changes. Harmless to call even if
  // nothing actually changed (re-saving identical data is a no-op in
  // effect). Runs silently, no confirmation prompt.
  async function switchClass(newId) {
    if (classId && date && roster && roster.length) await save()
    setDateErr('')
    const cls = classes.find((c) => c.id === newId)
    // If the currently-picked date already falls on this class's day,
    // leave it alone (keeps continuity if you're just re-selecting the
    // class you're already working on). Otherwise jump to the nearest
    // upcoming date that's actually the right day of the week — this is
    // what makes a Monday class only ever suggest Monday dates by default.
    if (cls && !dateMatchesDay(date, cls.day_of_week)) {
      setDate(nextDateForDay(cls.day_of_week))
    }
    setClassId(newId)
  }
  async function switchDate(newDate) {
    const cls = classes.find((c) => c.id === classId)
    if (cls && !dateMatchesDay(newDate, cls.day_of_week)) {
      setDateErr(`${cls.name} meets on ${cls.day_of_week}s — ${new Date(newDate + 'T00:00').toLocaleDateString(undefined, { weekday: 'long' })} isn't a valid date for this class. Pick a ${cls.day_of_week}.`)
      return // reject the date — this is what makes the picker effectively "only give Monday dates" for a Monday class
    }
    setDateErr('')
    if (classId && date && roster && roster.length) await save()
    setDate(newDate)
  }

  const presentCount = roster ? roster.filter((r) => r.status === 'present' || r.status === 'tardy').length : 0
  const statusLabel = { present: '✓ Present', tardy: 'T Tardy', absent: '○ Absent', '': 'Tap to mark' }
  const statusPill = { present: 'enrolled', tardy: 'waitlist', absent: 'dropped', '': 'inactive' }
  const [tab, setTab] = useState('mark') // 'mark' | 'history' | 'print'
  // Opens a specific saved sheet from History back in the Mark tab. The
  // date is already known-valid (it came from a real saved record), so
  // this bypasses switchDate's day-of-week validation on purpose.
  function openSheet(cls, sheetDate) {
    setDateErr('')
    setClassId(cls)
    setDate(sheetDate)
    setTab('mark')
  }
  return (
    <>
      <div className="page-head"><div><h1>Attendance</h1><p>Pick a class and a date, check off who's here, save.</p></div></div>
      <div className="view-toggle" style={{ marginBottom: 16 }}>
        <button className={tab === 'mark' ? 'active' : ''} onClick={() => setTab('mark')}>Mark Attendance</button>
        <button className={tab === 'history' ? 'active' : ''} onClick={() => setTab('history')}>Search Saved Sheets</button>
        <button className={tab === 'print' ? 'active' : ''} onClick={() => setTab('print')}>Print Monthly Roster</button>
      </div>
      {tab === 'history' ? (
        <AttendanceHistory myTeacherId={myTeacherId} onOpen={openSheet} />
      ) : tab === 'print' ? (
        <MonthlyRosterPrint classes={classes} />
      ) : (
      <>
      {!myTeacherId && (
        <div className="card" style={{ marginBottom: 16 }}>
          {!editingPeriod ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5 }}>
                <strong>Attendance alert period:</strong>{' '}
                {period.start && period.end ? `${period.start} to ${period.end}` : <span style={{ color: '#b23838' }}>not set — 2nd/3rd tardy/absence alerts are OFF until this is set</span>}
              </span>
              <button className="btn ghost small" onClick={() => setEditingPeriod(true)}>{period.start ? 'Change period' : 'Set period'}</button>
              <button className="btn small" onClick={recheckAllAlerts} disabled={rechecking || !period.start}>
                {rechecking ? 'Checking…' : 'Check all students against this period'}
              </button>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 13 }}>Start <input type="date" value={period.start} onChange={(e) => setPeriod({ ...period, start: e.target.value })} /></label>
              <label style={{ fontSize: 13 }}>End <input type="date" value={period.end} onChange={(e) => setPeriod({ ...period, end: e.target.value })} /></label>
              <button className="btn small" onClick={savePeriod}>Save period</button>
              <button className="btn ghost small" onClick={() => setEditingPeriod(false)}>Cancel</button>
            </div>
          )}
          {recheckMsg && (
            <p style={{ fontSize: 13, color: recheckMsg.startsWith('Could not') ? '#b23838' : 'var(--ok, #2f7d5b)', marginTop: 10, marginBottom: 0 }}>{recheckMsg}</p>
          )}
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: 8, marginBottom: 0 }}>
            2nd/3rd tardy and 2nd/3rd absence alerts email the parent (and shineGHFC@gmail.com) automatically, counted within this date range only. Update this at the start of each new semester — each alert only ever sends once per student per threshold per period, so changing the dates here starts a fresh count.
            {' '}<strong>Each class day can only set off an alert once:</strong> the first time a student is saved as Tardy or Absent for that day. After that, changing that day's mark (Tardy to Absent, unchecked and marked again, Present and back) never sends an email, and neither does saving the same sheet again. The counts still follow what the sheet says.
            {' '}If you set or change the period after attendance already exists, "Check all students against this period" above sends anything already due. It checks everyone, including counts that changed through corrections, so only press it when you mean to.
          </p>
        </div>
      )}
      <div className="toolbar">
        <select value={classId} onChange={(e) => switchClass(e.target.value)}>
          <option value="">— choose a class —</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.day_of_week})</option>)}
        </select>
        <input type="date" value={date} onChange={(e) => switchDate(e.target.value)} />
        <div className="spacer" />
        {roster && <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{presentCount} of {roster.length} present</span>}
      </div>
      {rosterErr && (
        <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{rosterErr}</div>
      )}
      {dateErr && (
        <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{dateErr}</div>
      )}
      {existingSheet && !dateErr && (
        <div style={{ background: '#fdf9f0', border: '1px solid #e8cf9f', color: '#a3741f', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>
          A sheet already exists for this class and date — you're editing it, not starting a fresh one.
        </div>
      )}
      {!classId ? (
        <div className="card"><div className="empty"><h3>Choose a class</h3><p>Attendance shows the enrolled students for the class and date you pick.</p></div></div>
      ) : !roster ? (
        <div className="loading">Loading…</div>
      ) : roster.length === 0 ? (
        <div className="card"><div className="empty"><h3>No enrolled students</h3><p>Nobody has "enrolled" status in this specific class. If you expected students here, check Enrollments — they may be Waitlisted, Dropped, or enrolled in a different class than the one selected above.</p></div></div>
      ) : (
        <>
          <div className="table-wrap"><table>
            <thead><tr><th>Student</th><th>Status (tap row to cycle)</th><th>Reason for absence</th></tr></thead>
            <tbody>
              {roster.map((r) => (
                <tr key={r.enrollment_id}>
                  <td data-label="Student" onClick={() => toggle(r.enrollment_id)} style={{ cursor: 'pointer' }}><strong>{r.name}</strong></td>
                  <td data-label="Status" onClick={() => toggle(r.enrollment_id)} style={{ cursor: 'pointer' }}><span className={`pill ${statusPill[r.status]}`}>{statusLabel[r.status]}</span></td>
                  <td data-label="Reason for absence">
                    {r.status === 'absent' ? (
                      <input
                        type="text"
                        placeholder="Optional — sick, family trip, etc."
                        value={r.reason}
                        onChange={(e) => setReason(r.enrollment_id, e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        style={{ width: '100%', maxWidth: 260 }}
                      />
                    ) : <span style={{ color: 'var(--ink-soft)' }}>—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <div className="toolbar" style={{ marginTop: 16 }}>
            <button className="btn" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save attendance'}</button>
            {savedMsg && <span style={{ color: savedMsg.startsWith('Could not') ? '#b23838' : 'var(--ok, #2f7d5b)', fontSize: 14, fontWeight: 500 }}>{savedMsg}</span>}
          </div>
        </>
      )}
      </>
      )}
    </>
  )
}

// Searchable list of every saved attendance sheet — by class name, day of
// week, date, or the name of a student who appears on it. Groups the raw
// per-student attendance rows into one row per (class, date) "sheet,"
// since that's the natural unit Corrie thinks in ("the Monday Ballet III
// sheet from Aug 24"), not individual marks.
function AttendanceHistory({ myTeacherId, onOpen }) {
  const [sheets, setSheets] = useState(null)
  const [q, setQ] = useState('')
  const [dayFilter, setDayFilter] = useState('')
  const [studentQ, setStudentQ] = useState('')
  const [loadErr, setLoadErr] = useState('')

  const load = useCallback(async () => {
    setLoadErr('')
    let classQuery = supabase.from('classes').select('id, name, day_of_week')
    if (myTeacherId) classQuery = classQuery.eq('teacher_id', myTeacherId)
    const { data: classesData, error: classErr } = await classQuery
    if (classErr) { console.error('AttendanceHistory: loading classes failed —', classErr); setLoadErr(classErr.message); setSheets([]); return }
    const classMap = {}
    for (const c of classesData || []) classMap[c.id] = c
    const classIds = (classesData || []).map((c) => c.id)
    if (!classIds.length) { setSheets([]); return }

    const { data: enrData, error: enrErr } = await supabase.from('enrollments').select('id, class_id, students(first_name, last_name)').in('class_id', classIds)
    if (enrErr) { console.error('AttendanceHistory: loading enrollments failed —', enrErr); setLoadErr(enrErr.message); setSheets([]); return }
    const enrMap = {}
    for (const e of enrData || []) enrMap[e.id] = { classId: e.class_id, studentName: e.students ? `${e.students.first_name} ${e.students.last_name}` : '' }
    const enrIds = Object.keys(enrMap)
    if (!enrIds.length) { setSheets([]); return }

    const { data: attData, error: attErr } = await supabase.from('attendance').select('class_date, status, enrollment_id').in('enrollment_id', enrIds)
    if (attErr) { console.error('AttendanceHistory: loading attendance failed —', attErr); setLoadErr(attErr.message); setSheets([]); return }

    const groups = {}
    for (const a of attData || []) {
      const enr = enrMap[a.enrollment_id]
      if (!enr) continue
      const cls = classMap[enr.classId]
      if (!cls) continue
      const key = `${enr.classId}|${a.class_date}`
      if (!groups[key]) groups[key] = { classId: enr.classId, className: cls.name, day: cls.day_of_week, date: a.class_date, present: 0, tardy: 0, absent: 0, students: [], enrollmentIds: [] }
      groups[key][a.status] = (groups[key][a.status] || 0) + 1
      groups[key].enrollmentIds.push(a.enrollment_id)
      if (enr.studentName) groups[key].students.push(enr.studentName)
    }
    setSheets(Object.values(groups).sort((a, b) => b.date.localeCompare(a.date)))
  }, [myTeacherId])
  useEffect(() => { load() }, [load])

  const [deleting, setDeleting] = useState(null) // key of the sheet being deleted, for the button's own busy state
  async function deleteSheet(sheet) {
    if (!confirm(`Delete the ${sheet.className} sheet for ${new Date(sheet.date + 'T00:00').toLocaleDateString()}? This removes every student's mark on it — cannot be undone.`)) return
    setDeleting(`${sheet.classId}|${sheet.date}`)
    const { error } = await supabase.from('attendance').delete().eq('class_date', sheet.date).in('enrollment_id', sheet.enrollmentIds)
    setDeleting(null)
    if (error) { console.error('AttendanceHistory: delete failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }

  if (sheets === null) return <div className="loading">Loading…</div>
  if (loadErr) return <div className="card" style={{ color: '#b23838' }}>Could not load saved sheets: {loadErr}</div>

  const filtered = sheets.filter((s) =>
    (!q || s.className.toLowerCase().includes(q.toLowerCase()) || s.date.includes(q)) &&
    (!dayFilter || s.day === dayFilter) &&
    (!studentQ || s.students.some((name) => name.toLowerCase().includes(studentQ.toLowerCase())))
  )
  const days = [...new Set(sheets.map((s) => s.day))].sort((a, b) => CLASS_DAY_ORDER.indexOf(a) - CLASS_DAY_ORDER.indexOf(b))

  return (
    <>
      <div className="toolbar">
        <input placeholder="Class name or date (e.g. 2026-08-24)…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={dayFilter} onChange={(e) => setDayFilter(e.target.value)}>
          <option value="">All days</option>
          {days.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <input placeholder="Student name…" value={studentQ} onChange={(e) => setStudentQ(e.target.value)} />
        <div className="spacer" />
        <button className="btn ghost small" onClick={() => window.print()}>Print this list</button>
      </div>
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No saved sheets found</h3><p>Try a different search, or mark attendance for a class to create one.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Class</th><th>Day</th><th>Date</th><th>Present</th><th>Tardy</th><th>Absent</th><th></th></tr></thead>
          <tbody>
            {filtered.map((s, i) => (
              <tr key={i}>
                <td data-label="Class"><strong>{s.className}</strong></td>
                <td data-label="Day">{s.day}</td>
                <td data-label="Date">{new Date(s.date + 'T00:00').toLocaleDateString()}</td>
                <td data-label="Present">{s.present || 0}</td>
                <td data-label="Tardy">{s.tardy || 0}</td>
                <td data-label="Absent">{s.absent || 0}</td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => onOpen(s.classId, s.date)}>View / Edit</button>
                  <button className="btn danger small" disabled={deleting === `${s.classId}|${s.date}`} onClick={() => deleteSheet(s)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  )
}

const STATUS_SYMBOL = { present: '✓', absent: '✗', tardy: '–' } // tardy as a dash for now, per Corrie's placeholder pending her actual preference

// A clean, printable monthly roster grid — student names down the left,
// one column per date the selected class(es) actually met that month, a
// symbol in each cell. Built as a genuinely separate thing from the
// Search Saved Sheets list/print above: that one prints a LIST of sheets;
// this prints a single GRID meant to be handed out or posted, matching
// what a teacher would actually want on paper.
//
// Lets you select MORE THAN ONE class on purpose. A class that meets
// twice a week (e.g. Monday and Wednesday) is stored as two separate
// class records, not one — there's no single-day-of-week field that
// covers both. Selecting both records here combines them onto one sheet,
// which is the practical way to get a "Monday/Wednesday" roster without
// changing how classes are stored.
function MonthlyRosterPrint({ classes }) {
  const [classId, setClassId] = useState('')
  const [month, setMonth] = useState(() => localDateString().slice(0, 7)) // YYYY-MM, in local time (see localDateString)
  const [report, setReport] = useState(null) // { dates: [...], students: [{name, marks: {date: status}}] }
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  async function generate() {
    if (!classId) { setErr('Pick a class.'); return }
    setErr(''); setLoading(true); setReport(null)
    const [y, m] = month.split('-').map(Number)
    const monthStart = `${month}-01`
    const monthEnd = localDateString(new Date(y, m, 0)) // last real day of that month

    const { data: enrData, error: enrErr } = await supabase.from('enrollments').select('id, class_id, students(id, first_name, last_name)').eq('class_id', classId).eq('status', 'enrolled')
    if (enrErr) { console.error('MonthlyRosterPrint: loading enrollments failed —', enrErr); setErr(enrErr.message); setLoading(false); return }
    const enrToStudent = {}
    const studentNames = {}
    for (const e of enrData || []) {
      if (!e.students) continue
      enrToStudent[e.id] = e.students.id
      studentNames[e.students.id] = `${e.students.first_name} ${e.students.last_name}`
    }
    const enrIds = Object.keys(enrToStudent)
    if (!enrIds.length) { setReport({ dates: [], students: [] }); setLoading(false); return }

    const { data: attData, error: attErr } = await supabase.from('attendance').select('class_date, status, enrollment_id').in('enrollment_id', enrIds).gte('class_date', monthStart).lte('class_date', monthEnd)
    if (attErr) { console.error('MonthlyRosterPrint: loading attendance failed —', attErr); setErr(attErr.message); setLoading(false); return }

    const dateSet = new Set()
    const marksByStudent = {} // student_id -> { date: status }
    for (const a of attData || []) {
      const sid = enrToStudent[a.enrollment_id]
      if (!sid) continue
      dateSet.add(a.class_date)
      if (!marksByStudent[sid]) marksByStudent[sid] = {}
      marksByStudent[sid][a.class_date] = a.status
    }
    const dates = [...dateSet].sort()
    const students = Object.keys(studentNames)
      .map((sid) => ({ id: sid, name: studentNames[sid], marks: marksByStudent[sid] || {} }))
      .sort((a, b) => a.name.localeCompare(b.name))

    setReport({ dates, students })
    setLoading(false)
  }

  const [ry, rm] = month.split('-').map(Number)
  const monthLabel = new Date(ry, rm - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
  const selectedName = classes.find((c) => c.id === classId)?.name || ''

  return (
    <>
      <div className="toolbar">
        <select value={classId} onChange={(e) => { setClassId(e.target.value); setReport(null) }}>
          <option value="">Select a class…</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.day_of_week})</option>)}
        </select>
        <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setReport(null) }} />
        <button className="btn" onClick={generate} disabled={loading}>{loading ? 'Building…' : 'Generate'}</button>
        {report && <button className="btn ghost" onClick={() => window.print()}>Print</button>}
      </div>
      {err && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{err}</div>}
      {report && (
        report.dates.length === 0 ? (
          <div className="card"><div className="empty"><h3>No saved attendance for this month</h3><p>Nothing's been marked yet for {monthLabel} on {selectedName}.</p></div></div>
        ) : (
          <div className="print-sheet" style={{ background: '#fff', border: '1px solid var(--line)', borderRadius: 8, padding: 16, overflowX: 'auto' }}>
            <h2>{monthLabel} — {selectedName}</h2>
            <table>
              <thead>
                <tr>
                  <th>Student</th>
                  {report.dates.map((d) => <th key={d}>{new Date(d + 'T00:00').toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' })}</th>)}
                </tr>
              </thead>
              <tbody>
                {report.students.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    {report.dates.map((d) => <td key={d}>{STATUS_SYMBOL[s.marks[d]] || ''}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="print-legend">✓ Present &nbsp; ✗ Absent &nbsp; – Tardy</p>
          </div>
        )
      )}
      {report && report.dates.length > 0 && (
        <p className="print-only-note">Click Print above — the sheet above is what actually prints; everything else on this page (nav, buttons, this note) is hidden automatically.</p>
      )}
    </>
  )
}

const BUCKET = 'site-photos'

// ---- Gallery photo sizes -------------------------------------------------
// Phone and camera photos are 3 to 25 MB each. Sending those to every
// visitor is slow and uses up the Supabase data allowance, so each gallery
// photo is kept in three folders under the SAME file name:
//   gallery/        the original, untouched (never shown once optimized)
//   gallery-thumb/  small copy for the photo grid
//   gallery-large/  bigger copy shown when a visitor clicks a photo
// The public site falls back to the original for any photo that has no
// small copies yet, so nothing breaks before "Optimize" has been run.
const PHOTO_SIZES = [
  { folder: 'gallery-thumb', maxW: 640, maxH: 1280, quality: 0.72 },
  { folder: 'gallery-large', maxW: 2000, maxH: 2000, quality: 0.82 },
]
const PHOTO_CACHE = '31536000' // browsers may keep these copies for a year
// The hero (the big photo at the top of the home page) is downloaded by
// every visitor, so it is stored at a sensible size too: wide enough to be
// sharp on a large screen, a fraction of a phone photo's file size. Team
// photos are shown small, so they are kept small.
const HERO_SIZE = { maxW: 2400, maxH: 2400, quality: 0.82 }
const HERO_BIG_BYTES = 900 * 1024 // above this, Photos offers to shrink it
const TEAM_SIZE = { maxW: 600, maxH: 600, quality: 0.85 }
const fmtMB = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`)

// Shrinks a photo inside the browser. Returns a JPEG Blob, or null when the
// browser cannot read the file (the photo then simply stays full size).
async function shrinkPhoto(blob, maxW, maxH, quality) {
  try {
    let bmp
    try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }) }
    catch { bmp = await createImageBitmap(blob) }
    const scale = Math.min(1, maxW / bmp.width, maxH / bmp.height)
    const w = Math.max(1, Math.round(bmp.width * scale))
    const h = Math.max(1, Math.round(bmp.height * scale))
    // Halve repeatedly before the final draw: one big jump looks jagged.
    let src = bmp, sw = bmp.width, sh = bmp.height
    while (sw / 2 >= w && sh / 2 >= h && sw > 1 && sh > 1) {
      const step = document.createElement('canvas')
      step.width = Math.max(1, Math.floor(sw / 2)); step.height = Math.max(1, Math.floor(sh / 2))
      const sctx = step.getContext('2d')
      sctx.imageSmoothingQuality = 'high'
      sctx.drawImage(src, 0, 0, step.width, step.height)
      src = step; sw = step.width; sh = step.height
    }
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h) // see-through photos get a white background
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(src, 0, 0, w, h)
    if (bmp.close) bmp.close()
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
  } catch (e) {
    console.error('Photos: could not shrink photo —', e)
    return null
  }
}

// Makes and uploads both small copies of one gallery photo. True on success.
async function makePhotoSizes(name, blob) {
  for (const sz of PHOTO_SIZES) {
    const small = await shrinkPhoto(blob, sz.maxW, sz.maxH, sz.quality)
    if (!small) return false
    const { error } = await supabase.storage.from(BUCKET).upload(sz.folder + '/' + name, small, { upsert: true, contentType: 'image/jpeg', cacheControl: PHOTO_CACHE })
    if (error) { console.error('Photos: could not save', sz.folder, 'copy of', name, error); return false }
  }
  return true
}

function Photos() {
  const [heroUrl, setHeroUrl] = useState(null)
  const [heroBytes, setHeroBytes] = useState(0)
  const [gallery, setGallery] = useState(null)
  const [busy, setBusy] = useState('')
  const [progress, setProgress] = useState(null) // { done, total } while optimizing
  // false when the gallery_photos table (migration 45) cannot be read; the
  // highlight / hide tick boxes are then left out instead of failing.
  const [choicesOk, setChoicesOk] = useState(true)
  // Slideshow timing (migration 47). null = table not there yet.
  const [timing, setTiming] = useState(null)
  const [timingMsg, setTimingMsg] = useState('')
  useEffect(() => {
    supabase.from('gallery_settings').select('show_seconds, fade_seconds').eq('id', 1).maybeSingle().then(({ data, error }) => {
      if (error) { console.error('Photos: could not read slideshow timing (has migration 47 been run?) —', error); return }
      if (data) setTiming({ show: Number(data.show_seconds), fade: Number(data.fade_seconds) })
    })
  }, [])
  async function setTimingValue(patch) {
    const next = { ...timing, ...patch }
    setTiming(next); setTimingMsg('Saving…')
    const { error } = await supabase.from('gallery_settings').upsert({ id: 1, show_seconds: next.show, fade_seconds: next.fade, updated_at: new Date().toISOString() })
    if (error) { console.error('Photos: setTimingValue failed —', error); setTimingMsg('Could not save: ' + error.message); return }
    setTimingMsg('Saved')
  }

  const load = useCallback(async () => {
    const store = supabase.storage.from(BUCKET)
    const { data: root } = await store.list('', { limit: 100 })
    const hero = (root || []).find((f) => f.name === 'hero.jpg')
    setHeroUrl(hero ? store.getPublicUrl('hero.jpg').data.publicUrl + '?v=' + Date.parse(hero.updated_at || hero.created_at || Date.now()) : null)
    setHeroBytes(Number(hero?.metadata?.size) || 0)
    const names = async (folder) => {
      const { data } = await store.list(folder, { limit: 500 })
      return (data || []).map((f) => f.name).filter((n) => n !== '.emptyFolderPlaceholder')
    }
    const [gal, thumbs, larges, choices] = await Promise.all([
      names('gallery'), names('gallery-thumb'), names('gallery-large'),
      supabase.from('gallery_photos').select('name, show_in_gallery, featured, sort_order'),
    ])
    if (choices.error) console.error('Photos: could not read gallery choices (has migration 45 been run?) —', choices.error)
    setChoicesOk(!choices.error)
    const t = new Set(thumbs), l = new Set(larges)
    const pick = new Map((choices.data || []).map((r) => [r.name, r]))
    // Same order as the public site: Corrie's order first, then upload order.
    const ordered = gal.map((name) => ({ name, sort: (pick.get(name) || {}).sort_order || 0 }))
      .sort((x, y) => x.sort - y.sort || x.name.localeCompare(y.name))
    setGallery(ordered.map(({ name, sort }) => {
      const c = pick.get(name)
      return {
        sort,
        name,
        // Show the small copy here too, so opening this screen is quick.
        url: store.getPublicUrl((t.has(name) ? 'gallery-thumb/' : 'gallery/') + name).data.publicUrl,
        optimized: t.has(name) && l.has(name),
        // No saved choice = shown in the gallery, not a highlight.
        show: !c || c.show_in_gallery !== false,
        featured: !!c && c.featured === true,
      }
    }))
  }, [])
  useEffect(() => { load() }, [load])

  const [photoErr, setPhotoErr] = useState('')
  // Saves the hero at a sensible size. If the browser cannot shrink the
  // file, the original is used, exactly as before. The address of the hero
  // changes with every upload (?v=...), so a long cache is safe.
  async function saveHero(blob) {
    const small = await shrinkPhoto(blob, HERO_SIZE.maxW, HERO_SIZE.maxH, HERO_SIZE.quality)
    const use = small && small.size < blob.size ? small : blob
    return supabase.storage.from(BUCKET).upload('hero.jpg', use, { upsert: true, contentType: use === small ? 'image/jpeg' : (blob.type || 'image/jpeg'), cacheControl: PHOTO_CACHE })
  }
  async function uploadHero(e) {
    const file = e.target.files?.[0]; if (!file) return
    e.target.value = ''
    setBusy('hero'); setPhotoErr('')
    const { error } = await saveHero(file)
    setBusy('')
    if (error) { console.error('Photos: hero upload failed —', error); setPhotoErr(`Could not upload hero photo: ${error.message}`); return }
    load()
  }
  // Shrinks the hero photo already on the site (same photo, smaller file).
  async function optimizeHero() {
    setBusy('hero'); setPhotoErr('')
    const { data: blob, error: dlErr } = await supabase.storage.from(BUCKET).download('hero.jpg')
    if (dlErr || !blob) { setBusy(''); console.error('Photos: could not open the hero photo —', dlErr); setPhotoErr('Could not open the hero photo to shrink it. Try again, or upload it again.'); return }
    const { error } = await saveHero(blob)
    setBusy('')
    if (error) { console.error('Photos: hero optimize failed —', error); setPhotoErr(`Could not save the smaller hero photo: ${error.message}`); return }
    load()
  }
  async function uploadGallery(e) {
    const files = Array.from(e.target.files || []); if (!files.length) return
    e.target.value = '' // lets the same file be picked again later
    setBusy('gallery'); setPhotoErr('')
    const failed = []
    for (const file of files) {
      const safe = Date.now() + '-' + file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')
      const { error } = await supabase.storage.from(BUCKET).upload('gallery/' + safe, file, { contentType: file.type, cacheControl: PHOTO_CACHE })
      if (error) { console.error('Photos: gallery upload failed for', file.name, error); failed.push(file.name); continue }
      // Small copies are made right away. If that fails the photo still
      // shows (full size) and the Optimize button offers to try again.
      await makePhotoSizes(safe, file)
    }
    setBusy('')
    if (failed.length) setPhotoErr(`Some photos didn't upload: ${failed.join(', ')}. Try those again.`)
    load()
  }
  async function optimizeAll() {
    const todo = (gallery || []).filter((g) => !g.optimized)
    if (!todo.length) return
    setBusy('optimize'); setPhotoErr(''); setProgress({ done: 0, total: todo.length })
    const failed = []
    for (let i = 0; i < todo.length; i++) {
      const { data: blob, error } = await supabase.storage.from(BUCKET).download('gallery/' + todo[i].name)
      const ok = !error && blob ? await makePhotoSizes(todo[i].name, blob) : false
      if (!ok) { if (error) console.error('Photos: could not open', todo[i].name, error); failed.push(todo[i].name) }
      setProgress({ done: i + 1, total: todo.length })
    }
    setBusy(''); setProgress(null)
    if (failed.length) setPhotoErr(`${failed.length} photo${failed.length === 1 ? '' : 's'} could not be optimized and will keep loading full size. You can press Optimize again, or remove and re-upload ${failed.length === 1 ? 'it' : 'them'}.`)
    load()
  }
  // Saves a tick box the moment it is changed. A hidden photo cannot also be
  // a highlight, so hiding one clears its highlight tick.
  async function setChoice(name, patch) {
    const cur = (gallery || []).find((g) => g.name === name); if (!cur) return
    const next = { show: cur.show, featured: cur.featured, ...patch }
    if (!next.show) next.featured = false
    setPhotoErr('')
    setGallery((list) => list.map((g) => (g.name === name ? { ...g, ...next } : g)))
    const { error } = await supabase.from('gallery_photos').upsert(
      { name, show_in_gallery: next.show, featured: next.featured, sort_order: cur.sort || 0, updated_at: new Date().toISOString() },
      { onConflict: 'name' }
    )
    if (error) {
      console.error('Photos: could not save gallery choice —', error)
      setPhotoErr(`That change was not saved: ${error.message}`)
      load()
    }
  }
  // Moves a photo one place earlier (-1) or later (+1). Saves the whole
  // order at once so the public site shows the photos in this same order.
  async function movePhoto(name, dir) {
    const list = [...(gallery || [])]
    const i = list.findIndex((g) => g.name === name), j = i + dir
    if (i < 0 || j < 0 || j >= list.length) return
    ;[list[i], list[j]] = [list[j], list[i]]
    const next = list.map((g, k) => ({ ...g, sort: (k + 1) * 10 }))
    setPhotoErr('')
    setGallery(next)
    const now = new Date().toISOString()
    const { error } = await supabase.from('gallery_photos').upsert(
      next.map((g) => ({ name: g.name, show_in_gallery: g.show, featured: g.featured, sort_order: g.sort, updated_at: now })),
      { onConflict: 'name' }
    )
    if (error) {
      console.error('Photos: could not save new order —', error)
      setPhotoErr(`The new order was not saved: ${error.message}`)
      load()
    }
  }
  async function removeGallery(name) {
    if (!confirm('Delete this photo from the website for good? The original is deleted too. To only take it off the website, untick "Show in gallery" instead.')) return
    const { error } = await supabase.storage.from(BUCKET).remove(['gallery/' + name, 'gallery-thumb/' + name, 'gallery-large/' + name])
    if (error) { console.error('Photos: removeGallery failed —', error); alert(`Could not remove photo: ${error.message}`); return }
    // Tidy up its saved choices too. Harmless if there were none.
    await supabase.from('gallery_photos').delete().eq('name', name)
    load()
  }

  if (gallery === null) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head"><div><h1>Photos</h1><p>These photos appear on the public website. Only upload photos that families have cleared for public use.</p></div></div>
      {photoErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 16 }}>{photoErr}</div>}

      <div className="card card-pad" style={{ marginBottom: 20 }}>
        <h3 style={{ marginBottom: 10 }}>Hero photo (the big one at the top)</h3>
        {heroUrl
          ? <img src={heroUrl} alt="Current hero" style={{ maxWidth: 420, width: '100%', borderRadius: 10, marginBottom: 12 }} />
          : <p style={{ color: 'var(--ink-soft)', marginBottom: 12 }}>No custom hero uploaded yet — the site is using its built-in photo.</p>}
        <label className="btn" style={{ display: 'inline-block' }}>
          {busy === 'hero' ? 'Uploading…' : (heroUrl ? 'Replace hero photo' : 'Upload hero photo')}
          <input type="file" accept="image/*" onChange={uploadHero} style={{ display: 'none' }} disabled={busy !== ''} />
        </label>
        <p style={{ color: 'var(--ink-soft)', fontSize: 13, marginTop: 10 }}>Wide, landscape photos work best. The site darkens it slightly so the text stays readable. New hero photos are saved at a website-friendly size automatically.</p>
        {heroUrl && heroBytes > HERO_BIG_BYTES && (
          <div style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '12px 14px', borderRadius: 8, marginTop: 10, fontSize: 13.5 }}>
            <p style={{ marginBottom: 10 }}><strong>The hero photo is {fmtMB(heroBytes)}.</strong> Every visitor to the home page downloads it, which uses up the website's data allowance and makes the page slow on phones. Optimizing keeps the same photo and makes the file much smaller.</p>
            <button className="btn" onClick={optimizeHero} disabled={busy !== ''}>{busy === 'hero' ? 'Optimizing…' : 'Optimize hero photo'}</button>
          </div>
        )}
      </div>

      {timing && (
        <div className="card card-pad" style={{ marginBottom: 16 }}>
          <h3 style={{ marginBottom: 6 }}>Slideshow timing</h3>
          <p style={{ color: 'var(--ink-soft)', fontSize: 13.5, marginBottom: 12 }}>How the main page highlights move. Saves right away; the website picks it up on the next page load.</p>
          <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'block' }}>
              <span style={{ display: 'block', fontSize: 13.5, marginBottom: 4 }}>Time each photo shows</span>
              <select value={timing.show} onChange={(e) => setTimingValue({ show: Number(e.target.value) })}>
                {[3, 3.5, 4, 4.5, 5, 5.5, 6].map((v) => <option key={v} value={v}>{v} seconds</option>)}
              </select>
            </label>
            <label style={{ display: 'block' }}>
              <span style={{ display: 'block', fontSize: 13.5, marginBottom: 4 }}>Time of the fade between photos</span>
              <select value={timing.fade} onChange={(e) => setTimingValue({ fade: Number(e.target.value) })}>
                {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => <option key={v} value={v}>{v} seconds</option>)}
              </select>
            </label>
            <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{timingMsg}</span>
          </div>
        </div>
      )}

      <div className="card card-pad">
        <h3 style={{ marginBottom: 10 }}>Gallery photos</h3>
        {gallery.length === 0
          ? <p style={{ color: 'var(--ink-soft)', marginBottom: 12 }}>No gallery photos yet — the site shows "coming soon" tiles.</p>
          : <>
              {choicesOk
                ? <p style={{ color: 'var(--ink-soft)', fontSize: 13.5, marginBottom: 12 }}>
                    <strong style={{ color: 'var(--ink)' }}>{gallery.filter((g) => g.featured).length} on the main page</strong> · {gallery.filter((g) => g.show).length} in the gallery · {gallery.filter((g) => !g.show).length} hidden.
                    {' '}<strong style={{ color: 'var(--ink)' }}>Main page highlight</strong> puts a photo in the slideshow on the home page (8 to 10 works well; if none are ticked, the first 10 are used). <strong style={{ color: 'var(--ink)' }}>Show in gallery</strong> keeps it on the Gallery page; untick it to hide a photo from the whole website without deleting it. The ‹ › arrows set the order for both. Changes save right away.
                  </p>
                : <p style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 12 }}>Choosing main page highlights is not switched on yet (the database needs migration 45). Uploading and removing photos works as usual.</p>}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12, marginBottom: 14 }}>
                {gallery.map((g, i) => (
                  <div key={g.name} style={{ border: '1px solid ' + (g.featured ? 'var(--pine)' : 'var(--line)'), borderRadius: 10, padding: 6, background: '#fff' }}>
                    <div style={{ position: 'relative' }}>
                      <img src={g.url} alt={`Gallery photo ${i + 1}`} loading="lazy" style={{ width: '100%', height: 110, objectFit: 'cover', borderRadius: 6, display: 'block', opacity: g.show ? 1 : 0.35 }} />
                      <button className="btn danger small" style={{ position: 'absolute', top: 6, right: 6, background: '#fff' }} onClick={() => removeGallery(g.name)} disabled={busy !== ''} aria-label={`Remove photo ${i + 1}`}>✕</button>
                    </div>
                    {choicesOk && (
                      <div style={{ display: 'grid', gap: 4, marginTop: 6, fontSize: 12.5, whiteSpace: 'nowrap' }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: g.show ? 'pointer' : 'default', opacity: g.show ? 1 : 0.5 }}>
                          <input type="checkbox" style={{ width: 'auto', flex: '0 0 auto', margin: 0 }} checked={g.featured} disabled={!g.show} onChange={(e) => setChoice(g.name, { featured: e.target.checked })} /> <span>Main page highlight</span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                          <input type="checkbox" style={{ width: 'auto', flex: '0 0 auto', margin: 0 }} checked={g.show} onChange={(e) => setChoice(g.name, { show: e.target.checked })} /> <span>Show in gallery</span>
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4, marginTop: 2 }}>
                          <button type="button" className="btn ghost small" style={{ padding: '2px 10px' }} onClick={() => movePhoto(g.name, -1)} disabled={i === 0 || busy !== ''} aria-label={`Move photo ${i + 1} earlier`}>‹</button>
                          <span style={{ color: 'var(--ink-soft)', fontSize: 12 }}>#{i + 1}</span>
                          <button type="button" className="btn ghost small" style={{ padding: '2px 10px' }} onClick={() => movePhoto(g.name, 1)} disabled={i === gallery.length - 1 || busy !== ''} aria-label={`Move photo ${i + 1} later`}>›</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>}
        <label className="btn" style={{ display: 'inline-block' }}>
          {busy === 'gallery' ? 'Uploading…' : 'Add gallery photos'}
          <input type="file" accept="image/*" multiple onChange={uploadGallery} style={{ display: 'none' }} disabled={busy !== ''} />
        </label>
        {(() => {
          const pending = gallery.filter((g) => !g.optimized).length
          if (!gallery.length) return null
          if (busy === 'optimize' && progress) return (
            <p role="status" style={{ fontSize: 13.5, marginTop: 14 }}><strong>Optimizing photo {Math.min(progress.done + 1, progress.total)} of {progress.total}…</strong> Please keep this tab open until it finishes.</p>
          )
          if (pending === 0) return <p style={{ color: 'var(--ink-soft)', fontSize: 13, marginTop: 12 }}>All {gallery.length} photos are optimized for fast loading. New photos are optimized automatically when you add them.</p>
          return (
            <div style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '12px 14px', borderRadius: 8, marginTop: 14, fontSize: 13.5 }}>
              <p style={{ marginBottom: 10 }}><strong>{pending} photo{pending === 1 ? ' is' : 's are'} still full size,</strong> which makes the website load slowly. Optimizing makes a small copy for the website. Your original photos are kept.</p>
              <button className="btn" onClick={optimizeAll} disabled={busy !== ''}>Optimize {pending} photo{pending === 1 ? '' : 's'}</button>
            </div>
          )
        })()}
      </div>
    </>
  )
}

const BLANK_ANN = { title: '', message: '', starts_on: '', ends_on: '', active: true }
function Announcements() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const load = useCallback(async () => {
    const { data } = await supabase.from('announcements').select('*').order('created_at', { ascending: false })
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true); setSaveErr('')
    const payload = { ...edit, starts_on: edit.starts_on || null, ends_on: edit.ends_on || null }
    const { error } = edit.id
      ? await supabase.from('announcements').update(payload).eq('id', edit.id)
      : await supabase.from('announcements').insert(payload)
    setSaving(false)
    if (error) { console.error('Announcements: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function toggleActive(a) {
    const { error } = await supabase.from('announcements').update({ active: !a.active }).eq('id', a.id)
    if (error) { console.error('Announcements: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Delete this announcement? To just take it off the website, use Turn off instead.')) return
    const { error } = await supabase.from('announcements').delete().eq('id', id)
    if (error) { console.error('Announcements: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Announcements</h1><p>Breaks, closures, and news. Active announcements show as a banner on the public site and disappear after the end date.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_ANN })}>Add announcement</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No announcements</h3><p>Post one when there's a break or closure — e.g. "No classes the week of Thanksgiving."</p><button className="btn" onClick={() => setEdit({ ...BLANK_ANN })}>Add announcement</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Announcement</th><th>Shows</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows.map((a) => (
              <tr key={a.id}>
                <td data-label="Announcement"><strong>{a.title}</strong>{a.message && <><br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{a.message}</span></>}</td>
                <td data-label="Shows">{a.starts_on || 'now'} → {a.ends_on || 'until removed'}</td>
                <td data-label="Status"><span className={`pill ${a.active ? 'enrolled' : 'inactive'}`}>{a.active ? 'Active' : 'Off'}</span></td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setEdit({ ...a, starts_on: a.starts_on || '', ends_on: a.ends_on || '' })}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(a)}>{a.active ? 'Turn off' : 'Turn on'}</button>
                  <button className="btn danger small" onClick={() => remove(a.id)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit announcement' : 'Add announcement'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Title (the banner text)" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="No classes the week of Thanksgiving" />
          <Field label="Details (optional)" textarea value={edit.message || ''} onChange={(e) => setEdit({ ...edit, message: e.target.value })} placeholder="Classes resume Monday, December 1." />
          <div className="field row2">
            <Field label="Show starting (optional)" type="date" value={edit.starts_on} onChange={(e) => setEdit({ ...edit, starts_on: e.target.value })} />
            <Field label="Show until (optional)" type="date" value={edit.ends_on} onChange={(e) => setEdit({ ...edit, ends_on: e.target.value })} />
          </div>
        </Modal>
      )}
    </>
  )
}

const BLANK_POLICY = { title: '', body: '', sort_order: 0, active: true }
function Policies() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const load = useCallback(async () => {
    const { data } = await supabase.from('policy_sections').select('*').order('sort_order')
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true); setSaveErr('')
    const payload = { ...edit, sort_order: Number(edit.sort_order) || 0 }
    const { error } = edit.id
      ? await supabase.from('policy_sections').update(payload).eq('id', edit.id)
      : await supabase.from('policy_sections').insert(payload)
    setSaving(false)
    if (error) { console.error('Policies: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function toggleActive(p) {
    const { error } = await supabase.from('policy_sections').update({ active: !p.active }).eq('id', p.id)
    if (error) { console.error('Policies: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Delete this whole section of the Policies page? Its text cannot be brought back. To just take it off the website, use Hide instead.')) return
    const { error } = await supabase.from('policy_sections').delete().eq('id', id)
    if (error) { console.error('Policies: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Policies &amp; Forms</h1><p>The content on the public site's Policies &amp; Forms page. Order is the small number — lower shows first.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_POLICY, sort_order: rows.length })}>Add section</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No policy sections yet</h3><p>Add one — meeting dates, recital info, attendance expectations, etc.</p><button className="btn" onClick={() => setEdit({ ...BLANK_POLICY })}>Add section</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Order</th><th>Section</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td data-label="Order">{p.sort_order}</td>
                <td data-label="Section"><strong>{p.title}</strong><br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{p.body.slice(0, 80)}{p.body.length > 80 ? '…' : ''}</span></td>
                <td data-label="Status"><span className={`pill ${p.active ? 'enrolled' : 'inactive'}`}>{p.active ? 'Visible' : 'Hidden'}</span></td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setEdit(p)}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(p)}>{p.active ? 'Hide' : 'Show'}</button>
                  <button className="btn danger small" onClick={() => remove(p.id)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit section' : 'Add section'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Section title" value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="e.g. Mandatory Parent Meetings" />
          <Field label="Body text" textarea value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} style={{ minHeight: 160 }} placeholder="Plain text — blank lines create paragraph breaks, lines starting with • become bullet points." />
          <Field label="Order (lower shows first)" type="number" value={edit.sort_order} onChange={(e) => setEdit({ ...edit, sort_order: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

const BLANK_MEMBER = { name: '', role: '', bio: '', sort_order: 0, active: true }
function Team() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [busyPhoto, setBusyPhoto] = useState('')
  const load = useCallback(async () => {
    const { data } = await supabase.from('team_members').select('*').order('sort_order').order('created_at')
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  const photoUrl = (p) => p ? supabase.storage.from(BUCKET).getPublicUrl(p).data.publicUrl : null
  async function save() {
    setSaving(true); setSaveErr('')
    const payload = { ...edit, sort_order: Number(edit.sort_order) || 0 }
    const { error } = edit.id
      ? await supabase.from('team_members').update(payload).eq('id', edit.id)
      : await supabase.from('team_members').insert(payload)
    setSaving(false)
    if (error) { console.error('Team: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function uploadPhoto(member, e) {
    const file = e.target.files?.[0]; if (!file) return
    setBusyPhoto(member.id)
    e.target.value = ''
    const path = `team/${member.id}-${Date.now()}.jpg`
    // Shown small on the home page to every visitor, so saved small.
    const small = await shrinkPhoto(file, TEAM_SIZE.maxW, TEAM_SIZE.maxH, TEAM_SIZE.quality)
    const use = small && small.size < file.size ? small : file
    const { error: uploadErr } = await supabase.storage.from(BUCKET).upload(path, use, { upsert: true, contentType: use === small ? 'image/jpeg' : file.type, cacheControl: PHOTO_CACHE })
    if (uploadErr) { console.error('Team: photo upload failed —', uploadErr); setBusyPhoto(''); alert(`Could not upload photo: ${uploadErr.message}`); return }
    const { error: updateErr } = await supabase.from('team_members').update({ photo_path: path }).eq('id', member.id)
    setBusyPhoto('')
    if (updateErr) { console.error('Team: saving photo_path failed —', updateErr); alert(`Photo uploaded but could not save: ${updateErr.message}`); return }
    load()
  }
  async function toggleActive(m) {
    const { error } = await supabase.from('team_members').update({ active: !m.active }).eq('id', m.id)
    if (error) { console.error('Team: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Delete this team member? To just take them off the website, use Hide instead.')) return
    const { error } = await supabase.from('team_members').delete().eq('id', id)
    if (error) { console.error('Team: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Our Team</h1><p>Bios and photos shown on the public site's "Meet the instructors" section. Only active members appear.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_MEMBER })}>Add team member</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No team members yet</h3><p>Add Corrie and the teaching team. Until then the public site shows simple placeholder cards.</p><button className="btn" onClick={() => setEdit({ ...BLANK_MEMBER })}>Add team member</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Member</th><th>Bio</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td data-label="Member" style={{ minWidth: 180 }}>
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    {photoUrl(m.photo_path)
                      ? <img src={photoUrl(m.photo_path)} alt="" style={{ width: 44, height: 44, borderRadius: '50%', objectFit: 'cover' }} />
                      : <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'var(--pine-soft)', display: 'grid', placeItems: 'center', color: 'var(--pine)', fontWeight: 600 }}>{(m.name || '?')[0]}</div>}
                    <div><strong>{m.name}</strong><br /><span style={{ color: 'var(--brass-dark, #a3741f)', fontSize: 12.5, fontWeight: 600 }}>{m.role}</span></div>
                  </div>
                </td>
                <td data-label="Bio" style={{ maxWidth: 340 }}><span style={{ color: 'var(--ink-soft)', fontSize: 13.5 }}>{m.bio ? (m.bio.length > 120 ? m.bio.slice(0, 120) + '…' : m.bio) : '—'}</span></td>
                <td data-label="Status"><span className={`pill ${m.active ? 'enrolled' : 'inactive'}`}>{m.active ? 'Live' : 'Hidden'}</span></td>
                <td><div className="row-actions">
                  <label className="btn ghost small" style={{ cursor: 'pointer' }}>
                    {busyPhoto === m.id ? 'Uploading…' : 'Photo'}
                    <input type="file" accept="image/*" style={{ display: 'none' }} onChange={(e) => uploadPhoto(m, e)} />
                  </label>
                  <button className="btn ghost small" onClick={() => setEdit(m)}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(m)}>{m.active ? 'Hide' : 'Show'}</button>
                  <button className="btn danger small" onClick={() => remove(m.id)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit team member' : 'Add team member'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <div className="field row2">
            <Field label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            <Field label="Role" value={edit.role || ''} onChange={(e) => setEdit({ ...edit, role: e.target.value })} placeholder="Studio Director" />
          </div>
          <Field label="Bio (2–3 warm sentences)" textarea value={edit.bio || ''} onChange={(e) => setEdit({ ...edit, bio: e.target.value })} />
          <Field label="Sort order (lower = first)" type="number" value={edit.sort_order} onChange={(e) => setEdit({ ...edit, sort_order: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

const BLANK_QUOTE = { quote: '', attribution: '', active: true }
function Testimonials() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const load = useCallback(async () => {
    const { data } = await supabase.from('testimonials').select('*').order('created_at', { ascending: false })
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true); setSaveErr('')
    const { error } = edit.id
      ? await supabase.from('testimonials').update(edit).eq('id', edit.id)
      : await supabase.from('testimonials').insert(edit)
    setSaving(false)
    if (error) { console.error('Testimonials: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function toggleActive(t) {
    const { error } = await supabase.from('testimonials').update({ active: !t.active }).eq('id', t.id)
    if (error) { console.error('Testimonials: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Delete this quote? To just take it off the website, use Hide instead.')) return
    const { error } = await supabase.from('testimonials').delete().eq('id', id)
    if (error) { console.error('Testimonials: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Testimonials</h1><p>Real quotes from real parents, shown on the public site. The section stays hidden until at least one is live. Only use quotes parents gave permission to share.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_QUOTE })}>Add quote</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No quotes yet</h3><p>Ask a few parents for two sentences about what Shine means to their dancer. First names only is fine (e.g. "— Maria, Ballet IA parent").</p><button className="btn" onClick={() => setEdit({ ...BLANK_QUOTE })}>Add quote</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Quote</th><th>From</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {rows.map((t) => (
              <tr key={t.id}>
                <td data-label="Quote" style={{ maxWidth: 420 }}>"{t.quote.length > 140 ? t.quote.slice(0, 140) + '…' : t.quote}"</td>
                <td data-label="From">{t.attribution || '—'}</td>
                <td data-label="Status"><span className={`pill ${t.active ? 'enrolled' : 'inactive'}`}>{t.active ? 'Live' : 'Hidden'}</span></td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setEdit(t)}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(t)}>{t.active ? 'Hide' : 'Show'}</button>
                  <button className="btn danger small" onClick={() => remove(t.id)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit quote' : 'Add quote'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Quote (no quotation marks needed)" textarea value={edit.quote} onChange={(e) => setEdit({ ...edit, quote: e.target.value })} />
          <Field label="Attribution" value={edit.attribution || ''} onChange={(e) => setEdit({ ...edit, attribution: e.target.value })} placeholder="Maria, Ballet IA parent" />
        </Modal>
      )}
    </>
  )
}

// A safe, READ-ONLY view of a teacher's own classes — no edit, delete, or
// reassignment controls. This is what "My Classes" grants, distinct from
// the full admin "Classes" screen which can edit/delete ANY class.
function MyClasses({ myTeacherId }) {
  const [classes, setClasses] = useState(null)
  useEffect(() => {
    (async () => {
      let q = supabase.from('classes').select('*, rooms(name)').eq('active', true).order('day_of_week')
      if (myTeacherId) q = q.eq('teacher_id', myTeacherId)
      const { data } = await q
      setClasses(data || [])
    })()
  }, [myTeacherId])
  if (!classes) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head"><div><h1>My Classes</h1><p>Your classes this season — for reference. Ask Corrie if anything needs to change.</p></div></div>
      {!myTeacherId && <div className="card card-pad" style={{ marginBottom: 16 }}><p style={{ fontSize: 14 }}>Your login isn't linked to a teacher profile yet, so this shows every active class. Ask Corrie to link your account in Teacher Access for a scoped view.</p></div>}
      {classes.length === 0 ? (
        <div className="card"><div className="empty"><h3>No classes assigned yet</h3><p>Check back once Corrie assigns you a class.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Class</th><th>Level</th><th>When</th><th>Room</th></tr></thead>
          <tbody>{classes.map((c) => (
            <tr key={c.id}>
              <td data-label="Class"><strong>{c.name}</strong></td>
              <td data-label="Level">{c.level || '—'}</td>
              <td data-label="When">{c.day_of_week} {c.start_time}{c.end_time ? `–${c.end_time}` : ''}</td>
              <td data-label="Room">{c.rooms?.name || '—'}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  )
}

function currentSeasonLabel() {
  // Shine's season runs roughly Aug-May. Aug or later = "this year-next year".
  const now = new Date()
  const y = now.getFullYear()
  return now.getMonth() >= 6 ? `${y}-${y + 1}` : `${y - 1}-${y}`
}

const BLANK_ROOM = { name: '', capacity: '' }
function Rooms() {
  const [rows, setRows] = useState(null)
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const load = useCallback(async () => {
    const { data } = await supabase.from('rooms').select('*').order('name')
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    setSaving(true); setSaveErr('')
    const payload = { ...edit, capacity: edit.capacity === '' ? null : Number(edit.capacity) }
    const { error } = edit.id
      ? await supabase.from('rooms').update(payload).eq('id', edit.id)
      : await supabase.from('rooms').insert(payload)
    setSaving(false)
    if (error) { console.error('Rooms: save failed —', error); setSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); load()
  }
  async function remove(id) {
    if (!confirm('Delete this room? Classes using it will show no room.')) return
    const { error } = await supabase.from('rooms').delete().eq('id', id)
    if (error) { console.error('Rooms: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Rooms</h1><p>The spaces classes meet in. Assign a room to each class on the Classes screen.</p></div>
        <button className="btn" onClick={() => setEdit({ ...BLANK_ROOM })}>Add room</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No rooms yet</h3><p>Add the rooms your classes use.</p><button className="btn" onClick={() => setEdit({ ...BLANK_ROOM })}>Add room</button></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Room</th><th>Capacity</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td data-label="Room"><strong>{r.name}</strong></td>
              <td data-label="Capacity">{r.capacity || '—'}</td>
              <td><div className="row-actions">
                <button className="btn ghost small" onClick={() => setEdit(r)}>Edit</button>
                <button className="btn danger small" onClick={() => remove(r.id)}>Delete</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit room' : 'Add room'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Room name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="B21" />
          <Field label="Capacity (optional)" type="number" value={edit.capacity ?? ''} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

// Every screen a teacher account could ever be granted, with a plain-
// language note on what it actually exposes. Screens NOT in this list can
// never be granted to a teacher, no matter what — that's a hard safelist,
// not just a UI suggestion, enforced again when the nav actually renders.
const TEACHER_GRANTABLE = [
  { key: 'attendance', label: 'Attendance', note: 'Take attendance — automatically scoped to their own class(es) once linked to a teacher profile below.' },
  { key: 'my-classes', label: 'My Classes (view only)', note: 'See their own class schedule. Cannot edit anything. Safe default.' },
  { key: 'classes', label: 'Classes (full management)', note: '⚠ Powerful: can add, edit, retire, or delete ANY class — not just their own.' },
  { key: 'enrollments', label: 'Enrollments', note: '⚠ Can move/waitlist/drop students in any class, and see class rosters.' },
  { key: 'students', label: 'Students (full roster)', note: '⚠ Sees every student, including medical/allergy notes.' },
  { key: 'rooms', label: 'Rooms', note: 'Low risk — just room names and capacities.' },
  { key: 'teachers', label: 'Teacher roster', note: 'Low risk — teacher contact info.' },
  { key: 'photos', label: 'Photos', note: 'Low risk — manage public site photos.' },
  { key: 'team', label: 'Our Team', note: 'Low risk — manage public bios.' },
  { key: 'testimonials', label: 'Testimonials', note: 'Low risk — manage public quotes.' },
  { key: 'announcements', label: 'Announcements', note: 'Low risk — post public banners.' },
  { key: 'policies', label: 'Policies & Forms', note: 'Low risk — manage the public policies page content.' },
]
// Families, Registrations, and Volunteer Inquiries are never offered here —
// they're blocked for teacher logins at the DATABASE level (see migration-9),
// so granting them in this screen would do nothing but show empty tables.

function TeacherAccess() {
  const [rows, setRows] = useState(null)
  const [teachers, setTeachers] = useState([])
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [resetting, setResetting] = useState(null) // the row being reset
  const [newPw, setNewPw] = useState('')
  const [resetBusy, setResetBusy] = useState(false)
  const [resetErr, setResetErr] = useState('')
  const [resetDone, setResetDone] = useState(false)
  const load = useCallback(async () => {
    const [sr, t] = await Promise.all([
      supabase.from('staff_roles').select('*, teachers(name)').order('created_at'),
      supabase.from('teachers').select('id, name').order('name'),
    ])
    setRows(sr.data || []); setTeachers(t.data || [])
  }, [])
  useEffect(() => { load() }, [load])

  function openReset(r) {
    setResetting(r); setNewPw(''); setResetErr(''); setResetDone(false)
  }
  async function doReset() {
    if (newPw.length < 8) { setResetErr('Password needs to be at least 8 characters.'); return }
    setResetBusy(true); setResetErr('')
    const result = await resetStaffPassword({ userId: resetting.user_id, newPassword: newPw })
    setResetBusy(false)
    if (!result.ok) { setResetErr(`Couldn't reset: ${result.error}`); return }
    setResetDone(true)
  }

  async function save() {
    setSaveErr('')
    const payload = { role: edit.role, teacher_id: edit.teacher_id || null, allowed_screens: edit.allowed_screens, display_name: edit.display_name || null, email: edit.email || null }
    if (edit.isNew) {
      // The User ID must be the UUID from Supabase -> Authentication -> Users,
      // not an email address. Pasting the wrong thing used to fail silently:
      // the modal closed, the list reloaded, and nothing appeared.
      const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      if (!uuidRe.test((edit.user_id || '').trim())) {
        setSaveErr('That User ID doesn\'t look right. It needs to be the UUID from Supabase → Authentication → Users (a long code like 3f9a1c72-...), not an email address. Create the login there first, then copy the User UID column.')
        return
      }
    }
    setSaving(true)
    const { error } = edit.isNew
      ? await supabase.from('staff_roles').insert({ user_id: edit.user_id.trim(), ...payload })
      : await supabase.from('staff_roles').update(payload).eq('user_id', edit.user_id)
    setSaving(false)
    if (error) {
      console.error('Teacher Access save failed —', error)
      setSaveErr(`Couldn't save: ${error.message}${error.hint ? ` (${error.hint})` : ''}`)
      return // keep the modal open so the work isn't lost
    }
    setEdit(null); load()
  }
  // Remove deletes the LOGIN, not just this row. A login with no row here
  // is a full admin, so deleting only the row used to turn a "removed"
  // teacher into an admin whose email and password still worked.
  const [removingId, setRemovingId] = useState('')
  async function remove(r) {
    const who = r.display_name || r.email || 'this login'
    if (!confirm(`Remove ${who}?\n\nThis deletes their login completely. They will no longer be able to sign in at all. It cannot be undone, but you can create a new login for them later.`)) return
    setRemovingId(r.user_id)
    const result = await deleteStaffLogin(r.user_id)
    setRemovingId('')
    if (!result.ok) { console.error('Teacher Access: remove failed —', result.error); alert(`Couldn't remove: ${result.error}\n\nNothing was changed. Their access is exactly as it was.`); return }
    load()
  }
  function toggleScreen(key) {
    setEdit((e) => ({ ...e, allowed_screens: e.allowed_screens.includes(key) ? e.allowed_screens.filter((k) => k !== key) : [...e.allowed_screens, key] }))
  }

  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head">
        <div><h1>Teacher Access</h1><p>Control exactly which screens each teacher login can see. Creating the actual login (email + password) is still done once in Supabase — this just controls what they see after they sign in.</p></div>
        <button className="btn" onClick={() => setEdit({ isNew: true, user_id: '', role: 'teacher', teacher_id: '', allowed_screens: ['attendance', 'my-classes'], display_name: '', email: '' })}>Add teacher login</button>
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No limited logins yet</h3><p>Anyone who logs in without a row here gets full admin access. Add a row to create a restricted teacher login. A new login is a full admin until its row is added, so add the row right after creating it.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Role</th><th>Linked teacher</th><th>Can see</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.user_id}>
              <td data-label="Name"><strong>{r.display_name || '(unnamed)'}</strong><br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{r.email}</span></td>
              <td data-label="Role"><span className={`pill ${r.role === 'admin' ? 'enrolled' : 'waitlist'}`}>{r.role}</span></td>
              <td data-label="Linked teacher">{r.teachers?.name || '—'}</td>
              <td data-label="Can see" style={{ fontSize: 13 }}>{(r.allowed_screens || []).join(', ') || '—'}</td>
              <td><div className="row-actions">
                <button className="btn ghost small" onClick={() => setEdit({ ...r, isNew: false, allowed_screens: r.allowed_screens || [] })}>Edit</button>
                <button className="btn ghost small" onClick={() => openReset(r)}>Reset password</button>
                <button className="btn danger small" disabled={removingId === r.user_id} onClick={() => remove(r)}>{removingId === r.user_id ? 'Removing…' : 'Remove'}</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.isNew ? 'Add teacher login' : 'Edit access'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && (
            <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 12 }}>
              {saveErr}
            </div>
          )}
          {edit.isNew && (
            <>
              <Field label="User ID" value={edit.user_id} onChange={(e) => setEdit({ ...edit, user_id: e.target.value })} placeholder="Paste the UUID from Supabase → Authentication → Users" />
              <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -8 }}>Create the login itself in Supabase first (Authentication → Users → Add user), then paste their User UID here. Do this right away: until this row is saved, the new login has full admin access.</p>
            </>
          )}
          <div className="field row2">
            <Field label="Display name (for your reference)" value={edit.display_name || ''} onChange={(e) => setEdit({ ...edit, display_name: e.target.value })} placeholder="Serena" />
            <Field label="Email (for your reference)" value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Role" value={edit.role} options={[{ value: 'teacher', label: 'Teacher (limited)' }, { value: 'admin', label: 'Admin (full access)' }]} onChange={(e) => setEdit({ ...edit, role: e.target.value })} />
            <Field label="Linked teacher profile" value={edit.teacher_id || ''} options={[{ value: '', label: '— none —' }, ...teachers.map((t) => ({ value: t.id, label: t.name }))]} onChange={(e) => setEdit({ ...edit, teacher_id: e.target.value })} />
          </div>
          {edit.role === 'admin' ? (
            <p style={{ fontSize: 13.5, color: 'var(--ink-soft)', background: 'var(--sand)', padding: 10, borderRadius: 8 }}>Admin role sees everything — screen selections below don't apply.</p>
          ) : (
            <>
              <p style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Screens this teacher can see:</p>
              {TEACHER_GRANTABLE.map((s) => (
                <label key={s.key} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '8px 0', borderBottom: '1px solid var(--line)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={edit.allowed_screens.includes(s.key)} onChange={() => toggleScreen(s.key)} style={{ marginTop: 3 }} />
                  <span><span style={{ fontWeight: 500 }}>{s.label}</span><br /><span style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>{s.note}</span></span>
                </label>
              ))}
            </>
          )}
        </Modal>
      )}
      {resetting && (
        <Modal
          title={`Reset password — ${resetting.display_name || resetting.email || 'this login'}`}
          onClose={() => setResetting(null)}
          onSave={resetDone ? () => setResetting(null) : doReset}
          saving={resetBusy}
          saveLabel={resetDone ? 'Done' : (resetBusy ? 'Setting…' : 'Set new password')}
        >
          {resetDone ? (
            <p style={{ fontSize: 14.5 }}>Password set. Tell them the new password directly (text, call, in person) — this sets it immediately, no email, no link, nothing to expire.</p>
          ) : (
            <>
              <p style={{ fontSize: 13.5, color: 'var(--ink-soft)', marginBottom: 14 }}>
                Sets this login's password immediately — no reset email, no link. Built after Supabase's email reset link failed in practice (Gmail's own link-scanning opened it before the real click, expiring the token in about two minutes). Share the new password with them directly however's easiest.
              </p>
              {resetErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{resetErr}</div>}
              <Field label="New password (8+ characters)" value={newPw} onChange={(e) => setNewPw(e.target.value)} type="text" placeholder="Type a new password" />
            </>
          )}
        </Modal>
      )}
    </>
  )
}

function SeasonRollover() {
  const [classes, setClasses] = useState(null)
  const [seasons, setSeasons] = useState([])
  const [targetSeason, setTargetSeason] = useState(currentSeasonLabel())
  const [selected, setSelected] = useState({})
  const [retireSource, setRetireSource] = useState(true)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState('')

  const load = useCallback(async () => {
    const { data } = await supabase.from('classes').select('*').order('season', { ascending: false }).order('day_of_week')
    setClasses(data || [])
    setSeasons([...new Set((data || []).map((c) => c.season || 'unlabeled'))])
  }, [])
  useEffect(() => { load() }, [load])

  const sourceSeason = seasons.find((s) => s !== targetSeason) || seasons[0]
  const sourceClasses = (classes || []).filter((c) => (c.season || 'unlabeled') === sourceSeason)

  useEffect(() => {
    setSelected(Object.fromEntries(sourceClasses.map((c) => [c.id, true])))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceSeason, classes])

  function toggle(id) { setSelected({ ...selected, [id]: !selected[id] }) }
  function toggleAll(v) { setSelected(Object.fromEntries(sourceClasses.map((c) => [c.id, v]))) }

  async function runRollover() {
    const toCopy = sourceClasses.filter((c) => selected[c.id])
    // Every other destructive action in this app confirms first (deleting a
    // student, deleting an attendance sheet, merging duplicates, releasing
    // tickets). This one changed more than any of them — copying the whole
    // class list forward AND deactivating last season's classes — on a
    // single unconfirmed click.
    //
    // The duplicate warning matters just as much: nothing stopped a second
    // run from creating a complete second copy of every class in the target
    // season, and the only sign would be a class list that had quietly
    // doubled.
    const alreadyInTarget = (classes || []).filter((c) => (c.season || 'unlabeled') === targetSeason)
    const lines = [
      `Copy ${toCopy.length} class${toCopy.length === 1 ? '' : 'es'} from ${sourceSeason} into ${targetSeason}?`,
      retireSource ? `\n${sourceSeason}'s classes will also be marked inactive, so they stop showing on the registration form.` : '',
      alreadyInTarget.length
        ? `\n\nHEADS UP: ${targetSeason} already has ${alreadyInTarget.length} class${alreadyInTarget.length === 1 ? '' : 'es'}. Continuing will ADD to them, not replace them — if this rollover was already run, you'll end up with duplicates.`
        : '',
    ].filter(Boolean).join('')
    if (!confirm(lines)) return

    setRunning(true); setResult('')
    const payload = toCopy.map((c) => ({
      name: c.name, level: c.level, day_of_week: c.day_of_week, start_time: c.start_time,
      end_time: c.end_time, location: c.location, capacity: c.capacity, instructor_name: c.instructor_name,
      min_age: c.min_age, max_age: c.max_age, active: true, season: targetSeason,
      // Everything else a class carries. Leaving these out meant every
      // rolled-forward class lost its room, its linked teacher (so teacher
      // logins saw an empty "My Classes"), its helpers, and its "In
      // recital" tick (so recital ticket eligibility had to be redone).
      room_id: c.room_id, teacher_id: c.teacher_id, in_recital: c.in_recital,
      ta_name: c.ta_name, class_mom: c.class_mom, assistant_name: c.assistant_name,
    }))
    let copiedCount = 0
    if (payload.length) {
      const { error: copyErr } = await supabase.from('classes').insert(payload)
      if (copyErr) {
        console.error('SeasonRollover: copying classes failed —', copyErr)
        setRunning(false)
        setResult(`Could not copy classes forward: ${copyErr.message}. Nothing was retired either — fix this first and try again.`)
        return // do NOT proceed to retiring the source season if the copy failed
      }
      copiedCount = payload.length
    }
    // This is the actual fix for the leftover-active-old-season-class bug:
    // rolling forward never used to touch the SOURCE season's active flag,
    // so last season's classes silently stayed visible to parents on the
    // public registration form (which filters by active, not by season)
    // until someone remembered to retire each one by hand. Retiring the
    // whole source season here closes that gap at the point it's created,
    // instead of relying on it being caught later.
    let retiredCount = 0
    let retireErrMsg = ''
    if (retireSource && sourceClasses.length) {
      const stillActive = sourceClasses.filter((c) => c.active)
      if (stillActive.length) {
        const { error: retireErr } = await supabase.from('classes').update({ active: false }).in('id', stillActive.map((c) => c.id))
        if (retireErr) {
          console.error('SeasonRollover: retiring source season failed —', retireErr)
          retireErrMsg = ` Classes were copied, but retiring ${sourceSeason}'s classes FAILED (${retireErr.message}) — they're still active and will keep showing on the registration form. Try again or retire them manually in Classes.`
        } else {
          retiredCount = stillActive.length
        }
      }
    }
    setRunning(false)
    setResult(
      `Copied ${copiedCount} class${copiedCount !== 1 ? 'es' : ''} into ${targetSeason}.` +
      (retiredCount ? ` Also retired ${retiredCount} class${retiredCount !== 1 ? 'es' : ''} from ${sourceSeason} so they no longer show up on the public registration form.` : '') +
      retireErrMsg +
      ` Students were NOT auto-enrolled — re-enroll returning students in the new season's classes via Enrollments.`
    )
    load()
  }

  if (!classes) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="page-head"><div><h1>New Season Rollover</h1><p>Copy last season's classes forward instead of re-entering them by hand each year.</p></div></div>
      <div className="card card-pad" style={{ marginBottom: 20 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, marginBottom: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={retireSource} onChange={(e) => setRetireSource(e.target.checked)} />
          <span>Also retire {sourceSeason || 'the previous season'}'s classes when I run this — recommended, prevents old classes from silently staying visible to parents on the registration form.</span>
        </label>
        <p style={{ fontSize: 14, color: 'var(--ink-soft)', marginBottom: 14 }}>
          This copies the class SHAPE (name, day, time, location, instructor, capacity, age range) into a new season as fresh, empty classes.
          It deliberately does <strong>not</strong> copy enrollments — each year's roster should be a deliberate choice, not an assumption
          that everyone is returning. After running this, use Enrollments to add returning students to their new-season classes.
        </p>
        <div className="field row2">
          <Field label="Copy FROM season" value={sourceSeason || ''} options={seasons} onChange={() => {}} disabled />
          <Field label="Copy TO season (new)" value={targetSeason} onChange={(e) => setTargetSeason(e.target.value)} placeholder="e.g. 2026-2027" />
        </div>
      </div>
      {sourceClasses.length === 0 ? (
        <div className="card"><div className="empty"><h3>No classes found in {sourceSeason}</h3><p>Add classes first, or pick a different source season.</p></div></div>
      ) : (
        <>
          <div className="toolbar">
            <button className="btn ghost small" onClick={() => toggleAll(true)}>Select all</button>
            <button className="btn ghost small" onClick={() => toggleAll(false)}>Select none</button>
            <div className="spacer" />
            <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{Object.values(selected).filter(Boolean).length} of {sourceClasses.length} selected</span>
          </div>
          <div className="table-wrap"><table>
            <thead><tr><th></th><th>Class</th><th>When</th><th>Instructor</th></tr></thead>
            <tbody>
              {sourceClasses.map((c) => (
                <tr key={c.id} onClick={() => toggle(c.id)} style={{ cursor: 'pointer' }}>
                  <td><input type="checkbox" checked={!!selected[c.id]} onChange={() => toggle(c.id)} onClick={(e) => e.stopPropagation()} /></td>
                  <td data-label="Class"><strong>{c.name}</strong></td>
                  <td data-label="When">{c.day_of_week} {c.start_time}</td>
                  <td data-label="Instructor">{c.instructor_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <div className="toolbar" style={{ marginTop: 16 }}>
            <button className="btn" onClick={runRollover} disabled={running || !targetSeason.trim()}>
              {running ? 'Copying…' : `Copy ${Object.values(selected).filter(Boolean).length} classes to ${targetSeason || '…'}`}
            </button>
          </div>
          {result && <div className="card card-pad" style={{ marginTop: 16 }}><p style={{ fontSize: 14 }}>{result}</p></div>}
        </>
      )}
    </>
  )
}

// ============================================================
// Recital Tickets — a fixed-capacity, per-family-capped (max 6) ticket
// reservation system with two phases: an initial window limited to
// families with a dancer in an "in recital" class, then a release
// (automatic at a deadline, or manual any time an admin chooses) that
// opens remaining tickets to everyone. Supports two interchangeable
// capacity modes — per show, or one combined total — since Devin wasn't
// sure yet which fits better; switching modes just changes which number
// the capacity check uses, nothing else about how reservations work.
// ============================================================

function RecitalTickets() {
  const [tab, setTab] = useState('reservations') // 'reservations' | 'shows' | 'settings'
  return (
    <>
      <div className="page-head"><div><h1>Recital tickets and shows</h1><p>Who has reserved, the shows, and how many seats there are. The public page and the emails have their own screens under Recital in the menu.</p></div></div>
      <div className="view-toggle" style={{ marginBottom: 16 }}>
        <button className={tab === 'reservations' ? 'active' : ''} onClick={() => setTab('reservations')}>Reservations</button>
        <button className={tab === 'shows' ? 'active' : ''} onClick={() => setTab('shows')}>Shows</button>
        <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>Seats & Release</button>
      </div>
      {tab === 'settings' && <RecitalSettingsTab part="seats" />}
      {tab === 'shows' && <RecitalShowsTab />}
      {tab === 'reservations' && <RecitalReservationsTab />}
    </>
  )
}

// Converts a stored timestamp (UTC ISO from the database, or a raw
// datetime-local string mid-edit) into the "YYYY-MM-DDTHH:MM" local-time
// form a datetime-local input expects. A naive .slice(0, 16) on the UTC
// string would show the UTC hour, not the local one — which is exactly
// how the deadline bug hid itself: the picker looked right while the
// stored instant was hours off.
function toLocalInputValue(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  if (isNaN(d.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Printable recital tickets: ONE PER GUEST, each "Admit 1" and numbered
// "Ticket 2 of 6", so a family arriving at different times can split them
// up. The show TIME is
// the biggest thing on it on purpose: ushers are mainly checking that a
// family is at the right performance. Nothing relies on background
// colors, because browsers leave those out when printing by default.
// Every value is escaped: names come from public forms.
const RECITAL_TICKET_CSS = `
  body{font-family:Georgia,'Times New Roman',serif;margin:24px;color:#1c2250}
  .ticket{display:flex;border:3px solid #1c2250;border-radius:14px;margin:0 0 14px;page-break-inside:avoid;break-inside:avoid;max-width:760px}
  .t-main{flex:1;padding:12px 20px;min-width:0}
  .t-brand{font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:700}
  .t-show{font-size:19px;font-weight:700;margin:6px 0 2px;overflow-wrap:anywhere}
  .t-time{font-size:46px;font-weight:700;line-height:1.02;margin:2px 0}
  .t-date{font-size:19px}
  .t-fam{font-size:14px;margin-top:8px;color:#333;overflow-wrap:anywhere}
  .t-stub{width:150px;border-left:3px dashed #1c2250;padding:12px 10px;text-align:center;display:flex;flex-direction:column;justify-content:center}
  .t-admit{font-size:12px;letter-spacing:.14em;text-transform:uppercase;font-weight:700}
  .t-count{font-size:52px;font-weight:700;line-height:1}
  .t-seats{font-size:13px}
  .t-note{font-size:11px;color:#555;margin-top:10px}
  @media print { body{margin:10mm} }
`
function recitalTicketHtml({ showName, showDate, showTime, parentName, studentName, count }) {
  const date = showDate ? new Date(showDate + 'T00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }) : ''
  const n = Math.min(50, Number(count) || 0)
  return Array.from({ length: n }, (_, i) => `<div class="ticket">
    <div class="t-main">
      <div class="t-brand">Shine Dance Studio · Recital Ticket</div>
      <div class="t-show">${esc(showName || 'Recital')}</div>
      <div class="t-time">${esc(showTime || '')}</div>
      <div class="t-date">${esc(date)}</div>
      <div class="t-fam">${esc(parentName || '')}${studentName ? ` · Dancer: ${esc(studentName)}` : ''}</div>
    </div>
    <div class="t-stub">
      <div class="t-admit">Admit</div>
      <div class="t-count">1</div>
      <div class="t-seats">Ticket ${i + 1} of ${n}</div>
      <div class="t-note">Good for this show only</div>
    </div>
  </div>`).join('')
}

// Default wording for the recital emails. Shown in the editor until Corrie
// writes her own, so she is always editing real text, never a blank box.
const RECITAL_EMAIL_DEFAULTS = {
  confirm_subject: 'Your Shine recital tickets: {show_name}',
  confirm_body: "Hi {parent_name},\n\nYou are confirmed for {ticket_count} ticket(s) to {show_name} on {show_date} at {show_time}.\n\nWe can't wait to see you there!\n\nShine Dance Studio",
  waitlist_subject: 'You are on the waitlist: {show_name}',
  waitlist_body: "Hi {parent_name},\n\n{show_name} on {show_date} at {show_time} is currently full, so the {waitlist_count} ticket(s) you asked for are on the waitlist. You do not have confirmed seats yet. We will reach out if seats open up.\n\nShine Dance Studio",
  waitlist_note: 'Please note: {waitlist_count} more ticket(s) you asked for are on the waitlist because the show filled up. We will reach out if seats open.',
  reminder_subject: 'Reminder: {show_name} is coming up',
  reminder_body: "Hi Shine families,\n\nThis is a friendly reminder that you have tickets reserved for {show_name} on {show_date} at {show_time}.\n\nWe can't wait to see you there!\n\nShine Dance Studio",
}
// The wording the public tickets page uses when a box is left blank. The
// boxes start filled with it so Corrie edits real text (grey placeholder
// text cannot be clicked into or changed). Saving text that still matches
// one of these stores "blank", so the page keeps its automatic wording,
// which can change by itself (for example "coming soon" to "open").
const RECITAL_PAGE_DEFAULTS = {
  page_title: ['Reserve your recital tickets', 'Reserve your recital seats'],
  page_intro: [
    "Reservations are open to performing families. You will need the access code for your dancer's show. Each show has its own code.",
    'Reservations are currently open to performing families only. Everyone else can reserve once tickets are released.',
  ],
  ticket_note: [
    'No ticket needed. Just give the name you reserved under at the door.',
    'Each ticket admits one guest. If your group is arriving at different times, give each person their own ticket (they are also in your confirmation email). Good for this performance only.',
    'Please bring this ticket to the show, printed or on your phone. It is good for this performance only.',
  ],
  closed_message: ["Recital ticket reservations aren't open yet. Check back soon, or email Corrie at shineGHFC@gmail.com with any questions."],
  home_banner_text: ['Recital tickets are open! Reserve your seats.', 'Recital tickets are coming soon.'],
}
// Fills the show placeholders in an email. A reminder goes to a whole
// show's families in one message, so only show-level placeholders exist
// here; per-family ones ({parent_name}, {ticket_count}) belong to the
// confirmation email.
function fillShowPlaceholders(text, show) {
  const date = show?.show_date ? new Date(show.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) : ''
  return String(text || '')
    .replaceAll('{show_name}', show?.name || 'the recital')
    .replaceAll('{show_date}', date || 'the scheduled date')
    .replaceAll('{show_time}', show?.show_time || 'the scheduled time')
}

// Recital → Tickets Page and Recital → Recital Emails. Both edit the same
// settings row as Seats & Release, through the same component; each screen
// only shows its own part.
function RecitalPageScreen() {
  return (
    <>
      <div className="page-head"><div><h1>Recital tickets page</h1><p>What families see on the website: whether the page is open, the coming soon page, the wording, and an optional banner on the main page.</p></div></div>
      <RecitalSettingsTab part="page" />
    </>
  )
}
function RecitalEmailsScreen() {
  return (
    <>
      <div className="page-head"><div><h1>Recital emails</h1><p>The confirmation, waitlist and reminder emails families get, and the automatic reminder.</p></div></div>
      <RecitalSettingsTab part="emails" />
      <RecitalShowEmails />
    </>
  )
}

// Recital Emails > each show's own emails (migration 48). A show with its
// own wording sends that confirmation to families who pick it, and that
// reminder to its families. A show without uses the general wording above.
const showEmailSnap = (x) => JSON.stringify([x._own, x.confirm_subject || '', x.confirm_body || '', x.reminder_subject || '', x.reminder_body || ''])
function RecitalShowEmails() {
  const [shows, setShows] = useState(null)
  const [general, setGeneral] = useState(null)
  const [missing, setMissing] = useState(false)
  const [notes, setNotes] = useState({})
  const [busy, setBusy] = useState('')
  const load = useCallback(async () => {
    const [sh, st] = await Promise.all([
      supabase.from('recital_shows').select('id, name, show_date, show_time, active, sort_order, confirm_subject, confirm_body, reminder_subject, reminder_body').order('sort_order').order('show_date'),
      supabase.from('recital_settings').select('confirm_subject, confirm_body, reminder_subject, reminder_body').eq('id', 1).maybeSingle(),
    ])
    if (sh.error) { console.error('RecitalShowEmails: could not read shows (has migration 48 been run?) —', sh.error); setMissing(true); setShows([]); return }
    const g = { ...RECITAL_EMAIL_DEFAULTS }
    for (const k of ['confirm_subject', 'confirm_body', 'reminder_subject', 'reminder_body']) if (st.data?.[k]) g[k] = st.data[k]
    setGeneral(g)
    setShows((sh.data || []).map((x) => { const y = { ...x, _own: !!(x.confirm_subject || x.confirm_body || x.reminder_subject || x.reminder_body) }; return { ...y, _saved: showEmailSnap(y) } }))
  }, [])
  useEffect(() => { load() }, [load])
  const change = (id, patch) => setShows((list) => list.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  function toggleOwn(x, on) {
    // Ticking starts each box from the general wording, so there is real
    // text to edit; boxes already filled in are left alone.
    const patch = { _own: on }
    if (on) for (const k of ['confirm_subject', 'confirm_body', 'reminder_subject', 'reminder_body']) if (!x[k]) patch[k] = general[k]
    change(x.id, patch)
  }
  async function save(x) {
    setBusy(x.id); setNotes((n) => ({ ...n, [x.id]: '' }))
    const t = (v) => (x._own && String(v || '').trim() ? String(v).trim() : null)
    const { data: savedRows, error } = await supabase.from('recital_shows').update({
      confirm_subject: t(x.confirm_subject), confirm_body: t(x.confirm_body),
      reminder_subject: t(x.reminder_subject), reminder_body: t(x.reminder_body),
    }).eq('id', x.id).select('id')
    setBusy('')
    if (error) { console.error('RecitalShowEmails: save failed —', error); setNotes((n) => ({ ...n, [x.id]: `Could not save: ${error.message}` })); return }
    if (!savedRows?.length) { setNotes((n) => ({ ...n, [x.id]: 'Could not save: the database did not accept the change. Make sure you are signed in with a director account.' })); return }
    const clean = x._own ? x : { ...x, confirm_subject: null, confirm_body: null, reminder_subject: null, reminder_body: null }
    change(x.id, { ...clean, _saved: showEmailSnap(clean) })
    setNotes((n) => ({ ...n, [x.id]: 'Saved ✓' }))
  }
  if (!shows) return <div className="loading">Loading…</div>
  return (
    <div className="card card-pad" style={{ margin: '18px 0' }}>
      <h3 style={{ marginTop: 0 }}>Emails for each show</h3>
      <p style={{ fontSize: 13, color: 'var(--ink-soft)', margin: '0 0 14px' }}>Every show already fills in its own name, date and time in the emails above. Tick a show here to give it completely different confirmation and reminder wording. Families get the wording for the show they picked. A show left unticked uses the general emails above.</p>
      {missing ? (
        <p style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, margin: 0 }}>Separate emails for each show need migration 48 in the database. Until then every show uses the general emails above.</p>
      ) : shows.length === 0 ? (
        <p style={{ fontSize: 13.5, margin: 0 }}>No shows yet. Add them under Recital → Tickets & Shows → Shows.</p>
      ) : shows.map((x) => (
        <div key={x.id} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px', marginBottom: 12, opacity: x.active ? 1 : 0.65 }}>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={x._own} onChange={(e) => toggleOwn(x, e.target.checked)} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
            <span style={{ flex: 1 }}><strong>{x.name}</strong>{x.show_date ? ` · ${new Date(x.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}` : ''}{x.show_time ? ` · ${x.show_time}` : ''}{!x.active ? ' (inactive)' : ''}<br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{x._own ? 'Uses its own emails, below.' : 'Uses the general emails above.'}</span></span>
          </label>
          {x._own && (
            <div style={{ marginTop: 10 }}>
              <Field label="Confirmation email: subject" value={x.confirm_subject || ''} onChange={(e) => change(x.id, { confirm_subject: e.target.value })} />
              <Field label="Confirmation email: message" textarea rows={6} value={x.confirm_body || ''} onChange={(e) => change(x.id, { confirm_body: e.target.value })} />
              <Field label="Reminder email: subject" value={x.reminder_subject || ''} onChange={(e) => change(x.id, { reminder_subject: e.target.value })} />
              <Field label="Reminder email: message" textarea rows={6} value={x.reminder_body || ''} onChange={(e) => change(x.id, { reminder_body: e.target.value })} />
              <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '0 0 10px' }}>{'{show_name}'}, {'{show_date}'} and {'{show_time}'} work in both emails. The confirmation can also use {'{parent_name}'} and {'{ticket_count}'} (the reminder goes to many families at once, so it cannot). A box left empty uses the general wording for that part.</p>
            </div>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
            <button className="btn small" onClick={() => save(x)} disabled={busy === x.id}>{busy === x.id ? 'Saving…' : 'Save this show'}</button>
            {showEmailSnap(x) !== x._saved && busy !== x.id && !(notes[x.id] || '').startsWith('Could not') && <span style={{ fontSize: 13.5, fontWeight: 600, color: '#8a5a00' }}>Not saved yet. Press "Save this show".</span>}
            {notes[x.id] && (notes[x.id].startsWith('Could not') || showEmailSnap(x) === x._saved) && <span style={{ fontSize: 13.5, color: notes[x.id].startsWith('Could not') ? '#b23838' : 'var(--ok, #2f7d5b)' }}>{notes[x.id]}</span>}
          </div>
        </div>
      ))}
    </div>
  )
}

// part: 'seats' (Tickets & Shows → Seats & Release), 'page' or 'emails'.
// What counts as an unsaved change on these screens. The coming soon
// photo saves by itself, so it is left out.
// Each recital screen saves only its own settings, so a screen left open
// can never overwrite what was saved on another one.
const RECITAL_PART_KEYS = {
  seats: ['max_per_family', 'family_cap_scope', 'capacity_mode', 'combined_capacity', 'reservation_deadline', 'issue_tickets'],
  page: ['page_enabled', 'page_mode', 'coming_soon_message', 'coming_soon_show_dates', 'opens_at', 'page_notes', 'page_title', 'page_intro', 'ticket_note', 'closed_message', 'home_banner_enabled', 'home_banner_text'],
  emails: ['emails_enabled', 'confirm_subject', 'confirm_body', 'waitlist_subject', 'waitlist_body', 'waitlist_note', 'reminder_subject', 'reminder_body', 'auto_reminder_enabled', 'auto_reminder_days'],
}
function pickRecitalPart(all, part) {
  const keys = RECITAL_PART_KEYS[part] || Object.keys(all)
  return Object.fromEntries(Object.entries(all).filter(([k]) => keys.includes(k)))
}
const settingsSnapshot = (x) => JSON.stringify({ ...x, coming_soon_photo_url: undefined, _activeShows: undefined })
function RecitalSettingsTab({ part = 'seats' }) {
  const [settings, setSettings] = useState(null)
  const [savedSnap, setSavedSnap] = useState('')
  const dirty = !!settings && settingsSnapshot(settings) !== savedSnap
  const [saving, setSaving] = useState(false)
  const [savedNote, setSavedNote] = useState('')
  const [releasing, setReleasing] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoNote, setPhotoNote] = useState('')
  // The coming-soon photo lives in the same public bucket as the site's
  // hero and gallery photos. It saves the moment it is chosen (not on
  // "Save settings"), so an upload is never lost by navigating away.
  async function uploadSoonPhoto(e) {
    const file = e.target.files?.[0]; e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) { setPhotoNote('Could not upload: please choose a photo file.'); return }
    setPhotoBusy(true); setPhotoNote('')
    const { error: upErr } = await supabase.storage.from('site-photos').upload('recital/coming-soon', file, { upsert: true, contentType: file.type })
    if (upErr) { console.error('RecitalSettings: photo upload failed —', upErr); setPhotoBusy(false); setPhotoNote(`Could not upload: ${upErr.message}`); return }
    const url = supabase.storage.from('site-photos').getPublicUrl('recital/coming-soon').data.publicUrl + '?v=' + Date.now()
    const { error } = await supabase.from('recital_settings').update({ coming_soon_photo_url: url }).eq('id', 1)
    setPhotoBusy(false)
    if (error) { console.error('RecitalSettings: saving photo link failed —', error); setPhotoNote(`Could not save the photo: ${error.message}`); return }
    setSettings((s) => ({ ...s, coming_soon_photo_url: url })); setPhotoNote('Photo saved ✓')
  }
  async function removeSoonPhoto() {
    if (!confirm('Remove the photo from the coming soon page?')) return
    setPhotoBusy(true); setPhotoNote('')
    const { error } = await supabase.from('recital_settings').update({ coming_soon_photo_url: null }).eq('id', 1)
    if (error) { setPhotoBusy(false); setPhotoNote(`Could not remove: ${error.message}`); return }
    await supabase.storage.from('site-photos').remove(['recital/coming-soon'])
    setPhotoBusy(false); setSettings((s) => ({ ...s, coming_soon_photo_url: null })); setPhotoNote('Photo removed ✓')
  }
  const load = useCallback(async () => {
    const { data } = await supabase.from('recital_settings').select('*').eq('id', 1).maybeSingle()
    const base = data || { id: 1, capacity_mode: 'per_show', combined_capacity: '', reservation_deadline: '', released: false }
    // Blank email wording shows the default text, so the editor is never empty.
    const withDefaults = { ...base }
    // The page wording and main page banner need migration 46. Until it has
    // run, those fields are left out of the screen and out of saving.
    withDefaults._hasWording = !!data && Object.prototype.hasOwnProperty.call(data, 'home_banner_enabled')
    // The tickets on/off switch needs migration 49.
    withDefaults._hasIssueTickets = !!data && Object.prototype.hasOwnProperty.call(data, 'issue_tickets')
    if (!withDefaults.page_mode) withDefaults.page_mode = withDefaults.page_enabled ? 'open' : 'hidden'
    if (withDefaults.coming_soon_show_dates == null) withDefaults.coming_soon_show_dates = true
    for (const k of Object.keys(RECITAL_EMAIL_DEFAULTS)) if (!withDefaults[k]) withDefaults[k] = RECITAL_EMAIL_DEFAULTS[k]
    if (withDefaults._hasWording) {
      // Same choice the public page makes: the access code line when any
      // active show has a code, the performers-only line otherwise.
      const { data: act } = await supabase.from('recital_shows').select('name, show_date, show_time, requires_code').eq('active', true).order('sort_order').order('show_date')
      withDefaults._activeShows = act || []
      const intro = (act || []).some((r) => r.requires_code) ? 0 : 1
      if (!withDefaults.page_title) withDefaults.page_title = RECITAL_PAGE_DEFAULTS.page_title[withDefaults.issue_tickets === false ? 1 : 0]
      if (!withDefaults.page_intro) withDefaults.page_intro = RECITAL_PAGE_DEFAULTS.page_intro[intro]
      // ticket_note defaults: [0] reservation only, [1] tickets.
      if (!withDefaults.ticket_note) withDefaults.ticket_note = RECITAL_PAGE_DEFAULTS.ticket_note[withDefaults.issue_tickets === false ? 0 : 1]
      if (!withDefaults.closed_message) withDefaults.closed_message = RECITAL_PAGE_DEFAULTS.closed_message[0]
      if (!withDefaults.home_banner_text) withDefaults.home_banner_text = RECITAL_PAGE_DEFAULTS.home_banner_text[withDefaults.page_mode === 'open' ? 0 : 1]
    }
    setSettings(withDefaults); setSavedSnap(settingsSnapshot(withDefaults))
  }, [])
  useEffect(() => { load() }, [load])

  async function save() {
    setSavedNote('')
    const maxPerFamily = Number(settings.max_per_family ?? 6)
    if (!Number.isInteger(maxPerFamily) || maxPerFamily < 1 || maxPerFamily > 50) {
      setSavedNote('Could not save: Tickets per family must be a whole number from 1 to 50.'); return
    }
    const autoDays = Number(settings.auto_reminder_days ?? 2)
    if (!Number.isInteger(autoDays) || autoDays < 1 || autoDays > 30) {
      setSavedNote('Could not save: the automatic reminder must be a whole number of days from 1 to 30.'); return
    }
    setSaving(true)
    const text = (v) => (String(v || '').trim() ? String(v).trim() : null)
    // Wording still matching the automatic text saves as blank.
    const pageText = (k) => { const v = text(settings[k]); return v && !RECITAL_PAGE_DEFAULTS[k].includes(v) ? v : null }
    const { data: savedRows, error } = await supabase.from('recital_settings').update(pickRecitalPart({
      ...(settings._hasIssueTickets ? { issue_tickets: settings.issue_tickets !== false } : {}),
      // page_enabled is the older on/off switch. Kept in step with the
      // page status so a site still running older code behaves sensibly.
      page_enabled: settings.page_mode !== 'hidden',
      page_mode: settings.page_mode,
      coming_soon_message: text(settings.coming_soon_message),
      coming_soon_show_dates: !!settings.coming_soon_show_dates,
      // Same timezone handling as the release deadline below.
      opens_at: settings.opens_at ? new Date(settings.opens_at).toISOString() : null,
      max_per_family: maxPerFamily,
      family_cap_scope: settings.family_cap_scope || null,
      page_notes: text(settings.page_notes),
      emails_enabled: !!settings.emails_enabled,
      confirm_subject: text(settings.confirm_subject),
      confirm_body: text(settings.confirm_body),
      waitlist_subject: text(settings.waitlist_subject),
      waitlist_body: text(settings.waitlist_body),
      waitlist_note: text(settings.waitlist_note),
      reminder_subject: text(settings.reminder_subject),
      reminder_body: text(settings.reminder_body),
      auto_reminder_enabled: !!settings.auto_reminder_enabled,
      auto_reminder_days: autoDays,
      capacity_mode: settings.capacity_mode,
      combined_capacity: settings.combined_capacity === '' ? null : Number(settings.combined_capacity),
      // The datetime-local picker gives a timezone-less string (e.g.
      // "2026-10-05T18:00"). Saving that raw into a timestamptz column
      // gets interpreted as UTC by the database, so "6:00 PM" would
      // silently become 6:00 PM UTC = 11:00 AM Pacific, seven hours early.
      // new Date() parses a timezone-less string as LOCAL time, and
      // toISOString() then converts that to the correct UTC instant.
      reservation_deadline: settings.reservation_deadline ? new Date(settings.reservation_deadline).toISOString() : null,
      ...(settings._hasWording ? {
        page_title: pageText('page_title'),
        page_intro: pageText('page_intro'),
        ticket_note: pageText('ticket_note'),
        closed_message: pageText('closed_message'),
        home_banner_enabled: !!settings.home_banner_enabled,
        home_banner_text: pageText('home_banner_text'),
      } : {}),
    }, part)).eq('id', 1).select('id')
    setSaving(false)
    if (error) { console.error('RecitalSettings: save failed —', error); setSavedNote(`Could not save: ${error.message}`); return }
    // The database can quietly refuse a change (no error, nothing saved),
    // for example to an account without permission. Say so plainly.
    if (!savedRows?.length) { console.error('RecitalSettings: save changed no rows'); setSavedNote('Could not save: the database did not accept the change. Make sure you are signed in with a director account, then try again.'); return }
    setSavedSnap(settingsSnapshot(settings))
    setSavedNote('Saved ✓'); setTimeout(() => setSavedNote((n) => n === 'Saved ✓' ? '' : n), 2500)
  }
  async function releaseNow() {
    if (!confirm('Release remaining tickets to everyone now? Families outside the initial performers-only window will be able to reserve immediately after this.')) return
    setReleasing(true)
    const { error } = await supabase.from('recital_settings').update({ released: true, released_at: new Date().toISOString() }).eq('id', 1)
    setReleasing(false)
    if (error) { console.error('RecitalSettings: release failed —', error); alert(`Could not release: ${error.message}`); return }
    load()
  }
  async function undoRelease() {
    if (!confirm('Close reservations back to performers-only? Anyone who already reserved during the open window keeps their tickets — this only affects new reservations going forward.')) return
    const { error } = await supabase.from('recital_settings').update({ released: false, released_at: null }).eq('id', 1)
    if (error) { alert(`Could not undo: ${error.message}`); return }
    load()
  }

  if (!settings) return <div className="loading">Loading…</div>
  const deadlinePassed = settings.reservation_deadline && new Date(settings.reservation_deadline) <= new Date()

  // While there are unsaved changes, the Save row sticks to the bottom of
  // the screen with a note, so typed wording is never lost by leaving the
  // screen without pressing Save.
  const saveRow = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', ...(dirty ? { position: 'sticky', bottom: 0, zIndex: 5, background: '#fff8e6', border: '1px solid #f0dca8', borderRadius: 10, padding: '10px 14px', boxShadow: '0 -4px 14px rgba(0,0,0,.06)' } : {}) }}>
      <button className="btn" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
      {dirty && !saving && <span style={{ fontSize: 14, fontWeight: 600, color: '#8a5a00' }}>You have changes that are not saved yet. Press Save.</span>}
      {savedNote && <span style={{ fontSize: 14, color: savedNote.startsWith('Could not') ? '#b23838' : 'var(--ok, #2f7d5b)' }}>{savedNote}</span>}
    </div>
  )

  return (
    <>
      {part === 'seats' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Tickets or just a head count?</h3>
        {settings._hasIssueTickets ? (
          <>
            <p style={{ fontSize: 13.5, color: 'var(--ink-soft)', margin: '0 0 10px' }}>Either way, families reserve online and you see exactly how many people are coming to each show under Reservations.</p>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 8, cursor: 'pointer' }}>
              <input type="radio" name="issue_tickets" checked={settings.issue_tickets === false} onChange={() => setSettings({ ...settings, issue_tickets: false })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
              <span><strong>Reservation only (no tickets)</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Families say how many seats they need and get a confirmation. Nothing to print or collect: they give their name at the door, and the door list has a box for each guest.</span></span>
            </label>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
              <input type="radio" name="issue_tickets" checked={settings.issue_tickets !== false} onChange={() => setSettings({ ...settings, issue_tickets: true })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
              <span><strong>Printable tickets</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Each family also gets one ticket per guest ("Admit 1, Ticket 2 of 6") on screen and in their email, to show at the door.</span></span>
            </label>
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '10px 0 0' }}>You can switch at any time. Press Save at the bottom.</p>
          </>
        ) : (
          <p style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, margin: 0 }}>Choosing between tickets and a simple head count needs migration 49 in the database. Until then, families get tickets.</p>
        )}
      </div>}

      {part === 'seats' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Status</h3>
        {settings.released ? (
          <div style={{ background: '#eaf6ef', border: '1px solid #bfe3cc', color: '#2f7d5b', padding: '10px 12px', borderRadius: 8, fontSize: 14 }}>
            <strong>Open to everyone.</strong>{settings.released_at ? ` Released ${new Date(settings.released_at).toLocaleString()}.` : ''}{' '}
            <button className="btn ghost small" style={{ marginLeft: 8 }} onClick={undoRelease}>Undo — back to performers-only</button>
          </div>
        ) : (
          <div style={{ background: '#fdf9f0', border: '1px solid #e8cf9f', color: '#a3741f', padding: '10px 12px', borderRadius: 8, fontSize: 14 }}>
            <strong>Performers-only right now</strong> — only families with a dancer in an "in recital" class can reserve.
            {settings.reservation_deadline
              ? ` Opens to everyone automatically on ${new Date(settings.reservation_deadline).toLocaleString()}${deadlinePassed ? ' (deadline has passed — will open on the next reservation attempt, or click below to open it immediately)' : '.'}`
              : ' No automatic deadline set — release manually whenever you\'re ready.'}
            <br /><button className="btn small" style={{ marginTop: 10 }} onClick={releaseNow} disabled={releasing}>{releasing ? 'Releasing…' : 'Release remaining tickets to everyone now'}</button>
          </div>
        )}
      </div>}

      {part === 'page' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Page status</h3>
        <div className="field">
          <label>Tickets page status</label>
          <select value={settings.page_mode} onChange={(e) => setSettings({ ...settings, page_mode: e.target.value })}>
            <option value="hidden">Hidden: no link on the website</option>
            <option value="coming_soon">Coming soon: page is visible, no reservations yet</option>
            <option value="open">Open: families can reserve</option>
          </select>
        </div>
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '-4px 0 14px' }}>
          {settings.page_mode === 'hidden' && 'The "Recital Tickets" link is hidden, and anyone who finds the page is told reservations aren\'t open yet.'}
          {settings.page_mode === 'coming_soon' && (settings.opens_at
            ? `The page shows your coming soon details below, and opens for reservations by itself on ${new Date(settings.opens_at).toLocaleString([], { dateStyle: 'full', timeStyle: 'short' })}.`
            : 'The page shows your coming soon details below. It stays that way until you change this to Open (or set a go-live time below).')}
          {settings.page_mode === 'open' && 'Families can reserve now. The coming soon details below are saved but not shown.'}
        </p>
        <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '14px 14px 4px', marginBottom: 16, opacity: settings.page_mode === 'coming_soon' ? 1 : 0.7 }}>
          <strong style={{ fontSize: 13.5 }}>Coming soon page</strong>
          <Field label="Message" textarea rows={3} value={settings.coming_soon_message || ''} onChange={(e) => setSettings({ ...settings, coming_soon_message: e.target.value })} placeholder="e.g. Our spring recital is on its way! Ticket reservations will open here soon." />
          <Field label="Tickets go live on (optional)" type="datetime-local" value={toLocalInputValue(settings.opens_at)} onChange={(e) => setSettings({ ...settings, opens_at: e.target.value })} />
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 14px' }}>If you set this, the page says "Tickets go live on" with this date and time, and opens for reservations by itself when it arrives. Leave it blank to just say coming soon and open it by hand.</p>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', marginBottom: 14 }}>
            <input type="checkbox" checked={!!settings.coming_soon_show_dates} onChange={(e) => setSettings({ ...settings, coming_soon_show_dates: e.target.checked })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
            <span style={{ flex: 1 }}><strong>List the show dates and times</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Shows every active show from the Shows tab. Untick to keep the dates under wraps and show only the message.</span></span>
          </label>
          <div className="field">
            <label>Photo (optional), for example one from last year's show</label>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
              {settings.coming_soon_photo_url && <img src={settings.coming_soon_photo_url} alt="Coming soon page" style={{ width: 120, height: 80, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--line)' }} />}
              <label className="btn ghost small" style={{ cursor: photoBusy ? 'wait' : 'pointer' }}>
                {photoBusy ? 'Working…' : settings.coming_soon_photo_url ? 'Replace photo' : 'Upload a photo'}
                <input type="file" accept="image/*" style={{ display: 'none' }} onChange={uploadSoonPhoto} disabled={photoBusy} />
              </label>
              {settings.coming_soon_photo_url && <button type="button" className="btn ghost small" onClick={removeSoonPhoto} disabled={photoBusy}>Remove</button>}
              {photoNote && <span style={{ fontSize: 13, color: photoNote.startsWith('Could not') ? '#b23838' : 'var(--ok, #2f7d5b)' }}>{photoNote}</span>}
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '6px 0 0' }}>The photo saves as soon as you choose it. It is public once the page is in coming soon mode.</p>
          </div>
        </div>
        {settings._activeShows && <p style={{ fontSize: 13, margin: '0 0 8px' }}><strong>Shows families see right now:</strong> {settings._activeShows.length ? settings._activeShows.map((x) => `${x.name}${x.show_date ? ` (${new Date(x.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}${x.show_time ? `, ${x.show_time}` : ''})` : ''}`).join('  ·  ') : 'none (no active shows)'}</p>}
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 0' }}>Show names, dates, times, seats and access codes are under <strong>Recital → Tickets & Shows → Shows</strong>. Add one for each performance, and edit or replace them each year.</p>
      </div>}

      {part === 'page' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Wording on the tickets page</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', margin: '0 0 12px' }}>Each box starts with the standard wording. Change it however you like, then press Save at the bottom. Empty a box to go back to the standard wording.</p>
        <Field label="Notes shown above the form (optional)" textarea rows={4} value={settings.page_notes || ''} onChange={(e) => setSettings({ ...settings, page_notes: e.target.value })} placeholder="e.g. Children on a lap don't need a ticket. Doors open 30 minutes before each show." />
        {settings._hasWording ? (
          <>
            <Field label="Page heading while reservations are open" value={settings.page_title || ''} onChange={(e) => setSettings({ ...settings, page_title: e.target.value })} />
            <Field label="Who can reserve (the highlighted line above the form, before tickets are released to everyone)" textarea rows={3} value={settings.page_intro || ''} onChange={(e) => setSettings({ ...settings, page_intro: e.target.value })} />
            <Field label="Under the confirmation, after a family reserves" textarea rows={3} value={settings.ticket_note || ''} onChange={(e) => setSettings({ ...settings, ticket_note: e.target.value })} />
            <Field label="Shown when the page is hidden (for anyone who finds the address)" textarea rows={2} value={settings.closed_message || ''} onChange={(e) => setSettings({ ...settings, closed_message: e.target.value })} />
          </>
        ) : (
          <p style={{ background: '#fff8e6', border: '1px solid #f0dca8', padding: '10px 12px', borderRadius: 8, fontSize: 13.5 }}>Editing the rest of the page wording and the main page banner needs migration 46 in the database. Everything else on this screen works now.</p>
        )}
      </div>}

      {part === 'page' && settings._hasWording && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Banner on the main page</h3>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', marginBottom: 14 }}>
          <input type="checkbox" checked={!!settings.home_banner_enabled} onChange={(e) => setSettings({ ...settings, home_banner_enabled: e.target.checked })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
          <span style={{ flex: 1 }}><strong>Show a recital banner at the top of the main page</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>It links to the tickets page. It only appears while the page status is Coming soon or Open, so it disappears by itself when you set the page back to Hidden after the show.</span></span>
        </label>
        <Field label="Banner wording (optional)" textarea rows={2} value={settings.home_banner_text || ''} onChange={(e) => setSettings({ ...settings, home_banner_text: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 0' }}>Left as the standard wording, it changes by itself between "coming soon" and "open". Your own wording stays as you wrote it. Press Save below when done.</p>
      </div>}

      {part === 'page' && saveRow}

      {part === 'emails' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Email settings</h3>
        <p style={{ fontSize: 13, color: 'var(--ink-soft)', margin: '0 0 12px' }}>These are the general emails, used for every show. To give a show its own confirmation and reminder, use "Emails for each show" further down.</p>
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer', marginBottom: 14 }}>
          <input type="checkbox" checked={!!settings.emails_enabled} onChange={(e) => setSettings({ ...settings, emails_enabled: e.target.checked })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
          <span style={{ flex: 1 }}><strong>Allow recital emails to be sent</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Leave this off while testing. When it is off, families get no confirmation email, and the reminder button under Tickets & Shows → Reservations can only send a test to you.</span></span>
        </label>
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '0 0 10px' }}>You can use {'{show_name}'}, {'{show_date}'} and {'{show_time}'} in either email. The confirmation and waitlist emails can also use {'{parent_name}'}, {'{ticket_count}'} (confirmed tickets) and {'{waitlist_count}'} (waitlisted tickets).</p>
        <Field label="Reminder email: subject" value={settings.reminder_subject || ''} onChange={(e) => setSettings({ ...settings, reminder_subject: e.target.value })} />
        <Field label="Reminder email: message" textarea rows={7} value={settings.reminder_body || ''} onChange={(e) => setSettings({ ...settings, reminder_body: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 14px' }}>Send it yourself any time from <strong>Tickets & Shows → Reservations</strong> with "Email a reminder", or have it go out by itself:</p>
        <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px', marginBottom: 16 }}>
          <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
            <input type="checkbox" checked={!!settings.auto_reminder_enabled} onChange={(e) => setSettings({ ...settings, auto_reminder_enabled: e.target.checked })} style={{ marginTop: 4, width: 'auto', flex: '0 0 auto' }} />
            <span style={{ flex: 1 }}><strong>Send the reminder automatically before each show</strong><br /><span style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Goes to everyone with confirmed tickets for that show, once, at about 9 AM Pacific. It only sends while "Allow recital emails to be sent" above is also ticked.</span></span>
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '10px 0 0 26px', fontSize: 14 }}>
            <input type="number" min="1" max="30" value={settings.auto_reminder_days ?? 2} onChange={(e) => setSettings({ ...settings, auto_reminder_days: e.target.value })} style={{ width: 70 }} />
            <span>day{Number(settings.auto_reminder_days ?? 2) === 1 ? '' : 's'} before the show</span>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '8px 0 0 26px' }}>Tickets & Shows → Shows lists the date each show's reminder will go out, and when it was sent.</p>
        </div>
        <Field label="Confirmation email: subject" value={settings.confirm_subject || ''} onChange={(e) => setSettings({ ...settings, confirm_subject: e.target.value })} />
        <Field label="Confirmation email: message" textarea rows={7} value={settings.confirm_body || ''} onChange={(e) => setSettings({ ...settings, confirm_body: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 14px' }}>Sent automatically to a family the moment they reserve, but only while "Allow recital emails to be sent" is ticked above.</p>
        <Field label="Added to the confirmation when some of their tickets are waitlisted" textarea rows={2} value={settings.waitlist_note || ''} onChange={(e) => setSettings({ ...settings, waitlist_note: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 14px' }}>Example: a family asks for 4 and only 2 seats are left. They get the confirmation above for 2, with this line added about the other 2.</p>
        <Field label="Waitlist email: subject" value={settings.waitlist_subject || ''} onChange={(e) => setSettings({ ...settings, waitlist_subject: e.target.value })} />
        <Field label="Waitlist email: message" textarea rows={6} value={settings.waitlist_body || ''} onChange={(e) => setSettings({ ...settings, waitlist_body: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 0' }}>Sent instead of the confirmation when a show is full and none of their tickets are confirmed. Keep it clear that they do not have seats yet.</p>
      </div>}

      {part === 'emails' && saveRow}

      {part === 'seats' && <div className="card card-pad" style={{ marginBottom: 18 }}>
        <h3 style={{ marginTop: 0 }}>Seats and limits</h3>
        <div className="field row2">
          <Field label={settings.issue_tickets === false ? 'Seats per family' : 'Tickets per family'} type="number" min="1" max="50" value={settings.max_per_family ?? 6} onChange={(e) => setSettings({ ...settings, max_per_family: e.target.value })} />
          <div className="field">
            <label>That limit applies</label>
            <select value={settings.family_cap_scope || (settings.capacity_mode === 'combined' ? 'total' : 'per_show')} onChange={(e) => setSettings({ ...settings, family_cap_scope: e.target.value })}>
              <option value="per_show">Per show (a family can get this many for each show)</option>
              <option value="total">In total, across all shows</option>
            </select>
          </div>
        </div>

        <div className="field">
          <label>Capacity mode</label>
          <select value={settings.capacity_mode} onChange={(e) => setSettings({ ...settings, capacity_mode: e.target.value })}>
            <option value="per_show">Per show — each show has its own separate capacity</option>
            <option value="combined">Combined total — one shared capacity across every show</option>
          </select>
        </div>
        {settings.capacity_mode === 'per_show' ? (
          <p style={{ fontSize: 13, color: 'var(--ink-soft)' }}>Set each show's own seat count on the Shows tab.</p>
        ) : (
          <Field label="Combined capacity (across all shows)" type="number" value={settings.combined_capacity ?? ''} onChange={(e) => setSettings({ ...settings, combined_capacity: e.target.value })} placeholder="Total seats across every show" />
        )}
        <Field label="Automatic release deadline (optional)" type="datetime-local" value={toLocalInputValue(settings.reservation_deadline)} onChange={(e) => setSettings({ ...settings, reservation_deadline: e.target.value })} />
        <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', marginTop: -6 }}>Leave blank if you'd rather release manually whenever you decide, instead of on a fixed schedule.</p>
      </div>}

      {part === 'seats' && saveRow}
    </>
  )
}

const BLANK_SHOW = { name: '', show_date: '', show_time: '', capacity: '', active: true }
function RecitalShowsTab() {
  const [rows, setRows] = useState(null)
  const [counts, setCounts] = useState({})
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState('')
  const [codes, setCodes] = useState({})
  const [showSettings, setShowSettings] = useState(null)
  // When (or whether) a show's automatic reminder goes out, in plain words.
  function reminderStatus(s) {
    if (s.reminder_sent_at) return `Sent ${new Date(s.reminder_sent_at).toLocaleDateString()}`
    if (!s.show_date) return 'Needs a show date'
    if (s.show_date < localDateString()) return <span style={{ color: '#b23838', fontWeight: 600 }}>This date has passed. Check the year: no reminder will go out.</span>
    if (!showSettings?.auto_reminder_enabled) return 'Automatic reminder is off'
    const d = new Date(s.show_date + 'T00:00'); d.setDate(d.getDate() - (Number(showSettings.auto_reminder_days) || 2))
    const when = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    return showSettings.emails_enabled ? `Will send ${when}` : `Set for ${when}, but recital emails are off`
  }
  const load = useCallback(async () => {
    const [s, c, k, st] = await Promise.all([
      supabase.from('recital_shows').select('*').order('sort_order').order('show_date'),
      supabase.rpc('ticket_counts_by_show'),
      // Access codes live in their own admin-only table, so the public
      // site can never read them.
      supabase.from('recital_show_codes').select('show_id, code'),
      supabase.from('recital_settings').select('*').eq('id', 1).maybeSingle(),
    ])
    setRows(s.data || [])
    const codeMap = {}
    for (const row of k.data || []) codeMap[row.show_id] = row.code
    setCodes(codeMap)
    setShowSettings(st.data || null)
    const map = {}
    for (const row of c.data || []) map[row.show_id] = Number(row.confirmed_count) || 0
    setCounts(map)
  }, [])
  useEffect(() => { load() }, [load])
  async function save() {
    if (!String(edit.name || '').trim()) { setSaveErr('Please give the show a name.'); return }
    if (!edit.show_date) { setSaveErr('Please pick the show date.'); return }
    setSaving(true); setSaveErr('')
    // access_code is not a column on the show. It is saved separately below.
    const access_code = edit.access_code
    // Only the fields on this form. Everything else on the show (its own
    // emails, reminder status, the code flag the database keeps) is left
    // exactly as it is, so a copy loaded earlier can never overwrite it.
    const payload = {
      name: String(edit.name).trim(),
      show_date: edit.show_date,
      show_time: String(edit.show_time || '').trim() || null,
      capacity: edit.capacity === '' || edit.capacity == null ? null : Number(edit.capacity),
      active: edit.active !== false,
    }
    // A changed date means a new performance (next year's recital), so its
    // automatic reminder must be allowed to go out again.
    const before = edit.id ? rows.find((r) => r.id === edit.id) : null
    if (before && (before.show_date || '') !== (edit.show_date || '')) payload.reminder_sent_at = null
    const { data: saved, error } = edit.id
      ? await supabase.from('recital_shows').update(payload).eq('id', edit.id).select('id').single()
      : await supabase.from('recital_shows').insert(payload).select('id').single()
    if (error || !saved) { setSaving(false); console.error('RecitalShows: save failed —', error); setSaveErr(`Could not save: ${error?.message || 'no row came back'}`); return }
    const code = String(access_code || '').trim()
    const { error: codeErr } = code
      ? await supabase.from('recital_show_codes').upsert({ show_id: saved.id, code, updated_at: new Date().toISOString() }, { onConflict: 'show_id' })
      : await supabase.from('recital_show_codes').delete().eq('show_id', saved.id)
    setSaving(false)
    if (codeErr) { console.error('RecitalShows: access code save failed —', codeErr); setSaveErr(`The show saved, but the access code did not: ${codeErr.message}`); load(); return }
    setEdit(null); load()
  }
  async function toggleActive(s) {
    const { data: done, error } = await supabase.from('recital_shows').update({ active: !s.active }).eq('id', s.id).select('id')
    if (error) { alert(`Could not update: ${error.message}`); return }
    if (!done?.length) { alert('Could not update: the database did not accept the change. Make sure you are signed in with a director account.'); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Delete this show? This also permanently deletes every reservation made for it. To hide a show and keep its reservations, use Deactivate instead.')) return
    const { error } = await supabase.from('recital_shows').delete().eq('id', id)
    if (error) { alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  return (
    <>
      <div className="toolbar"><button className="btn" onClick={() => setEdit({ ...BLANK_SHOW })}>Add show</button></div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No shows yet</h3><p>Add at least one before families can reserve tickets.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Date</th><th>Time</th><th>Capacity</th><th>Confirmed so far</th><th>Access code</th><th>Reminder</th><th>Active</th><th></th></tr></thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} style={!s.active ? { opacity: 0.55 } : undefined}>
                <td data-label="Name"><strong>{s.name}</strong></td>
                <td data-label="Date">{s.show_date ? new Date(s.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</td>
                <td data-label="Time">{s.show_time || '—'}</td>
                <td data-label="Capacity">{s.capacity ?? '—'}</td>
                <td data-label="Confirmed so far">{counts[s.id] || 0}{s.capacity ? ` / ${s.capacity}` : ''}</td>
                <td data-label="Access code">{codes[s.id] ? <code style={{ fontSize: 13.5 }}>{codes[s.id]}</code> : <span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>None</span>}</td>
                <td data-label="Reminder" style={{ fontSize: 13, color: 'var(--ink-soft)' }}>{reminderStatus(s)}</td>
                <td data-label="Active">{s.active ? 'Yes' : 'No'}</td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => setEdit({ ...s, access_code: codes[s.id] || '' })}>Edit</button>
                  <button className="btn ghost small" onClick={() => toggleActive(s)}>{s.active ? 'Deactivate' : 'Activate'}</button>
                  <button className="btn danger small" onClick={() => remove(s.id)}>Delete</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {edit && (
        <Modal title={edit.id ? 'Edit show' : 'Add show'} onClose={() => { setEdit(null); setSaveErr('') }} onSave={save} saving={saving}>
          {saveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{saveErr}</div>}
          <Field label="Show name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Saturday 2:00pm Show" />
          <div className="field row2">
            <Field label="Date" type="date" value={edit.show_date || ''} onChange={(e) => setEdit({ ...edit, show_date: e.target.value })} />
            <Field label="Time" value={edit.show_time || ''} onChange={(e) => setEdit({ ...edit, show_time: e.target.value })} placeholder="e.g. 2:00 PM" />
          </div>
          {edit.show_date && <p style={{ fontSize: 13, color: 'var(--ink-soft)', margin: '-6px 0 12px' }}>That date is a <strong>{new Date(edit.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</strong>. Check the year: reminders and tickets use this date.</p>}
          {edit.show_date && edit.show_date < localDateString() && <p style={{ fontSize: 13, color: '#b23838', fontWeight: 600, margin: '-6px 0 12px' }}>This date has already passed. Did you mean next year?</p>}
          <Field label="Capacity (only used in Per Show mode — see Settings tab)" type="number" value={edit.capacity ?? ''} onChange={(e) => setEdit({ ...edit, capacity: e.target.value })} />
          <Field label="Access code (optional)" value={edit.access_code || ''} onChange={(e) => setEdit({ ...edit, access_code: e.target.value })} placeholder="e.g. SHINE2PM" />
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 0' }}>
            Give this code only to the families performing in this show. They must type it to reserve, so nobody can book seats for the wrong show. Capitals and spaces around it do not matter. Families in more than one show get each show's code. Leave it blank and the page checks the dancer's name against your "In recital" classes instead. Once tickets are released to everyone, no code is needed.
          </p>
        </Modal>
      )}
    </>
  )
}

function RecitalReservationsTab() {
  const [rows, setRows] = useState(null)
  const [shows, setShows] = useState([])
  const [showFilter, setShowFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [q, setQ] = useState('')
  const [busyId, setBusyId] = useState('')
  const [emailSettings, setEmailSettings] = useState(null)
  const [remind, setRemind] = useState(null) // { showId, subject, body, sending, note }
  const [editRes, setEditRes] = useState(null) // a reservation being added or changed by hand
  const [editErr, setEditErr] = useState('')
  const [editSaving, setEditSaving] = useState(false)
  const load = useCallback(async () => {
    const [r, s] = await Promise.all([
      supabase.from('ticket_reservations').select('*, recital_shows(name)').order('created_at', { ascending: false }),
      // Full rows, not just id and name: the over-capacity warning needs
      // each show's capacity, and the reminder needs its date and time.
      supabase.from('recital_shows').select('*').order('sort_order'),
    ])
    setRows(r.data || []); setShows(s.data || [])
    const st = await supabase.from('recital_settings').select('*').eq('id', 1).maybeSingle()
    setEmailSettings(st.data || null)
  }, [])
  useEffect(() => { load() }, [load])
  // Promoting off the waitlist deliberately does NOT hard-block at
  // capacity — Corrie may well have a real reason to seat one more
  // (a no-show, an extra chair). But it shouldn't happen silently and
  // by accident either, so this warns with the real numbers first and
  // lets her decide.
  async function promote(row) {
    const settings = await supabase.from('recital_settings').select('capacity_mode, combined_capacity').eq('id', 1).maybeSingle()
    const mode = settings.data?.capacity_mode || 'per_show'
    let capacity = null, current = null
    if (mode === 'per_show') {
      const show = shows.find((s) => s.id === row.show_id)
      if (show?.capacity) {
        const { data: counts } = await supabase.rpc('ticket_counts_by_show')
        capacity = show.capacity
        current = Number((counts || []).find((c) => c.show_id === row.show_id)?.confirmed_count) || 0
      }
    } else if (settings.data?.combined_capacity) {
      const { data: total } = await supabase.rpc('ticket_count_combined')
      capacity = settings.data.combined_capacity
      current = Number(total) || 0
    }
    if (capacity !== null && current + row.ticket_count > capacity) {
      const over = current + row.ticket_count - capacity
      if (!confirm(`Heads up: confirming these ${row.ticket_count} ticket${row.ticket_count === 1 ? '' : 's'} puts you ${over} over capacity (${current} of ${capacity} currently confirmed). Continue anyway?`)) return
    }
    setBusyId(row.id)
    // A family that was partly confirmed (say 4 confirmed, 2 waitlisted)
    // already has a confirmed reservation for this show. The promoted
    // tickets are added to it, so the family has one set of tickets
    // numbered 1 to 6 and one line on the door list, not two.
    const sameFamily = (x) => {
      const ea = String(x.email || '').trim().toLowerCase(), eb = String(row.email || '').trim().toLowerCase()
      return ea && eb ? ea === eb : String(x.parent_name || '').trim().toLowerCase() === String(row.parent_name || '').trim().toLowerCase()
    }
    const sibling = (rows || []).find((x) => x.id !== row.id && x.show_id === row.show_id && x.status === 'confirmed' && sameFamily(x))
    if (sibling) {
      const { data: upd, error: updErr } = await supabase.from('ticket_reservations').update({ ticket_count: Number(sibling.ticket_count) + Number(row.ticket_count) }).eq('id', sibling.id).select('id')
      if (updErr || !upd?.length) { setBusyId(''); alert(`Could not update: ${updErr?.message || 'the database did not accept the change'}`); return }
      const { error: delErr } = await supabase.from('ticket_reservations').delete().eq('id', row.id)
      setBusyId('')
      if (delErr) { alert(`The tickets were added to their confirmed reservation, but the waitlist line could not be removed: ${delErr.message}. Remove it by hand.`); load(); return }
      load()
      return
    }
    const { error } = await supabase.from('ticket_reservations').update({ status: 'confirmed' }).eq('id', row.id)
    setBusyId('')
    if (error) { alert(`Could not update: ${error.message}`); return }
    load()
  }
  async function remove(id) {
    if (!confirm('Remove this reservation entirely? This frees up those seats.')) return
    const { error } = await supabase.from('ticket_reservations').delete().eq('id', id)
    if (error) { alert(`Could not remove: ${error.message}`); return }
    load()
  }
  // Printable door list for check-in at the recital — alphabetized by
  // the last word of the parent's name, with a blank box to tick off
  // arrivals. Confirmed only: a waitlisted row isn't a seat anyone should
  // be let in on, so putting it on the door sheet would be misleading.
  // Printed tickets: one per guest on each confirmed reservation.
  function printTickets(list) {
    const confirmedOnly = list.filter((r) => r.status === 'confirmed')
    if (!confirmedOnly.length) { alert('There are no confirmed reservations to print tickets for in this selection.'); return }
    const lastName = (r) => (r.parent_name || '').trim().split(/\s+/).slice(-1)[0].toLowerCase()
    const sorted = confirmedOnly.slice().sort((a, b) => (a.recital_shows?.name || '').localeCompare(b.recital_shows?.name || '') || lastName(a).localeCompare(lastName(b)))
    const w = window.open('', '_blank')
    if (!w) { alert('Your browser blocked the print window. Allow pop-ups for this site and try again.'); return }
    w.document.write(`<!doctype html><html><head><title>Recital tickets</title><style>${RECITAL_TICKET_CSS}</style></head><body>
      ${sorted.map((r) => { const show = shows.find((s) => s.id === r.show_id); return recitalTicketHtml({ showName: show?.name || r.recital_shows?.name, showDate: show?.show_date, showTime: show?.show_time, parentName: r.parent_name, studentName: r.student_name, count: r.ticket_count }) }).join('')}
    </body></html>`)
    w.document.close(); w.focus(); w.print()
  }
  function printDoorList() {
    const forShow = rows.filter((r) => r.status === 'confirmed' && (!showFilter || r.show_id === showFilter))
    if (!forShow.length) { alert('No confirmed reservations to print for this selection.'); return }
    const sorted = forShow.slice().sort((a, b) => {
      const an = (a.parent_name || '').trim().split(/\s+/).slice(-1)[0].toLowerCase()
      const bn = (b.parent_name || '').trim().split(/\s+/).slice(-1)[0].toLowerCase()
      return an.localeCompare(bn) || (a.parent_name || '').localeCompare(b.parent_name || '')
    })
    const showName = showFilter ? (shows.find((s) => s.id === showFilter)?.name || '') : 'All shows'
    const totalTickets = sorted.reduce((sum, r) => sum + r.ticket_count, 0)
    const w = window.open('', '_blank')
    if (!w) { alert('Your browser blocked the print window. Allow pop-ups for this site and try again.'); return }
    w.document.write(`<!doctype html><html><head><title>Door list</title><style>
      body{font-family:Georgia,serif;margin:26px;color:#222}
      h1{font-size:19px;margin:0 0 2px} .sub{font-size:13px;color:#555;margin:0 0 14px}
      table{width:100%;border-collapse:collapse;font-size:13px}
      th,td{border:1px solid #999;padding:7px 8px;text-align:left}
      th{background:#eee;font-size:11px}
      .box{width:34px;text-align:center}
      .seat{display:inline-block;width:15px;height:15px;border:1.5px solid #444;margin:0 4px 2px 0;vertical-align:middle}
      @media print { body{margin:10mm} }
    </style></head><body>
      <h1>Door Check-In — ${esc(showName)}</h1>
      <p class="sub">${sorted.length} ${sorted.length === 1 ? 'family' : 'families'} · ${totalTickets} ticket${totalTickets === 1 ? '' : 's'} · Printed ${new Date().toLocaleDateString()}</p>
      <p class="sub">Each family has one ticket per guest, and guests may arrive separately. Tick one box for each guest who comes in.</p>
      <table><tr><th>Family</th><th>Dancer</th><th>Tickets</th><th>Arrived (one box per guest)</th>${showFilter ? '' : '<th>Show</th>'}</tr>
      ${sorted.map((r) => `<tr><td>${esc(r.parent_name || '')}</td><td>${esc(r.student_name || '')}</td><td>${Number(r.ticket_count) || 0}</td><td>${'<span class="seat"></span>'.repeat(Math.min(50, Number(r.ticket_count) || 0))}</td>${showFilter ? '' : `<td>${esc(r.recital_shows?.name || '')}</td>`}</tr>`).join('')}
      </table>
    </body></html>`)
    w.document.close(); w.focus(); w.print()
  }

  // ---- Add or change a reservation by hand ----
  // For the family who emails or calls instead of using the page, or who
  // needs a different number of tickets. Staff are trusted here: nothing
  // is blocked, but going over a show's seats or the family limit asks
  // first with the real numbers, the same way promoting off the waitlist does.
  async function saveReservation() {
    setEditErr('')
    const r = editRes
    const count = Number(r.ticket_count)
    if (!r.show_id) { setEditErr('Choose a show.'); return }
    if (!String(r.parent_name || '').trim()) { setEditErr('Add the parent or guest name.'); return }
    if (!Number.isInteger(count) || count < 1 || count > 50) { setEditErr('Tickets must be a whole number from 1 to 50.'); return }
    const email = String(r.email || '').trim().toLowerCase()
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { setEditErr('That email address does not look right. Fix it, or leave it blank.'); return }
    if (r.status === 'confirmed') {
      const mode = emailSettings?.capacity_mode || 'per_show'
      const show = shows.find((s) => s.id === r.show_id)
      const capacity = mode === 'per_show' ? show?.capacity : emailSettings?.combined_capacity
      if (capacity) {
        const others = rows.filter((x) => x.id !== r.id && x.status === 'confirmed' && (mode !== 'per_show' || x.show_id === r.show_id)).reduce((n, x) => n + x.ticket_count, 0)
        if (others + count > capacity && !confirm(`Heads up: this puts ${mode === 'per_show' ? (show?.name || 'the show') : 'the recital'} ${others + count - capacity} over capacity (${others} of ${capacity} already confirmed). Save anyway?`)) return
      }
    }
    setEditSaving(true)
    const payload = { show_id: r.show_id, parent_name: String(r.parent_name).trim(), email, phone: String(r.phone || '').trim() || null, student_name: String(r.student_name || '').trim() || null, ticket_count: count, status: r.status }
    const { error } = r.id
      ? await supabase.from('ticket_reservations').update(payload).eq('id', r.id)
      : await supabase.from('ticket_reservations').insert({ ...payload, phase: 'staff' })
    setEditSaving(false)
    if (error) { console.error('Reservations: save failed —', error); setEditErr(`Could not save: ${error.message}`); return }
    setEditRes(null); load()
  }
  // ---- Keep a copy, and start a new year ----
  function downloadReservations() {
    if (!rows.length) { alert('There are no reservations to download.'); return }
    const headers = ['Show', 'Parent', 'Student', 'Tickets', 'Status', 'Email', 'Phone', 'Reserved on', 'Phase']
    const data = rows.slice().sort((a, b) => (a.recital_shows?.name || '').localeCompare(b.recital_shows?.name || '') || (a.parent_name || '').localeCompare(b.parent_name || ''))
      .map((r) => [r.recital_shows?.name || '', r.parent_name, r.student_name || '', r.ticket_count, r.status, r.email || '', r.phone || '', r.created_at ? new Date(r.created_at).toLocaleString() : '', r.phase || ''])
    downloadTextFile(`shine-recital-reservations-${localDateString()}.csv`, toCsv(headers, data), 'text/csv;charset=utf-8')
  }
  async function clearAllReservations() {
    if (!rows.length) { alert('There are no reservations to clear.'); return }
    if (!confirm(`Start fresh for a new recital?\n\nThis permanently deletes ALL ${rows.length} reservations, for every show, confirmed and waitlisted. It cannot be undone.\n\nDownload a copy first if you want a record ("Download list").`)) return
    const typed = prompt('To confirm, type DELETE in capital letters.')
    if (typed !== 'DELETE') { if (typed !== null) alert('Nothing was deleted. The word did not match.'); return }
    const { error } = await supabase.from('ticket_reservations').delete().not('id', 'is', null)
    if (error) { console.error('Reservations: clear all failed —', error); alert(`Could not clear: ${error.message}`); return }
    load()
  }

  // ---- Reminder email to everyone holding confirmed tickets ----
  // One message per show, so each family gets their own show's name, date
  // and time. Addresses go in BCC (the sender does that), in batches small
  // enough for Gmail's per-message recipient limit.
  function confirmedEmailsFor(showId) {
    return [...new Set((rows || []).filter((r) => r.status === 'confirmed' && r.show_id === showId).map((r) => (r.email || '').trim().toLowerCase()).filter(Boolean))]
  }
  function reminderTargets(showId) {
    return shows.filter((s) => !showId || s.id === showId).map((s) => ({ show: s, emails: confirmedEmailsFor(s.id) })).filter((x) => x.emails.length)
  }
  // One show at a time, so each show's families get that show's own
  // reminder wording (Recital Emails > Emails for each show) when it has
  // one, and the general wording otherwise.
  function reminderWording(showId) {
    const sh = shows.find((s) => s.id === showId)
    return {
      subject: (sh?.reminder_subject || '').trim() ? sh.reminder_subject : (emailSettings?.reminder_subject || RECITAL_EMAIL_DEFAULTS.reminder_subject),
      body: (sh?.reminder_body || '').trim() ? sh.reminder_body : (emailSettings?.reminder_body || RECITAL_EMAIL_DEFAULTS.reminder_body),
    }
  }
  function openReminder() {
    const showId = showFilter || shows[0]?.id || ''
    setRemind({ showId, ...reminderWording(showId), sending: false, note: '' })
  }
  async function sendReminderTest() {
    const { data: { session } } = await supabase.auth.getSession()
    const me = session?.user?.email
    if (!me) { setRemind((r) => ({ ...r, note: 'Could not find your own email address to send a test to.' })); return }
    const sample = reminderTargets(remind.showId)[0]?.show || shows.find((s) => !remind.showId || s.id === remind.showId) || null
    setRemind((r) => ({ ...r, sending: true, note: '' }))
    const res = await sendFromShine({ subject: `[TEST] ${fillShowPlaceholders(remind.subject, sample)}`, message: fillShowPlaceholders(remind.body, sample), emails: [me] })
    setRemind((r) => ({ ...r, sending: false, note: res.ok ? `Test sent to ${me} ✓` : `Could not send the test: ${res.error}` }))
  }
  async function sendReminder() {
    if (!emailSettings?.emails_enabled) { setRemind((r) => ({ ...r, note: 'Recital emails are switched off. Turn on "Allow recital emails to be sent" under Recital → Recital Emails first.' })); return }
    if (!remind.subject.trim() || !remind.body.trim()) { setRemind((r) => ({ ...r, note: 'Add a subject and a message first.' })); return }
    const targets = reminderTargets(remind.showId)
    const total = targets.reduce((n, t) => n + t.emails.length, 0)
    if (!total) { setRemind((r) => ({ ...r, note: 'There are no confirmed reservations to email for this selection.' })); return }
    if (!confirm(`Send this reminder to ${total} email address${total === 1 ? '' : 'es'} across ${targets.length} show${targets.length === 1 ? '' : 's'}? This cannot be undone.`)) return
    setRemind((r) => ({ ...r, sending: true, note: '' }))
    let sent = 0
    const failed = []
    for (const t of targets) {
      for (let i = 0; i < t.emails.length; i += 80) {
        const batch = t.emails.slice(i, i + 80)
        const res = await sendFromShine({ subject: fillShowPlaceholders(remind.subject, t.show), message: fillShowPlaceholders(remind.body, t.show), emails: batch })
        if (res.ok) sent += batch.length
        else { console.error('Recital reminder: send failed —', t.show.name, res.error); failed.push(`${t.show.name} (${batch.length}): ${res.error}`) }
      }
    }
    setRemind((r) => ({ ...r, sending: false, note: failed.length ? `Sent to ${sent}. Could not send: ${failed.join('; ')}` : `Reminder sent to ${sent} address${sent === 1 ? '' : 'es'} ✓` }))
  }

  if (!rows) return <div className="loading">Loading…</div>
  const filtered = rows
    .filter((r) => !showFilter || r.show_id === showFilter)
    .filter((r) => statusFilter === 'all' ? true : r.status === statusFilter)
    .filter((r) => !q || `${r.parent_name} ${r.student_name}`.toLowerCase().includes(q.toLowerCase()))
  const totalConfirmedTickets = filtered.filter((r) => r.status === 'confirmed').reduce((sum, r) => sum + r.ticket_count, 0)
  const emails = [...new Set(filtered.filter((r) => r.status === 'confirmed').map((r) => r.email).filter(Boolean))]
  // Tickets switched off (Seats & Release) means a plain head count: the
  // ticket buttons are hidden and the wording says seats.
  const issueTickets = emailSettings?.issue_tickets !== false
  const unitWord = issueTickets ? 'ticket' : 'seat'

  // The head count: how many people are coming to each show, from every
  // reservation (not just the ones the search or filters are showing).
  const headcount = shows
    .filter((sh) => sh.active !== false || rows.some((r) => r.show_id === sh.id))
    .map((sh) => {
      const mine = rows.filter((r) => r.show_id === sh.id)
      const conf = mine.filter((r) => r.status === 'confirmed')
      const wait = mine.filter((r) => r.status === 'waitlist')
      return {
        show: sh,
        people: conf.reduce((n, r) => n + (Number(r.ticket_count) || 0), 0),
        families: new Set(conf.map((r) => String(r.email || r.parent_name || r.id).toLowerCase())).size,
        waiting: wait.reduce((n, r) => n + (Number(r.ticket_count) || 0), 0),
        waitingFamilies: wait.length,
      }
    })
  const combinedMode = (emailSettings?.capacity_mode || 'per_show') !== 'per_show'
  const combinedCap = Number(emailSettings?.combined_capacity) || 0
  const totalPeople = headcount.reduce((n, h) => n + h.people, 0)
  return (
    <>
      <div className="card card-pad" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0, marginBottom: 10 }}>How many are coming</h3>
        {headcount.length === 0 ? (
          <p style={{ fontSize: 13.5, color: 'var(--ink-soft)', margin: 0 }}>No shows yet. Add them under the Shows tab.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
            {headcount.map((h) => {
              const cap = !combinedMode ? Number(h.show.capacity) || 0 : 0
              return (
                <div key={h.show.id} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '12px 14px' }}>
                  <div style={{ fontWeight: 600 }}>{h.show.name}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--ink-soft)' }}>{h.show.show_date ? new Date(h.show.show_date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : ''}{h.show.show_time ? ` · ${h.show.show_time}` : ''}</div>
                  <div style={{ fontSize: 30, fontWeight: 700, lineHeight: 1.15, marginTop: 6 }}>{h.people}<span style={{ fontSize: 14, fontWeight: 500, color: 'var(--ink-soft)' }}> {h.people === 1 ? 'person' : 'people'} coming</span></div>
                  <div style={{ fontSize: 13 }}>from {h.families} {h.families === 1 ? 'family' : 'families'}</div>
                  {cap > 0 && <div style={{ fontSize: 13, marginTop: 4, fontWeight: 600, color: h.people >= cap ? '#b23838' : 'var(--ok, #2f7d5b)' }}>{h.people >= cap ? `Full (${cap} seats)` : `${cap - h.people} of ${cap} seats left`}</div>}
                  {!combinedMode && !cap && <div style={{ fontSize: 12.5, marginTop: 4, color: 'var(--ink-soft)' }}>No seat limit set</div>}
                  {h.waiting > 0 && <div style={{ fontSize: 13, marginTop: 4, color: '#8a5a00' }}>{h.waiting} more on the waitlist ({h.waitingFamilies} {h.waitingFamilies === 1 ? 'family' : 'families'})</div>}
                </div>
              )
            })}
          </div>
        )}
        {(headcount.length > 1 || combinedMode) && (
          <p style={{ fontSize: 13.5, margin: '12px 0 0' }}>
            <strong>All shows: {totalPeople} {totalPeople === 1 ? 'person' : 'people'} coming.</strong>
            {combinedMode && combinedCap > 0 && <span style={{ color: totalPeople >= combinedCap ? '#b23838' : 'var(--ok, #2f7d5b)', fontWeight: 600 }}> {totalPeople >= combinedCap ? `Full (${combinedCap} seats for all shows together).` : `${combinedCap - totalPeople} of ${combinedCap} seats left for all shows together.`}</span>}
          </p>
        )}
      </div>
      <div className="toolbar">
        <input placeholder="Search parent or student…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={showFilter} onChange={(e) => setShowFilter(e.target.value)}>
          <option value="">All shows</option>
          {shows.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="confirmed">Confirmed only</option>
          <option value="waitlist">Waitlist only</option>
        </select>
        <EmailGroupButton emails={emails} label="confirmed families in this view" />
        <button className="btn ghost small" onClick={printDoorList}>Print door list</button>
        {issueTickets && <button className="btn ghost small" onClick={() => printTickets(rows.filter((r) => !showFilter || r.show_id === showFilter))}>Print tickets</button>}
        <button className="btn ghost small" onClick={openReminder}>Email a reminder</button>
        <button className="btn small" onClick={() => { setEditErr(''); setEditRes({ show_id: showFilter || (shows.length === 1 ? shows[0].id : ''), parent_name: '', student_name: '', email: '', phone: '', ticket_count: 1, status: 'confirmed' }) }}>Add reservation</button>
        <button className="btn ghost small" onClick={downloadReservations}>Download list</button>
        <button className="btn danger small" onClick={clearAllReservations}>Clear all (new year)</button>
      </div>
      {editRes && (
        <Modal title={editRes.id ? 'Change reservation' : 'Add reservation'} onClose={() => setEditRes(null)} onSave={saveReservation} saving={editSaving}>
          {editErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{editErr}</div>}
          <div className="field">
            <label>Show</label>
            <select value={editRes.show_id || ''} onChange={(e) => setEditRes({ ...editRes, show_id: e.target.value })}>
              <option value="">Select a show…</option>
              {shows.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactive)'}</option>)}
            </select>
          </div>
          <div className="field row2">
            <Field label="Parent or guest name" value={editRes.parent_name || ''} onChange={(e) => setEditRes({ ...editRes, parent_name: e.target.value })} />
            <Field label="Dancer's name (optional)" value={editRes.student_name || ''} onChange={(e) => setEditRes({ ...editRes, student_name: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Email (optional)" type="email" value={editRes.email || ''} onChange={(e) => setEditRes({ ...editRes, email: e.target.value })} />
            <Field label="Phone (optional)" value={editRes.phone || ''} onChange={(e) => setEditRes({ ...editRes, phone: e.target.value })} />
          </div>
          <div className="field row2">
            <Field label="Tickets" type="number" min="1" max="50" value={editRes.ticket_count} onChange={(e) => setEditRes({ ...editRes, ticket_count: e.target.value })} />
            <div className="field">
              <label>Status</label>
              <select value={editRes.status} onChange={(e) => setEditRes({ ...editRes, status: e.target.value })}>
                <option value="confirmed">Confirmed</option>
                <option value="waitlist">Waitlist</option>
              </select>
            </div>
          </div>
          <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '4px 0 0' }}>Saving here does not send the family an email. The per-family ticket limit is not enforced for staff, so you can make an exception when you need to.</p>
        </Modal>
      )}
      {remind && (() => {
        const targets = reminderTargets(remind.showId)
        const total = targets.reduce((n, t) => n + t.emails.length, 0)
        const sample = targets[0]?.show || shows.find((s) => !remind.showId || s.id === remind.showId) || null
        const off = !emailSettings?.emails_enabled
        return (
          <Modal title="Email a reminder" onClose={() => setRemind(null)} onSave={sendReminder} saving={remind.sending} saveLabel={off ? 'Send reminder (emails are off)' : `Send to ${total} address${total === 1 ? '' : 'es'}`}>
            {off && <div style={{ background: '#fdf9f0', border: '1px solid #e8cf9f', color: '#a3741f', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>Recital emails are switched off, so nothing will go to families. You can still send a test to yourself. Turn emails on from the Settings &amp; Release tab when you are ready.</div>}
            <div className="field">
              <label>Who gets it</label>
              <select value={remind.showId} onChange={(e) => setRemind({ ...remind, showId: e.target.value, ...reminderWording(e.target.value), note: '' })}>
                {shows.map((s) => <option key={s.id} value={s.id}>{s.name} ({confirmedEmailsFor(s.id).length})</option>)}
              </select>
            </div>
            <p style={{ fontSize: 12.5, color: 'var(--ink-soft)', margin: '-4px 0 10px' }}>Confirmed reservations only, not the waitlist. One show at a time, starting from that show's reminder wording. Send it again for the other show. Families never see each other's addresses.</p>
            <Field label="Subject" value={remind.subject} onChange={(e) => setRemind({ ...remind, subject: e.target.value })} />
            <Field label="Message" textarea rows={8} value={remind.body} onChange={(e) => setRemind({ ...remind, body: e.target.value })} />
            <p style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.04em', color: 'var(--brass-dark, #a3741f)', fontWeight: 600, margin: '10px 0 4px' }}>Preview{sample ? `: ${sample.name}` : ''}</p>
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '10px 12px', fontSize: 13.5, whiteSpace: 'pre-wrap', background: 'var(--paper, #fafafa)' }}><strong>{fillShowPlaceholders(remind.subject, sample)}</strong>{'\n\n'}{fillShowPlaceholders(remind.body, sample)}</div>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginTop: 12 }}>
              <button type="button" className="btn ghost small" onClick={sendReminderTest} disabled={remind.sending}>Send a test to me</button>
              {remind.note && <span style={{ fontSize: 13, color: remind.note.includes('✓') && !remind.note.includes('Could not') ? 'var(--ok, #2f7d5b)' : '#b23838', fontWeight: 500 }}>{remind.note}</span>}
            </div>
          </Modal>
        )
      })()}
      <p style={{ fontSize: 13, color: 'var(--ink-soft)', marginBottom: 10 }}>{filtered.length} reservation{filtered.length === 1 ? '' : 's'} shown · {totalConfirmedTickets} confirmed {unitWord}{totalConfirmedTickets === 1 ? '' : 's'}</p>
      {filtered.length === 0 ? (
        <div className="card"><div className="empty"><h3>No reservations yet</h3></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Parent</th><th>Student</th><th>Show</th><th>Tickets</th><th>Status</th><th>Contact</th><th>Phase</th><th></th></tr></thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td data-label="Parent">{r.parent_name}</td>
                <td data-label="Student">{r.student_name || '—'}</td>
                <td data-label="Show">{r.recital_shows?.name || '—'}</td>
                <td data-label="Tickets">{r.ticket_count}</td>
                <td data-label="Status"><span className={`pill ${r.status === 'confirmed' ? 'enrolled' : 'waitlist'}`}>{r.status}</span></td>
                <td data-label="Contact">{r.email}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{r.phone}</span>{r.confirmation_sent_at && <><br /><span style={{ color: 'var(--ok, #2f7d5b)', fontSize: 12 }}>Confirmation emailed</span></>}</td>
                <td data-label="Phase">{r.phase}</td>
                <td><div className="row-actions">
                  <button className="btn ghost small" onClick={() => { setEditErr(''); setEditRes({ ...r }) }}>Edit</button>
                  {r.status === 'confirmed' && issueTickets && <button className="btn ghost small" onClick={() => printTickets([r])}>Ticket</button>}
                  {r.status === 'waitlist' && <button className="btn ghost small" disabled={busyId === r.id} onClick={() => promote(r)}>Promote to confirmed</button>}
                  <button className="btn danger small" onClick={() => remove(r.id)}>Remove</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </>
  )
}

function PrivacySettings() {
  const [s, setS] = useState(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState('')
  const [loadErr, setLoadErr] = useState('')
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.from('privacy_settings').select('*').eq('id', 1).single()
      if (error) {
        console.error('PrivacySettings: load failed —', error)
        setLoadErr(error.message)
        return
      }
      setS(data)
    })()
  }, [])
  async function save() {
    setSaving(true)
    const { error } = await supabase.from('privacy_settings').update(s).eq('id', 1)
    setSaving(false)
    if (error) {
      console.error('PrivacySettings: save failed —', error)
      setSaved(`Could not save: ${error.message}`)
      return
    }
    setSaved('Saved ✓'); setTimeout(() => setSaved((n) => n === 'Saved ✓' ? '' : n), 2000)
  }
  function toggle(key) { setS({ ...s, [key]: !s[key] }) }
  if (loadErr) return <div className="card card-pad" style={{ color: '#b23838' }}>Could not load privacy settings: {loadErr}. Refresh to try again — these settings are unchanged, not lost.</div>
  if (!s) return <div className="loading">Loading…</div>
  const ROWS = [
    ['hide_student_pictures', 'Hide student pictures', 'Student photos never appear on printed rosters or shared views, even to other staff without direct access.'],
    ['hide_parent_phone', 'Hide parent phone number', 'Hides phone numbers on printed rosters (still visible on the Families screen).'],
    ['show_emergency_contact', 'Show emergency contact info', 'Include emergency contact name/phone on printed rosters.'],
    ['show_medical_info', 'Show medical info on rosters', 'Include each student\'s medical/allergy notes on printed rosters. Off by default — most classes don\'t need this printed.'],
    ['hide_student_ages', 'Hide student ages', 'Hides age from printed rosters and class lists.'],
    ['hide_waitlist', 'Hide waitlisted students', 'Leaves the waitlist off printed class rosters. Waitlisted students still show on screen in Enrollments.'],
    ['show_teacher_names', 'Show teacher names', 'Show the assigned teacher at the top of each printed roster.'],
  ]
  return (
    <>
      <div className="page-head"><div><h1>Privacy Settings</h1><p>Controls what appears on printed rosters and shared views across the whole studio. This does not affect what staff can see on screen, only what gets shown on exports and printouts.</p></div></div>
      <div className="card card-pad" style={{ maxWidth: 640 }}>
        {ROWS.map(([key, label, help]) => (
          <label key={key} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 0', borderBottom: '1px solid var(--line)', cursor: 'pointer' }}>
            <input type="checkbox" checked={!!s[key]} onChange={() => toggle(key)} style={{ marginTop: 3 }} />
            <span>
              <span style={{ fontWeight: 500 }}>{label}</span>
              <br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{help}</span>
            </span>
          </label>
        ))}
        <div style={{ marginTop: 18, display: 'flex', gap: 12, alignItems: 'center' }}>
          <button className="btn" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
          {saved && <span style={{ color: saved.startsWith('Could not') ? '#b23838' : 'var(--ok)', fontSize: 14, fontWeight: 500 }}>{saved}</span>}
        </div>
      </div>
    </>
  )
}

const VOLUNTEER_ROLES = ['Studio Opener', 'Studio Closer', 'Class Helper', 'Assistant']
const BLANK_VOLUNTEER = { name: '', email: '', phone: '', roles: [], active: true, notes: '' }

function Volunteers() {
  const [tab, setTab] = useState('inquiries')
  const [inquiries, setInquiries] = useState(null)
  const [roster, setRoster] = useState(null)
  const [statusFilter, setStatusFilter] = useState('active')
  const [roleFilter, setRoleFilter] = useState('')
  const rosterSort = useSort('name')
  const [edit, setEdit] = useState(null)
  const [saving, setSaving] = useState(false)
  const [assigning, setAssigning] = useState(null) // an inquiry being turned into a roster entry
  const [assignRoles, setAssignRoles] = useState([])
  const [assignBusy, setAssignBusy] = useState(false)

  const loadInquiries = useCallback(async () => {
    const { data } = await supabase.from('volunteer_inquiries').select('*').eq('processed', false).order('submitted_date', { ascending: false })
    setInquiries(data || [])
  }, [])
  const loadRoster = useCallback(async () => {
    const { data } = await supabase.from('volunteers').select('*').order('name')
    setRoster(data || [])
  }, [])
  useEffect(() => { loadInquiries(); loadRoster() }, [loadInquiries, loadRoster])

  async function dismissInquiry(id) {
    const { error } = await supabase.from('volunteer_inquiries').update({ processed: true }).eq('id', id)
    if (error) { console.error('Volunteers: dismissInquiry failed —', error); alert(`Could not dismiss: ${error.message}`); return }
    loadInquiries()
  }

  function toggleAssignRole(role) {
    setAssignRoles((r) => r.includes(role) ? r.filter((x) => x !== role) : [...r, role])
  }
  const [assignErr, setAssignErr] = useState('')
  async function confirmAssign() {
    setAssignBusy(true); setAssignErr('')
    const { error: rosterErr } = await supabase.from('volunteers').insert({
      name: assigning.name, email: assigning.email, phone: assigning.phone,
      roles: assignRoles, active: true, notes: assigning.message || null,
    })
    if (rosterErr) {
      console.error('Volunteers: add to roster failed —', rosterErr)
      setAssignErr(`Couldn't add to roster: ${rosterErr.message}`)
      setAssignBusy(false)
      return // inquiry is NOT marked processed — nothing is lost, modal stays open
    }
    // Only dismiss the inquiry once the roster entry is confirmed to exist —
    // this is the fix for the disappearing-inquiry bug: before, the inquiry
    // got marked processed regardless of whether the roster insert worked.
    const { error: dismissErr } = await supabase.from('volunteer_inquiries').update({ processed: true }).eq('id', assigning.id)
    if (dismissErr) console.error('Volunteers: dismissing inquiry after roster add failed —', dismissErr)
    setAssignBusy(false); setAssigning(null); setAssignRoles([]); loadInquiries(); loadRoster()
  }

  function toggleEditRole(role) {
    setEdit((e) => ({ ...e, roles: e.roles.includes(role) ? e.roles.filter((x) => x !== role) : [...e.roles, role] }))
  }
  const [rosterSaveErr, setRosterSaveErr] = useState('')
  async function save() {
    setSaving(true); setRosterSaveErr('')
    const payload = { name: edit.name, email: edit.email || null, phone: edit.phone || null, roles: edit.roles, active: edit.active, notes: edit.notes || null }
    const { error } = edit.id
      ? await supabase.from('volunteers').update(payload).eq('id', edit.id)
      : await supabase.from('volunteers').insert(payload)
    setSaving(false)
    if (error) { console.error('Volunteers: save failed —', error); setRosterSaveErr(`Could not save: ${error.message}`); return }
    setEdit(null); loadRoster()
  }
  async function toggleActive(v) {
    const { error } = await supabase.from('volunteers').update({ active: !v.active }).eq('id', v.id)
    if (error) { console.error('Volunteers: toggleActive failed —', error); alert(`Could not update: ${error.message}`); return }
    loadRoster()
  }
  async function remove(id) {
    if (!confirm('Delete this volunteer from the roster? To keep them on file, use Set inactive instead.')) return
    const { error } = await supabase.from('volunteers').delete().eq('id', id)
    if (error) { console.error('Volunteers: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    loadRoster()
  }

  if (inquiries === null || roster === null) return <div className="loading">Loading…</div>

  const filteredRoster = applySort(
    roster
      .filter((v) => statusFilter === 'all' ? true : v.active === (statusFilter === 'active'))
      .filter((v) => roleFilter ? (v.roles || []).includes(roleFilter) : true),
    rosterSort,
    {
      name: (v) => (v.name || '').toLowerCase(),
      roles: (v) => (v.roles || []).join(', ').toLowerCase(),
      contact: (v) => (v.email || v.phone || '').toLowerCase(),
      status: (v) => v.active ? 0 : 1,
    }
  )
  const rosterEmails = filteredRoster.map((v) => v.email).filter(Boolean)

  return (
    <>
      <div className="page-head"><div><h1>Volunteers</h1><p>Inquiries from the website, and the confirmed roster once someone's been given an assignment.</p></div></div>
      <div className="view-toggle" style={{ justifyContent: 'flex-start', marginBottom: 20 }}>
        <button className={tab === 'inquiries' ? 'active' : ''} onClick={() => setTab('inquiries')}>Inquiries{inquiries.length > 0 ? ` (${inquiries.length})` : ''}</button>
        <button className={tab === 'roster' ? 'active' : ''} onClick={() => setTab('roster')}>Active/Inactive Roster</button>
      </div>

      {tab === 'inquiries' && (
        inquiries.length === 0 ? (
          <div className="card"><div className="empty"><h3>No new inquiries</h3><p>Volunteer offers from the website show up here.</p></div></div>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>Name</th><th>Contact</th><th>How they'd help</th><th>When</th><th></th></tr></thead>
            <tbody>{inquiries.map((v) => (
              <tr key={v.id}>
                <td data-label="Name"><strong>{v.name}</strong></td>
                <td data-label="Contact">{v.email || '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{v.phone}</span></td>
                <td data-label="How they'd help">{v.message || '—'}</td>
                <td data-label="When">{new Date(v.submitted_date).toLocaleDateString()}</td>
                <td><div className="row-actions">
                  <button className="btn small" onClick={() => { setAssigning(v); setAssignRoles([]) }}>Add to roster</button>
                  <button className="btn ghost small" onClick={() => dismissInquiry(v.id)}>Dismiss</button>
                </div></td>
              </tr>
            ))}</tbody>
          </table></div>
        )
      )}

      {tab === 'roster' && (
        <>
          <div className="page-head" style={{ marginBottom: 12 }}>
            <div />
            <button className="btn" onClick={() => setEdit({ ...BLANK_VOLUNTEER })}>Add volunteer</button>
          </div>
          <div className="toolbar">
            <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="active">Active only</option>
              <option value="inactive">Inactive only</option>
              <option value="all">All</option>
            </select>
            <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
              <option value="">All roles</option>
              {VOLUNTEER_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
            <div className="spacer" />
            <EmailGroupButton emails={rosterEmails} label="volunteers" />
          </div>
          {filteredRoster.length === 0 ? (
            <div className="card"><div className="empty"><h3>No volunteers here yet</h3><p>Add one manually, or move an inquiry over from the Inquiries tab.</p></div></div>
          ) : (
            <div className="table-wrap"><table>
              <thead><tr><SortTh label="Name" sortKey="name" sort={rosterSort} /><SortTh label="Roles" sortKey="roles" sort={rosterSort} /><SortTh label="Contact" sortKey="contact" sort={rosterSort} /><SortTh label="Status" sortKey="status" sort={rosterSort} /><th></th></tr></thead>
              <tbody>{filteredRoster.map((v) => (
                <tr key={v.id}>
                  <td data-label="Name"><strong>{v.name}</strong></td>
                  <td data-label="Roles" style={{ fontSize: 13 }}>{(v.roles || []).join(', ') || '—'}</td>
                  <td data-label="Contact">{v.email || '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{v.phone}</span></td>
                  <td data-label="Status"><span className={`pill ${v.active ? 'enrolled' : 'inactive'}`}>{v.active ? 'Active' : 'Inactive'}</span></td>
                  <td><div className="row-actions">
                    <button className="btn ghost small" onClick={() => setEdit({ ...v, roles: v.roles || [] })}>Edit</button>
                    <button className="btn ghost small" onClick={() => toggleActive(v)}>{v.active ? 'Set inactive' : 'Set active'}</button>
                    <button className="btn danger small" onClick={() => remove(v.id)}>Delete</button>
                  </div></td>
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </>
      )}

      {assigning && (
        <Modal title="Add to roster" onClose={() => { setAssigning(null); setAssignErr('') }} onSave={confirmAssign} saving={assignBusy} saveLabel="Add to roster">
          {assignErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 12 }}>{assignErr}</div>}
          <p style={{ fontSize: 14, color: 'var(--ink-soft)' }}>Adding <strong>{assigning.name}</strong> to the active volunteer roster. Pick their role(s):</p>
          {VOLUNTEER_ROLES.map((r) => (
            <label key={r} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 0', cursor: 'pointer' }}>
              <input type="checkbox" checked={assignRoles.includes(r)} onChange={() => toggleAssignRole(r)} />
              <span>{r}</span>
            </label>
          ))}
        </Modal>
      )}

      {edit && (
        <Modal title={edit.id ? 'Edit volunteer' : 'Add volunteer'} onClose={() => { setEdit(null); setRosterSaveErr('') }} onSave={save} saving={saving}>
          {rosterSaveErr && <div style={{ background: '#fdecec', border: '1px solid #f3c9c9', color: '#b23838', padding: '10px 12px', borderRadius: 8, fontSize: 13.5, marginBottom: 14 }}>{rosterSaveErr}</div>}
          <Field label="Name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          <div className="field row2">
            <Field label="Email" value={edit.email || ''} onChange={(e) => setEdit({ ...edit, email: e.target.value })} />
            <Field label="Phone" value={edit.phone || ''} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} />
          </div>
          <p style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Roles:</p>
          {VOLUNTEER_ROLES.map((r) => (
            <label key={r} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '6px 0', cursor: 'pointer' }}>
              <input type="checkbox" checked={edit.roles.includes(r)} onChange={() => toggleEditRole(r)} />
              <span>{r}</span>
            </label>
          ))}
          <label className="check" style={{ marginTop: 10 }}>
            <input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />
            <span>Active</span>
          </label>
          <Field label="Notes" textarea value={edit.notes || ''} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} />
        </Modal>
      )}
    </>
  )
}

function InterestList() {
  const [rows, setRows] = useState(null)
  const load = useCallback(async () => {
    const { data } = await supabase.from('contact_interest').select('*').order('created_at', { ascending: false })
    setRows(data || [])
  }, [])
  useEffect(() => { load() }, [load])
  async function remove(id) {
    if (!confirm('Remove this person from the interest list?')) return
    const { error } = await supabase.from('contact_interest').delete().eq('id', id)
    if (error) { console.error('InterestList: remove failed —', error); alert(`Could not delete: ${error.message}`); return }
    load()
  }
  if (!rows) return <div className="loading">Loading…</div>
  const emails = rows.map((r) => r.email).filter(Boolean)
  return (
    <>
      <div className="page-head"><div><h1>Interest List</h1><p>People who aren't enrolling right now but want to hear when new classes open up — from the "Just have questions?" link on the website.</p></div></div>
      <div className="toolbar">
        <EmailGroupButton emails={emails} label="the interest list" />
      </div>
      {rows.length === 0 ? (
        <div className="card"><div className="empty"><h3>No one on the list yet</h3><p>Signups from the website's "Just have questions?" link show up here.</p></div></div>
      ) : (
        <div className="table-wrap"><table>
          <thead><tr><th>Name</th><th>Contact</th><th>Message</th><th>When</th><th></th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.id}>
              <td data-label="Name"><strong>{r.name}</strong></td>
              <td data-label="Contact">{r.email || '—'}<br /><span style={{ color: 'var(--ink-soft)', fontSize: 13 }}>{r.phone}</span></td>
              <td data-label="Message">{r.message || '—'}</td>
              <td data-label="When">{new Date(r.created_at).toLocaleDateString()}</td>
              <td><div className="row-actions"><button className="btn danger small" onClick={() => remove(r.id)}>Remove</button></div></td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </>
  )
}

const NAV = [
  { key: 'dashboard', label: 'Dashboard' }, // ungrouped, always pinned at top
  { key: 'enrollments', label: 'Enrollments', group: 'classes' },
  { key: 'attendance', label: 'Attendance', group: 'classes' },
  { key: 'my-classes', label: 'My Classes', group: 'classes' },
  { key: 'classes', label: 'Classes', group: 'classes' },
  { key: 'rooms', label: 'Rooms', group: 'classes' },
  { key: 'season', label: 'New Season', group: 'classes' },
  { key: 'students', label: 'Students', group: 'people' },
  { key: 'needs-class', label: 'Needs a Class', group: 'people' },
  { key: 'families', label: 'Families', group: 'people' },
  { key: 'teachers', label: 'Teachers', group: 'people' },
  { key: 'volunteers', label: 'Volunteers', group: 'people' },
  { key: 'registrations', label: 'Registrations', group: 'registration' },
  { key: 'parent-meetings', label: 'Parent Meetings', group: 'registration' },
  { key: 'interest', label: 'Interest List', group: 'registration' },
  { key: 'recital', label: 'Tickets & Shows', group: 'recital' },
  { key: 'recital-page', label: 'Tickets Page', group: 'recital' },
  { key: 'recital-emails', label: 'Recital Emails', group: 'recital' },
  { key: 'photos', label: 'Photos', group: 'website' },
  { key: 'team', label: 'Our Team', group: 'website' },
  { key: 'testimonials', label: 'Testimonials', group: 'website' },
  { key: 'announcements', label: 'Announcements', group: 'website' },
  { key: 'policies', label: 'Policies & Forms', group: 'website' },
  { key: 'site-content', label: 'Site Content', group: 'website' },
  { key: 'teacher-access', label: 'Teacher Access', group: 'admin' },
  { key: 'privacy', label: 'Privacy Settings', group: 'admin' },
]

// Order here is the order groups render in the sidebar.
const NAV_GROUPS = [
  { key: 'classes', label: 'Classes & Rosters' },
  { key: 'recital', label: 'Recital' },
  { key: 'people', label: 'People' },
  { key: 'registration', label: 'Registration' },
  { key: 'website', label: 'Public Website' },
  { key: 'admin', label: 'Admin' },
]

// Hard safelist: no matter what Corrie checks in Teacher Access, a teacher
// login can NEVER see anything outside this list. This is enforced here in
// code, not just as a UI suggestion — it's the backstop if a bad value ever
// ends up in the database.
const TEACHER_MAX_GRANTABLE = ['attendance', 'my-classes', 'classes', 'enrollments', 'students', 'rooms', 'teachers', 'photos', 'team', 'testimonials', 'announcements', 'policies']

export default function App() {
  const [session, setSession] = useState(undefined)
  const [page, setPage] = useState('dashboard')
  // Which sidebar groups are expanded. Only the group containing the
  // current page starts open, so the sidebar opens simple and short —
  // that's the actual point of grouping these 20+ screens in the first
  // place. Switching pages (including via Dashboard's own quick links)
  // auto-expands that page's group so the active item is never hidden
  // behind a collapsed section.
  const [openGroups, setOpenGroups] = useState(() => {
    const initial = NAV.find((n) => n.key === 'dashboard')
    return new Set([initial?.group].filter(Boolean))
  })
  function goToPage(key) {
    const group = NAV.find((n) => n.key === key)?.group
    if (group) setOpenGroups((prev) => new Set(prev).add(group))
    setPage(key)
  }
  function toggleGroup(key) {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key); else next.add(key)
      return next
    })
  }
  const [newRegCount, setNewRegCount] = useState(0)
  const [isTeacher, setIsTeacher] = useState(false)
  const [myTeacherId, setMyTeacherId] = useState(null)
  const [allowedScreens, setAllowedScreens] = useState([])
  const [roleLoaded, setRoleLoaded] = useState(false)
  const [jumpClassId, setJumpClassId] = useState('')
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])
  useEffect(() => {
    if (!session) { setRoleLoaded(false); return }
    ;(async () => {
      const { data, error } = await supabase.from('staff_roles').select('role, teacher_id, allowed_screens').eq('user_id', session.user.id).maybeSingle()
      // FAIL CLOSED, not open. If this query errors, `data` is undefined —
      // which used to mean role !== 'teacher', so the app silently treated
      // a restricted teacher account as a FULL ADMIN with every screen
      // visible, including Families and Registrations that teachers are
      // specifically blocked from. This isn't hypothetical: this exact
      // table already hit an infinite-recursion RLS policy error once on
      // this project, and a transient network failure would do the same.
      // On error, assume the most restricted role instead of the least.
      if (error) {
        console.error('Could not load staff permissions — defaulting to the most restricted access. Refresh to retry.', error)
        setIsTeacher(true)
        setMyTeacherId(null)
        setAllowedScreens(['attendance'])
        setRoleLoaded(true)
        setPage('attendance')
        return
      }
      const teacher = data?.role === 'teacher'
      setIsTeacher(teacher)
      setMyTeacherId(data?.teacher_id || null)
      const granted = (data?.allowed_screens || ['attendance']).filter((k) => TEACHER_MAX_GRANTABLE.includes(k))
      setAllowedScreens(granted.length ? granted : ['attendance'])
      setRoleLoaded(true)
      if (teacher) setPage(granted.includes('attendance') ? 'attendance' : (granted[0] || 'attendance'))
    })()
  }, [session])
  const refreshRegCount = useCallback(async () => {
    if (isTeacher) return
    // Counts registrations since this browser last opened the Registrations
    // screen, not a fixed rolling window — so the badge actually clears when
    // you look at it, instead of just sitting there showing recent activity.
    // Falls back to 24 hours the very first time (nothing stored yet).
    const stored = localStorage.getItem('shine_registrations_last_viewed')
    const since = stored || new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const { count } = await supabase.from('registrations').select('id', { count: 'exact', head: true }).gt('submitted_date', since)
    setNewRegCount(count ?? 0)
  }, [isTeacher])
  useEffect(() => { if (session && roleLoaded) refreshRegCount() }, [session, page, roleLoaded, refreshRegCount])
  // Opening Registrations marks everything as seen right away — badge
  // clears instantly rather than waiting on the next poll.
  useEffect(() => {
    if (page === 'registrations') {
      localStorage.setItem('shine_registrations_last_viewed', new Date().toISOString())
      setNewRegCount(0)
    }
  }, [page])
  if (session === undefined) return <div className="loading">Loading…</div>
  if (!session) return <AuthScreen />
  if (!roleLoaded) return <div className="loading">Loading…</div>
  const visibleNav = isTeacher ? NAV.filter((n) => allowedScreens.includes(n.key)) : NAV.filter((n) => n.key !== 'my-classes')
  const safePage = isTeacher && !allowedScreens.includes(page) ? (allowedScreens[0] || 'attendance') : page
  const dashboardEntry = visibleNav.find((n) => n.key === 'dashboard')
  return (
    <div className="app">
      <nav className="sidebar">
        <div className="brand">Shine<small>{isTeacher ? 'Teacher' : 'Dance Studio'}</small></div>
        {/* Teachers only ever see a couple of screens (Attendance, My
            Classes) — grouping that would just add clicks for no benefit,
            so they keep the original flat list. Grouping is specifically
            for the admin view, which is the one that grew past 20 items. */}
        {isTeacher ? (
          visibleNav.map((n) => (
            <button key={n.key} className={`navlink ${safePage === n.key ? 'active' : ''}`} onClick={() => setPage(n.key)}>
              {n.label}
            </button>
          ))
        ) : (
          <>
            {dashboardEntry && (
              <button className={`navlink ${safePage === 'dashboard' ? 'active' : ''}`} onClick={() => goToPage('dashboard')}>{dashboardEntry.label}</button>
            )}
            {NAV_GROUPS.map((g) => {
              const items = visibleNav.filter((n) => n.group === g.key)
              if (!items.length) return null
              const isOpen = openGroups.has(g.key)
              return (
                <div key={g.key} className="nav-group">
                  <button className="nav-group-head" onClick={() => toggleGroup(g.key)}>
                    <span>{g.label}</span>
                    <span className={`nav-group-caret ${isOpen ? 'open' : ''}`}>▸</span>
                  </button>
                  {isOpen && items.map((n) => (
                    <button key={n.key} className={`navlink navlink-sub ${safePage === n.key ? 'active' : ''}`} onClick={() => goToPage(n.key)}>
                      {n.label}
                      {n.key === 'registrations' && newRegCount > 0 && <span className="badge">{newRegCount}</span>}
                    </button>
                  ))}
                </div>
              )
            })}
          </>
        )}
        <button className="navlink signout" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </nav>
      <main className="main">
        {safePage === 'dashboard' && !isTeacher && <Dashboard go={goToPage} />}
        {safePage === 'enrollments' && <Enrollments initialClassFilter={jumpClassId} onConsumeInitialFilter={() => setJumpClassId('')} />}
        {safePage === 'attendance' && <Attendance myTeacherId={isTeacher ? myTeacherId : null} />}
        {safePage === 'my-classes' && <MyClasses myTeacherId={myTeacherId} />}
        {safePage === 'classes' && <Classes onOpenRoster={(id) => { setJumpClassId(id); goToPage('enrollments') }} />}
        {safePage === 'students' && <Students />}
        {safePage === 'needs-class' && !isTeacher && <Students needsClassOnly />}
        {safePage === 'families' && !isTeacher && <Families />}
        {safePage === 'teachers' && <Teachers />}
        {safePage === 'photos' && <Photos />}
        {safePage === 'team' && <Team />}
        {safePage === 'testimonials' && <Testimonials />}
        {safePage === 'announcements' && <Announcements />}
        {safePage === 'policies' && <Policies />}
        {safePage === 'site-content' && !isTeacher && <SiteContent />}
        {safePage === 'privacy' && !isTeacher && <PrivacySettings />}
        {safePage === 'season' && !isTeacher && <SeasonRollover />}
        {safePage === 'recital' && !isTeacher && <RecitalTickets />}
        {safePage === 'recital-page' && !isTeacher && <RecitalPageScreen />}
        {safePage === 'recital-emails' && !isTeacher && <RecitalEmailsScreen />}
        {safePage === 'rooms' && <Rooms />}
        {safePage === 'registrations' && !isTeacher && <Registrations />}
        {safePage === 'parent-meetings' && !isTeacher && <ParentMeetings />}
        {safePage === 'volunteers' && !isTeacher && <Volunteers />}
        {safePage === 'interest' && !isTeacher && <InterestList />}
        {safePage === 'teacher-access' && !isTeacher && <TeacherAccess />}
      </main>
    </div>
  )
}
