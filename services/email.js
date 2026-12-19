const https = require('https');

const FROM = process.env.MAIL_FROM || 'Columbia Basin Insurance <noreply@columbiabasininsurance.com>';

/* Resend's HTTP API, called directly so the app takes no extra dependency. */
function send({ to, subject, html, replyTo, attachments }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return Promise.reject(new Error('RESEND_API_KEY is not set'));

  const payload = { from: FROM, to: Array.isArray(to) ? to : [to], subject, html };
  if (replyTo) payload.reply_to = replyTo;
  // [{ filename, content: Buffer }] — Resend takes the content base64 encoded.
  if (attachments && attachments.length) {
    payload.attachments = attachments.map((a) => ({
      filename: a.filename,
      content: Buffer.isBuffer(a.content) ? a.content.toString('base64') : String(a.content),
    }));
  }
  const body = JSON.stringify(payload);

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.resend.com',
      path: '/emails',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => raw += c);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try { resolve(JSON.parse(raw)); } catch { resolve({}); }
        } else {
          // Surface the provider's own message; a bounced signing link is not
          // something to swallow.
          let msg = raw;
          try { msg = JSON.parse(raw).message || raw; } catch {}
          reject(new Error(`Resend ${res.statusCode}: ${msg}`));
        }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/* The address mail is sent from, pulled out of "Name <a@b.com>" or a bare
   address. The domain is what Resend has to have verified. */
function fromAddress() {
  const raw = String(FROM || '').trim();
  const m = raw.match(/<([^>]+)>/);
  const addr = (m ? m[1] : raw).trim();
  const at = addr.lastIndexOf('@');
  return { address: addr, domain: at > -1 ? addr.slice(at + 1).toLowerCase() : '' };
}

function apiGet(path) {
  const key = process.env.RESEND_API_KEY;
  if (!key) return Promise.reject(new Error('RESEND_API_KEY is not set'));
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.resend.com', path, method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => raw += c);
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(raw); } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(parsed || {});
        const msg = (parsed && (parsed.message || parsed.error)) || raw;
        reject(new Error(`Resend ${res.statusCode}: ${msg}`));
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/* Whether mail can actually go out, and if not, which of the several
   independent things is missing. Sends nothing, so it is safe to call on
   demand. Every value it reports is derived — a domain name, a status, a
   from address — never the API key.

   The three failure modes are quite different and the send-time error does not
   distinguish them: no key; a key that Resend rejects; and a key that works
   while the domain being sent from is unverified, which is the one that makes
   mail silently land in spam or bounce. */
async function status() {
  const from = fromAddress();
  const out = { from: from.address, domain: from.domain, configured: !!process.env.RESEND_API_KEY };

  if (!process.env.RESEND_API_KEY) {
    out.ok = false;
    out.why = 'RESEND_API_KEY is not set, so no email can be sent.';
    return out;
  }

  let domains;
  try {
    domains = await apiGet('/domains');
  } catch (e) {
    out.ok = false;
    out.why = /401|403/.test(e.message)
      ? `Resend rejected the API key (${e.message}).`
      : `Could not reach Resend (${e.message}).`;
    return out;
  }

  const list = (domains && (domains.data || domains)) || [];
  out.domains = (Array.isArray(list) ? list : []).map((d) => ({
    name: d.name, status: d.status, region: d.region,
  }));

  if (!from.domain) {
    out.ok = false;
    out.why = `MAIL_FROM has no email address in it: "${from.address}".`;
    return out;
  }

  const mine = out.domains.find((d) => String(d.name).toLowerCase() === from.domain);
  if (!mine) {
    out.ok = false;
    out.why = `${from.domain} is not on this Resend account, so mail from ${from.address} will be refused. ` +
      (out.domains.length
        ? `Verified there: ${out.domains.map((d) => d.name + ' (' + d.status + ')').join(', ')}.`
        : 'No domains have been added to the account yet.');
    return out;
  }

  if (String(mine.status).toLowerCase() !== 'verified') {
    out.ok = false;
    out.why = `${from.domain} is on the account but its status is "${mine.status}" — the DNS records are not in place yet, ` +
      'so mail will be refused or treated as spam.';
    return out;
  }

  out.ok = true;
  return out;
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const SIGN_FOOT = 'This link is unique to you. Please do not forward it \u2014 anyone holding it can sign in your name.';

function shell(inner, opts = {}) {
  const eyebrow = opts.eyebrow || 'Document Signing';
  const foot = opts.foot === undefined ? SIGN_FOOT : opts.foot;
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;color:#1a1a1a">
  <div style="background:#1a4a4a;padding:18px 22px">
    <div style="color:#fff;font-size:15px;font-weight:500">Columbia Basin Insurance</div>
    <div style="color:#c8922a;font-size:10px;letter-spacing:.08em;text-transform:uppercase">${esc(eyebrow)}</div>
  </div>
  <div style="padding:24px 22px;background:#fff;border:1px solid #e0dcd4;border-top:none">${inner}</div>
  ${foot ? `<div style="padding:14px 22px;color:#6b6560;font-size:11px;line-height:1.6">${esc(foot)}</div>` : ''}
</div>`;
}

const COPY = {
  en: {
    sent: (a, t) => `${a} has sent you a document to review and sign electronically: <strong>${t}</strong>.`,
    cta: 'Review &amp; sign document',
    foot: 'You will be asked to consent to using electronic records before signing. You may decline, and you may request a paper copy at no charge.',
    doneLead: (t) => `<strong>${t}</strong> has been signed by all parties. Your completed copy, including the certificate of completion, is attached to this email as a PDF.`,
    doneCta: 'Download another copy',
    doneFoot: 'Please retain the attached document for your records. The link above fetches the same file if you need it again.',
    subjSign: (t) => `Please sign: ${t}`,
    subjDone: (t) => `Signed: ${t}`,
    noForward: 'This link is unique to you. Please do not forward it — anyone holding it can sign in your name.',
  },
  es: {
    sent: (a, t) => `${a} le ha enviado un documento para revisar y firmar electrónicamente: <strong>${t}</strong>.`,
    cta: 'Revisar y firmar documento',
    foot: 'Antes de firmar se le pedirá su consentimiento para usar registros electrónicos. Puede negarse a firmar y puede solicitar una copia en papel sin costo alguno.',
    doneLead: (t) => `<strong>${t}</strong> ha sido firmado por todas las partes. Su copia completa, incluido el certificado de finalización, está adjunta a este correo en formato PDF.`,
    doneCta: 'Descargar otra copia',
    doneFoot: 'Conserve el documento adjunto para sus registros. El enlace anterior descarga el mismo archivo si lo necesita de nuevo.',
    subjSign: (t) => `Por favor firme: ${t}`,
    subjDone: (t) => `Firmado: ${t}`,
    noForward: 'Este enlace es exclusivo para usted. No lo reenvíe — cualquier persona que lo tenga puede firmar en su nombre.',
  },
};
const copy = (lang) => COPY[lang] || COPY.en;

function shellL(inner, lang) {
  return shell(inner, { foot: copy(lang).noForward });
}

function signingRequest({ recipientName, agentName, title, message, url, lang }) {
  const c = copy(lang);
  return shellL(`
    <p style="margin:0 0 14px;font-size:14px">${esc(recipientName)},</p>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.6">
      ${c.sent(esc(agentName || 'Columbia Basin Insurance'), esc(title))}
    </p>
    ${message ? `<p style="margin:0 0 18px;padding:12px 14px;background:#f7f5f0;border-left:3px solid #c8922a;font-size:13px;line-height:1.6">${esc(message)}</p>` : ''}
    <p style="margin:0 0 22px">
      <a href="${esc(url)}" style="display:inline-block;background:#1a4a4a;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-size:14px">${c.cta}</a>
    </p>
    <p style="margin:0;font-size:12px;color:#6b6560;line-height:1.6">${esc(c.foot)}</p>`, lang);
}

/* The agency's own copy of a finished document. It is internal, so it says who
   signed and when, and carries the signed PDF itself rather than a link: a
   completion link is built from a signer's token, and that is not something to
   hand to a third mailbox. */
function agencyCopy({ title, fileName, signers, envelopeId, completedAt }) {
  const rows = (signers || []).map((s) => `
    <tr>
      <td style="padding:5px 10px 5px 0;font-size:13px">${esc(s.name)}</td>
      <td style="padding:5px 10px 5px 0;font-size:12px;color:#6b6560">${esc(s.email)}</td>
      <td style="padding:5px 0;font-size:12px;color:#6b6560">${esc(s.signedAt || '')}</td>
    </tr>`).join('');

  return shell(`
    <p style="margin:0 0 14px;font-size:14px"><strong>${esc(title)}</strong> has been signed by all parties.</p>
    <p style="margin:0 0 6px;font-size:12px;color:#6b6560">The signed document, including its certificate of completion, is attached.</p>
    <table style="margin:14px 0;border-collapse:collapse">${rows}</table>
    <p style="margin:0;font-size:11.5px;color:#6b6560">
      Original file: ${esc(fileName || '—')}<br>
      Envelope: ${esc(envelopeId || '—')}<br>
      Completed: ${esc(completedAt || '')}
    </p>`);
}

/* To the agent who sent it: this is still unsigned.
 *
 * Two tempers. For the first week it is a nudge — the client has probably not
 * got to it. After a week it is a warning, because a document that has sat
 * unsigned that long usually needs the agent to ring somebody rather than
 * wait, and because an agency fee cannot be charged on an agreement nobody
 * signed. The tone is the only thing that changes; both say the same facts.
 */
function unsignedNotice({ agentName, title, clientNames, days, sentAt, url, stage, warningCount }) {
  const warn = stage === 'warning';
  const waiting = (clientNames || []).join(', ') || 'the signer';
  return shell(`
    <p style="margin:0 0 14px;font-size:14px">${esc(agentName || 'Hello')},</p>
    <p style="margin:0 0 14px;font-size:14px">
      <strong>${esc(title)}</strong> has been waiting
      <strong>${esc(String(days))} day${days === 1 ? '' : 's'}</strong> without being signed.
    </p>
    <table style="margin:0 0 16px;border-collapse:collapse;font-size:13px">
      <tr><td style="padding:3px 12px 3px 0;color:#6b6560">Waiting on</td><td style="padding:3px 0">${esc(waiting)}</td></tr>
      <tr><td style="padding:3px 12px 3px 0;color:#6b6560">Sent</td><td style="padding:3px 0">${esc(sentAt || '')}</td></tr>
    </table>
    ${warn ? `<div style="background:#fdf4e3;border:1px solid #e3c98a;border-radius:6px;padding:12px 14px;margin:0 0 16px">
      <p style="margin:0;font-size:13px;color:#7a5410">
        <strong>Over a week.</strong> This is unlikely to sign itself now. Ring the client, or
        recall the request and send it again. An agency fee cannot be charged on an agreement
        that was never signed.${warningCount ? ` This is warning ${esc(String(warningCount))} on this document.` : ''}
      </p></div>`
    : `<p style="margin:0 0 16px;font-size:13px;color:#6b6560">
        The signer is being reminded automatically. This note is so you know it is still open.
      </p>`}
    ${url ? `<p style="margin:0 0 16px"><a href="${esc(url)}" style="background:#1a4a4a;color:#fff;
      text-decoration:none;padding:10px 18px;border-radius:6px;font-size:13px;display:inline-block">
      Open the signature requests</a></p>` : ''}
    <p style="margin:0;font-size:11.5px;color:#6b6560">
      Sent because the document is still out for signature. It stops when the document is signed,
      recalled or voided.
    </p>`, { eyebrow: warn ? 'Unsigned — over a week' : 'Still unsigned',
      // This goes to the agent and carries no signing link, so the usual
      // warning about not forwarding one would be nonsense here.
      foot: '' });
}

function completedNotice({ recipientName, title, url, lang }) {
  const c = copy(lang);
  return shellL(`
    <p style="margin:0 0 14px;font-size:14px">${esc(recipientName)},</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6">${c.doneLead(esc(title))}</p>
    <p style="margin:0 0 22px">
      <a href="${esc(url)}" style="display:inline-block;background:#1a4a4a;color:#fff;text-decoration:none;padding:11px 22px;border-radius:6px;font-size:14px">${c.doneCta}</a>
    </p>
    <p style="margin:0;font-size:12px;color:#6b6560">${esc(c.doneFoot)}</p>`, lang);
}

/* -------------------------------------------------------------------------
   Broker fee payments
   A payment link is not a signing link: it charges a card rather than binding
   a signature, so it carries its own heading and its own warning.
   ------------------------------------------------------------------------- */
const PAY_COPY = {
  en: {
    eyebrow: 'Broker Fee Payment',
    subj: (d) => `Payment request: ${d}`,
    lead: (a) => `${a} has sent you a request to pay the agency broker fee on your policy.`,
    cta: 'View and pay securely',
    due: 'Amount due',
    foot: 'Payment is taken on a secure page hosted by our card processor. Your card details are ' +
          'never seen or stored by our office. A processing fee is added at the rate disclosed on ' +
          'your fee agreement, and is shown before you pay.',
    noForward: 'This link is unique to you. Please do not forward it.',
    rsubj: (n) => `Receipt ${n} — Columbia Basin Insurance`,
    rlead: 'Thank you — your payment has been received. Your receipt is attached.',
    rfoot: 'This is a receipt for our agency broker fee, not for insurance premium. ' +
           'Please keep it with your records.',
  },
  es: {
    eyebrow: 'Pago de Tarifa de Corretaje',
    subj: (d) => `Solicitud de pago: ${d}`,
    lead: (a) => `${a} le ha enviado una solicitud para pagar la tarifa de agencia de su póliza.`,
    cta: 'Ver y pagar de forma segura',
    due: 'Monto a pagar',
    foot: 'El pago se realiza en una página segura de nuestro procesador de tarjetas. Nuestra oficina ' +
          'nunca ve ni guarda los datos de su tarjeta. Se agrega un cargo de procesamiento según la ' +
          'tarifa divulgada en su acuerdo, y se muestra antes de pagar.',
    noForward: 'Este enlace es exclusivo para usted. No lo reenvíe.',
    rsubj: (n) => `Recibo ${n} — Columbia Basin Insurance`,
    rlead: 'Gracias — hemos recibido su pago. Su recibo está adjunto.',
    rfoot: 'Este es un recibo de la tarifa de agencia, no de la prima del seguro. ' +
           'Consérvelo para sus registros.',
  },
};
const payCopy = (lang) => PAY_COPY[lang] || PAY_COPY.en;

function paymentRequest({ clientName, agentName, description, amount, url, lang }) {
  const c = payCopy(lang);
  return shell(`
    <p style="margin:0 0 14px;font-size:14px">${esc(clientName)},</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6">
      ${esc(c.lead(agentName || 'Columbia Basin Insurance'))}
    </p>
    <table style="width:100%;border-collapse:collapse;margin:0 0 20px;background:#f7f5f0">
      <tr><td style="padding:12px 14px;font-size:13px;line-height:1.5">${esc(description)}</td></tr>
      <tr><td style="padding:0 14px 12px">
        <span style="font-size:11px;color:#6b6560;text-transform:uppercase;letter-spacing:.06em">${esc(c.due)}</span><br>
        <span style="font-size:24px;font-weight:600;color:#1a4a4a">${esc(amount)}</span>
      </td></tr>
    </table>
    <p style="margin:0 0 22px">
      <a href="${esc(url)}" style="display:inline-block;background:#1a4a4a;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;font-size:14px">${esc(c.cta)}</a>
    </p>
    <p style="margin:0;font-size:12px;color:#6b6560;line-height:1.6">${esc(c.foot)}</p>`,
  { eyebrow: c.eyebrow, foot: c.noForward });
}

function paymentReceipt({ clientName, receiptNo, amount, description, lang }) {
  const c = payCopy(lang);
  return shell(`
    <p style="margin:0 0 14px;font-size:14px">${esc(clientName)},</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.6">${esc(c.rlead)}</p>
    <table style="width:100%;border-collapse:collapse;margin:0 0 20px;background:#f0f6f2;border:1px solid #cfe3d8">
      <tr><td style="padding:12px 14px;font-size:13px;line-height:1.6">
        ${esc(description)}<br>
        <strong style="font-size:20px;color:#1a6b45">${esc(amount)}</strong><br>
        <span style="font-size:11px;color:#6b6560">${esc(receiptNo)}</span>
      </td></tr>
    </table>
    <p style="margin:0;font-size:12px;color:#6b6560;line-height:1.6">${esc(c.rfoot)}</p>`,
  { eyebrow: c.eyebrow, foot: '' });
}

/* The agency's own copy of a fee that has been paid. Internal, so it names the
   agent who took it and carries the receipt itself. */
function paymentAgencyCopy({ clientName, receiptNo, amount, description, method, agentName, paidAt }) {
  return shell(`
    <p style="margin:0 0 14px;font-size:14px"><strong>${esc(amount)}</strong> received from ${esc(clientName)}.</p>
    <p style="margin:0 0 6px;font-size:12px;color:#6b6560">The receipt is attached.</p>
    <p style="margin:14px 0 0;font-size:11.5px;color:#6b6560;line-height:1.7">
      ${esc(description)}<br>
      Receipt: ${esc(receiptNo)}<br>
      Method: ${esc(method)}<br>
      Taken by: ${esc(agentName || '—')}<br>
      Paid: ${esc(paidAt || '')}
    </p>`, { eyebrow: 'Broker Fee Payment', foot: '' });
}

module.exports = {
  unsignedNotice,
  send, signingRequest, completedNotice, agencyCopy, esc, copy, status, fromAddress,
  paymentRequest, paymentReceipt, paymentAgencyCopy, payCopy,
};
