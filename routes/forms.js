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
const FORM_FILE = `(e.file_name LIKE 'EO-%' OR e.file_name LIKE 'Auth-EO-%' OR e.file_name LIKE 'WA-Fee-Agreement-%')`;
const KIND_FROM_FILE = `CASE
      WHEN e.file_name LIKE 'Auth-EO-%'        THEN 'third_party_auth'
      WHEN e.file_name LIKE 'WA-Fee-Agreement-%' THEN 'fee_agreement'
      WHEN e.file_name LIKE 'EO-auto_cov-%'    THEN 'auto_cov'
      WHEN e.file_name LIKE 'EO-home_cov-%'    THEN 'home_cov'
      WHEN e.file_name LIKE 'EO-trucking_cov-%' THEN 'trucking_cov'
      WHEN e.file_name LIKE 'EO-contractor_cov-%' THEN 'contractor_cov'
      WHEN e.file_name LIKE 'EO-vehicle_removal-%' THEN 'vehicle_removal'
      ELSE 'unknown' END`;

router.get('/unsaved', requireAuth, async (req, res) => {
  // The window the saves were failing in. Overridable so the same check can be
  // pointed at any stretch of time later.
  const from = req.query.from || '2026-12-01T22:30:00Z';
  const to   = req.query.to   || '2026-12-18T20:00:00Z';
  try {
    const { rows } = await db.query(
      `SELECT e.id, e.public_id, e.title, e.agent_name, e.created_at, e.file_name,
              e.insured_name, e.policy_number, octet_length(e.file_bytes) AS pdf_bytes_len,
              ${KIND_FROM_FILE} AS form_type
         FROM envelopes e
        WHERE e.created_at >= $1 AND e.created_at < $2
          AND ${FORM_FILE}
          AND NOT EXISTS (
            SELECT 1 FROM submissions s
             WHERE s.submitted_at BETWEEN e.created_at - INTERVAL '20 minutes'
                                      AND e.created_at + INTERVAL '20 minutes'
               AND (
                 (e.insured_name IS NOT NULL AND s.client_name IS NOT NULL
                   AND upper(btrim(s.client_name)) = upper(btrim(e.insured_name)))
                 OR (e.insured_name IS NULL)
               ))
        ORDER BY e.created_at`, [from, to]);

    const { rows: saved } = await db.query(
      `SELECT COUNT(*)::int AS n FROM submissions WHERE submitted_at >= $1 AND submitted_at < $2`,
      [from, to]);
    const { rows: sent } = await db.query(
      `SELECT COUNT(*)::int AS n FROM envelopes e
        WHERE e.created_at >= $1 AND e.created_at < $2 AND ${FORM_FILE}`, [from, to]);

    res.json({
      window: { from, to },
      formsSentForSignature: sent[0].n,
      submissionsSavedInWindow: saved[0].n,
      missing: rows,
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
 * So a rebuilt row says it is one. It carries the envelope it came from, so
 * anyone reading the record later can see where it came from and why it is
 * thinner than its neighbours, rather than finding a submission that looks
 * original and is missing half its contents.
 *
 * Adding only. Nothing is overwritten, and a row already rebuilt is skipped,
 * so running it twice does nothing the second time.
 */
router.post('/rebuild-unsaved', requireAuth, async (req, res) => {
  const from = req.body.from || '2026-12-01T22:30:00Z';
  const to   = req.body.to   || '2026-12-18T20:00:00Z';
  try {
    const { rows } = await db.query(
      `SELECT e.id, e.public_id, e.title, e.agent_id, e.agent_name, e.created_at,
              e.file_name, e.file_bytes, e.insured_name, e.policy_number,
              ${KIND_FROM_FILE} AS form_type
         FROM envelopes e
        WHERE e.created_at >= $1 AND e.created_at < $2
          AND ${FORM_FILE}
          AND NOT EXISTS (
            SELECT 1 FROM submissions s
             WHERE s.form_data->>'rebuiltFromEnvelope' = e.public_id)
          AND NOT EXISTS (
            SELECT 1 FROM submissions s
             WHERE s.submitted_at BETWEEN e.created_at - INTERVAL '20 minutes'
                                      AND e.created_at + INTERVAL '20 minutes'
               AND (
                 (e.insured_name IS NOT NULL AND s.client_name IS NOT NULL
                   AND upper(btrim(s.client_name)) = upper(btrim(e.insured_name)))
                 OR (e.insured_name IS NULL)
               ))
        ORDER BY e.created_at`, [from, to]);

    const made = [];
    for (const e of rows) {
      const payload = {
        clientName: e.insured_name || null,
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
         e.insured_name, e.policy_number, payload, e.file_bytes, e.created_at]);
      made.push({ submissionId: ins[0].id, fromEnvelope: e.public_id,
                  client: e.insured_name, formType: e.form_type, at: e.created_at });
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
