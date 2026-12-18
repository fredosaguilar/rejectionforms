const express  = require('express');
const db       = require('../db');
const { generatePDF } = require('../services/pdf');
const { requireAuth } = require('../middleware/auth');
const router   = express.Router();

/* The document the page drew, as bytes.
 *
 * The browser builds the PDF it shows the agent and sends for signature. It
 * arrives here as base64 so the saved copy is that same document rather than
 * the server's own redrawing of the same fields, which is a different library
 * and therefore a different-looking form. Anything that is not a PDF is
 * dropped rather than stored: the submission is still worth keeping, and the
 * server can always draw one. */
const MAX_PDF = 12 * 1024 * 1024;
function pdfFromBody(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const b64 = raw.replace(/^data:application\/pdf;base64,/, '');
  if (b64.length > MAX_PDF * 1.4) return null;
  let buf;
  try { buf = Buffer.from(b64, 'base64'); } catch { return null; }
  if (!buf.length || buf.length > MAX_PDF) return null;
  return buf.slice(0, 5).toString() === '%PDF-' ? buf : null;
}

router.post('/submit', requireAuth, async (req, res) => {
  const { formType, clientName, clientEmail, policyNumber, carrier, effectiveDate, coverages, formData, signatureClient, signatureAgent } = req.body;
  if (!formType) return res.status(400).json({ error: 'formType is required' });
  const agentId = req.session.agentId;
  const agentName = req.session.agentName;
  const payload = { ...(formData || {}), clientName, clientEmail, policyNumber, carrier, effectiveDate, coverages: coverages || [] };
  const pdfBytes = pdfFromBody(req.body.pdfBase64);
  try {
    const { rows } = await db.query(
      'INSERT INTO submissions (form_type, agent_id, agent_name, client_name, client_email, policy_number, carrier, form_data, signature_client, signature_agent, pdf_bytes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, submitted_at',
      [formType, agentId, agentName, clientName, clientEmail || null, policyNumber, carrier, payload, signatureClient || null, signatureAgent || null, pdfBytes]
    );
    res.json({ success: true, submissionId: rows[0].id, message: 'Form saved as EO-' + rows[0].id + '. Click Download PDF to get your copy.' });
  } catch (err) {
    console.error('Submit error:', err);
    res.status(500).json({ error: 'Failed to save form: ' + err.message });
  }
});

/* Named the way a signed copy is named, so a folder holding both can be read:
   who it is about, which policy, what it is. */
function downloadName(sub) {
  const clean = (v, max) => String(v == null ? '' : v)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s.-]+/g, ' ')
    .replace(/[\s_]+/g, '-').replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '').slice(0, max).replace(/[-.]+$/, '');
  const parts = [clean(sub.client_name, 48), clean(sub.policy_number, 32),
                 clean(FORM_SLUG[sub.form_type] || sub.form_type, 40)].filter(Boolean);
  return (parts.join('-') || ('EO-' + sub.id)) + '.pdf';
}
const FORM_SLUG = {
  third_party_auth: 'Third-Party-Authorization',
  fee_agreement: 'Broker-Fee-Agreement',
  vehicle_removal: 'Vehicle-Removal',
  auto_cov: 'Auto-Coverage',
  home_cov: 'Home-Coverage',
  trucking_cov: 'Trucking-Coverage',
  contractor_cov: 'Contractor-Coverage',
};

router.get('/:id/pdf', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query('SELECT * FROM submissions WHERE id=$1', [req.params.id]);
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    const sub = rows[0];
    // The document as it was drawn when it was saved. Only a submission from
    // before this was kept falls through to the server redrawing it, which is
    // a different library and looks different; everything saved since is the
    // same document the agent saw and the client signed.
    const pdf = (sub.pdf_bytes && sub.pdf_bytes.length)
      ? sub.pdf_bytes
      : await generatePDF(sub);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="' + downloadName(sub) + '"');
    res.send(pdf);
  } catch (err) {
    console.error('PDF error:', err);
    res.status(500).json({ error: 'PDF generation failed: ' + err.message });
  }
});

/* Forms that went out for signature but were never written down.
 *
 * Between the deploy that started keeping each submission's PDF and the one
 * that made the column exist, every save failed while the signature request
 * itself went out normally. The envelope is therefore the only surviving
 * record of those forms, and it holds the PDF.
 *
 * An envelope only implies a missing submission if it was built from a form
 * here rather than from a PDF someone chose off their desk, and the file name
 * is what says which: the portal names what it builds. Anything else is left
 * alone, because reporting a scanned application as a lost form would send
 * somebody looking for a record that never existed.
 */
/* Whether a signature request was built from a form here.
 *
 * Two things say so, and it needs either. The file name, because the portal
 * names what it builds — but only the FIRST file's name is kept, so a request
 * that began with a PDF somebody chose off their desk and had a form added
 * after it is invisible that way. And the title, because the portal names
 * those too, which catches the rest.
 *
 * A request built only from documents chosen off a desk matches neither, and
 * is left alone: reporting a scanned application as a lost form would send
 * somebody looking for a record that never existed.
 */
const FORM_FILE = `(
     e.file_name LIKE 'EO-%' OR e.file_name LIKE 'Auth-EO-%' OR e.file_name LIKE 'WA-Fee-Agreement-%'
  OR e.title LIKE '%Coverage Recommendation%' OR e.title LIKE '%Broker Fee Agreement%'
  OR e.title LIKE '%Third Party Authorization%' OR e.title LIKE '%Vehicle Removal%'
  OR e.title LIKE '% — Application' OR e.title LIKE '% - Application'
)`;
const KIND_FROM_FILE = `CASE
      WHEN e.file_name LIKE 'Auth-EO-%' OR e.title LIKE '%Third Party Authorization%' THEN 'third_party_auth'
      WHEN e.file_name LIKE 'WA-Fee-Agreement-%' OR e.title LIKE '%Broker Fee Agreement%' THEN 'fee_agreement'
      -- Both title styles: the old one named after the form ("Auto Coverage
      -- Recommendation"), and the current one named after the policy
      -- ("CHINDRA DEVI — Personal auto — Application").
      WHEN e.file_name LIKE 'EO-auto_cov-%'       OR e.title LIKE '%Auto Coverage%'
        OR e.title LIKE '%Personal auto%'                     THEN 'auto_cov'
      WHEN e.file_name LIKE 'EO-home_cov-%'       OR e.title LIKE '%Home%Coverage%'
        OR e.title LIKE '%Homeowners%'                        THEN 'home_cov'
      WHEN e.file_name LIKE 'EO-trucking_cov-%'   OR e.title LIKE '%Trucking Coverage%'
        OR e.title LIKE '%Commercial auto%'                   THEN 'trucking_cov'
      WHEN e.file_name LIKE 'EO-contractor_cov-%' OR e.title LIKE '%Contractor Coverage%'
        OR e.title LIKE '%general liability%'                 THEN 'contractor_cov'
      WHEN e.file_name LIKE 'EO-vehicle_removal-%' OR e.title LIKE '%Vehicle Removal%' THEN 'vehicle_removal'
      ELSE 'unknown' END`;

/* Who the request was for, when nobody filled the insured name in.
   The portal writes the client into the file name and into the title, so the
   name is usually still there to be read. */
const CLIENT_GUESS = `COALESCE(
    NULLIF(btrim(e.insured_name), ''),
    NULLIF(btrim(split_part(e.title, ' — ', 1)), ''),
    NULLIF(btrim(split_part(e.title, ' - ', 1)), '')
  )`;

/* Whether a submission for this request already exists.
 *
 * Matched on the client, or on the policy number, within twenty minutes of
 * the request being made. It used to also count "the request has no insured
 * name" as a match, which made any submission in that window match ANY
 * nameless request, and quietly dropped those requests from the list. A
 * request we cannot name is now reported rather than assumed saved: a name
 * on the list that turns out to be fine costs a moment, and one missing from
 * it costs a record.
 */
const ALREADY_SAVED = `EXISTS (
    SELECT 1 FROM submissions s
     WHERE s.submitted_at BETWEEN e.created_at - INTERVAL '20 minutes'
                              AND e.created_at + INTERVAL '20 minutes'
       AND (
         (${CLIENT_GUESS} IS NOT NULL AND s.client_name IS NOT NULL
            AND upper(btrim(s.client_name)) = upper(${CLIENT_GUESS}))
         OR (NULLIF(btrim(e.policy_number), '') IS NOT NULL AND s.policy_number IS NOT NULL
            AND upper(btrim(s.policy_number)) = upper(btrim(e.policy_number)))
       ))`;

const ALREADY_REBUILT = `EXISTS (
    SELECT 1 FROM submissions s WHERE s.form_data->>'rebuiltFromEnvelope' = e.public_id)`;

const ENVELOPE_AUDIT = `
  SELECT e.id, e.public_id, e.title, e.agent_id, e.agent_name, e.created_at, e.file_name,
         e.insured_name, e.policy_number, octet_length(e.file_bytes) AS pdf_bytes_len,
         ${CLIENT_GUESS} AS client,
         ${KIND_FROM_FILE} AS form_type,
         ${FORM_FILE} AS looks_like_a_form,
         ${ALREADY_SAVED} AS already_saved,
         ${ALREADY_REBUILT} AS already_rebuilt
    FROM envelopes e
   WHERE e.created_at >= $1 AND e.created_at < $2`;

const WINDOW_FROM = '2026-12-01T22:30:00Z';
const WINDOW_TO   = '2026-12-18T20:00:00Z';

router.get('/unsaved', requireAuth, async (req, res) => {
  const from = req.query.from || WINDOW_FROM;
  const to   = req.query.to   || WINDOW_TO;
  try {
    const { rows } = await db.query(`${ENVELOPE_AUDIT} ORDER BY e.created_at`, [from, to]);
    const missing = rows.filter((r) => r.looks_like_a_form && !r.already_saved && !r.already_rebuilt);
    const { rows: saved } = await db.query(
      `SELECT COUNT(*)::int AS n FROM submissions WHERE submitted_at >= $1 AND submitted_at < $2`,
      [from, to]);
    res.json({
      window: { from, to },
      signatureRequestsInWindow: rows.length,
      submissionsSavedInWindow: saved[0].n,
      missing,
      // Every request in the window and what was concluded about it, so a
      // request that is not on the list can be seen rather than wondered about.
      all: req.query.all === '1' ? rows.map((r) => ({
        public_id: r.public_id, title: r.title, file_name: r.file_name,
        client: r.client, created_at: r.created_at, form_type: r.form_type,
        looks_like_a_form: r.looks_like_a_form,
        already_saved: r.already_saved, already_rebuilt: r.already_rebuilt,
        verdict: !r.looks_like_a_form ? 'not built from a form here'
               : r.already_rebuilt ? 'already rebuilt'
               : r.already_saved ? 'a submission for it already exists'
               : 'never saved',
      })) : undefined,
      note: 'A form saved with Download PDF rather than sent for signature left no '
          + 'record anywhere and cannot be listed here.',
    });
  } catch (err) {
    console.error('unsaved check:', err);
    res.status(500).json({ error: err.message });
  }
});

/* Puts the missing submissions back.
 *
 * The signature request kept the document, who it was for and which policy it
 * was about, so most of the record survives and can be written down now. What
 * does not survive is the structured form data: the coverages chosen, the
 * acknowledgments ticked. That only ever existed in the save that failed, and
 * nothing here can invent it.
 *
 * So a rebuilt row says it is one. It carries the request it came from, so
 * anyone reading the record later can see where it came from and why it is
 * thinner than its neighbours.
 *
 * Adding only. Nothing is overwritten, and a row already rebuilt is skipped,
 * so running it twice does nothing the second time.
 */
router.post('/rebuild-unsaved', requireAuth, async (req, res) => {
  const from = req.body.from || WINDOW_FROM;
  const to   = req.body.to   || WINDOW_TO;
  try {
    const { rows: all } = await db.query(
      `${ENVELOPE_AUDIT} AND e.file_bytes IS NOT NULL ORDER BY e.created_at`, [from, to]);
    const todo = all.filter((r) => r.looks_like_a_form && !r.already_saved && !r.already_rebuilt);

    const made = [];
    for (const e of todo) {
      const { rows: bytes } = await db.query(
        'SELECT file_bytes FROM envelopes WHERE id = $1', [e.id]);
      const payload = {
        clientName: e.client || null,
        policyNumber: e.policy_number || null,
        coverages: [],
        agentName: e.agent_name || null,
        rebuiltFromEnvelope: e.public_id,
        rebuiltAt: new Date().toISOString(),
        rebuiltBy: req.session.agentName || null,
        note: 'Rebuilt from the signature request after a failed save. The document '
            + 'is the one that was sent; the form fields behind it were not recorded.',
      };
      const { rows: ins } = await db.query(
        `INSERT INTO submissions
           (form_type, agent_id, agent_name, client_name, policy_number,
            form_data, pdf_bytes, submitted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [e.form_type === 'unknown' ? 'auto_cov' : e.form_type, e.agent_id, e.agent_name,
         e.client, e.policy_number, payload, bytes[0].file_bytes, e.created_at]);
      made.push({ submissionId: ins[0].id, fromEnvelope: e.public_id,
                  client: e.client, formType: e.form_type, at: e.created_at });
    }
    res.json({ success: true, rebuilt: made.length, records: made });
  } catch (err) {
    console.error('rebuild unsaved:', err);
    res.status(500).json({ error: err.message });
  }
});

router.get('/history', requireAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = parseInt(req.query.offset) || 0;
  const search = req.query.search || '';
  // A rebuilt row is flagged so the list can say so. A record that looks
  // original and is missing half its contents is worse than one that explains
  // itself.
  const queryText = "SELECT id, form_type, agent_name, client_name, client_email, policy_number, carrier, submitted_at, (form_data->>'rebuiltFromEnvelope') IS NOT NULL AS rebuilt FROM submissions WHERE ($3 = '' OR client_name ILIKE $3 OR policy_number ILIKE $3 OR agent_name ILIKE $3) ORDER BY submitted_at DESC LIMIT $1 OFFSET $2";
  const queryParams = [limit, offset, search ? '%' + search + '%' : ''];
  const { rows } = await db.query(queryText, queryParams);
  res.json(rows);
});

router.get('/:id', requireAuth, async (req, res) => {
  const { rows } = await db.query('SELECT * FROM submissions WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found' });
  res.json(rows[0]);
});

/* Removes a saved submission.

   A submission the client signed is the record of that acknowledgment, so the
   first attempt on one comes back asking again rather than deleting it. Either
   way the deletion is logged with who did it: the row is gone, the fact that
   somebody removed it is not. */
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await db.query(
      'SELECT id, form_type, client_name, submitted_at, signature_client FROM submissions WHERE id=$1',
      [req.params.id]);
    const sub = rows[0];
    if (!sub) return res.status(404).json({ error: 'Not found' });

    if (sub.signature_client && String(req.query.confirm) !== 'signed') {
      return res.status(409).json({
        error: 'This form carries the client\'s signature. Deleting it destroys that record.',
        needsConfirm: 'signed',
      });
    }

    await db.query('DELETE FROM submissions WHERE id=$1', [req.params.id]);
    console.log(`forms: submission ${sub.id} (${sub.form_type}, ${sub.client_name || 'no client'}, ` +
                `saved ${new Date(sub.submitted_at).toISOString()}) deleted by ` +
                `${req.session.agentName || req.session.email || 'agent ' + req.session.agentId}`);
    res.json({ success: true });
  } catch (err) {
    console.error('Delete submission error:', err);
    res.status(500).json({ error: 'Failed to delete: ' + err.message });
  }
});

module.exports = router;
