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

router.get('/history', requireAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = parseInt(req.query.offset) || 0;
  const search = req.query.search || '';
  const queryText = "SELECT id, form_type, agent_name, client_name, client_email, policy_number, carrier, submitted_at FROM submissions WHERE ($3 = '' OR client_name ILIKE $3 OR policy_number ILIKE $3 OR agent_name ILIKE $3) ORDER BY submitted_at DESC LIMIT $1 OFFSET $2";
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
