const express = require('express');
const multer  = require('multer');
const db      = require('../db');
const mail    = require('../services/email');
const sms     = require('../services/sms');
const { requireAuth } = require('../middleware/auth');
const { deliverSigningLinks, pendingRecipients } = require('../services/delivery');
const { PDFDocument } = require('pdf-lib');

/* Joins uploaded PDFs into one, in the order given. A file that cannot be read
   is named in the error rather than silently dropped — a missing page in a
   signed document is not something to discover later. */
async function mergePdfs(uploads) {
  const out = await PDFDocument.create();
  for (const f of uploads) {
    let src;
    try {
      src = await PDFDocument.load(f.buffer);
    } catch (e) {
      throw new Error(`${f.originalname} could not be read`);
    }
    const pages = await out.copyPages(src, src.getPageIndices());
    pages.forEach((pg) => out.addPage(pg));
  }
  return Buffer.from(await out.save());
}
const {
  newSigningToken, hashToken, sha256, publicId, buildSignedPdf, groupEvents,
} = require('../services/esign');

const router = express.Router();

// Documents live in Postgres, so the upload is held in memory and written
// straight to the row. 15 MB keeps a signing request inside Resend's limits.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 12 },
});

function clientIp(req) {
  // trust proxy is set, so req.ip is the client rather than Railway's edge.
  return (req.ip || '').replace(/^::ffff:/, '');
}

function logEvent(envelopeId, event, req, extra = {}) {
  return db.query(
    `INSERT INTO envelope_events (envelope_id, recipient_id, event, actor, ip, user_agent, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [envelopeId, extra.recipientId || null, event, extra.actor || null,
     clientIp(req), (req.get('user-agent') || '').slice(0, 400),
     extra.detail ? JSON.stringify(extra.detail) : null]
  ).catch((e) => console.error('audit write failed:', e.message));
}

function baseUrl(req) {
  return process.env.APP_BASE_URL || `${req.protocol}://${req.get('host')}`;
}

const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || '').trim());
/* 'printed_name' is filled by the server from the name the signer types as
   their intent to sign. It is never asked of them and never editable, so a
   document can carry their name in plain type beside the drawn signature. */
const FIELD_TYPES = new Set(['signature', 'initials', 'date', 'checkbox', 'text', 'printed_name']);
const AUTO_TYPES = new Set(['printed_name']);
/* A text field holds a sentence or a paragraph as readily as a policy number,
   so there is no practical cap on what can be typed into one. This ceiling only
   bounds the request body; nothing that fits on a page comes near it. */
const MAX_FIELD_TEXT = 20000;

/* The recipient rules, in one place: creating a request and saving a draft
   have to agree about who counts as a recipient. Returns { recipients } or
   { error }. */
function parseRecipients(raw) {
  let list;
  try {
    list = typeof raw === 'string' ? JSON.parse(raw || '[]') : (raw || []);
  } catch {
    return { error: 'Recipients could not be read' };
  }
  const recipients = (list || [])
    .map((r, i) => ({
      name: String(r.name || '').trim(),
      email: String(r.email || '').trim().toLowerCase(),
      phone: sms.normalisePhone(r.phone) || null,
      // Kept only long enough to name the number back to whoever typed it, and
      // stripped below so the recipient shape stays what the inserts expect.
      typedPhone: String(r.phone || '').trim(),
      delivery: 'both',
      order: i + 1,
    }))
    .filter((r) => r.name && r.email);

  if (!recipients.length) return { error: 'At least one recipient is required' };
  const bad = recipients.find((r) => !validEmail(r.email));
  if (bad) return { error: `Not a valid email address: ${bad.email}` };
  const emails = recipients.map((r) => r.email);
  if (new Set(emails).size !== emails.length) {
    return { error: 'Each recipient must have a different email address' };
  }
  const noPhone = recipients.find((r) => !r.phone);
  if (noPhone) {
    return {
      error: noPhone.typedPhone
        ? `"${noPhone.typedPhone}" is not a usable mobile number for ${noPhone.name}`
        : `A mobile number is required for ${noPhone.name}`,
    };
  }
  recipients.forEach((r) => { delete r.typedPhone; });
  return { recipients };
}

function validateLayout(fields, recipientCount) {
  if (!Array.isArray(fields) || fields.length > 300) return false;
  return fields.every((f) => FIELD_TYPES.has(f.type) && Number.isInteger(Number(f.page)) && Number(f.page) > 0 &&
    Number.isInteger(Number(f.recipientIndex)) && Number(f.recipientIndex) >= 0 && Number(f.recipientIndex) < recipientCount &&
    ['x','y','w','h'].every((k) => Number.isFinite(Number(f[k])) && Number(f[k]) >= 0 && Number(f[k]) <= 1) &&
    Number(f.w) > 0 && Number(f.h) > 0 && Number(f.x) + Number(f.w) <= 1.001 && Number(f.y) + Number(f.h) <= 1.001);
}

/* ==========================================================================
   Agent-facing API
   ========================================================================== */

/* Configuration check for SMS. Reports which variables are present and whether
   RingCentral actually accepts them, without ever echoing a value back. */
router.get('/sms-status', requireAuth, async (req, res) => {
  const present = {
    RINGCENTRAL_CLIENT_ID:     !!process.env.RINGCENTRAL_CLIENT_ID,
    RINGCENTRAL_CLIENT_SECRET: !!process.env.RINGCENTRAL_CLIENT_SECRET,
    RINGCENTRAL_JWT:           !!process.env.RINGCENTRAL_JWT,
    RINGCENTRAL_FROM:          !!process.env.RINGCENTRAL_FROM,
  };
  const missing = Object.keys(present).filter((k) => !present[k]);
  if (missing.length) {
    return res.json({ success: false, configured: false, missing,
      error: `Not set: ${missing.join(', ')}` });
  }
  try {
    await sms.authCheck();

    // Signing in is not the same as being allowed to send from that number,
    // and the send-time 403 does not name the numbers that would work.
    const from = await sms.fromCheck();
    if (!from.ok) {
      let ext = null;
      try { ext = await sms.extensionInfo(); } catch {}
      return res.json({ success: false, configured: true, missing: [],
        error: from.why, extension: ext, numbers: from.numbers || [] });
    }

    const shape = sms.jwtShape();
    const notes = [];
    if (shape.tidied) notes.push('The stored JWT had stray quotes or line breaks, which were ignored. Worth tidying in Railway.');
    if (from.unchecked) notes.push(from.why);

    // Whose extension `~` resolves to is the thing worth seeing when a send is
    // refused, so it is reported even when nothing looks wrong.
    let extension = null;
    try { extension = await sms.extensionInfo(); } catch (e) { notes.push(`Could not read the extension (${e.message}).`); }

    res.json({
      success: true, configured: true, missing: [],
      from: process.env.RINGCENTRAL_FROM,
      server: process.env.RINGCENTRAL_SERVER || 'https://platform.ringcentral.com',
      extension,
      numbers: from.numbers || [],
      note: notes.length ? notes.join(' ') : undefined,
    });
  } catch (e) {
    res.json({ success: false, configured: true, missing: [], error: e.message });
  }
});

/* The same idea as /sms-status, for the other channel. Reports only derived
   facts — the from address, the domains on the account and their status —
   never the API key. */
router.get('/email-status', requireAuth, async (req, res) => {
  try {
    const out = await mail.status();
    res.json(out);
  } catch (e) {
    res.json({ ok: false, why: e.message });
  }
});

/* Whether the chasing is actually happening.
 *
 * The schedule, when it last ran and what it did, and what is queued for the
 * next pass. A background job with nothing to show for itself cannot be told
 * apart from one that is not running, which is the whole question. */
router.get('/reminders/status', requireAuth, async (req, res) => {
  try {
    const rem = require('../services/reminders');
    const { rows: runs } = await db.query(
      `SELECT job, ran_at, considered, sent, warned, skipped, error
         FROM job_runs WHERE job = 'agent_nudges' ORDER BY ran_at DESC LIMIT 20`);
    const { rows: last } = await db.query(
      `SELECT MAX(ran_at) AS at FROM job_runs WHERE job = 'agent_nudges'`);
    const { rows: did } = await db.query(
      `SELECT COALESCE(SUM(sent), 0)::int AS sent, COALESCE(SUM(warned), 0)::int AS warned
         FROM job_runs WHERE job = 'agent_nudges' AND ran_at > NOW() - INTERVAL '7 days'`);

    // What the next pass would pick up, worked out the same way the pass does.
    const due = await rem.dueAgentNudges();
    const { rows: waiting } = await db.query(
      `SELECT COUNT(*)::int AS n FROM envelopes
        WHERE status = 'sent' AND archived_at IS NULL
          AND COALESCE(sent_at, created_at) < NOW() - INTERVAL '2 days'`);
    const { rows: agents } = await db.query(
      `SELECT name, email, warning_count, warning_last_at FROM agents
        WHERE warning_count > 0 ORDER BY warning_count DESC, name`);

    res.json({ success: true,
      enabled: rem.nudgesEnabled(),
      schedule: { hours: rem.NUDGE_HOURS, timezone: rem.TZ, afterDays: rem.NUDGE_AFTER,
                  warnAtDays: rem.WARN_AT, warnEveryDays: rem.WARN_EVERY },
      hourNow: rem.localHour(),
      inWindowNow: rem.NUDGE_HOURS.indexOf(rem.localHour()) > -1,
      startedAt: rem.startedAt(),
      lastRunAt: last[0] && last[0].at,
      sentLast7Days: did[0].sent, warnedLast7Days: did[0].warned,
      unsignedOverTwoDays: waiting[0].n,
      dueNow: due.map((e) => ({
        id: e.id, title: e.title, agent: e.agent_name || e.agent_email,
        days: Math.floor(Number(e.age_days)),
        stage: Number(e.age_days) >= rem.WARN_AT ? 'warning' : 'reminder',
        nudges: e.agent_nudge_count, warnings: e.agent_warning_count })),
      runs, agents });
  } catch (e) {
    console.error('reminder status:', e);
    res.status(500).json({ error: e.message });
  }
});

/* A dry run: exactly what the next pass would send, without sending it. The
   point is to be able to answer the question today rather than at 9am. */
router.post('/reminders/preview', requireAuth, async (req, res) => {
  try {
    const rem = require('../services/reminders');
    const due = await rem.dueAgentNudges();
    const out = [];
    for (const e of due) {
      const { rows: who } = await db.query(
        `SELECT name FROM envelope_recipients
          WHERE envelope_id = $1 AND status <> 'signed' ORDER BY routing_order, id`, [e.id]);
      const days = Math.floor(Number(e.age_days));
      const stage = Number(e.age_days) >= rem.WARN_AT ? 'warning' : 'reminder';
      out.push({ id: e.id, title: e.title, days, stage,
        to: e.agent_email || e.agent_login_email || null,
        waitingOn: who.map((r) => r.name),
        subject: (stage === 'warning' ? 'Still unsigned after ' + days + ' days \u2014 ' : 'Unsigned: ') + e.title });
    }
    res.json({ success: true, wouldSend: out.length, messages: out, sent: false });
  } catch (e) {
    console.error('reminder preview:', e);
    res.status(500).json({ error: e.message });
  }
});

/* A document from the fortnight when saving was broken may be the only copy
   of a form that was never saved: the rebuild reads its original bytes to put
   the submission back. Releasing those would destroy the thing the rebuild
   needs, so anything still waiting to be rebuilt is left alone. Mirrors the
   window in routes/forms.js. */
const REBUILD_WINDOW = `NOT (
     e.created_at >= TIMESTAMPTZ '2026-12-01T22:30:00Z'
 AND e.created_at <  TIMESTAMPTZ '2026-12-18T20:00:00Z'
 AND NOT EXISTS (SELECT 1 FROM submissions s
                  WHERE s.form_data->>'rebuiltFromEnvelope' = e.public_id)
 AND COALESCE(NULLIF(btrim(e.source_submissions), ''), NULL) IS NULL)`;

/* What the signature side of the system is actually holding, and what could
   be given back. Counted with octet_length rather than a table size so it is
   the documents themselves, not the space Postgres has reserved. */
router.get('/storage', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT
         COUNT(*)::int AS envelopes,
         COUNT(*) FILTER (WHERE e.archived_at IS NOT NULL)::int AS archived,
         COALESCE(SUM(octet_length(e.file_bytes)), 0)::bigint   AS original_bytes,
         COALESCE(SUM(octet_length(e.signed_bytes)), 0)::bigint AS signed_bytes,
         COALESCE(SUM(octet_length(e.file_bytes))
           FILTER (WHERE e.status = 'completed' AND e.signed_bytes IS NOT NULL
                     AND ${REBUILD_WINDOW}), 0)::bigint AS reclaimable_originals
       FROM envelopes e`);
    const { rows: png } = await db.query(
      `SELECT COALESCE(SUM(octet_length(f.value_png)), 0)::bigint AS png_bytes,
              COALESCE(SUM(octet_length(f.value_png)) FILTER (WHERE e.status = 'completed'), 0)::bigint
                AS reclaimable_png
         FROM envelope_fields f JOIN envelopes e ON e.id = f.envelope_id
        WHERE f.value_png IS NOT NULL`);
    const { rows: forms } = await db.query(
      `SELECT COUNT(*)::int AS saved_forms,
              COALESCE(SUM(octet_length(pdf_bytes)), 0)::bigint AS form_bytes
         FROM submissions`);

    const s = rows[0], p = png[0], f = forms[0];
    const total = Number(s.original_bytes) + Number(s.signed_bytes) +
                  Number(p.png_bytes) + Number(f.form_bytes);
    const reclaimable = Number(s.reclaimable_originals) + Number(p.reclaimable_png);
    res.json({ success: true,
      envelopes: s.envelopes, archived: s.archived, savedForms: f.saved_forms,
      originalBytes: Number(s.original_bytes), signedBytes: Number(s.signed_bytes),
      signatureImageBytes: Number(p.png_bytes), savedFormBytes: Number(f.form_bytes),
      totalBytes: total, reclaimableBytes: reclaimable });
  } catch (e) {
    console.error('storage:', e);
    res.status(500).json({ error: e.message });
  }
});

/* Give back the working copies of every document that is finished: the file as
   uploaded and the signature images. The signed PDF and both hashes stay, so
   the record is untouched; what goes is the unsigned original and the ability
   to rebuild the signed PDF, neither of which is the record. */
router.post('/storage/reclaim', requireAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: before } = await client.query(
      `SELECT COALESCE(SUM(octet_length(e.file_bytes)), 0)::bigint AS b
         FROM envelopes e WHERE e.status = 'completed' AND e.file_bytes IS NOT NULL
           AND e.signed_bytes IS NOT NULL AND ${REBUILD_WINDOW}`);
    const { rows: pngBefore } = await client.query(
      `SELECT COALESCE(SUM(octet_length(f.value_png)), 0)::bigint AS b
         FROM envelope_fields f JOIN envelopes e ON e.id = f.envelope_id
        WHERE e.status = 'completed' AND f.value_png IS NOT NULL`);

    // Only where the signed PDF exists: without it there would be nothing left.
    const { rowCount: dropped } = await client.query(
      `UPDATE envelopes e SET file_bytes = NULL, original_dropped_at = NOW()
        WHERE e.status = 'completed' AND e.file_bytes IS NOT NULL
          AND e.signed_bytes IS NOT NULL AND ${REBUILD_WINDOW}`);
    await client.query(
      `UPDATE envelope_fields f SET value_png = NULL
         FROM envelopes e
        WHERE e.id = f.envelope_id AND e.status = 'completed' AND f.value_png IS NOT NULL`);
    await client.query('COMMIT');

    const freed = Number(before[0].b) + Number(pngBefore[0].b);
    console.log(`storage: reclaimed ${freed} bytes from ${dropped} finished documents`);
    res.json({ success: true, documents: dropped, freedBytes: freed });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('reclaim:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

/* active (the working list), archived (filed and put away), or all.
   The archive is paged rather than capped: it only grows, and a hundred rows
   of it is a slow page on a phone for no good reason. `archived=1` still
   means what it used to, so an older page asking for it keeps working. */
router.get('/envelopes', requireAuth, async (req, res) => {
  try {
    const view = ['active', 'archived', 'all'].indexOf(req.query.view) > -1
      ? req.query.view
      : (req.query.archived === '1' ? 'all' : 'active');
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    /* Searching looks everywhere unless a list was asked for by name: somebody
       hunting for a client wants the document, not an argument about which of
       two lists it is in. Each row says where it lives, so the answer is still
       clear once it is found. */
    const q = String(req.query.q || '').trim();
    const scope = q && !req.query.view ? 'all' : view;
    const { rows } = await db.query(
      `SELECT e.id, e.public_id, e.title, e.status, e.file_name, e.agent_name,
              e.created_at, e.sent_at, e.completed_at,
              e.hawksoft_at, e.hawksoft_by, e.archived_at, e.source_submissions,
              e.original_dropped_at,
              octet_length(e.file_bytes)   AS original_bytes,
              octet_length(e.signed_bytes) AS signed_bytes_len,
              COALESCE(json_agg(json_build_object(
                'name', r.name, 'email', r.email, 'status', r.status, 'order', r.routing_order,
                'signed_at', r.signed_at
              ) ORDER BY r.routing_order, r.id) FILTER (WHERE r.id IS NOT NULL), '[]') AS recipients,
              (SELECT detail FROM envelope_events ev
                WHERE ev.envelope_id = e.id AND ev.event = 'send_failed'
                ORDER BY ev.at DESC LIMIT 1) AS last_failure,
              e.reminders_enabled, e.reminder_count, e.reminder_last_at,
              (SELECT COUNT(*)::int FROM envelope_fields ef WHERE ef.envelope_id = e.id) AS field_count
         FROM envelopes e
         LEFT JOIN envelope_recipients r ON r.envelope_id = e.id
        WHERE ($1 = 'all' OR ($1 = 'archived') = (e.archived_at IS NOT NULL))
          AND ($4 = '' OR e.title ILIKE '%' || $4 || '%'
                       OR e.file_name ILIKE '%' || $4 || '%'
                       OR e.insured_name ILIKE '%' || $4 || '%'
                       OR e.policy_number ILIKE '%' || $4 || '%'
                       OR e.agent_name ILIKE '%' || $4 || '%'
                       OR EXISTS (SELECT 1 FROM envelope_recipients rr
                                   WHERE rr.envelope_id = e.id
                                     AND (rr.name ILIKE '%' || $4 || '%'
                                       OR rr.email ILIKE '%' || $4 || '%')))
        GROUP BY e.id
        ORDER BY COALESCE(e.archived_at, e.created_at) DESC
        LIMIT $2 OFFSET $3`,
      [scope, limit + 1, offset, q]
    );
    // One row past the page proves there is a next one without a second count.
    const more = rows.length > limit;
    if (more) rows.pop();
    res.json({ success: true, envelopes: rows, view: scope, q, offset, more });
  } catch (e) {
    console.error('list envelopes:', e);
    res.status(500).json({ error: e.message });
  }
});

/* Shared recipient directory. It is derived from real signature requests, so
   every person ever used by any agent is available without creating a second
   contact record that can drift out of date. The latest name and phone win. */
router.get('/recipients', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT email,
              (ARRAY_AGG(name ORDER BY used_at DESC))[1] AS name,
              (ARRAY_AGG(phone ORDER BY used_at DESC) FILTER (WHERE phone IS NOT NULL))[1] AS phone,
              COUNT(DISTINCT envelope_id)::int AS request_count,
              MAX(used_at) AS last_used_at
         FROM (
           SELECT LOWER(r.email) AS email, r.name, r.phone, r.envelope_id, e.created_at AS used_at
             FROM envelope_recipients r
             JOIN envelopes e ON e.id = r.envelope_id
            WHERE r.email IS NOT NULL AND r.email <> ''
         ) used_recipients
        GROUP BY email
        ORDER BY MAX(used_at) DESC, email
        LIMIT 500`
    );
    res.json({ success: true, recipients: rows });
  } catch (e) {
    console.error('list saved recipients:', e);
    res.status(500).json({ error: e.message });
  }
});

router.get('/envelopes/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, public_id, title, message, status, file_name, file_sha256,
              signed_sha256, agent_name, insured_name, policy_number, signing_order, policy_state,
              created_at, sent_at, completed_at,
              voided_at, void_reason
         FROM envelopes WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Envelope not found' });

    const [{ rows: recipients }, { rows: events }, { rows: fields }] = await Promise.all([
      db.query(`SELECT id, name, email, phone, delivery, status, routing_order, consent_at, viewed_at,
                       signed_at, signed_ip, decline_reason
                  FROM envelope_recipients WHERE envelope_id = $1
                 ORDER BY routing_order, id`, [req.params.id]),
      db.query(`SELECT event, actor, ip, recipient_id, detail, at FROM envelope_events
                 WHERE envelope_id = $1 ORDER BY at`, [req.params.id]),
      db.query(`SELECT id, recipient_id, page, x, y, w, h, type, label, required, value
                  FROM envelope_fields WHERE envelope_id = $1 ORDER BY page, y, x`, [req.params.id]),
    ]);
    // Placed fields are returned against the recipient's position in the list
    // above, which is the form the placement editor works in.
    const order = new Map(recipients.map((r, i) => [r.id, i]));
    res.json({
      success: true, envelope: rows[0], recipients,
      // Grouped the way the certificate groups them, so the History panel and
      // the finished document tell the same story.
      events: groupEvents(events),
      fields: fields.map((f) => ({ ...f, recipientIndex: order.has(f.recipient_id) ? order.get(f.recipient_id) : 0 })),
    });
  } catch (e) {
    console.error('get envelope:', e);
    res.status(500).json({ error: e.message });
  }
});

/* A filename that reads like the document rather than like a database row. */
/* What a copy of this document is called when it leaves the system.
 *
 * It used to be the name of whatever was uploaded, lightly sanitised. That
 * fails in two ways at once. A document merged from several uploads is stored
 * as "Foremost App.pdf + 1 more", which sanitises to
 * "SIGNED-Foremost_App.pdf___1_more" — a file whose name ends in "_more"
 * rather than ".pdf", which the operating system will not open. And even when
 * it did end in .pdf, it was named after a file somebody happened to pick off
 * their desktop, so a folder of signed documents could not be searched by
 * client or by policy.
 *
 * So the name is built rather than inherited: who it is about, which policy it
 * belongs to, then the document, and it always ends in exactly one .pdf. Each
 * part is dropped when it is not known, and if nothing at all is known it
 * falls back to the envelope's own id, which is at least unique.
 */
function pdfFileName(env, opts) {
  const signed = !!(opts && opts.signed);
  const e = env || {};
  // Accents are folded rather than stripped: a client called Ana Maria Avila
  // should not be filed as "Ana-Mar-a-vila". Everything else that is not a
  // letter, a digit or a dash becomes a dash, and a trailing one is trimmed so
  // the name never reads "...-.pdf".
  const clean = (v, max) => String(v == null ? '' : v)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\.pdf\b/gi, '')          // never ".pdf" anywhere but the end
    .replace(/[^A-Za-z0-9\s.-]+/g, ' ')
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, max || 48)
    .replace(/[-.]+$/, '');

  const insured = clean(e.insured_name, 48);
  const policy  = clean(e.policy_number, 32);
  let   title   = clean(e.title, 60);
  // No point saying the client's name twice. A form handed over from the rest
  // of the portal titles itself "Broker Fee Agreement - GUADALUPE AYALA", and
  // the name is already the first thing in the file name, so it comes out of
  // the title rather than being repeated in the middle of it.
  if (title && insured) {
    const esc = insured.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    title = title.replace(new RegExp('-?' + esc + '-?', 'ig'), '-')
                 .replace(/-{2,}/g, '-')
                 .replace(/^[-.]+|[-.]+$/g, '');
  }

  const base = [insured, policy, title].filter(Boolean).join('-')
      .slice(0, 90).replace(/[-.]+$/, '')
    || clean(e.file_name, 60)
    || ('document-' + (e.public_id || '')).replace(/-$/, '')
    || 'document';
  return base + (signed ? '-signed' : '') + '.pdf';
}

/* Sending a PDF out.
 *
 * A signed copy goes as an attachment, so the browser uses the name above
 * rather than guessing one from the URL. That guess is the other half of the
 * same bug: a PDF opened inline and then saved from the viewer is named after
 * the route it came from, so a file called "document" lands in the downloads
 * folder whatever the header said. The unsigned original stays inline, because
 * the app opens it to be read rather than to be kept.
 *
 * filename* carries the name as UTF-8 for anything that reads it; the plain
 * filename stays as the ASCII fallback for anything that does not.
 */
function sendPdf(res, bytes, name, asAttachment) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition',
    `${asAttachment ? 'attachment' : 'inline'}; filename="${name}"; ` +
    `filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(bytes);
}

/* Kept for the completion emails, which name the attachment the same way. */
/* Washington requires the broker fee to be disclosed and agreed in writing
   before it is charged. A WA policy going out for signature with a coverage
   form and no fee agreement is the case that rule exists for, so it is
   refused here as well as on the page: a check only the browser makes is a
   suggestion. Only the forms the portal built are counted; an uploaded PDF
   could be anything. A fee agreement signed earlier is waived explicitly, and
   the waiver is recorded against the envelope. */
function feeAgreementMissing(body) {
  const state = String(body.policyState || '').trim().toUpperCase();
  const kinds = String(body.formKinds || '').split(',').map((k) => k.trim()).filter(Boolean);
  const waived = body.feeAgreementWaived === '1' || body.feeAgreementWaived === true;
  return state === 'WA' && kinds.includes('coverage') && !kinds.includes('fee') && !waived;
}

function signedFileName(env) {
  return typeof env === 'string'
    ? pdfFileName({ title: env }, { signed: true })
    : pdfFileName(env, { signed: true });
}

router.post('/envelopes', requireAuth, upload.array('document', 12), async (req, res) => {
  try {
    const uploads = req.files || [];
    if (!uploads.length) return res.status(400).json({ error: 'No document uploaded' });
    const notPdf = uploads.find((f) => f.mimetype !== 'application/pdf');
    if (notPdf) {
      return res.status(400).json({ error: `Only PDF documents can be sent for signature: ${notPdf.originalname}` });
    }

    // Several files become one document, joined in the order the sender put
    // them in. Everything downstream — placed field coordinates, the signing
    // page, the stamped copy, the certificate — then deals with a single PDF
    // and one run of page numbers, exactly as before.
    let merged;
    try {
      merged = uploads.length === 1 ? uploads[0].buffer : await mergePdfs(uploads);
    } catch (e) {
      return res.status(400).json({ error: `Those PDFs could not be combined: ${e.message}` });
    }
    if (merged.length > 15 * 1024 * 1024) {
      return res.status(400).json({ error: 'The combined document is larger than 15 MB' });
    }

    const fileName = uploads.length === 1
      ? uploads[0].originalname
      : `${uploads[0].originalname} + ${uploads.length - 1} more`;

    const title = (req.body.title || uploads[0].originalname || 'Document').trim();
    let recipients;
    try {
      recipients = JSON.parse(req.body.recipients || '[]');
    } catch {
      return res.status(400).json({ error: 'Recipients could not be read' });
    }
    if (feeAgreementMissing(req.body)) {
      return res.status(400).json({
        error: 'A Washington policy has to go out with its broker fee agreement. ' +
               'Add one from the Fee Agreement tab, or mark that the client has already signed one.' });
    }
    const parsedRcpts = parseRecipients(recipients);
    if (parsedRcpts.error) return res.status(400).json({ error: parsedRcpts.error });
    recipients = parsedRcpts.recipients;
    const emails = recipients.map((r) => r.email);
    let fields = [];
    try { fields = JSON.parse(req.body.fields || '[]') || []; } catch {
      return res.status(400).json({ error: 'Signing fields could not be read' });
    }
    if (!validateLayout(fields, recipients.length)) {
      return res.status(400).json({ error: 'One or more signing fields are outside the document or assigned to an invalid recipient.' });
    }
    const missingSignature = recipients.findIndex((_, i) =>
      !fields.some((f) => Number(f.recipientIndex) === i && f.type === 'signature')
    );
    if (missingSignature !== -1) {
      return res.status(400).json({
        error: `Place at least one signature field for ${recipients[missingSignature].name}`,
      });
    }
    const language = req.body.language === 'es' ? 'es' : 'en';

    const { rows } = await db.query(
      `INSERT INTO envelopes (public_id, agent_id, agent_name, agent_email, title, message,
                              insured_name, policy_number, signing_order,
                              policy_state, form_kinds, source_submissions,
                              file_name, file_mime, file_bytes, file_sha256, language, reminders_enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,TRUE) RETURNING id, public_id`,
      [publicId(), req.session.agentId, req.session.agentName, req.session.email,
       title, (req.body.message || '').trim() || null,
       (req.body.insuredName || '').trim().slice(0, 120) || null,
       (req.body.policyNumber || '').trim().slice(0, 60) || null,
       // Only ever parallel with more than one recipient to be parallel with.
       (req.body.signAtOnce && recipients.length > 1) ? 'parallel' : 'sequential',
       String(req.body.policyState || '').trim().toUpperCase().slice(0, 2) || null,
       String(req.body.formKinds || '').trim().slice(0, 120) || null,
       // Digits and commas only: this list decides what gets deleted later.
       (String(req.body.sourceSubmissions || '').match(/\d+/g) || []).join(',') || null,
       fileName, 'application/pdf', merged, sha256(merged), language]
    );
    const envelope = rows[0];

    // The raw token is returned to the caller only for the link; the row keeps
    // the hash alone.
    const issued = [];
    for (const r of recipients) {
      const token = newSigningToken();
      const { rows: rr } = await db.query(
        `INSERT INTO envelope_recipients (envelope_id, name, email, phone, delivery, routing_order, token_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [envelope.id, r.name, r.email, r.phone, r.delivery, r.order, hashToken(token)]
      );
      issued.push({ ...r, id: rr[0].id, token });
    }

    // Placed fields, if the sender used the placement editor. Each references a
    // recipient by index into the list above.
    const TYPES = FIELD_TYPES;
    let placedCount = 0;
    for (const f of fields) {
      const ri = Number(f.recipientIndex);
      const target = issued[ri];
      if (!target) continue;                       // unassigned field is dropped
      if (!TYPES.has(f.type)) continue;
      const num = (v) => Math.min(1, Math.max(0, Number(v) || 0));
      const page = Math.max(1, parseInt(f.page, 10) || 1);
      // A value supplied here was typed by the agent while placing the field.
      // It is stored as already filled, so it prints with everything else and
      // is not demanded of the signer.
      const preset = f.type === 'text' ? String(f.value || '').trim().slice(0, MAX_FIELD_TEXT) : '';
      await db.query(
        `INSERT INTO envelope_fields (envelope_id, recipient_id, page, x, y, w, h, type, label, required, value, filled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [envelope.id, target.id, page, num(f.x), num(f.y), num(f.w), num(f.h),
         f.type, (f.label || '').slice(0, 80) || null,
         (preset || AUTO_TYPES.has(f.type)) ? false : f.required !== false,
         preset || null, preset ? new Date() : null]
      );
      placedCount++;
    }

    await logEvent(envelope.id, 'created', req, {
      actor: req.session.agentName,
      detail: { title, recipients: emails, sha256: sha256(merged), fields: placedCount,
                sources: uploads.map((f) => f.originalname) },
    });

    // Saying a fee agreement was already signed is a statement about this
    // policy, so it belongs in the envelope's own record rather than only in
    // the sender's memory.
    const state = String(req.body.policyState || '').trim().toUpperCase();
    const kinds = String(req.body.formKinds || '');
    if (state === 'WA' && kinds.includes('coverage') && !kinds.includes('fee')) {
      await logEvent(envelope.id, 'fee_agreement_waived', req, {
        actor: req.session.agentName,
        detail: { policyState: state, reason: 'already signed for this policy' },
      });
    }

    res.json({ success: true, envelopeId: envelope.id, publicId: envelope.public_id,
               recipients: issued.map(({ token, ...r }) => r) , tokens: issued.map(i => ({ email: i.email, token: i.token })) });
  } catch (e) {
    console.error('create envelope:', e);
    res.status(500).json({ error: e.message });
  }
});

/* Replaces the recipients and placed fields on a draft.
 *
 * Saving from the placement step leaves an envelope that has not gone anywhere:
 * the document is stored, the fields are stored, and the agent can come back to
 * it. Only a draft may be written to — once a document is out for signature its
 * fields are what the signers are being asked to fill, and changing those under
 * them is what Recall is for.
 *
 * Recipients are replaced rather than patched, so their ids change; the fields
 * are rewritten against the new ids in the same pass. Both happen in one
 * transaction, because a draft with recipients and no fields — or the reverse —
 * is not a state worth being able to reach.
 */
router.put('/envelopes/:id/draft', requireAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { rows } = await client.query(`SELECT id, status FROM envelopes WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Envelope not found' });
    if (rows[0].status !== 'draft') {
      return res.status(409).json({ error: 'Only a draft can be edited. Recall the request first to change a document that has been sent.' });
    }

    const parsed = parseRecipients(req.body.recipients);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    const recipients = parsed.recipients;

    let fields = [];
    try { fields = JSON.parse(req.body.fields || '[]') || []; } catch { fields = []; }

    const title = String(req.body.title || '').trim();
    // Blank clears these rather than keeping a stale value: the agent may have
    // deleted what was there, and the signed PDF is named from them.
    const insured = String(req.body.insuredName || '').trim().slice(0, 120) || null;
    const policy  = String(req.body.policyNumber || '').trim().slice(0, 60) || null;

    await client.query('BEGIN');
    if (title) await client.query(`UPDATE envelopes SET title = $2 WHERE id = $1`, [req.params.id, title]);
    await client.query(
      `UPDATE envelopes SET insured_name = $2, policy_number = $3, signing_order = $4,
                            policy_state = $5 WHERE id = $1`,
      [req.params.id, insured, policy,
       (req.body.signAtOnce && recipients.length > 1) ? 'parallel' : 'sequential',
       String(req.body.policyState || '').trim().toUpperCase().slice(0, 2) || null]);
    // Deleting the recipients cascades their fields, so both are rebuilt here.
    await client.query(`DELETE FROM envelope_recipients WHERE envelope_id = $1`, [req.params.id]);

    const issued = [];
    for (const r of recipients) {
      const token = newSigningToken();
      const { rows: rr } = await client.query(
        `INSERT INTO envelope_recipients (envelope_id, name, email, phone, delivery, routing_order, token_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [req.params.id, r.name, r.email, r.phone, r.delivery, r.order, hashToken(token)]);
      issued.push({ ...r, id: rr[0].id });
    }

    let placed = 0;
    for (const f of fields) {
      const target = issued[Number(f.recipientIndex)];
      if (!target || !FIELD_TYPES.has(f.type)) continue;
      const num = (v) => Math.min(1, Math.max(0, Number(v) || 0));
      const preset = f.type === 'text' ? String(f.value || '').trim().slice(0, MAX_FIELD_TEXT) : '';
      await client.query(
        `INSERT INTO envelope_fields (envelope_id, recipient_id, page, x, y, w, h, type, label, required, value, filled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [req.params.id, target.id, Math.max(1, parseInt(f.page, 10) || 1),
         num(f.x), num(f.y), num(f.w), num(f.h), f.type,
         (f.label || '').slice(0, 80) || null,
         (preset || AUTO_TYPES.has(f.type)) ? false : f.required !== false,
         preset || null, preset ? new Date() : null]);
      placed++;
    }
    await client.query('COMMIT');

    await logEvent(req.params.id, 'draft_saved', req, {
      actor: req.session.agentName,
      detail: { recipients: recipients.length, fields: placed },
    });
    res.json({ success: true, fields: placed, recipients: recipients.length });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('save draft:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

/* Pulls a sent request back so it can be changed and sent again.
 *
 * Every outstanding link stops working, because each recipient's token is
 * replaced with one nobody holds. Anything already signed is discarded — a
 * signature belongs to the document as it stood when it was given, and this
 * document is about to become a different one. That is destructive enough to
 * name in the audit trail, and to refuse outright once everyone has signed: a
 * completed envelope is the evidentiary record, and Delete is the deliberate
 * way to be rid of one.
 */
/* Corrects or extends the recipients of a request that has already gone out.

   A signature already given is part of the record, so a signer's row is taken
   from the database and whatever the payload says about them is ignored: they
   cannot be renamed, re-addressed or removed. Everyone else can be corrected,
   dropped, or joined by someone new.

   Changing an email or a mobile number kills the old link there and then,
   before anything is sent, because the link is the credential and it went to
   the address that has just turned out to be wrong. */
router.put('/envelopes/:id/recipients', requireAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT id, title, status FROM envelopes WHERE id = $1`, [req.params.id]);
    const env = rows[0];
    if (!env) return res.status(404).json({ error: 'Envelope not found' });
    if (env.status === 'draft') {
      return res.status(409).json({ error: 'This request has not been sent yet — open it with Continue to change anything.' });
    }
    if (env.status !== 'sent') {
      return res.status(409).json({
        error: `A request that is ${env.status} can no longer have its recipients changed.`,
      });
    }

    const { rows: current } = await client.query(
      `SELECT * FROM envelope_recipients WHERE envelope_id = $1 ORDER BY routing_order, id`,
      [req.params.id]);
    const byId = new Map(current.map((r) => [r.id, r]));

    const parsed = parseRecipients(req.body.recipients);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    // parseRecipients drops the ids, so they are read back alongside it.
    let raw;
    try {
      raw = typeof req.body.recipients === 'string'
        ? JSON.parse(req.body.recipients) : (req.body.recipients || []);
    } catch { return res.status(400).json({ error: 'Recipients could not be read' }); }
    const wanted = parsed.recipients.map((r, i) => {
      const id = Number((raw[i] || {}).id);
      return Object.assign({}, r, { id: byId.has(id) ? id : null });
    });

    for (const r of current) {
      if (r.status !== 'signed') continue;
      const keep = wanted.find((w) => w.id === r.id);
      if (!keep) {
        return res.status(409).json({
          error: `${r.name} has already signed. A signature on the record cannot be removed — recall the request if it has to go.`,
        });
      }
      if (keep.email !== r.email || keep.phone !== r.phone || keep.name !== r.name) {
        return res.status(409).json({
          error: `${r.name} has already signed, so their details are part of the record and cannot be changed.`,
        });
      }
    }

    const stillToSign = wanted.filter((w) => !w.id || byId.get(w.id).status !== 'signed');
    if (!stillToSign.length) {
      return res.status(409).json({
        error: 'That would leave nobody to sign. Keep at least one recipient who has not signed, or delete the request.',
      });
    }

    const removed = [], added = [], corrected = [], relinked = [];
    await client.query('BEGIN');

    for (const r of current) {
      if (!wanted.some((w) => w.id === r.id)) {
        await client.query(`DELETE FROM envelope_recipients WHERE id = $1`, [r.id]);
        removed.push(r.email);
      }
    }

    let order = 0;
    for (const w of wanted) {
      order += 1;
      const was = w.id ? byId.get(w.id) : null;
      if (!was) {
        const { rows: ins } = await client.query(
          `INSERT INTO envelope_recipients (envelope_id, name, email, phone, delivery, routing_order, token_hash)
           VALUES ($1,$2,$3,$4,'both',$5,$6) RETURNING id`,
          [req.params.id, w.name, w.email, w.phone, order, hashToken(newSigningToken())]);
        added.push({ id: ins[0].id, email: w.email });
        continue;
      }
      if (was.status === 'signed') {
        await client.query(`UPDATE envelope_recipients SET routing_order = $2 WHERE id = $1`, [was.id, order]);
        continue;
      }
      const reachChanged = was.email !== w.email || was.phone !== w.phone;
      if (reachChanged) {
        // The old link dies here, not when the new one is delivered: delivery
        // can fail, and the wrong address should lose access either way.
        await client.query(
          `UPDATE envelope_recipients
              SET name=$2, email=$3, phone=$4, routing_order=$5, token_hash=$6,
                  status='pending', viewed_at=NULL,
                  consent_at=NULL, consent_ip=NULL, consent_ua=NULL
            WHERE id=$1`,
          [was.id, w.name, w.email, w.phone, order, hashToken(newSigningToken())]);
        corrected.push(was.email === w.email ? w.email : `${was.email} → ${w.email}`);
        relinked.push(was.id);
      } else if (was.name !== w.name) {
        await client.query(
          `UPDATE envelope_recipients SET name=$2, routing_order=$3 WHERE id=$1`, [was.id, w.name, order]);
        corrected.push(w.email);
      } else {
        await client.query(`UPDATE envelope_recipients SET routing_order=$2 WHERE id=$1`, [was.id, order]);
      }
    }
    await client.query('COMMIT');

    await logEvent(req.params.id, 'recipients_changed', req, {
      actor: req.session.agentName,
      detail: {
        added: added.map((a) => a.email),
        removed,
        corrected,
      },
    });

    // Whoever's turn it now is gets a link. Someone added behind a signer who
    // has not finished waits for their turn, as they would have from the start.
    const turn = await pendingRecipients(req.params.id);
    const { sent, failed } = turn.length
      ? await deliverSigningLinks({
        env, recipients: turn, baseUrl: baseUrl(req), req, actor: req.session.agentName,
      })
      : { sent: [], failed: [] };

    const waiting = wanted
      .filter((w) => !turn.some((t) => t.email === w.email))
      .filter((w) => !w.id || byId.get(w.id).status !== 'signed')
      .map((w) => w.email);

    console.log(`esign: envelope ${env.id} ("${env.title}") recipients changed by ` +
                `${req.session.agentName || req.session.email} — ` +
                `added ${added.length}, removed ${removed.length}, corrected ${corrected.length}`);
    res.json({
      success: true,
      added: added.map((a) => a.email),
      removed, corrected, relinked: relinked.length, sent, failed, waiting,
    });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('edit recipients:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

router.post('/envelopes/:id/recall', requireAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT id, title, status FROM envelopes WHERE id = $1`, [req.params.id]);
    const env = rows[0];
    if (!env) return res.status(404).json({ error: 'Envelope not found' });
    if (env.status === 'completed') {
      return res.status(409).json({ error: 'This document is signed and complete. It cannot be recalled — delete it instead if it must go.' });
    }
    if (env.status === 'draft') {
      return res.status(409).json({ error: 'This request has not been sent yet.' });
    }

    const { rows: signed } = await client.query(
      `SELECT COUNT(*)::int AS n FROM envelope_recipients WHERE envelope_id = $1 AND status = 'signed'`,
      [req.params.id]);

    await client.query('BEGIN');
    // A fresh hash of a token nobody was given: every link in circulation dies.
    const { rows: recips } = await client.query(
      `SELECT id FROM envelope_recipients WHERE envelope_id = $1`, [req.params.id]);
    for (const r of recips) {
      await client.query(
        `UPDATE envelope_recipients
            SET token_hash = $2, status = 'pending',
                consent_at = NULL, consent_ip = NULL, consent_ua = NULL,
                viewed_at = NULL, signed_at = NULL, signed_ip = NULL, signed_ua = NULL,
                signature_png = NULL, typed_name = NULL, decline_reason = NULL
          WHERE id = $1`,
        [r.id, hashToken(newSigningToken())]);
    }
    await client.query(
      `UPDATE envelope_fields SET value = NULL, value_png = NULL, filled_at = NULL WHERE envelope_id = $1`,
      [req.params.id]);
    await client.query(
      `UPDATE envelopes
          SET status = 'draft', sent_at = NULL, completed_at = NULL,
              signed_bytes = NULL, signed_sha256 = NULL,
              reminders_enabled = FALSE, reminder_count = 0, reminder_last_at = NULL
        WHERE id = $1`, [req.params.id]);
    await client.query('COMMIT');

    await logEvent(req.params.id, 'recalled', req, {
      actor: req.session.agentName,
      detail: { signaturesDiscarded: signed[0].n, reason: (req.body.reason || '').slice(0, 200) || null },
    });
    console.log(`esign: envelope ${env.id} ("${env.title}") recalled by ${req.session.agentName || req.session.email}` +
                `, ${signed[0].n} signature(s) discarded`);
    res.json({ success: true, signaturesDiscarded: signed[0].n });
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch {}
    console.error('recall envelope:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

router.post('/envelopes/:id/send', requireAuth, async (req, res) => {
  try {
    const { rows: envRows } = await db.query(
      `SELECT * FROM envelopes WHERE id = $1`, [req.params.id]);
    const env = envRows[0];
    if (!env) return res.status(404).json({ error: 'Envelope not found' });
    if (env.status === 'voided') return res.status(400).json({ error: 'This envelope has been voided' });
    if (env.status === 'completed') return res.status(400).json({ error: 'This envelope is already completed' });

    const recipients = await pendingRecipients(req.params.id);
    if (!recipients.length) return res.status(400).json({ error: 'No recipients are awaiting signature' });

    // Tokens are unrecoverable once issued, so sending re-issues a fresh one
    // per recipient and invalidates the previous link.
    const { sent, failed } = await deliverSigningLinks({
      env, recipients, baseUrl: baseUrl(req), req, actor: req.session.agentName,
    });

    if (sent.length) {
      await db.query(
        `UPDATE envelopes SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), reminders_enabled = TRUE WHERE id = $1`,
        [env.id]);
    }
    res.json({ success: sent.length > 0, sent, failed });
  } catch (e) {
    console.error('send envelope:', e);
    res.status(500).json({ error: e.message });
  }
});

router.post('/envelopes/:id/void', requireAuth, async (req, res) => {
  try {
    const reason = (req.body.reason || '').trim() || 'Voided by sender';
    const { rowCount } = await db.query(
      `UPDATE envelopes SET status = 'voided', voided_at = NOW(), void_reason = $2
        WHERE id = $1 AND status <> 'completed'`, [req.params.id, reason]);
    if (!rowCount) return res.status(400).json({ error: 'Envelope not found, or already completed' });
    await logEvent(req.params.id, 'voided', req, { actor: req.session.agentName, detail: { reason } });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* Daily reminders, per document. Off unless asked for, and refused once the
   document is no longer waiting on anyone. */
router.patch('/envelopes/:id/reminders', requireAuth, async (req, res) => {
  try {
    const on = req.body.enabled === true || req.body.enabled === 'true';
    const { rows } = await db.query(`SELECT status FROM envelopes WHERE id = $1`, [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Envelope not found' });
    if (on && rows[0].status !== 'sent') {
      return res.status(400).json({ error: 'Reminders only apply to a document that is out for signature' });
    }
    // Turning them back on starts the count again, so an agent is not left
    // with a document that silently refuses to remind.
    await db.query(
      `UPDATE envelopes SET reminders_enabled = $2, reminder_count = CASE WHEN $2 THEN 0 ELSE reminder_count END
        WHERE id = $1`, [req.params.id, on]);
    await logEvent(req.params.id, on ? 'reminders_on' : 'reminders_off', req, { actor: req.session.agentName });
    res.json({ success: true, enabled: on });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* Permanent, and cascades to the recipients, placed fields and the audit
   trail. A completed envelope is the evidentiary record of a signature, so
   deleting one is refused unless the caller says so explicitly — voiding is
   the reversible thing, and stays the default in the UI. */
router.delete('/envelopes/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT id, title, status FROM envelopes WHERE id = $1`, [req.params.id]);
    const env = rows[0];
    if (!env) return res.status(404).json({ error: 'Envelope not found' });

    if (env.status === 'completed' && String(req.query.confirm) !== 'signed') {
      return res.status(409).json({
        error: 'This document has been signed. Deleting it destroys the signed copy and its certificate of completion.',
        needsConfirm: 'signed',
      });
    }

    await db.query(`DELETE FROM envelopes WHERE id = $1`, [req.params.id]);
    console.log(`esign: envelope ${env.id} ("${env.title}", ${env.status}) deleted by ${req.session.agentName || req.session.email}`);
    res.json({ success: true });
  } catch (e) {
    console.error('delete envelope:', e);
    res.status(500).json({ error: e.message });
  }
});

/* Filed in the agency management system.
 *
 * Once the signed document is in HawkSoft this portal is no longer where it
 * lives, and the forms it was built from are working papers: the signed
 * document supersedes them. So marking it filed puts the request away and
 * clears those forms.
 *
 * Only what the request recorded as its own is cleared. A request that never
 * recorded which submissions it came from clears nothing and says so, rather
 * than matching on a name and a time and deleting somebody else's record. A
 * row rebuilt from this request counts as its own, since that is exactly what
 * it is.
 *
 * Archiving keeps the signed document. It comes out of the working list; it
 * is not destroyed, and the list can still be asked for it.
 *
 * What was deleted is written into the request's own history first, so the
 * record of the clearing outlives the rows it cleared.
 */
router.post('/envelopes/:id/hawksoft', requireAuth, async (req, res) => {
  const client = await db.pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT id, public_id, title, status, source_submissions, hawksoft_at
         FROM envelopes WHERE id = $1`, [req.params.id]);
    const env = rows[0];
    if (!env) return res.status(404).json({ error: 'Signature request not found' });
    if (env.status !== 'completed') {
      return res.status(409).json({
        error: 'Only a fully signed request can be filed. This one is ' + env.status + '.' });
    }
    if (env.hawksoft_at) {
      return res.status(409).json({ error: 'This one was already filed on ' +
        new Date(env.hawksoft_at).toLocaleDateString('en-US') + '.' });
    }

    const ids = (env.source_submissions || '').split(',').map((n) => parseInt(n, 10)).filter(Boolean);
    const { rows: linked } = await client.query(
      `SELECT id, form_type, client_name, policy_number FROM submissions
        WHERE id = ANY($1::int[]) OR form_data->>'rebuiltFromEnvelope' = $2`,
      [ids.length ? ids : [0], env.public_id]);

    await client.query('BEGIN');
    /* Filing is the moment the document stops being worked on, so it is also
       the moment to stop keeping three copies of it. The signed PDF and both
       hashes stay; the upload and the signature images go. */
    const { rows: sizeRows } = await client.query(
      `SELECT COALESCE(octet_length(file_bytes), 0)
            + COALESCE((SELECT SUM(octet_length(value_png)) FROM envelope_fields
                         WHERE envelope_id = $1), 0) AS freed,
              signed_bytes IS NOT NULL AS has_signed
         FROM envelopes WHERE id = $1`, [env.id]);
    const freed = sizeRows[0] && sizeRows[0].has_signed ? Number(sizeRows[0].freed) : 0;

    await client.query(
      `UPDATE envelopes
          SET hawksoft_at = NOW(), hawksoft_by = $2, archived_at = NOW(),
              file_bytes = CASE WHEN signed_bytes IS NOT NULL THEN NULL ELSE file_bytes END,
              original_dropped_at = CASE WHEN signed_bytes IS NOT NULL THEN NOW() ELSE NULL END
        WHERE id = $1`, [env.id, req.session.agentName || null]);
    await client.query(
      `UPDATE envelope_fields SET value_png = NULL WHERE envelope_id = $1`, [env.id]);
    await logEvent(env.id, 'filed_in_hawksoft', req, {
      actor: req.session.agentName,
      detail: { clearedSubmissions: linked.map((r) => ({
        id: r.id, formType: r.form_type, client: r.client_name, policy: r.policy_number })) },
    });
    if (linked.length) {
      await client.query('DELETE FROM submissions WHERE id = ANY($1::int[])',
        [linked.map((r) => r.id)]);
    }
    await client.query('COMMIT');

    res.json({ success: true, archived: true, cleared: linked.length, freedBytes: freed,
               clearedRecords: linked.map((r) => ({ id: r.id, formType: r.form_type, client: r.client_name })),
               note: linked.length ? undefined
                 : 'This request did not record which saved forms it was built from, so none were cleared.' });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('hawksoft:', e);
    res.status(500).json({ error: e.message });
  } finally {
    client.release();
  }
});

router.get('/envelopes/:id/document', requireAuth, async (req, res) => {
  try {
    const signed = req.query.signed === '1';
    const { rows } = await db.query(
      `SELECT public_id, title, insured_name, policy_number, file_name, file_bytes, signed_bytes
         FROM envelopes WHERE id = $1`,
      [req.params.id]);
    const env = rows[0];
    if (!env) return res.status(404).send('Not found');
    const bytes = signed ? env.signed_bytes : env.file_bytes;
    if (!bytes) {
      // Telling someone there is no signed document when what is missing is
      // the unsigned original sends them looking for the wrong thing.
      return res.status(404).send(signed
        ? 'No signed document yet'
        : 'The original upload was released when this document was filed. ' +
          'The signed PDF holds every page of it and is still here.');
    }
    await logEvent(req.params.id, 'downloaded', req, { actor: req.session.agentName, detail: { signed } });
    sendPdf(res, bytes, pdfFileName(env, { signed }), signed);
  } catch (e) {
    res.status(500).send(e.message);
  }
});

/* ==========================================================================
   Public signing ceremony — authenticated by the token in the link only
   ========================================================================== */

async function loadByToken(token) {
  const { rows } = await db.query(
    `SELECT r.*, e.id AS env_id, e.public_id, e.title, e.message, e.status AS env_status,
            e.file_name, e.agent_name, e.language, e.signing_order
       FROM envelope_recipients r
       JOIN envelopes e ON e.id = r.envelope_id
      WHERE r.token_hash = $1`, [hashToken(token)]);
  return rows[0] || null;
}

/* Whether it is this recipient's turn.
   Where the sender said the order does not matter, it always is: everyone was
   given a link at once and none of them is waiting on anybody. */
async function currentTurn(r) {
  if (r.signing_order === 'parallel') return r.status !== 'signed';
  const { rows } = await db.query(
    `SELECT MIN(routing_order)::int AS turn FROM envelope_recipients
      WHERE envelope_id=$1 AND status <> 'signed'`, [r.env_id]);
  return rows[0]?.turn === r.routing_order;
}

const pub = express.Router();

pub.get('/:token', async (req, res) => {
  try {
    const r = await loadByToken(req.params.token);
    if (!r) return res.status(404).json({ error: 'This signing link is not valid. It may have been replaced by a newer one.' });
    if (r.env_status === 'voided') return res.status(410).json({ error: 'This document has been voided by the sender.' });
    if (r.env_status === 'declined') return res.status(410).json({ error: 'This signing request has been declined.' });
    if (r.status !== 'signed' && !(await currentTurn(r))) {
      return res.status(403).json({ error: 'This document is waiting for the previous recipient to sign.' });
    }

    // Every open is recorded, not only the first. "Opened once and never came
    // back" and "opened nine times over three days" are different facts about
    // a signer, and the certificate is where that belongs. The recipient's own
    // status still turns over on the first open only.
    if (r.status === 'pending') {
      await db.query(`UPDATE envelope_recipients SET status='viewed', viewed_at=NOW() WHERE id=$1 AND status='pending'`, [r.id]);
    }
    await logEvent(r.env_id, 'viewed', req, { recipientId: r.id, actor: r.email });
    const { rows: fields } = await db.query(
      `SELECT id, page, x, y, w, h, type, label, required, value
         FROM envelope_fields
        WHERE envelope_id = $1 AND recipient_id = $2
        ORDER BY page, y, x`, [r.env_id, r.id]);

    res.json({
      success: true,
      title: r.title, message: r.message, fileName: r.file_name,
      sender: r.agent_name, recipientName: r.name, recipientEmail: r.email,
      status: r.status, consented: !!r.consent_at, envelopeStatus: r.env_status,
      language: r.language, fields,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

pub.get('/:token/document', async (req, res) => {
  try {
    const r = await loadByToken(req.params.token);
    if (!r) return res.status(404).send('Not found');
    if (r.status !== 'signed' && !(await currentTurn(r))) return res.status(403).send('Waiting for the previous signer');
    const { rows } = await db.query(
      `SELECT public_id, file_bytes, signed_bytes, file_name, title, insured_name, policy_number
         FROM envelopes WHERE id = $1`, [r.env_id]);
    // Once the original has been released the signed copy is the only one
    // there is, so a signer following an old link gets that rather than
    // nothing.
    const wantSigned = (req.query.signed === '1' || !rows[0].file_bytes) && rows[0].signed_bytes;
    if (!wantSigned && !rows[0].file_bytes) return res.status(404).send('This document is no longer available.');
    // The signed document is a different document from the one that was
    // uploaded, and saving it under the upload's name invites someone to
    // overwrite their unsigned copy with it, or to lose track of which is
    // which. Named here exactly as the emailed copy is named.
    sendPdf(res, wantSigned ? rows[0].signed_bytes : rows[0].file_bytes,
      pdfFileName(rows[0], { signed: wantSigned }), wantSigned);
  } catch (e) {
    res.status(500).send(e.message);
  }
});

// ESIGN §101(c): consent must be affirmative and recorded before signing.
pub.post('/:token/consent', async (req, res) => {
  try {
    const r = await loadByToken(req.params.token);
    if (!r) return res.status(404).json({ error: 'This signing link is not valid.' });
    if (r.env_status === 'voided') return res.status(410).json({ error: 'This document has been voided.' });
    if (r.env_status === 'declined' || !(await currentTurn(r))) return res.status(403).json({ error: 'It is not your turn to sign.' });
    if (req.body.agree !== true) return res.status(400).json({ error: 'Consent was not given' });

    await db.query(
      `UPDATE envelope_recipients SET consent_at = NOW(), consent_ip = $2, consent_ua = $3
        WHERE id = $1 AND consent_at IS NULL`,
      [r.id, clientIp(req), (req.get('user-agent') || '').slice(0, 400)]);
    await logEvent(r.env_id, 'consented', req, { recipientId: r.id, actor: r.email });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

pub.post('/:token/decline', async (req, res) => {
  try {
    const r = await loadByToken(req.params.token);
    if (!r) return res.status(404).json({ error: 'This signing link is not valid.' });
    if (r.env_status !== 'sent' || !(await currentTurn(r))) return res.status(403).json({ error: 'It is not your turn to respond.' });
    const reason = (req.body.reason || '').trim() || 'No reason given';
    await db.query(`UPDATE envelope_recipients SET status='declined', decline_reason=$2 WHERE id=$1`, [r.id, reason]);
    await db.query(`UPDATE envelopes SET status='declined' WHERE id=$1 AND status <> 'completed'`, [r.env_id]);
    await logEvent(r.env_id, 'declined', req, { recipientId: r.id, actor: r.email, detail: { reason } });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

pub.post('/:token/sign', async (req, res) => {
  try {
    const r = await loadByToken(req.params.token);
    if (!r) return res.status(404).json({ error: 'This signing link is not valid.' });
    if (r.env_status === 'voided') return res.status(410).json({ error: 'This document has been voided.' });
    if (r.env_status !== 'sent' || !(await currentTurn(r))) return res.status(403).json({ error: 'It is not your turn to sign.' });
    if (r.status === 'signed') return res.status(400).json({ error: 'You have already signed this document.' });
    if (!r.consent_at) return res.status(400).json({ error: 'Electronic records consent is required before signing.' });

    const typed = String(req.body.typedName || '').trim();
    const sig   = String(req.body.signaturePng || '');
    // Drawn by hand, or typed and set in a script face. Both are a signature;
    // the certificate records which, and anything unrecognised reads as drawn.
    const sigMode = req.body.signatureMode === 'typed' ? 'typed' : 'drawn';
    if (!typed) return res.status(400).json({ error: 'Type your full name to signify intent to sign.' });
    if (!/^data:image\/png;base64,/.test(sig)) return res.status(400).json({ error: 'A drawn signature is required.' });

    // Every required field this recipient owns must be filled before the
    // signature is accepted, checked here rather than trusted from the browser.
    const { rows: myFields } = await db.query(
      `SELECT id, type, required FROM envelope_fields
        WHERE envelope_id = $1 AND recipient_id = $2`, [r.env_id, r.id]);

    if (myFields.length) {
      const supplied = new Map();
      for (const f of (Array.isArray(req.body.fields) ? req.body.fields : [])) {
        supplied.set(Number(f.id), f);
      }
      const missing = myFields.filter((f) => {
        if (!f.required || AUTO_TYPES.has(f.type)) return false;
        const v = supplied.get(f.id);
        if (!v) return true;
        return !(String(v.valuePng || '').startsWith('data:image/png;base64,') || String(v.value || '').trim());
      });
      if (missing.length) {
        return res.status(400).json({ error: `Please complete all required fields (${missing.length} remaining).` });
      }

      for (const f of myFields) {
        if (AUTO_TYPES.has(f.type)) continue;   // filled below, from the signature itself
        const v = supplied.get(f.id);
        if (!v) continue;
        const png = String(v.valuePng || '').startsWith('data:image/png;base64,') ? v.valuePng : null;
        const val = png ? null : String(v.value || '').slice(0, MAX_FIELD_TEXT);
        // How wide it was drawn, relative to the page. Only meaningful for an
        // image, and only trusted inside its own range.
        const nat = png && Number.isFinite(Number(v.natW)) && Number(v.natW) > 0
          ? Math.min(1, Number(v.natW)) : null;
        await db.query(
          `UPDATE envelope_fields SET value = $2, value_png = $3, nat_w = $5, filled_at = NOW()
            WHERE id = $1 AND recipient_id = $4`,
          [f.id, val, png, r.id, nat]);
      }
    }

    await db.query(
      `UPDATE envelope_recipients
          SET status='signed', signed_at=NOW(), signed_ip=$2, signed_ua=$3,
              signature_png=$4, typed_name=$5, signature_mode=$6
        WHERE id=$1`,
      [r.id, clientIp(req), (req.get('user-agent') || '').slice(0, 400), sig, typed, sigMode]);
    // The printed name comes from the signature transaction rather than from the
    // browser, so what prints is the same name the certificate records.
    await db.query(
      `UPDATE envelope_fields SET value = $3, filled_at = NOW()
        WHERE envelope_id = $1 AND recipient_id = $2 AND type = 'printed_name'`,
      [r.env_id, r.id, typed]);

    await logEvent(r.env_id, 'signed', req, { recipientId: r.id, actor: r.email, detail: { typedName: typed } });

    // Everyone signed? Build the signed document and notify.
    const { rows: outstanding } = await db.query(
      `SELECT COUNT(*)::int AS n FROM envelope_recipients
        WHERE envelope_id=$1 AND status <> 'signed'`, [r.env_id]);

    let completed = false;
    /* The signer in front of us is about to have their signing token retired,
       below, along with everyone else's. Their browser is still holding that
       token and is about to offer them a download built from it, so the new
       one has to go back with this response or the link they are shown is dead
       the moment it appears. Only ever their own. */
    let mine = null;
    if (outstanding[0].n === 0) {
      completed = true;
      const [{ rows: envRows }, { rows: recips }, { rows: events }, { rows: allFields }] = await Promise.all([
        db.query(`SELECT * FROM envelopes WHERE id=$1`, [r.env_id]),
        db.query(`SELECT * FROM envelope_recipients WHERE envelope_id=$1 ORDER BY routing_order, id`, [r.env_id]),
        db.query(`SELECT event, actor, ip, recipient_id, detail, at FROM envelope_events WHERE envelope_id=$1 ORDER BY at`, [r.env_id]),
        db.query(`SELECT * FROM envelope_fields WHERE envelope_id=$1 ORDER BY page, y, x`, [r.env_id]),
      ]);
      const { bytes, hash } = await buildSignedPdf({
        envelope: envRows[0], recipients: recips, events, fields: allFields });
      await db.query(
        `UPDATE envelopes SET status='completed', completed_at=NOW(), signed_bytes=$2, signed_sha256=$3
          WHERE id=$1`, [r.env_id, bytes, hash]);
      await logEvent(r.env_id, 'completed', req, { detail: { signedSha256: hash } });

      for (const p of recips) {
        try {
          // Each signer gets a link built from their own token. This used to
          // send everyone a link carrying the last signer's token: it worked,
          // because by then everyone has signed, but it handed one party
          // another party's signing credential, and a record every signer is
          // entitled to should not be reached through someone else's.
          //
          // The token is re-issued here rather than reused. Only the hash is
          // stored, so the signing token cannot be recovered to send again —
          // and retiring it once signing is done is the better half of the
          // trade anyway: the link that remains is for retrieval only.
          const retrieval = newSigningToken();
          await db.query(`UPDATE envelope_recipients SET token_hash = $2 WHERE id = $1`,
            [p.id, hashToken(retrieval)]);
          if (p.id === r.id) mine = retrieval;
          await mail.send({
            to: p.email,
            subject: mail.copy(envRows[0].language).subjDone(envRows[0].title),
            html: mail.completedNotice({
              recipientName: p.name, title: envRows[0].title, lang: envRows[0].language,
              url: `${baseUrl(req)}/api/sign/${retrieval}/document?signed=1`,
            }),
            // The signed document itself, as a file, the way the agency's own
            // copy has always been sent. A link is a promise that something
            // will still be there; a signer is entitled to the record, and
            // ought to be holding it rather than holding a way to ask for it.
            // The link stays below it, for a second copy later.
            attachments: [{
              filename: signedFileName(envRows[0]),
              content: bytes,
            }],
          });
        } catch (err) {
          // A failed copy must not undo a completed signature.
          console.error('completion email failed:', err.message);
          await logEvent(r.env_id, 'send_failed', req, { recipientId: p.id, detail: { to: p.email, error: err.message } });
        }
      }

      // The agency keeps its own copy of everything that completes. It is sent
      // the signed PDF as an attachment rather than a link, because the link
      // above carries a signer's token and that is not for a shared mailbox.
      const agency = (process.env.AGENCY_COPY_EMAIL || 'info@columbiabasininsurance.com').trim();
      if (agency) {
        try {
          await mail.send({
            to: agency,
            subject: `Signed: ${envRows[0].title}`,
            html: mail.agencyCopy({
              title: envRows[0].title,
              fileName: envRows[0].file_name,
              envelopeId: envRows[0].public_id,
              completedAt: new Date().toUTCString(),
              signers: recips.map((p) => ({
                name: p.name, email: p.email,
                signedAt: p.signed_at ? new Date(p.signed_at).toUTCString() : '',
              })),
            }),
            attachments: [{
              filename: signedFileName(envRows[0]),
              content: bytes,
            }],
          });
          await logEvent(r.env_id, 'agency_copy_sent', req, { detail: { to: agency } });
        } catch (err) {
          // Same rule as above: the signature stands whatever the mail does.
          console.error('agency copy failed:', err.message);
          await logEvent(r.env_id, 'send_failed', req, { detail: { to: agency, error: err.message, kind: 'agency copy' } });
        }
      }
    } else {
      // Send the next signer their own link only after the previous signer has
      // completed the document. A failed delivery remains retryable via Send.
      const next = await pendingRecipients(r.env_id);
      if (next.length) {
        const { rows: envRows } = await db.query(`SELECT * FROM envelopes WHERE id=$1`, [r.env_id]);
        try {
          await deliverSigningLinks({ env: envRows[0], recipients: next, baseUrl: baseUrl(req),
            req, actor: 'signing order' });
        } catch (err) {
          console.error('next signer delivery failed:', err);
          await logEvent(r.env_id, 'send_failed', req, { detail: { nextRecipient: next[0].id, error: err.message } });
        }
      }
    }
    // retrievalToken is this signer's own, re-issued because signing retired
    // the one they arrived with. Null unless they are the one who completed it.
    res.json(Object.assign({ success: true, completed }, mine ? { retrievalToken: mine } : {}));
  } catch (e) {
    console.error('sign:', e);
    res.status(500).json({ error: e.message });
  }
});

module.exports = { router, pub };
