/* ============================================================================
   E-Signature — send documents for electronic signature
   Columbia Basin Insurance E&O Forms Portal

   Reached from the top navigation at /esign. Uploads a PDF, collects
   recipients, emails tokenised signing links, and tracks status and the
   audit trail for each envelope.
   ========================================================================== */
(function(){
'use strict';

var lastForm = document.getElementById('f-auth') || document.querySelector('.fc:last-of-type');
if(!lastForm){ console.warn('esign.js: form container not found'); return; }

var navBtn = document.getElementById('nav-esign');
var navEO  = document.getElementById('nav-eo');

var css = document.createElement('style');
css.textContent = [
  '#f-esign .es-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
  '@media(max-width:720px){#f-esign .es-grid{grid-template-columns:1fr}}',
  '#f-esign .es-drop{border:1.5px dashed var(--border2);border-radius:var(--radius);padding:20px;text-align:center;background:var(--bg);cursor:pointer}',
  '#f-esign .es-drop.over{border-color:var(--navy);background:#f0f4f4}',
  '#f-esign .es-drop .es-file{font-size:13px;color:var(--text);font-weight:500}',
  '#f-esign .es-rcpt{display:grid;grid-template-columns:1fr 1fr auto;gap:8px;margin-bottom:8px;align-items:center}',
  '@media(max-width:720px){#f-esign .es-rcpt{grid-template-columns:1fr}}',
  '#f-esign .es-x{padding:6px 10px;border:1px solid var(--border2);border-radius:var(--radius);background:transparent;cursor:pointer;color:var(--muted);font-family:inherit}',
  '#f-esign table.es-t{width:100%;border-collapse:collapse;font-size:12.5px}',
  '#f-esign table.es-t th{text-align:left;padding:7px 8px;background:var(--navy);color:#fff;font-weight:500;font-size:11px}',
  '#f-esign table.es-t td{padding:7px 8px;border-bottom:1px solid var(--border);vertical-align:top}',
  '#f-esign .es-pill{display:inline-block;padding:2px 8px;border-radius:20px;font-size:10.5px;font-weight:500;text-transform:uppercase;letter-spacing:.04em}',
  '#f-esign .es-draft{background:#eceae4;color:#6b6560}',
  '#f-esign .es-sent{background:#d8f58c;color:#2f4a00}',
  '#f-esign .es-completed{background:#e9f3ec;color:#1a6b45}',
  '#f-esign .es-declined,#f-esign .es-voided{background:#fbecea;color:#a32219}',
  '#f-esign .btn-row{display:flex;gap:8px;justify-content:flex-end;padding:1rem 1.25rem;border-top:1px solid var(--border)}',
  '#f-esign .es-link{font-size:11.5px;color:var(--navy);text-decoration:none;border:1px solid var(--border2);border-radius:20px;padding:2px 9px;white-space:nowrap}',
  '#f-esign button.es-link{font-family:inherit;background:#fff;cursor:pointer}',
  /* Active / Archived, with what the documents are costing on the same line:
     the question "how much is this holding" belongs next to the list it is
     holding, not in a settings page nobody opens. */
  '#f-esign .es-views{display:flex;align-items:center;gap:6px;margin:0 0 12px;flex-wrap:wrap}',
  '#f-esign .es-view{font-family:inherit;font-size:12px;color:var(--muted);background:none;border:1px solid transparent;'
    + 'border-radius:20px;padding:5px 12px;cursor:pointer;min-height:32px}',
  '#f-esign .es-view:hover{background:var(--bg2,#f4f2ee)}',
  '#f-esign .es-view.is-on{background:var(--navy);color:#fff}',
  '#f-esign .es-q{font-family:inherit;font-size:12px;padding:5px 12px;min-height:32px;'
    + 'border:1px solid var(--border2);border-radius:20px;width:230px;max-width:100%}',
  '#f-esign .es-q:focus{outline:none;border-color:var(--navy)}',
  '#f-esign .es-storage{margin-left:auto;font-size:11.5px;color:var(--muted)}',
  '@media(max-width:640px){#f-esign .es-storage{margin-left:0;width:100%;margin-top:4px}'
    + '#f-esign .es-q{width:100%;order:3}}',
  '#f-esign button.es-link:hover{border-color:var(--navy)}',
  '#f-esign button.es-link:disabled{opacity:.5;cursor:default}',
  '#f-esign .es-danger{color:#a32219}',
  '#f-esign .es-doc{display:flex;align-items:center;gap:9px;padding:7px 10px;border:1px solid var(--border);border-radius:var(--radius);background:#fff;margin-top:7px}',
  '#f-esign .es-doc-n{width:20px;height:20px;border-radius:50%;background:var(--navy);color:#fff;font-size:11px;line-height:20px;text-align:center;flex:0 0 auto}',
  '#f-esign .es-doc-name{flex:1;min-width:0;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '#f-esign .es-doc-meta{font-size:11px;color:var(--muted);flex:0 0 auto}',
  '#f-esign .es-doc button{font-family:inherit;font-size:12px;line-height:1;padding:4px 8px;border:1px solid var(--border2);border-radius:var(--radius);background:#fff;cursor:pointer;flex:0 0 auto}',
  '#f-esign .es-doc button:disabled{opacity:.35;cursor:default}',
  '#f-esign .es-rcpt-num{font-size:12px;font-weight:700;color:var(--navy);text-align:center}',
  '#f-esign .es-rcpt-nav{display:flex;gap:6px;align-items:center}',
  '#f-esign .es-rcpt-nav button{padding:5px 8px;border:1px solid var(--border2);border-radius:7px;background:#fff;cursor:pointer}',
  '#f-esign button.es-link.es-on{background:var(--navy);color:#fff;border-color:var(--navy)}',
  '#f-esign .es-danger:hover{border-color:#a32219}',
  // The field placer is a full-viewport workspace: the page it is preparing is
  // the whole job, so it gets the whole screen rather than a band inside a
  // form the reader has to scroll down to.
  '#f-esign #es-place-sec{position:fixed;inset:0;z-index:600;margin:0;padding:0;border:none;border-radius:0;background:#f4f2ee;display:flex;flex-direction:column}',
  '#f-esign #es-place-sec[hidden]{display:none}',
  '#f-esign .es-ovbar{flex:0 0 auto;display:flex;align-items:center;gap:16px;flex-wrap:wrap;padding:9px 16px;background:#fff;border-bottom:1px solid var(--border)}',
  '#f-esign .es-ovttl{font-size:13px;font-weight:600;color:var(--navy);margin-right:auto}',
  '#f-esign .es-studio{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:230px 1fr}',
  '@media(max-width:900px){#f-esign .es-studio{grid-template-columns:1fr;grid-template-rows:auto minmax(60vh,1fr);overflow:hidden}#f-esign .es-palette{max-height:34vh;border-right:0;border-bottom:1px solid var(--border)}#f-esign .es-stage{min-height:60vh}}',
  '#f-esign .es-palette{overflow:auto;padding:14px;background:#fff;border:none;border-right:1px solid var(--border);border-radius:0}',
  '#f-esign .es-who{border-left:3px solid;padding:9px 10px;border-radius:0 var(--radius) var(--radius) 0;background:var(--bg);margin-bottom:10px}',
  '#f-esign .es-who-name{font-size:12.5px;font-weight:600;margin-bottom:7px}',
  '#f-esign .es-chips{display:flex;flex-wrap:wrap;gap:5px}',
  '#f-esign .es-chip{font-family:inherit;font-size:11px;padding:4px 9px;border-radius:20px;border:1px solid var(--border2);background:#fff;color:var(--text);cursor:pointer;white-space:nowrap}',
  '#f-esign .es-chip:hover{border-color:var(--navy)}',
  '#f-esign .es-chip.on{color:#fff}',
  // Relative sizes, so a preview shrinks with the field it sits in.
  '#f-esign .es-preview-signature{font:italic 1.45em/1.1 "Segoe Script","Brush Script MT",cursive}',
  '#f-esign .es-stage{min-width:0;min-height:0;display:flex;flex-direction:column;background:#eceae4;padding:9px;border:none;border-radius:0}',
  '#f-esign .es-scroll{flex:1 1 auto;min-height:0;width:100%;overflow:auto;display:flex;flex-direction:column;gap:24px;align-items:center;justify-content:flex-start;padding:20px}',
  '#f-esign .es-zoom{display:flex;gap:4px;align-items:center}',
  '#f-esign .es-zoom button{font-family:inherit;font-size:12px;line-height:1;min-width:30px;padding:5px 10px;border:1px solid var(--border2);border-radius:var(--radius);background:#fff;cursor:pointer}',
  '#f-esign .es-zoom button:hover{border-color:var(--navy)}',
  '#f-esign .es-pgbar{display:flex;gap:10px;align-items:center;font-size:11.5px;color:var(--muted)}',
  '#f-esign .es-pgbar button{font-family:inherit;font-size:11.5px;padding:3px 10px;border:1px solid var(--border2);border-radius:var(--radius);background:#fff;cursor:pointer}',
  '#f-esign .es-pgbar button:disabled{opacity:.4;cursor:default}',
  '#f-esign .es-page{position:relative;background:#fff;box-shadow:0 1px 5px rgba(0,0,0,.16);width:fit-content}',
  '#f-esign .es-page-wrap{flex:0 0 auto;max-width:100%}',
  '#f-esign .es-page canvas{display:block}',
  '#f-esign .es-layer{position:absolute;inset:0;cursor:default}',
  '#f-esign .es-fld{position:absolute;border:1.5px solid;border-radius:3px;font-size:10px;display:flex;align-items:center;justify-content:center;overflow:visible;cursor:move;user-select:none;touch-action:none}',
  '#f-esign .es-fld-label{display:block;max-width:100%;max-height:100%;overflow:hidden;pointer-events:none;padding:0 4px;text-align:center;line-height:1.2}',
  // Inset, so the border it leaves is still something to drag the field by.
  // Not scoped to #f-esign: this one sits on the form panels, which is where
  // the agent is standing when a form is saved for signature.
  '#f-esign .es-ed-head,#f-esign .es-ed-row{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1.3fr) minmax(0,.9fr) 74px;gap:8px;align-items:center}',
  '#f-esign .es-ed-head{font-size:10px;letter-spacing:.4px;text-transform:uppercase;color:var(--muted);margin-bottom:5px}',
  '#f-esign .es-ed-row{margin-bottom:6px}',
  '#f-esign .es-ed-row input{width:100%;padding:6px 9px;font-size:12.5px;font-family:inherit;border:1px solid var(--border2);border-radius:var(--radius);background:#fff}',
  '#f-esign .es-ed-row input[readonly]{background:#f3f2ee;color:var(--muted);cursor:default}',
  '#f-esign .es-ed-locked{font-size:11px;font-weight:700;color:var(--ok);text-align:center}',
  '.es-ready-pill{margin-right:auto;display:inline-flex;align-items:center;padding:8px 14px;border:1px solid #16a34a;border-radius:9px;background:#f0fdf4;color:#15803d;font-family:inherit;font-size:12px;font-weight:700;cursor:pointer;line-height:1.25}',
  '.es-ready-pill:hover{background:#dcfce7}',
  '#f-esign .es-fld-text{position:absolute;inset:5px;pointer-events:auto;display:block;border:none;background:transparent;font-family:inherit;font-size:12px;line-height:1.2;color:inherit;text-align:center;padding:0;outline:none;cursor:text;resize:none;overflow:hidden;white-space:pre-wrap;overflow-wrap:break-word}',
  '#f-esign .es-fld-text::placeholder{color:currentColor;opacity:.45;font-size:9px}',
  '#f-esign .es-fld-text:focus{background:rgba(255,255,255,.75);border-radius:3px}',
  '#f-esign .es-fld-tag{position:absolute;left:0;right:0;bottom:-14px;font-size:9px;opacity:.75;text-align:center;pointer-events:none;white-space:nowrap}',
  // The button that is now the thing to do. Twice, then it stops.
  '#f-esign .btn.ready{box-shadow:0 0 0 0 rgba(26,74,74,.45);animation:esReady 1.1s ease-out 2}',
  '@keyframes esReady{to{box-shadow:0 0 0 16px rgba(26,74,74,0)}}',
  '@media (prefers-reduced-motion: reduce){#f-esign .btn.ready{animation:none}}',
  '#f-esign .es-chip{border-radius:7px;min-width:105px;min-height:44px;touch-action:none;cursor:grab;white-space:normal;text-align:center}#f-esign .es-chip:active{cursor:grabbing}',
  '#f-esign .es-field-sample{display:block;font-size:11px;font-weight:600;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#f-esign .es-chip small{display:block;font-size:9px;opacity:.7}',
  '.es-drag-ghost{position:fixed;z-index:1000;pointer-events:none;display:flex;align-items:center;justify-content:center;width:150px;height:44px;border:2px solid;border-radius:5px;background:#fff;box-shadow:0 8px 22px #0003;font-size:11px}',
  '#f-esign .es-fld .es-del{position:absolute;z-index:3;top:-12px;right:-12px;width:24px;height:24px;border:2px solid #fff;border-radius:50%;background:#a32219;color:#fff;font-size:16px;line-height:20px;text-align:center;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.25)}',
  '#f-esign .es-fld .es-rz{position:absolute;right:-5px;bottom:-5px;width:12px;height:12px;border-radius:2px;background:#fff;border:1.5px solid currentColor;cursor:nwse-resize}',
  '#f-esign .es-rcpt3{display:grid;grid-template-columns:32px minmax(160px,1fr) minmax(160px,1fr) 150px auto auto;gap:8px;margin-bottom:8px;align-items:center}',
  '@media(max-width:900px){#f-esign .es-rcpt3{grid-template-columns:1fr}}',
  '#f-esign .es-pgnum{text-align:center;font-size:11px;color:var(--muted);margin-bottom:4px}'
].join('');
document.head.appendChild(css);

var html =
'<div id="f-esign" class="fc">' +
  '<div class="fhdr"><div><div class="ftitle">Send a document for electronic signature</div>' +
  '<div class="fsub">ESIGN Act (15 U.S.C. ch. 96) · Washington UETA (RCW 19.360) · Recipients consent to electronic records before signing</div></div>' +
  '<span class="badge badge-eo">E-Signature</span></div>' +
  '<div class="fbody">' +

  '<div class="es-workflow">' +
    '<div class="es-workflow-head">' +
      '<div><div class="es-kicker">New signature request</div><div class="es-workflow-title">Prepare and send</div></div>' +
      '<div class="es-autosave"><span></span> Draft saved automatically</div>' +
    '</div>' +
    '<div class="es-stepper" role="tablist" aria-label="Signature request steps">' +
      '<button type="button" class="es-step active" data-es-go="1"><span>1</span><div><strong>Document</strong><small>Upload and details</small></div></button>' +
      '<button type="button" class="es-step" data-es-go="2"><span>2</span><div><strong>Recipients</strong><small>Who needs to sign</small></div></button>' +
      '<button type="button" class="es-step" data-es-go="3"><span>3</span><div><strong>Place fields</strong><small>Required for every signer</small></div></button>' +
      '<button type="button" class="es-step" data-es-go="4"><span>4</span><div><strong>Review & send</strong><small>Confirm and deliver</small></div></button>' +
    '</div>' +

  '<div class="es-pane active" data-es-pane="1">' +

  '<div class="sec"><div class="es-section-head"><span class="es-section-icon">PDF</span><div><div class="sec-title">Choose your document</div><p>Upload one or more PDFs. We’ll combine them in the order shown.</p></div></div>' +
    '<div class="es-drop" id="es-drop">' +
      '<div class="es-file" id="es-file">Click to choose PDFs, or drop them here</div>' +
      '<div style="font-size:11.5px;color:var(--muted);margin-top:4px">PDFs only, 15 MB combined. Several files are joined into one document, in the order below.</div>' +
      '<input type="file" id="es-input" accept="application/pdf" multiple style="display:none">' +
    '</div>' +
    '<div id="es-files"></div>' +
    // Shown once a form from this workspace has been added, because the way
    // to add a second one is not in this panel.
    '<div id="es-fromforms" hidden style="font-size:11.5px;color:var(--muted);margin-top:8px;padding:8px 10px;border:1px dashed var(--border2);border-radius:8px">' +
      'Filling in another form for the same client? ' +
      '<button type="button" class="es-link" id="es-backforms">Go back to the forms</button>' +
      ' and save it for e-signature too — it joins this request.' +
    '</div>' +
    '<div class="es-grid" style="margin-top:12px">' +
      '<div class="fld"><div class="lbl">Document title</div><input type="text" id="es-title" placeholder="e.g. Broker fee agreement — G. Ayala"></div>' +
    '</div>' +
    '<div class="es-grid" style="margin-top:10px">' +
      '<div class="fld"><div class="lbl">Insured name <span style="color:var(--muted);font-weight:400">(optional)</span></div>' +
        '<input type="text" id="es-insured" placeholder="e.g. ANTONIO CARDENAS GOMEZ"></div>' +
      '<div class="fld"><div class="lbl">Policy number <span style="color:var(--muted);font-weight:400">(optional)</span></div>' +
        '<input type="text" id="es-policy" placeholder="e.g. 00370246-1"></div>' +
    '</div>' +
    '<div class="es-grid" style="margin-top:10px">' +
      '<div class="fld"><div class="lbl">State the policy is written in</div>' +
        '<input type="text" id="es-state" value="WA" maxlength="2" style="text-transform:uppercase;max-width:90px">' +
        '<div style="font-size:11.5px;color:var(--muted);margin-top:5px">' +
          'A Washington policy sent for signature has to go out with a signed broker fee agreement.' +
        '</div></div>' +
    '</div>' +
    '<div style="font-size:11.5px;color:var(--muted);margin-top:6px">' +
      'These name the signed PDF when it is downloaded or emailed, so a folder of signed documents ' +
      'can be searched by client and by policy. Left blank, the document title is used.' +
    '</div>' +
    '<div id="es-fee-required" hidden style="margin-top:12px;background:#fdf4e3;border:1px solid #e3c98a;border-radius:8px;padding:10px 12px;font-size:12.5px;color:#7a5410">' +
      '<strong>A Washington policy needs its broker fee agreement.</strong><br>' +
      'This request carries a coverage form for a WA policy and no fee agreement. ' +
      'Build one on the Fee Agreement tab and save it for signature, and it joins this request.' +
      '<label style="display:flex;gap:9px;align-items:flex-start;margin-top:10px;cursor:pointer">' +
        '<input type="checkbox" id="es-fee-waived" style="margin-top:2px;width:18px;height:18px;flex-shrink:0">' +
        '<span>The client has already signed a fee agreement for this policy. ' +
        '<span style="color:#9a7a3a">Recorded on this request.</span></span>' +
      '</label>' +
    '</div>' +
    '<div class="fld" style="margin-top:10px;max-width:320px"><div class="lbl">Signing language / Idioma de firma</div>' +
      '<select id="es-lang" style="width:100%;padding:7px 9px;font-size:13px;border:1px solid var(--border2);border-radius:var(--radius);font-family:inherit;background:#fff">' +
        '<option value="en">English</option><option value="es">Español</option>' +
      '</select>' +
      '<div style="font-size:11.5px;color:var(--muted);margin-top:5px">Sets the language of the consent disclosure, the signing page and the notifications. Recorded on the certificate.</div>' +
    '</div>' +
    '<div id="es-docnote" style="font-size:11.5px;color:#a32219;margin-top:8px"></div>' +
  '</div>' +
  '<div class="es-pane-actions"><span></span><button class="btn btn-pri" id="es-next-doc" type="button">Continue to recipients &rarr;</button></div>' +
  '</div>' +

  '<div class="es-pane" data-es-pane="2">' +
  '<div class="sec"><div class="es-section-head"><span class="es-section-icon">02</span><div><div class="sec-title">Add recipients</div><p>The first signer gets a link now. Each next signer receives a link after the previous person signs.</p></div></div>' +
    '<p style="font-size:12px;color:var(--muted)">Start typing a saved signer’s name or email to fill in their contact details. Move recipients up or down to set signing order.</p>' +
    '<datalist id="es-name-suggestions"></datalist><datalist id="es-email-suggestions"></datalist><div id="es-rcpts"></div>' +
    '<button class="btn btn-sec" id="es-add" style="margin-top:8px">+ Add another recipient</button>' +
    '<label id="es-atonce-row" hidden style="display:flex;gap:9px;align-items:flex-start;margin-top:14px;font-size:12.5px;cursor:pointer">' +
      '<input type="checkbox" id="es-atonce" style="margin-top:2px;width:18px;height:18px;flex-shrink:0">' +
      '<span>Everyone can sign at once.<br>' +
      '<span style="color:var(--muted)">Every recipient gets their link straight away instead of waiting for the person above them. ' +
      'Leave this off where the order matters \u2014 where one person signs only after another has.</span></span>' +
    '</label>' +
  '</div>' +
  '<div class="es-pane-actions"><button class="btn btn-sec" data-es-back="1" type="button">&larr; Back</button><button class="btn btn-pri" id="es-next-rcpt" type="button">Continue to field placement &rarr;</button></div>' +
  '</div>' +

  '<div class="es-pane" data-es-pane="3">' +
    '<div class="sec"><div class="es-section-head"><span class="es-section-icon">03</span><div><div class="sec-title">Place required signature fields</div><p>The PDF opens in a continuous, scrollable view. Add at least one signature field for every recipient.</p></div></div>' +
      '<div class="es-review-card"><div><span>Document</span><strong id="es-place-doc">PDF ready</strong></div><div><span>Recipients</span><strong id="es-place-rcpts">1 recipient</strong></div><div><span>Requirement</span><strong>Signature for each person</strong></div></div>' +
      '<button class="btn btn-pri" id="es-openplace" type="button" hidden>Open field placement &rarr;</button>' +
      '<div id="es-place-problem" hidden style="margin-top:10px;font-size:12.5px;color:#a32219;line-height:1.6">' +
        '<div id="es-place-problem-text"></div>' +
        '<button class="btn btn-sec" id="es-place-retry" type="button" style="margin-top:8px;font-size:12px;padding:6px 14px">Try again</button>' +
      '</div>' +
    '</div>' +
    '<div class="es-pane-actions"><button class="btn btn-sec" data-es-back="2" type="button">&larr; Back</button><span>Complete field placement to continue</span></div>' +
  '</div>' +

  '<div class="es-pane" data-es-pane="4">' +
    '<div class="es-review-grid">' +
      '<div class="sec"><div class="es-section-head"><span class="es-section-icon">04</span><div><div class="sec-title">Review and send</div><p>Confirm the request before it is delivered by both email and text.</p></div></div>' +
        '<div class="es-review-card"><div><span>Document</span><strong id="es-review-doc">No document selected</strong></div><div><span>Recipients</span><strong id="es-review-rcpts">1 recipient</strong></div><div><span>Fields</span><strong id="es-review-fields">Required</strong></div></div>' +
        '<div id="es-order-summary" style="font-size:12px;line-height:1.7;color:var(--text)"></div>' +
      '</div>' +
      '<aside class="es-send-summary"><div class="es-kicker">Ready to send?</div><h3>Review request</h3><p>The first signer receives email and text now. The rest receive their links in order after each signature.</p><div class="es-send-note">Recipients must consent to electronic records before signing. Daily reminders are automatic until signed, up to seven times. Every action is recorded in the completion certificate.</div></aside>' +
    '</div>' +
    '<div class="es-pane-actions"><button class="btn btn-sec" data-es-back="3" type="button">&larr; Back</button><div><button class="btn btn-sec" id="es-reset">Clear draft</button><button class="btn btn-pri" id="es-send">Send by email + text</button></div></div>' +
  '</div>' +

  '</div>' +

  '<div class="sec" id="es-place-sec" hidden>' +
    '<div class="es-ovbar">' +
      '<span class="es-ovttl">Place fields</span>' +
      '<span class="es-pgbar">' +
        '<span id="es-pgnum">Scroll to review every page</span>' +
      '</span>' +
      '<span class="es-zoom">' +
        '<button id="es-zout" type="button" title="Smaller">&minus;</button>' +
        '<button id="es-zfit" type="button" title="Fit the whole page">Fit</button>' +
        '<button id="es-zin" type="button" title="Larger">+</button>' +
        '<span id="es-zlvl" style="min-width:40px;text-align:right;font-size:11.5px;color:var(--muted)">100%</span>' +
      '</span>' +
      // The overlay covers the stepper, so without this there is no way back to
      // the recipients once field placement has opened.
      '<button class="btn btn-sec" id="es-placeback" type="button" style="font-size:12px;padding:6px 14px">&larr; Recipients</button>' +
      '<button class="btn btn-sec" id="es-savedraft" type="button" style="font-size:12px;padding:6px 14px">Save &amp; exit</button>' +
      '<button class="btn btn-pri" id="es-doneplace" type="button" style="font-size:12px;padding:6px 18px">Done</button>' +
    '</div>' +
    '<div class="es-studio">' +
      '<div class="es-palette">' +
        '<div style="font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin-bottom:8px">Drag a field onto the PDF</div>' +
        '<div id="es-who-list"></div>' +
        '<button class="btn btn-sec" id="es-clearfields" style="width:100%;font-size:12px;padding:6px 10px;margin-top:4px">Clear all fields</button>' +
        '<div style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.5"><span id="es-count">0 fields</span><br>Drag a field to move it, or its corner to resize.</div>' +
        '<div style="font-size:11px;color:var(--muted);margin-top:10px;line-height:1.5">Required: every recipient must have at least one signature field before you can continue.</div>' +
      '</div>' +
      '<div class="es-stage"><div class="es-scroll" id="es-stage-inner"></div></div>' +
    '</div>' +
  '</div>' +

  '<div class="sec es-sent-section"><div class="es-section-head"><span class="es-section-icon">✓</span><div><div class="sec-title">All signature requests</div><p>Track delivery, signatures, reminders, and completed PDFs across all agents.</p></div></div>' +
    '<div class="es-views">' +
      '<button class="es-view is-on" data-view="active" type="button">Active</button>' +
      '<button class="es-view" data-view="archived" type="button">Archived</button>' +
      '<input id="es-q" class="es-q" type="search" placeholder="Search client, policy, agent…" ' +
        'autocomplete="off" aria-label="Search signature requests">' +
      '<span id="es-storage" class="es-storage"></span>' +
    '</div>' +
    '<div id="es-list"><div style="font-size:12.5px;color:var(--muted)">Loading…</div></div>' +
    '<div id="es-more" style="margin-top:10px"></div>' +
  '</div>' +

  '</div>' +
'</div>';

lastForm.insertAdjacentHTML('afterend', html);

/* ---- guided request workflow ----------------------------------------- */
var esStep = 1;
/* Marks the button that is now the thing to do. Fires on the change, not on
   every keystroke, so it nudges once rather than flickering while you type. */
function setReady(el, on){
  if(!el) return;
  var was = el.dataset.ready === '1';
  if(on === was) return;
  el.dataset.ready = on ? '1' : '';
  el.classList.remove('ready');
  if(on){ void el.offsetWidth; el.classList.add('ready'); }
}
function refreshReady(){
  var titled = !!document.getElementById('es-title').value.trim();
  setReady(document.getElementById('es-next-doc'), esStep === 1 && files.length > 0 && titled);
  var rows = rcpts ? rcpts.querySelectorAll('.es-rcpt').length : 0;
  setReady(document.getElementById('es-next-rcpt'),
    esStep === 2 && rows > 0 && validRecipients().length === rows);
  var place = document.getElementById('es-openplace');
  setReady(place, esStep === 3 && place && !place.hidden);
  setReady(document.getElementById('es-doneplace'),
    !document.getElementById('es-place-sec').hidden && missingSignatureRecipients().length === 0);
  setReady(document.getElementById('es-send'), esStep === 4);
}

/* Whether a step can be opened yet, and why not if it cannot.

   The Continue buttons and the numbered steps along the top both ask this, so
   the wizard cannot be walked into a state one of them would have refused —
   and going back costs nothing, because a step behind the one you are on has
   already met its own conditions. */
function stepBlocker(n){
  if(n <= esStep) return null;
  if(n >= 2){
    if(!files.length) return 'Choose at least one PDF to continue';
    if(!document.getElementById('es-title').value.trim()) return 'Add a document title to continue';
  }
  if(n >= 3){
    var rows = rcpts ? rcpts.querySelectorAll('.es-rcpt').length : 0;
    if(!rows || validRecipients().length !== rows){
      return 'Add a name, email, and mobile number for every recipient';
    }
  }
  if(n >= 4){
    var missing = missingSignatureRecipients();
    if(missing.length) return 'Add a signature field for ' + missing.join(', ');
  }
  return null;
}

function goEsStep(n){
  esStep = Math.max(1, Math.min(4, n));
  if(window.navStep) window.navStep(esStep);
  document.querySelectorAll('#f-esign .es-pane').forEach(function(p){
    p.classList.toggle('active', Number(p.dataset.esPane) === esStep);
  });
  document.querySelectorAll('#f-esign .es-step').forEach(function(s){
    var at = Number(s.dataset.esGo);
    s.classList.toggle('active', at === esStep);
    s.classList.toggle('complete', at < esStep);
  });
  if(esStep === 3 && docs.length){
    if(suppressFieldAutosave){ restoreLocalFields(); suppressFieldAutosave=false; }
    openPlacer(); renderAllPages();
  }
  if(esStep === 4) refreshReview();
  // Leaving a step drops its nudge, so coming back to it nudges again.
  ['es-next-doc','es-next-rcpt','es-openplace','es-doneplace','es-send'].forEach(function(id){
    var el = document.getElementById(id); if(el){ el.dataset.ready = ''; el.classList.remove('ready'); }
  });
  refreshReady();
  var panel = document.getElementById('f-esign');
  if(panel) panel.scrollIntoView({ behavior:'smooth', block:'start' });
}
// Back and Forward between the steps. Nothing to go back to once a request is sent.
window.showEsStep = function(n){
  if(n !== 3) closePlacer();
  goEsStep(files.length || docs.length ? n : 1);
};
function validRecipients(){
  var complete = [];
  document.querySelectorAll('#es-rcpts .es-rcpt').forEach(function(r){
    var name=r.querySelector('.es-name').value.trim();
    var email=r.querySelector('.es-email').value.trim();
    var phone=r.querySelector('.es-phone').value.trim();
    if(name && email && phone) complete.push(r);
  });
  return complete;
}
function refreshReview(){
  var title=document.getElementById('es-title').value.trim();
  var doc=document.getElementById('es-review-doc');
  var people=document.getElementById('es-review-rcpts');
  var field=document.getElementById('es-review-fields');
  if(doc) doc.textContent=title || (files[0] && files[0].name) || 'No document selected';
  var count=validRecipients().length;
  if(people) people.textContent=count + (count===1?' recipient':' recipients');
  var atOnceRow=document.getElementById('es-atonce-row');
  if(atOnceRow) atOnceRow.hidden = count < 2;
  var atOnce = signAtOnce();
  var order=document.getElementById('es-order-summary');
  if(order) order.innerHTML = atOnce
    ? '<strong>Signing order</strong><br>Everyone at once: ' + recipientNames().map(esc).join(', ')
    : '<strong>Signing order</strong><br>' + recipientNames().map(function(n,i){
        return (i+1) + '. ' + esc(n) + (i<count-1?' → ':'');
      }).join(' ');
  if(field) field.textContent=fields.length ? fields.length + (fields.length===1?' field placed':' fields placed') : 'Fields required';
  var placeDoc=document.getElementById('es-place-doc');
  var placePeople=document.getElementById('es-place-rcpts');
  if(placeDoc) placeDoc.textContent=title || (files[0] && files[0].name) || 'No document selected';
  if(placePeople) placePeople.textContent=count + (count===1?' recipient':' recipients');
}
function missingSignatureRecipients(){
  return recipientNames().filter(function(_, i){
    return !fields.some(function(f){ return f.recipientIndex === i && f.type === 'signature'; });
  });
}
document.querySelectorAll('#f-esign [data-es-go]').forEach(function(b){ b.addEventListener('click',function(){
  var target = Number(b.dataset.esGo);
  if(target === esStep) return;
  var why = stepBlocker(target);
  if(why){ showT(why, 'error'); return; }
  closePlacer();            // it covers this very row of steps
  goEsStep(target);
}); });
document.querySelectorAll('#f-esign [data-es-back]').forEach(function(b){ b.addEventListener('click',function(){
  closePlacer(); goEsStep(Number(b.dataset.esBack));
}); });
document.getElementById('es-next-doc').addEventListener('click',function(){
  var why = stepBlocker(2);
  if(why){
    showT(why, 'error');
    if(files.length) document.getElementById('es-title').focus();
    return;
  }
  goEsStep(2);
});
document.getElementById('es-next-rcpt').addEventListener('click',function(){
  var why = stepBlocker(3);
  if(why){ showT(why, 'error'); return; }
  goEsStep(3);
});

/* ---- navigation -------------------------------------------------------- */
var _ST = window.ST;
window.ST = function(id){
  // Always call through, including for this page's own id. The base ST already
  // shows the right panel, clears the coverage tabs and hides the tab row on
  // pages the tabs do not belong to; skipping it left that row up, and left
  // the other top-nav link still highlighted.
  if(typeof _ST === 'function') _ST(id);
  setNav(id === 'esign');
  if(id === 'esign'){ loadList(); loadStorage(); bindViewTabs(); }
};
/* The tabs are written into the panel markup, which is inserted once; binding
   on first sight of the panel rather than at load keeps that order safe. */
var viewTabsBound = false;
function bindViewTabs(){
  if(viewTabsBound) return;
  var tabs = document.querySelectorAll('.es-view');
  if(!tabs.length) return;
  viewTabsBound = true;
  tabs.forEach(function(b){
    b.addEventListener('click', function(ev){ ev.preventDefault(); setView(b.dataset.view); });
  });
  var box = document.getElementById('es-q');
  if(box){
    var t = null;
    box.addEventListener('input', function(){
      clearTimeout(t);
      t = setTimeout(function(){ listOffset = 0; loadList(); }, 250);
    });
    box.addEventListener('keydown', function(ev){
      if(ev.key === 'Enter'){ ev.preventDefault(); clearTimeout(t); listOffset = 0; loadList(); }
      if(ev.key === 'Escape'){ box.value = ''; listOffset = 0; loadList(); }
    });
  }
}
function setNav(on){
  if(navBtn){ navBtn.style.background = on ? 'rgba(255,255,255,.15)' : 'none';
              navBtn.style.color      = on ? '#fff' : 'rgba(255,255,255,.7)'; }
  if(on && navEO){ navEO.style.background = 'none'; navEO.style.color = 'rgba(255,255,255,.7)'; }
}
if(navBtn){
  navBtn.addEventListener('click', function(e){
    e.preventDefault(); ST('esign');
  });
}
if(location.pathname === '/esign'){ ST('esign'); }

/* ---- file picker --------------------------------------------------------
   Several PDFs may be chosen. They are sent as one document, joined server
   side in the order shown, so the list below is the running order of the
   finished document — which is why it can be reordered.
   ------------------------------------------------------------------------ */
var files = [];
var MAX_FILES = 12, MAX_BYTES = 15 * 1024 * 1024;
var drop = document.getElementById('es-drop'), input = document.getElementById('es-input');
drop.addEventListener('click', function(){ input.click(); });
drop.addEventListener('dragover', function(e){ e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', function(){ drop.classList.remove('over'); });
drop.addEventListener('drop', function(e){
  e.preventDefault(); drop.classList.remove('over');
  if(e.dataTransfer.files && e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
});
input.addEventListener('change', function(){
  if(this.files.length) addFiles(this.files);
  this.value = '';                       // so the same file can be chosen again
});

function totalBytes(){ return files.reduce(function(n, f){ return n + f.size; }, 0); }

function addFiles(list){
  var added = 0;
  for (var i = 0; i < list.length; i++) {
    var f = list[i];
    if(f.type !== 'application/pdf'){ showT(f.name + ' is not a PDF', 'error'); continue; }
    if(files.length >= MAX_FILES){ showT('Up to ' + MAX_FILES + ' files', 'error'); break; }
    // Same name and size twice is a double drop, not a deliberate duplicate.
    if(files.some(function(x){ return x.name === f.name && x.size === f.size; })) continue;
    if(totalBytes() + f.size > MAX_BYTES){
      showT('Adding ' + f.name + ' would take the document over 15 MB', 'error');
      continue;
    }
    files.push(f); added++;
  }
  if(!added) { renderFiles(); return; }

  var t = document.getElementById('es-title');
  if(!t.value && files.length) t.value = files[0].name.replace(/\.pdf$/i, '');
  renderFiles();
  loadDocs();
}

function moveFile(i, by){
  var j = i + by;
  if(j < 0 || j >= files.length) return;
  var tmp = files[i]; files[i] = files[j]; files[j] = tmp;
  // Page numbers move with the files, so placed fields would land on the wrong
  // page. Clearing them is honest; silently remapping them is not.
  if(fields.length) showT('Fields cleared — the page order changed', 'info');
  renderFiles();
  loadDocs();
}

function removeFile(i){
  files.splice(i, 1);
  if(fields.length) showT('Fields cleared — the pages changed', 'info');
  fields = [];
  renderFiles();
  if(files.length) loadDocs();
  else {
    pdfDoc = null; docs = []; curPage = 1; pageCount = 1;
    closePlacer();
    var re = document.getElementById('es-openplace');
    if(re) re.hidden = true;
  }
}

document.getElementById('es-title').addEventListener('input', refreshReady);
document.getElementById('es-backforms').addEventListener('click', function(e){
  e.preventDefault(); ST(cameFrom);
});

/* What is waiting on the signature request, shown on the form panels.

   Saving a form for signature leaves the agent where they are, so the count is
   how they know it landed — and how they get to the request once they have
   filled in everything they mean to send. */
function renderFormCount(){
  var n = files.length;
  document.querySelectorAll('.fc .btn-row').forEach(function(row){
    if(row.closest('#f-esign')) return;
    var pill = row.querySelector('.es-ready-pill');
    if(!n){ if(pill) pill.remove(); return; }
    if(!pill){
      pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'es-ready-pill';
      pill.addEventListener('click', function(e){
        e.preventDefault(); ST('esign'); goEsStep(1);
      });
      row.insertBefore(pill, row.firstChild);
    }
    pill.textContent = n + (n === 1 ? ' form' : ' forms') + ' ready for signature — review & send →';
  });
}

function renderFiles(){
  renderFormCount();
  var el = document.getElementById('es-files');
  var label = document.getElementById('es-file');
  if(!files.length){
    el.innerHTML = '';
    label.textContent = 'Click to choose PDFs, or drop them here';
    return;
  }
  label.textContent = files.length === 1
    ? 'Add another PDF, or drop one here'
    : files.length + ' files — add another, or drop one here';

  el.innerHTML = files.map(function(f, i){
    var pages = docs[i] && docs[i].pages;
    return '<div class="es-doc">' +
      '<span class="es-doc-n">' + (i + 1) + '</span>' +
      '<span class="es-doc-name" title="' + esc(f.name) + '">' + esc(f.name) + '</span>' +
      '<span class="es-doc-meta">' + (pages ? pages + (pages === 1 ? ' page · ' : ' pages · ') : '') +
        Math.round(f.size / 1024) + ' KB</span>' +
      '<button type="button" data-mv="-1" data-i="' + i + '" title="Move up"' + (i === 0 ? ' disabled' : '') + '>&uarr;</button>' +
      '<button type="button" data-mv="1" data-i="' + i + '" title="Move down"' + (i === files.length - 1 ? ' disabled' : '') + '>&darr;</button>' +
      '<button type="button" data-rm="' + i + '" title="Remove" class="es-danger">&times;</button>' +
    '</div>';
  }).join('') +
  (files.length > 1
    ? '<div style="font-size:11px;color:var(--muted);margin-top:6px">Sent as one document, in this order.</div>'
    : '');

  el.querySelectorAll('[data-mv]').forEach(function(b){
    b.addEventListener('click', function(e){ e.preventDefault(); moveFile(+b.dataset.i, +b.dataset.mv); });
  });
  el.querySelectorAll('[data-rm]').forEach(function(b){
    b.addEventListener('click', function(e){ e.preventDefault(); removeFile(+b.dataset.rm); });
  });
}

/* ---- field placement --------------------------------------------------
   Laid out like a preparation studio: every field type visible per
   recipient, and one page shown at a time scaled to fit, so nothing has to
   be scrolled to reach a field or a part of the page.

   Coordinates stay normalised against the page, so they hold at whatever
   scale the page happens to be drawn here.
   ---------------------------------------------------------------------- */
var COLORS = ['#1a4a4a','#a35a19','#3b5aa3','#6b2f6b','#1a6b45'];
var TYPES = [
  { id: 'signature',    label: 'Signature' },
  { id: 'printed_name', label: 'Printed name' },
  { id: 'initials',     label: 'Initials'  },
  { id: 'date',         label: 'Date signed' },
  { id: 'checkbox',     label: 'Checkbox' },
  { id: 'text',         label: 'Text' },
];
/* Types nobody is asked to fill: they are taken from the signature itself. */
var AUTO_TYPES = { printed_name: 1 };
var fields = [], pdfDoc = null, curPage = 1, pageCount = 1;
var suppressFieldAutosave = false;
/* One entry per chosen file: its rendered document and how many pages it has.
   Page numbers run continuously across them, matching the merged PDF the
   server builds, so a field placed on "page 7" lands on page 7 of the result. */
var docs = [];
var DEFAULT_ZOOM = 1;
var zoom = DEFAULT_ZOOM;   // multiplier on the fit-to-screen scale; 1 = whole page visible
var pick = { recipientIndex: 0, type: 'signature' };
var stageEl, whoListEl;

function recipientNames(){
  var out = [];
  rcpts.querySelectorAll('.es-rcpt').forEach(function(r, i){
    out.push(r.querySelector('.es-name').value.trim() || ('Recipient ' + (i + 1)));
  });
  return out;
}

function previewInitials(name){
  return String(name || '').trim().split(/\s+/).filter(Boolean).map(function(part){ return part.charAt(0).toUpperCase(); }).join('').slice(0, 4) || 'AB';
}
/* The same zero-padded date the signing page stamps, so the preview is the
   string that will print rather than a near-enough version of it. */
function signerDateStr(){
  var d = new Date();
  return ('0' + (d.getMonth() + 1)).slice(-2) + '/' + ('0' + d.getDate()).slice(-2) + '/' + d.getFullYear();
}
function sampleFor(type, name){
  return ({ signature: '<span class="es-preview-signature">' + esc(name || 'Full name') + '</span>',
    printed_name: esc(name || 'Full name'),
    initials: esc(previewInitials(name)), date: signerDateStr(),
    checkbox: 'X', text: 'Enter text' })[type] || '';
}
function refreshWho(){
  whoListEl = document.getElementById('es-who-list');
  if(!whoListEl) return;
  var names = recipientNames();
  if(pick.recipientIndex >= names.length) pick.recipientIndex = 0;
  fields = fields.filter(function(f){ return f.recipientIndex < names.length; });

  whoListEl.innerHTML = names.map(function(nm, i){
    var c = COLORS[i % COLORS.length];
    return '<div class="es-who" style="border-left-color:' + c + '">' +
      '<div class="es-who-name" style="color:' + c + '">' + esc(nm) + '</div>' +
      '<div class="es-chips">' + TYPES.map(function(t){
        return '<button type="button" class="es-chip" style="border-color:' + c + ';color:' + c + '"' +
          ' data-r="' + i + '" data-t="' + t.id + '" aria-label="Drag ' + t.label + ' for ' + esc(nm) + '">' +
          '<span class="es-field-sample">' + sampleFor(t.id, nm) + '</span><small>' + t.label + '</small></button>';
      }).join('') + '</div></div>';
  }).join('');

  whoListEl.querySelectorAll('.es-chip').forEach(function(btn){
    btn.addEventListener('pointerdown', beginFieldDrag);
  });
  drawFields();
}

var measureCanvas;
function textWidth(text, font){
  measureCanvas = measureCanvas || document.createElement('canvas');
  var ctx = measureCanvas.getContext('2d');
  ctx.font = font;
  return ctx.measureText(String(text || '')).width;
}

/* The size of the document's own text, wherever the field is being dropped.

   Read off the page's text layer: the nearest line's font size in points, or
   the median of the nearest few where they disagree. A scanned page carries no
   text layer, so 11pt stands in — about the size of body text on a form. */
var pageText = {};
function docTextSize(pageNum, xf, yf){
  var items = pageText[pageNum];
  if(!items || !items.length) return 11;
  var band = items.filter(function(t){ return Math.abs(t.yf - yf) < 0.02; });
  if(!band.length){
    band = items.slice().sort(function(a, b){
      return (Math.abs(a.yf - yf) * 3 + Math.abs(a.xf - xf)) -
             (Math.abs(b.yf - yf) * 3 + Math.abs(b.xf - xf));
    }).slice(0, 5);
  }
  var sizes = band.map(function(t){ return t.size; }).sort(function(a, b){ return a - b; });
  var mid = sizes[Math.floor(sizes.length / 2)];
  if(!(mid > 0)) return 11;
  // Held to the range real body text lives in. A page whose only text is a
  // banner headline should not hand out fields the size of the headline.
  return Math.max(6, Math.min(16, mid));
}

var measureCanvas;
function textWidth(text, font){
  measureCanvas = measureCanvas || document.createElement('canvas');
  var ctx = measureCanvas.getContext('2d');
  ctx.font = font;
  return ctx.measureText(String(text || '')).width;
}

/* How big a field should arrive, in PDF points.

   Two things decide it. The document sets the scale: a field dropped on a form
   set in 9pt text comes in smaller than one dropped on a 14pt page, so the
   signature ends up sitting on the line rather than towering over it. What goes
   in the field sets the width: a signature for "Bartholomew Featherstonehaugh"
   needs a wider box than one for "Al Ng".

   Points rather than screen pixels, so the same drop lands the same size at any
   zoom. The resize handle still has the last word. */
function dropSize(type, name, docSize){
  var u = docSize || 11;                       // the document's own text size
  if(type === 'checkbox') return { w: u * 1.4, h: u * 1.4 };
  if(type === 'date'){
    return { w: textWidth(new Date().toLocaleDateString('en-US'), u + 'px system-ui') + u, h: u * 1.6 };
  }
  if(type === 'initials'){
    var iw = textWidth(previewInitials(name), '600 ' + u + 'px system-ui');
    return { w: Math.max(u * 2.4, iw + u), h: u * 1.8 };
  }
  if(type === 'printed_name'){
    // It prints as type, not as handwriting, so it is sized like the type
    // around it rather than like a signature.
    var pw = textWidth(name || 'Full name', u + 'px system-ui');
    return { w: Math.max(u * 6, Math.min(u * 26, pw + u)), h: u * 1.6 };
  }
  if(type === 'signature'){
    // Twice the height of the text it sits among: a signature reads as a
    // signature without overwhelming the line it is written on.
    var h = u * 2;
    var sw = textWidth(name || 'Full name', 'italic ' + (u * 1.5) + 'px "Segoe Script","Brush Script MT",cursive');
    return { w: Math.max(h * 2.5, Math.min(h * 9, sw + u * 2)), h: h };
  }
  return { w: u * 15, h: u * 1.7 };   // text: a starting box, which grows as it is typed into
}

function beginFieldDrag(e){
  if(e.button !== 0 && e.pointerType === 'mouse') return;
  e.preventDefault();
  var source = e.currentTarget;
  var index = Number(source.dataset.r), type = source.dataset.t;
  var ghost = document.createElement('div');
  ghost.className = 'es-drag-ghost';
  ghost.style.borderColor = COLORS[index % COLORS.length];
  ghost.innerHTML = source.innerHTML;
  document.body.appendChild(ghost);
  function move(ev){
    ghost.style.left = (ev.clientX - 75) + 'px';
    ghost.style.top = (ev.clientY - 22) + 'px';
    var scroll = document.getElementById('es-stage-inner');
    var rect = scroll.getBoundingClientRect();
    if(ev.clientX >= rect.left && ev.clientX <= rect.right){
      if(ev.clientY > rect.bottom - 35) scroll.scrollTop += 16;
      if(ev.clientY < rect.top + 35) scroll.scrollTop -= 16;
    }
  }
  function up(ev){
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    var layer = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.es-layer');
    ghost.remove();
    if(!layer) return;
    var rect = layer.getBoundingClientRect();
    var holder = layer.parentElement;
    var pw = Number(holder.dataset.pw) || 612, ph = Number(holder.dataset.ph) || 792;
    var pageNum = Number(holder.dataset.page);
    /* The first field of a type on a page sets the size for the rest of that
       type on that page.

       A size otherwise comes from the document's own text where the field
       lands, and from the name going in it — so two signatures a few lines
       apart, or for people with names of different lengths, come out
       different heights. On the page that reads as a mistake rather than as
       the measurement it is. Matched on type and page only: it is the column
       of boxes down one page that has to line up. */
    var twin = null;
    for(var ti = 0; ti < fields.length; ti++){
      if(fields[ti].page === pageNum && fields[ti].type === type){ twin = fields[ti]; break; }
    }
    var w, h;
    if(twin){
      w = twin.w; h = twin.h;
    } else {
      var size = dropSize(type, recipientNames()[index],
        docTextSize(pageNum, (ev.clientX - rect.left) / rect.width, (ev.clientY - rect.top) / rect.height));
      w = Math.min(size.w / pw, 1); h = Math.min(size.h / ph, 1);
    }
    var x = Math.max(0, Math.min(1 - w, (ev.clientX - rect.left) / rect.width  - w / 2));
    var y = Math.max(0, Math.min(1 - h, (ev.clientY - rect.top)  / rect.height - h / 2));
    fields.push({ page:pageNum, type:type, recipientIndex:index,
      x:x, y:y, w:w, h:h });
    drawFields();
  }
  function cancel(){ window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); ghost.remove(); }
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up, { once:true });
  window.addEventListener('pointercancel', cancel, { once:true });
  move(e);
}

function loadPdfJs(){
  if(window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  return new Promise(function(res, rej){
    var sc = document.createElement('script');
    sc.src = '/vendor/pdfjs/pdf.min.js';
    sc.onload = function(){
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        '/vendor/pdfjs/pdf.worker.min.js';
      res(window.pdfjsLib);
    };
    sc.onerror = function(){ rej(new Error('Could not load the PDF viewer')); };
    document.head.appendChild(sc);
  });
}

/* The workspace covers the page while it is open, so the page behind it is
   frozen rather than scrolling underneath. */
function openPlacer(){
  document.getElementById('es-place-sec').hidden = false;
  document.body.style.overflow = 'hidden';
}
function closePlacer(){
  document.getElementById('es-place-sec').hidden = true;
  document.body.style.overflow = '';
  var re = document.getElementById('es-openplace');
  if(re) re.hidden = !pdfDoc;
  refreshReady();
}

/* Reads the chosen PDFs so page counts are known and the editor has something
   to draw. It deliberately does not open the editor: with several files the
   running order has to be settled first, and a full-screen editor covering the
   file list is no place to settle it. The sender opens it when ready. */
async function loadDocs(){
  if(!files.length) return;
  suppressFieldAutosave = true;
  stageEl = document.getElementById('es-stage-inner');
  fields = []; curPage = 1; zoom = DEFAULT_ZOOM;
  var openNow = !document.getElementById('es-place-sec').hidden;
  if(openNow) stageEl.innerHTML = '<div style="padding:24px;font-size:12.5px;color:var(--muted)">Rendering document…</div>';
  refreshWho();
  var note = document.getElementById('es-docnote');
  if(note) note.textContent = 'Reading…';
  try {
    var pdfjs = await loadPdfJs();
    docs = [];
    for (var i = 0; i < files.length; i++) {
      var doc = await pdfjs.getDocument({ data: await files[i].arrayBuffer() }).promise;
      docs.push({ doc: doc, pages: doc.numPages });
    }
    showPlaceProblem(null);
    pageCount = docs.reduce(function(n, d){ return n + d.pages; }, 0);
    pdfDoc = docs.length ? docs[0].doc : null;
    renderFiles();                       // page counts are known now
    if(note) note.textContent = '';
    if(openNow){ restoreLocalFields(); suppressFieldAutosave=false; await renderAllPages(); }
  } catch(e){
    pdfDoc = null; docs = [];
    if(note) note.textContent = e.message + ' — choose a readable PDF before continuing.';
    // The same failure, said on the placement step. Without this the step
    // renders with no controls and no reason, which reads as the feature
    // having been removed.
    showPlaceProblem(e.message);
    if(openNow) stageEl.innerHTML = '<div style="padding:16px;font-size:12.5px;color:#a32219;max-width:420px">' +
      esc(e.message) + '. Choose a readable PDF before continuing.</div>';
  }
  if(!pdfDoc) suppressFieldAutosave = false;
  var re = document.getElementById('es-openplace');
  if(re) re.hidden = !pdfDoc;
}

/* A continuous page number -> the file holding it, and the page within it. */
function locate(n){
  var left = n;
  for (var i = 0; i < docs.length; i++) {
    if (left <= docs[i].pages) return { docIndex: i, doc: docs[i].doc, local: left };
    left -= docs[i].pages;
  }
  return null;
}

// Render the whole document as one continuous stack. Fields stay normalized to
// each page, while the sender can scroll naturally from beginning to end.
async function renderAllPages(){
  if(!docs.length) return;
  var previousScroll = stageEl.scrollTop;
  var availW = Math.max(280, (stageEl.clientWidth || 760) - 54);
  stageEl.innerHTML = '';
  for(var n = 1; n <= pageCount; n++){
    var at = locate(n);
    if(!at) continue;
    var page = await at.doc.getPage(at.local);
    var v1 = page.getViewport({ scale: 1 });
    var fit = Math.min(availW / v1.width, 1.5);
    var cssScale = Math.min(fit * zoom, 4);
    var density = Math.min(window.devicePixelRatio || 1, 2.5);
    var vp = page.getViewport({ scale: cssScale * density });
    var wrap = document.createElement('div');
    wrap.className = 'es-page-wrap';
    var label = document.createElement('div');
    label.className = 'es-pgnum';
    label.textContent = 'Page ' + n + ' of ' + pageCount +
      (files.length > 1 && files[at.docIndex] ? ' · ' + files[at.docIndex].name : '');
    wrap.appendChild(label);
    var holder = document.createElement('div');
    holder.className = 'es-page'; holder.dataset.page = n;
    // The page's own size in points. Field sizes are worked out in points so a
    // field lands the same size whatever the editor happens to be zoomed to.
    holder.dataset.pw = v1.width; holder.dataset.ph = v1.height;
    var cv = document.createElement('canvas');
    cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
    cv.style.width = Math.round(v1.width * cssScale) + 'px';
    cv.style.height = Math.round(v1.height * cssScale) + 'px';
    holder.appendChild(cv);
    var layer = document.createElement('div');
    layer.className = 'es-layer'; holder.appendChild(layer);
    wrap.appendChild(holder); stageEl.appendChild(wrap);
    await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    // The page's own text, in points and page fractions, so a field dropped
    // here can come in at the size of the type around it.
    try {
      var tc = await page.getTextContent();
      pageText[n] = tc.items.filter(function(it){ return String(it.str || '').trim(); })
        .map(function(it){
          var t = it.transform;
          return { xf: t[4] / v1.width, yf: 1 - t[5] / v1.height, size: Math.hypot(t[1], t[3]) };
        });
    } catch(_) { pageText[n] = []; }
  }
  document.getElementById('es-pgnum').textContent = pageCount + (pageCount === 1 ? ' page' : ' pages') + ' · scroll to review all';
  document.getElementById('es-zlvl').textContent = Math.round(zoom * 100) + '%';
  drawFields();
  stageEl.scrollTop = previousScroll;
}

/* Draws a field's preview at the size it will actually print.

   Typed values — a date, a printed name, text — are laid out the way the
   server lays them out: up to 12pt, shrunk half a point at a time until the
   wrapped value fits the box. A drawn signature is fitted to the box the way
   pdf-lib fits it, keeping its shape and centred, so it fills the height and
   sits narrower than the box when the box is the wider shape.

   Everything is worked in points and then multiplied by however many screen
   pixels the page is currently being shown at per point, so the preview is
   true size at any zoom — and it is redrawn as the field is dragged out, so a
   box made bigger shows bigger type rather than the same type in a bigger box.
   ------------------------------------------------------------------------- */

/* The same shrink-to-fit the server runs, in points. Mirrors layoutValue and
   wrapToWidth in services/esign.js; the two have to agree or the preview
   stops telling the truth. */
function pdfWrap(text, wPt, sizePt){
  var font = sizePt + 'px Helvetica, Arial, sans-serif';
  var fits = function(str){ return textWidth(str, font) <= wPt; };
  var lines = [], line = '';
  var words = String(text).split(/\s+/).filter(Boolean);
  for(var i = 0; i < words.length; i++){
    var word = words[i];
    while(!fits(word)){
      var cut = word.length - 1;
      while(cut > 1 && !fits(word.slice(0, cut))) cut -= 1;
      if(cut <= 1) return null;
      if(line){ lines.push(line); line = ''; }
      lines.push(word.slice(0, cut));
      word = word.slice(cut);
    }
    var next = line ? line + ' ' + word : word;
    if(fits(next)) line = next;
    else { if(line) lines.push(line); line = word; }
  }
  if(line) lines.push(line);
  return lines.length ? lines : [''];
}
function pdfTextSize(text, wPt, hPt){
  var start = Math.min(12, Math.max(4, hPt * 0.7));
  for(var size = start; size >= 4; size -= 0.5){
    var lines = pdfWrap(text, wPt, size);
    if(lines && lines.length * (size * 1.18) <= hPt) return size;
  }
  return 4;
}

function fitPreview(el, f, wPx, hPx, pxPerPt){
  var sample = el.querySelector('.es-field-sample');
  if(!sample || !pxPerPt) return;
  var wPt = wPx / pxPerPt, hPt = hPx / pxPerPt;
  var label = sample.parentElement;
  if(label && !label.classList.contains('es-fld-label')) label = null;

  if(f.type === 'signature' || f.type === 'initials'){
    // A drawn mark is scaled to the box without distorting it, so it fills the
    // height unless its own width runs out first. The 1.2 puts the ink of a
    // script face against the edges of the box rather than its em box, which
    // would leave the preview a fifth short of what prints.
    var mark = sample.querySelector('.es-preview-signature') || sample;
    var target = hPx * 1.2;
    mark.style.display = 'inline-block';
    mark.style.lineHeight = '1';
    mark.style.fontSize = target + 'px';
    if(label) label.style.padding = '0';
    // Measured off-document: the box clips the mark, so its own scrollWidth
    // understates how wide it wants to be.
    var cs = getComputedStyle(mark);
    var natural = textWidth(mark.textContent,
      cs.fontStyle + ' ' + cs.fontWeight + ' ' + target + 'px ' + cs.fontFamily);
    if(natural > wPx && natural > 0) mark.style.fontSize = (target * wPx / natural) + 'px';
    return;
  }

  // A typed value is drawn from the box's left edge, vertically centred — not
  // centred across it — so the preview sits where the value will sit.
  var text = sample.textContent || '';
  var size = pdfTextSize(text, wPt, hPt);
  el.style.justifyContent = 'flex-start';
  if(label){
    label.style.padding = '0';
    label.style.textAlign = 'left';
    label.style.width = '100%';
  }
  sample.style.fontFamily = 'Helvetica, Arial, sans-serif';
  sample.style.fontWeight = '400';
  sample.style.lineHeight = '1.18';
  sample.style.whiteSpace = 'normal';
  sample.style.fontSize = (size * pxPerPt) + 'px';
}

function drawFields(){
  refreshReady();
  var c = document.getElementById('es-count');
  if(c) c.textContent = fields.length + (fields.length === 1 ? ' field placed' : ' fields placed');
  refreshReview();
  saveLocalFields();
  if(!stageEl) return;
  var names = recipientNames();
  var LABEL = {}; TYPES.forEach(function(t){ LABEL[t.id] = t.label; });
  stageEl.querySelectorAll('.es-page').forEach(function(holder){
    var pageNum = Number(holder.dataset.page);
    var layer = holder.querySelector('.es-layer');
    layer.innerHTML = '';
    var r = layer.getBoundingClientRect();
    // How many screen pixels the page is currently drawn at, per PDF point.
    var pxPerPt = r.width / (Number(holder.dataset.pw) || 612);
    fields.forEach(function(f, idx){
    if(f.page !== pageNum) return;
    var color = COLORS[f.recipientIndex % COLORS.length];
    var el = document.createElement('div');
    el.className = 'es-fld';
    el.style.cssText = 'left:' + (f.x * r.width) + 'px;top:' + (f.y * r.height) + 'px;' +
      'width:' + (f.w * r.width) + 'px;height:' + (f.h * r.height) + 'px;' +
      'border-color:' + color + ';background:' + color + '1a;color:' + color;
    // A text field can be typed into here and now. Anything typed is the
    // agent's own entry: it prints with the document and is not asked of the
    // signer. Left empty, it stays a box for them to fill.
    var typed = f.type === 'text' && String(f.value || '').trim();
    var inner = f.type === 'text'
      ? '<textarea class="es-fld-text" rows="1" ' +
          'placeholder="Type here, or leave for the signer" ' +
          'aria-label="Text for this field">' + esc(f.value || '') + '</textarea>' +
        '<span class="es-fld-tag">' + (typed ? 'You fill this' : 'Signer fills this') + '</span>'
      // The box holds nothing but the preview, at the size it will print. The
      // label that says whose field this is sits below the box, where it
      // cannot be mistaken for part of the document.
      : '<span class="es-fld-label"><span class="es-field-sample">' +
          sampleFor(f.type, names[f.recipientIndex]) + '</span></span>' +
        '<span class="es-fld-tag">' + esc(LABEL[f.type] || f.type) + ' · ' +
          esc(names[f.recipientIndex] || '') +
          (AUTO_TYPES[f.type] ? ' · fills itself' : '') + '</span>';

    el.innerHTML = inner +
      '<span class="es-del" title="Delete this field" aria-label="Delete this field">&times;</span>' +
      '<span class="es-rz" title="Resize"></span>';

    fitPreview(el, f, f.w * r.width, f.h * r.height, pxPerPt);

    var box = el.querySelector('.es-fld-text');
    if(box){
      // There is no ceiling on what can go in a text field, so the box grows
      // down to hold it. What is on screen is then what prints: the same text,
      // wrapped to the same width.
      var grow = function(){
        var lr = layer.getBoundingClientRect();
        box.style.height = 'auto';
        var needed = Math.max(20, box.scrollHeight + 10);   // 5px inset, top and bottom
        if(needed > f.h * lr.height){
          f.h = Math.min(1 - f.y, needed / lr.height);
          el.style.height = (f.h * lr.height) + 'px';
        }
        box.style.height = '';
      };
      // Typing must not drag the field out from under the cursor.
      box.addEventListener('pointerdown', function(e){ e.stopPropagation(); });
      box.addEventListener('input', function(){
        f.value = this.value;
        var tag = el.querySelector('.es-fld-tag');
        if(tag) tag.textContent = String(f.value || '').trim() ? 'You fill this' : 'Signer fills this';
        grow();
        saveLocalFields();
      });
      requestAnimationFrame(grow);       // a restored value sizes its box too
    }

    el.querySelector('.es-del').addEventListener('pointerdown', function(e){
      e.stopPropagation(); fields.splice(idx, 1); drawFields();
    });
    el.querySelector('.es-rz').addEventListener('pointerdown', function(e){
      e.stopPropagation(); e.preventDefault();
      var lr = layer.getBoundingClientRect();
      function move(ev){
        f.w = Math.max(0.03, Math.min(1 - f.x, (ev.clientX - lr.left) / lr.width  - f.x));
        f.h = Math.max(0.012, Math.min(1 - f.y, (ev.clientY - lr.top)  / lr.height - f.y));
        el.style.width = (f.w * lr.width) + 'px';
        el.style.height = (f.h * lr.height) + 'px';
        fitPreview(el, f, f.w * lr.width, f.h * lr.height,
                   lr.width / (Number(layer.parentElement.dataset.pw) || 612));
      }
      function up(){ window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); saveLocalFields(); }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once:true });
    });
    el.addEventListener('pointerdown', function(e){
      if(e.target.classList.contains('es-del') || e.target.classList.contains('es-rz')) return;
      e.stopPropagation(); e.preventDefault();
      var lr = layer.getBoundingClientRect();
      var offX = e.clientX - (lr.left + f.x * lr.width);
      var offY = e.clientY - (lr.top + f.y * lr.height);
      function move(ev){
        f.x = Math.max(0, Math.min(1 - f.w, (ev.clientX - offX - lr.left) / lr.width));
        f.y = Math.max(0, Math.min(1 - f.h, (ev.clientY - offY - lr.top) / lr.height));
        el.style.left = (f.x * lr.width) + 'px';
        el.style.top  = (f.y * lr.height) + 'px';
      }
      function up(){ window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); saveLocalFields(); }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up, { once:true });
    });
    layer.appendChild(el);
    });
  });
}

/* Says why the placement step is empty, on the step itself. */
function showPlaceProblem(msg){
  var box = document.getElementById('es-place-problem');
  if(!box) return;
  if(!msg){ box.hidden = true; return; }
  document.getElementById('es-place-problem-text').textContent =
    msg + ' Field placement needs the document to load first.';
  box.hidden = false;
}
document.getElementById('es-place-retry').addEventListener('click', function(e){
  e.preventDefault();
  showPlaceProblem(null);
  loadDocs().then(function(){ if(docs.length) goEsStep(3); });
});

function localFieldKey(){ return 'esign-fields:' + files.map(function(f){return f.name + ':' + f.size;}).join('|'); }
function saveLocalFields(){
  if(!files.length || suppressFieldAutosave) return;
  try { localStorage.setItem(localFieldKey(), JSON.stringify(fields)); } catch(_) {}
}
function restoreLocalFields(){
  // A draft reopened from the server already holds the fields that were saved
  // with it. The local autosave is keyed on file name and size, so a resumed
  // draft matches an older key and would otherwise overwrite the real thing.
  if(resumeId){ refreshWho(); return; }
  try {
    var saved = JSON.parse(localStorage.getItem(localFieldKey()) || '[]');
    if(Array.isArray(saved) && saved.every(function(f){return f.page>=1 && f.page<=pageCount;})) fields=saved;
  } catch(_) {}
  refreshWho();
}

function setZoom(z){ zoom = Math.max(0.5, Math.min(3, z)); renderAllPages(); }
document.getElementById('es-zin').addEventListener('click',  function(e){ e.preventDefault(); setZoom(zoom + 0.25); });
document.getElementById('es-zout').addEventListener('click', function(e){ e.preventDefault(); setZoom(zoom - 0.25); });
document.getElementById('es-zfit').addEventListener('click', function(e){ e.preventDefault(); setZoom(1); });
document.getElementById('es-zlvl').textContent = Math.round(DEFAULT_ZOOM * 100) + '%';

var refitTimer = null;
window.addEventListener('resize', function(){
  if(!pdfDoc) return;
  clearTimeout(refitTimer);
  refitTimer = setTimeout(function(){ renderAllPages(); }, 180);
});

document.getElementById('es-clearfields').addEventListener('click', function(e){ e.preventDefault(); fields = []; drawFields(); });
/* The id of the draft being continued, or null for a new request. Everything
   that writes has to know which of the two it is doing. */
var resumeId = null;

/* Saves the request without sending it: the document, the recipients and the
   fields as they stand, to be picked up later. */
async function saveDraftAndExit(btn){
  var title = document.getElementById('es-title').value.trim();
  if(!title){ showT('Give the document a title before saving', 'error'); goEsStep(1); return; }
  var list = collectRecipients();
  if(!list.length){ showT('Add a recipient before saving', 'error'); goEsStep(2); return; }

  var was = btn ? btn.textContent : '';
  if(btn){ btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    if(resumeId){
      var r = await fetch('/api/esign/envelopes/' + resumeId + '/draft', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ title: title, recipients: JSON.stringify(list),
          fields: JSON.stringify(fields), signAtOnce: signAtOnce(),
          policyState: policyState(), feeAgreementWaived: feeAgreementWaived() }, esFiling())),
      });
      var d = await r.json();
      if(!r.ok || !d.success) throw new Error(d.error || 'Could not save');
    } else {
      if(!files.length) throw new Error('Choose a PDF first');
      var fd = new FormData();
      files.forEach(function(f){ fd.append('document', f); });
      fd.append('title', title);
      fd.append('signAtOnce', signAtOnce() ? '1' : '');
      fd.append('policyState', policyState());
      fd.append('formKinds', Object.keys(attachedKinds).join(','));
      fd.append('sourceSubmissions', attachedSubmissions.join(','));
      fd.append('feeAgreementWaived', feeAgreementWaived() ? '1' : '');
      fd.append('insuredName', esFiling().insuredName);
      fd.append('policyNumber', esFiling().policyNumber);
      fd.append('recipients', JSON.stringify(list));
      fd.append('fields', JSON.stringify(fields));
      fd.append('language', document.getElementById('es-lang').value);
      var r2 = await fetch('/api/esign/envelopes', { method: 'POST', body: fd });
      var d2 = await r2.json();
      if(!r2.ok || !d2.success) throw new Error(d2.error || 'Could not save');
    }
    showT('Saved. Pick it up from the list below whenever you are ready.', 'success');
    closePlacer();
    resetForm();
    loadList();
  } catch(err){
    showT(err.message, 'error');
  } finally {
    if(btn){ btn.disabled = false; btn.textContent = was; }
  }
}

function collectRecipients(){
  var list = [];
  rcpts.querySelectorAll('.es-rcpt').forEach(function(r){
    var n = r.querySelector('.es-name').value.trim(), e = r.querySelector('.es-email').value.trim();
    var ph = r.querySelector('.es-phone').value.trim();
    if(n && e && ph) list.push({ name: n, email: e, phone: ph, delivery: 'both' });
  });
  return list;
}

document.getElementById('es-savedraft').addEventListener('click', function(e){
  e.preventDefault(); saveDraftAndExit(this);
});

document.getElementById('es-doneplace').addEventListener('click', async function(e){
  e.preventDefault();
  var missing = missingSignatureRecipients();
  if(missing.length){ showT('Add a signature field for ' + missing.join(', '), 'error'); return; }
  closePlacer(); goEsStep(4);
});
/* Leaves field placement for the recipients, keeping whatever has been placed.
   Correcting a name or adding a signer is a normal thing to need half way
   through, and it should not cost the fields already positioned. */
document.getElementById('es-placeback').addEventListener('click', function(e){
  e.preventDefault();
  closePlacer();
  goEsStep(2);
});
document.getElementById('es-openplace').addEventListener('click', function(e){
  e.preventDefault();
  if(!docs.length) return;
  openPlacer();
  renderAllPages();
});
document.addEventListener('keydown', function(e){
  // Escape closes the editor rather than refusing to. The fields placed so far
  // are kept, and step three still shows the way back into it.
  if(e.key === 'Escape' && !document.getElementById('es-place-sec').hidden){
    closePlacer();
    var re = document.getElementById('es-openplace');
    if(re) re.focus();
  }
});

/* ---- recipients -------------------------------------------------------- */
// Ticking the box changes what the review panel says is about to happen, so
// it has to redraw.
document.addEventListener('change', function(e){
  if(e.target && e.target.id === 'es-atonce'){ refreshReview(); refreshReady(); }
});

/* Washington requires the broker fee to be disclosed and agreed in writing
   before it is charged, so a WA policy going out for signature should not go
   without its fee agreement. The check only fires on what the portal knows it
   attached: a PDF chosen from disk could be anything, and blocking a send over
   a document we cannot identify would be worse than not checking.
   A fee agreement signed earlier is a real case, so there is a way to say so,
   and saying so is recorded on the request. */
function policyState(){
  var el = document.getElementById('es-state');
  return ((el && el.value) || '').trim().toUpperCase();
}
function feeAgreementRequired(){
  return policyState() === 'WA' && !!attachedKinds.coverage && !attachedKinds.fee;
}
function feeAgreementWaived(){
  var cb = document.getElementById('es-fee-waived');
  return !!(cb && cb.checked);
}
function refreshFeeRule(){
  var box = document.getElementById('es-fee-required');
  if(box) box.hidden = !feeAgreementRequired();
}
document.addEventListener('input', function(e){
  if(e.target && e.target.id === 'es-state') refreshFeeRule();
});

/* Whether the recipients may sign in any order. Only ever on with more than
   one of them, so a single-signer request cannot be marked parallel. */
function signAtOnce(){
  var cb = document.getElementById('es-atonce');
  return !!(cb && cb.checked && validRecipients().length > 1);
}

var rcpts = document.getElementById('es-rcpts');
rcpts.addEventListener('input', refreshReady);
var savedRecipients = [];
function renumberRecipients(){
  rcpts.querySelectorAll('.es-rcpt').forEach(function(row, i){
    row.querySelector('.es-rcpt-num').textContent = String(i + 1);
  });
  refreshWho();
}
/* Fills the rest of a row in from a saved contact.

   Two rules keep it from doing damage. It never replaces something typed by
   hand — only an empty box, or one still holding what this autofill last put
   there, so correcting the name to a different saved person does update the
   rest. And when it fills the box the caret is already in, it leaves the text
   selected: the match arrives on the blur of the field before it, so without
   that the next keystroke landed after the saved number and the two ran
   together in the same box. */
function applySavedPerson(row, person){
  if(!person) return;
  // A tick late on purpose: the match is found as a field is left, and until
  // focus has landed on the next box there is no telling where the caret is.
  setTimeout(function(){
    [['.es-name','name'], ['.es-email','email'], ['.es-phone','phone']].forEach(function(pair){
      var el = row.querySelector(pair[0]), val = person[pair[1]] || '';
      if(el.value && el.value !== el.dataset.autofilled) return;
      el.value = val;
      el.dataset.autofilled = val;
      if(el === document.activeElement && val) el.select();
    });
    refreshWho();
  }, 0);
}
function addRecipient(name, email, phone){
  var row = document.createElement('div');
  row.className = 'es-rcpt es-rcpt3';
  row.innerHTML = '<div class="es-rcpt-num">' + (rcpts.children.length + 1) + '</div>' +
                  '<label><span>Full legal name</span><input type="text" class="es-name" list="es-name-suggestions" autocomplete="off" placeholder="e.g. Maria Hernandez"></label>' +
                  '<label><span>Email address</span><input type="email" class="es-email" list="es-email-suggestions" autocomplete="off" placeholder="maria@example.com"></label>' +
                  '<label><span>Mobile number (required)</span><input type="tel" class="es-phone" placeholder="(509) 555-0123" required></label>' +
                  '<span class="es-rcpt-nav"><button type="button" class="es-up" aria-label="Move signer earlier">↑</button><button type="button" class="es-down" aria-label="Move signer later">↓</button></span>' +
                  '<button class="es-x" type="button" title="Remove">&times;</button>';
  row.querySelector('.es-x').addEventListener('click', function(){
    if(rcpts.children.length > 1){
      var at=Array.from(rcpts.children).indexOf(row);
      var before=fields.length;
      fields=fields.filter(function(f){return f.recipientIndex!==at;}).map(function(f){
        return Object.assign({}, f, {recipientIndex:f.recipientIndex>at?f.recipientIndex-1:f.recipientIndex});
      });
      // Their fields go with them. Said out loud, because it happens on a step
      // where the document is not on screen to show it.
      var gone=before-fields.length;
      if(gone) showT(gone + (gone===1?' field':' fields') + ' removed with them', 'info');
      row.remove(); renumberRecipients();
    }
  });
  function move(by){
    var at=Array.from(rcpts.children).indexOf(row), target=at+by;
    if(target<0 || target>=rcpts.children.length) return;
    var other=rcpts.children[target];
    if(by<0) rcpts.insertBefore(row, other); else rcpts.insertBefore(other, row);
    fields.forEach(function(f){ if(f.recipientIndex===at) f.recipientIndex=target;
      else if(f.recipientIndex===target) f.recipientIndex=at; });
    renumberRecipients();
  }
  row.querySelector('.es-up').addEventListener('click', function(){ move(-1); });
  row.querySelector('.es-down').addEventListener('click', function(){ move(1); });
  row.querySelector('.es-name').addEventListener('input', refreshWho);
  ['.es-name','.es-email'].forEach(function(selector){
    row.querySelector(selector).addEventListener('change', function(){
      var val=this.value.trim().toLowerCase();
      var matches=savedRecipients.filter(function(p){return String(p[selector==='.es-name'?'name':'email']).toLowerCase()===val;});
      if(matches.length===1) applySavedPerson(row, matches[0]);
    });
  });
  if(name)  row.querySelector('.es-name').value = name;
  if(email) row.querySelector('.es-email').value = email;
  if(phone) row.querySelector('.es-phone').value = phone;
  rcpts.appendChild(row);
  renumberRecipients();
}
document.getElementById('es-add').addEventListener('click', function(e){ e.preventDefault(); addRecipient(); refreshWho(); });
addRecipient();

async function loadSavedRecipients(){
  try {
    var r = await fetch('/api/esign/recipients');
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not load saved recipients');
    savedRecipients = d.recipients || [];
    ['name','email'].forEach(function(key){
      var list=document.getElementById('es-' + key + '-suggestions');
      list.innerHTML='';
      savedRecipients.forEach(function(person){
        var option=document.createElement('option'); option.value=person[key];
        option.label=key==='name'?person.email:person.name;
        list.appendChild(option);
      });
    });
  } catch(e) {
    console.warn('saved recipients:', e.message);
  }
}
loadSavedRecipients();

// Prefill from the client details already on the page, when they're there.
var gName = document.getElementById('global-client-name');
var gMail = document.getElementById('global-client-email');
function prefill(){
  var first = rcpts.querySelector('.es-rcpt');
  if(!first) return;
  var n = first.querySelector('.es-name'), m = first.querySelector('.es-email');
  if(gName && gName.value && !n.value) n.value = gName.value;
  if(gMail && gMail.value && !m.value) m.value = gMail.value;
  refreshWho();
}
if(gName) gName.addEventListener('input', prefill);
if(gMail) gMail.addEventListener('input', prefill);

/* Who the document is about and which policy it belongs to. Optional, and only
   ever used to name the signed PDF. */
function esFiling(){
  var i = document.getElementById('es-insured'), p = document.getElementById('es-policy');
  return { insuredName: (i && i.value.trim()) || '', policyNumber: (p && p.value.trim()) || '' };
}

/* ---- send -------------------------------------------------------------- */
document.getElementById('es-send').addEventListener('click', async function(){
  var btn = this;
  if(!files.length){ showT('Choose a PDF to send','error'); return; }
  var title = document.getElementById('es-title').value.trim();
  if(!title){ showT('Give the document a title','error'); return; }

  var list = [];
  rcpts.querySelectorAll('.es-rcpt').forEach(function(r){
    var n = r.querySelector('.es-name').value.trim(), e = r.querySelector('.es-email').value.trim();
    var ph = r.querySelector('.es-phone').value.trim();
    if(n && e && ph) list.push({ name: n, email: e, phone: ph, delivery: 'both' });
  });
  if(list.length !== rcpts.querySelectorAll('.es-rcpt').length){ showT('Every recipient needs a name, email, and mobile number','error'); goEsStep(2); return; }
  var missing = missingSignatureRecipients();
  if(missing.length){ showT('Add a signature field for ' + missing.join(', '), 'error'); goEsStep(3); return; }
  if(feeAgreementRequired() && !feeAgreementWaived()){
    refreshFeeRule();
    showT('A Washington policy needs its broker fee agreement on the same request','error');
    goEsStep(1);
    var box = document.getElementById('es-fee-required');
    if(box) box.scrollIntoView({ behavior:'smooth', block:'center' });
    return;
  }

  btn.disabled = true; btn.textContent = 'Uploading…';
  try {
    var fd = new FormData();
    files.forEach(function(f){ fd.append('document', f); });
    fd.append('title', title);
    fd.append('signAtOnce', signAtOnce() ? '1' : '');
    fd.append('policyState', policyState());
    fd.append('formKinds', Object.keys(attachedKinds).join(','));
    fd.append('sourceSubmissions', attachedSubmissions.join(','));
    fd.append('feeAgreementWaived', feeAgreementWaived() ? '1' : '');
    fd.append('insuredName', esFiling().insuredName);
    fd.append('policyNumber', esFiling().policyNumber);
    fd.append('recipients', JSON.stringify(list));
    fd.append('fields', JSON.stringify(fields));
    fd.append('language', document.getElementById('es-lang').value);

    var r = await fetch('/api/esign/envelopes', { method: 'POST', body: fd });
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Upload failed');

    btn.textContent = 'Sending…';
    var r2 = await fetch('/api/esign/envelopes/' + d.envelopeId + '/send', { method: 'POST' });
    var d2 = await r2.json();

    if(d2.sent && d2.sent.length) showT('Sent to ' + d2.sent.join(', '), 'success');
    if(d2.failed && d2.failed.length){
      showT('Could not email ' + d2.failed.map(function(f){ return f.email; }).join(', ') + ' — ' + d2.failed[0].error, 'error');
    }
    resetForm();
    loadSavedRecipients();
    loadList();
  } catch(e){
    showT(e.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'Send by email + text';
  }
});

function resetForm(){
  if(files.length) try { localStorage.removeItem(localFieldKey()); } catch(_) {}
  resumeId = null;
  attachedKinds = {};
  attachedSubmissions = [];
  var waived = document.getElementById('es-fee-waived');
  if(waived) waived.checked = false;
  var stateEl = document.getElementById('es-state');
  if(stateEl) stateEl.value = 'WA';
  refreshFeeRule();
  files = []; docs = []; input.value = '';
  var note = document.getElementById('es-fromforms');
  if(note) note.hidden = true;
  renderFiles();
  document.getElementById('es-title').value = '';
  document.getElementById('es-atonce').checked = false;
  document.getElementById('es-insured').value = '';
  document.getElementById('es-policy').value = '';
  rcpts.innerHTML = ''; addRecipient();
  fields = [];
  pdfDoc = null;
  if(stageEl) stageEl.innerHTML = '';
  closePlacer();
  refreshWho();
  goEsStep(1);
}
document.getElementById('es-reset').addEventListener('click', function(e){ e.preventDefault(); resetForm(); });

/* ---- sent list --------------------------------------------------------- */
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
  return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]; }); }

function when(ts){ return ts ? new Date(ts).toLocaleString('en-US', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : '—'; }

/* What the status means to the sender, rather than the column name. The
   stored value stays as it is — 'completed' is what the signing flow sets when
   the last signature lands, and reading that as "Signed" is the whole point. */
function statusLabel(s, e){
  // A draft that has fields on it is work someone stopped part way through,
  // which is a different thing to an empty one.
  if(s === 'draft') return (e && e.field_count > 0) ? 'Field placement' : 'Draft';
  return ({ draft: 'Draft', sent: 'Sent', completed: 'Signed',
            declined: 'Declined', voided: 'Voided' })[s] || s;
}

/* Reopens a saved draft in the editor: its document, its recipients and its
   fields, exactly as they were left. */
async function continueDraft(id){
  showT('Opening…', 'info');
  try {
    var r = await fetch('/api/esign/envelopes/' + id);
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not open it');

    // The stored document comes back as the one file this request is now made
    // of, however many were uploaded to build it.
    var blob = await (await fetch('/api/esign/envelopes/' + id + '/document')).blob();
    var f = new File([blob], d.envelope.file_name || 'document.pdf', { type: 'application/pdf' });

    resetForm();
    resumeId = id;
    files = [f];
    document.getElementById('es-title').value = d.envelope.title || '';
    document.getElementById('es-atonce').checked = d.envelope.signing_order === 'parallel';
    if(d.envelope.policy_state) document.getElementById('es-state').value = d.envelope.policy_state;
    document.getElementById('es-insured').value = d.envelope.insured_name || '';
    document.getElementById('es-policy').value = d.envelope.policy_number || '';
    renderFiles();

    rcpts.innerHTML = '';
    (d.recipients || []).forEach(function(p){
      addRecipient(p.name, p.email);
      var row = rcpts.lastElementChild;
      if(row && p.phone) row.querySelector('.es-phone').value = p.phone;
    });
    if(!rcpts.children.length) addRecipient();

    await loadDocs();
    fields = (d.fields || []).map(function(x){
      return { recipientIndex: Number(x.recipientIndex) || 0, type: x.type, page: Number(x.page) || 1,
               x: Number(x.x), y: Number(x.y), w: Number(x.w), h: Number(x.h),
               label: x.label || '', required: x.required !== false, value: x.value || '' };
    });
    suppressFieldAutosave = false;
    saveLocalFields();                   // the net now matches what was restored
    refreshWho();
    goEsStep(3);                         // which opens the editor and draws the pages
    showT(fields.length + (fields.length === 1 ? ' field' : ' fields') + ' restored — carry on where you left off', 'success');
  } catch(err){
    showT(err.message, 'error');
  }
}

async function onContinue(e){
  e.preventDefault();
  await continueDraft(this.dataset.id);
}

/* Everything the record holds about one request: where each signer has got
   to, how often they opened it, and the events behind that. Shown in place
   rather than on another screen, so it can be read and closed again without
   losing the list. */
var EVENT_WORDS = {
  created: 'Created', sent: 'Sent', reminded: 'Reminder sent', viewed: 'Opened the document',
  consented: 'Consented to electronic records', signed: 'Signed', declined: 'Declined',
  completed: 'Completed', voided: 'Voided', recalled: 'Recalled', downloaded: 'Downloaded',
  filed_in_hawksoft: 'Filed in HawkSoft — archived, and the forms behind it cleared',
  recipients_changed: 'Recipients changed', draft_saved: 'Saved as a draft',
  agency_copy_sent: 'Copy sent to the agency',
  send_failed: 'Delivery failed',
  fee_agreement_waived: 'Sent without a fee agreement — one already signed',
  agent_nudged: 'Agent reminded that this is still unsigned',
  agent_warned: 'Agent warned — a week or more unsigned',
};
/* "email and text", the way someone would say it. Matches the certificate. */
function channelWords(channels){
  var names = (channels || []).map(function(c){ return c === 'sms' ? 'text' : c; });
  if(names.length < 2) return names[0] || '';
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}
function whenFull(ts){
  return ts ? new Date(ts).toLocaleString('en-US', {
    year:'numeric', month:'short', day:'numeric', hour:'numeric', minute:'2-digit' }) : '—';
}

async function onHistory(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, title = btn.dataset.title;
  var row = btn.closest('tr');
  var open = row.nextElementSibling;
  if(open && open.classList.contains('es-history')){ open.remove(); btn.textContent = 'History'; return; }

  btn.disabled = true; btn.textContent = 'Loading…';
  try {
    var r = await fetch('/api/esign/envelopes/' + id);
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not load the history');

    var events = d.events || [];
    var opensFor = function(rid){
      return events.filter(function(ev){ return ev.event === 'viewed' && ev.recipient_id === rid; });
    };
    var people = (d.recipients || []).map(function(p){
      var o = opensFor(p.id);
      var seen = o.length
        ? '<span style="color:var(--ok)">Opened ' + o.length + (o.length === 1 ? ' time' : ' times') +
          '</span> · first ' + esc(whenFull(o[0].at)) +
          (o.length > 1 ? ' · last ' + esc(whenFull(o[o.length - 1].at)) : '')
        : '<span style="color:#a35a19">Not opened yet</span>';
      return '<div style="padding:7px 0;border-bottom:1px solid var(--border)">' +
        '<div style="font-weight:600;font-size:12.5px">' + esc(p.name) +
          ' <span style="font-weight:400;color:var(--muted)">' + esc(p.email) + '</span>' +
          ' <span class="es-pill es-' + esc(p.status) + '">' + esc(p.status) + '</span></div>' +
        '<div style="font-size:11.5px;color:var(--muted);margin-top:2px">' + seen + '</div>' +
        '<div style="font-size:11.5px;color:var(--muted)">Signed ' + esc(whenFull(p.signed_at)) + '</div>' +
      '</div>';
    }).join('') || '<div style="font-size:12px;color:var(--muted)">No recipients on this request.</div>';

    // The server has already folded a request's email and text into one entry.
    var trail = events.map(function(ev){
      var how = channelWords(ev.channels);
      return '<tr>' +
        '<td style="white-space:nowrap;color:var(--muted);font-size:11px;padding:3px 12px 3px 0">' + esc(whenFull(ev.at)) + '</td>' +
        '<td style="font-size:11.5px;padding:3px 12px 3px 0">' + esc(EVENT_WORDS[ev.event] || ev.event) +
          (how ? '<span style="color:var(--muted)"> · ' + esc(how) + '</span>' : '') + '</td>' +
        '<td style="font-size:11px;color:var(--muted);padding:3px 12px 3px 0">' + esc(ev.actor || '—') + '</td>' +
        '<td style="font-size:11px;color:var(--muted);padding:3px 0">' + esc(ev.ip || '') + '</td>' +
      '</tr>';
    }).join('') || '<tr><td style="font-size:12px;color:var(--muted)">Nothing recorded yet.</td></tr>';

    var tr = document.createElement('tr');
    tr.className = 'es-history';
    tr.innerHTML = '<td colspan="6" style="background:var(--bg);padding:14px 16px">' +
      '<div style="font-weight:600;font-size:13px;margin-bottom:8px">' + esc(title) + '</div>' +
      '<div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:20px">' +
        '<div><div class="lbl" style="margin-bottom:4px">SIGNERS</div>' + people + '</div>' +
        '<div><div class="lbl" style="margin-bottom:4px">EVERY EVENT</div>' +
          '<div style="max-height:260px;overflow:auto"><table style="width:100%;border-collapse:collapse">' +
            trail + '</table></div></div>' +
      '</div>' +
      '<div style="font-size:11px;color:var(--muted);margin-top:10px">' +
        'Every open is recorded here and printed on the certificate of completion.</div>' +
    '</td>';
    row.parentNode.insertBefore(tr, row.nextSibling);
    btn.textContent = 'Hide history';
  } catch(err){
    showT(err.message, 'error');
    btn.textContent = 'History';
  } finally {
    btn.disabled = false;
  }
}

/* Correcting or extending the recipients of a request already out for
   signature. A typo in an email should not cost the signatures already given,
   which is what recalling it would do.

   Anyone who has signed is shown but not editable: their details are part of
   the record. Everyone else can be corrected, removed, or joined by somebody
   new. */
function recipientRow(p){
  var signed = p && p.status === 'signed';
  var v = function(x){ return esc(x || ''); };
  return '<div class="es-ed-row" data-id="' + (p && p.id ? p.id : '') + '"' +
      (signed ? ' data-signed="1"' : '') + '>' +
    '<input type="text"  class="es-ed-name"  placeholder="Full legal name" value="' + v(p && p.name) + '"' + (signed ? ' readonly' : '') + '>' +
    '<input type="email" class="es-ed-email" placeholder="name@example.com" value="' + v(p && p.email) + '"' + (signed ? ' readonly' : '') + '>' +
    '<input type="tel"   class="es-ed-phone" placeholder="(509) 555-0123" value="' + v(p && p.phone) + '"' + (signed ? ' readonly' : '') + '>' +
    (signed
      ? '<span class="es-ed-locked" title="This signature is on the record">Signed</span>'
      : '<button type="button" class="es-link es-danger es-ed-del" title="Remove this recipient">Remove</button>') +
  '</div>';
}

async function onRecipients(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, title = btn.dataset.title;
  var row = btn.closest('tr');
  var open = row.nextElementSibling;
  if(open && open.classList.contains('es-edit-people')){ open.remove(); btn.textContent = 'Recipients'; return; }

  btn.disabled = true; btn.textContent = 'Loading…';
  try {
    var r = await fetch('/api/esign/envelopes/' + id);
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not load the recipients');

    var tr = document.createElement('tr');
    tr.className = 'es-edit-people';
    tr.innerHTML = '<td colspan="6" style="background:var(--bg);padding:14px 16px">' +
      '<div style="font-weight:600;font-size:13px;margin-bottom:2px">Recipients — ' + esc(title) + '</div>' +
      '<div style="font-size:11.5px;color:var(--muted);margin-bottom:10px">' +
        'Correcting an email or mobile number stops the link already sent to the old one and issues a new link.' +
      '</div>' +
      '<div class="es-ed-head"><span>Full legal name</span><span>Email address</span><span>Mobile number</span><span></span></div>' +
      '<div class="es-ed-list">' + (d.recipients || []).map(recipientRow).join('') + '</div>' +
      '<div style="display:flex;gap:8px;align-items:center;margin-top:10px;flex-wrap:wrap">' +
        '<button type="button" class="es-link es-ed-add">+ Add a recipient</button>' +
        '<span style="flex:1"></span>' +
        '<button type="button" class="btn btn-sec es-ed-cancel">Cancel</button>' +
        '<button type="button" class="btn btn-pri es-ed-save">Save recipients</button>' +
      '</div>' +
      '<div class="es-ed-note" style="font-size:11.5px;color:var(--muted);margin-top:8px"></div>' +
    '</td>';
    row.parentNode.insertBefore(tr, row.nextSibling);
    btn.textContent = 'Close';

    var list = tr.querySelector('.es-ed-list');
    var note = tr.querySelector('.es-ed-note');
    var wire = function(){
      list.querySelectorAll('.es-ed-del').forEach(function(b){
        b.onclick = function(){
          if(list.querySelectorAll('.es-ed-row').length <= 1){
            note.textContent = 'A request needs at least one recipient.'; return;
          }
          b.closest('.es-ed-row').remove();
        };
      });
    };
    wire();
    tr.querySelector('.es-ed-add').onclick = function(){
      list.insertAdjacentHTML('beforeend', recipientRow(null));
      wire();
      var last = list.lastElementChild.querySelector('.es-ed-name');
      if(last) last.focus();
      note.textContent = 'A signer added now has no field on the document, so their signature will appear on ' +
        'the signature page at the end. To put it on the page itself, recall the request and place a field for them.';
    };
    tr.querySelector('.es-ed-cancel').onclick = function(){ tr.remove(); btn.textContent = 'Recipients'; };

    tr.querySelector('.es-ed-save').onclick = async function(){
      var save = this;
      var people = [].map.call(list.querySelectorAll('.es-ed-row'), function(el){
        return {
          id: el.dataset.id || undefined,
          name: el.querySelector('.es-ed-name').value.trim(),
          email: el.querySelector('.es-ed-email').value.trim(),
          phone: el.querySelector('.es-ed-phone').value.trim(),
        };
      });
      if(people.some(function(p){ return !p.name || !p.email || !p.phone; })){
        note.textContent = 'Every recipient needs a name, an email address and a mobile number.'; return;
      }
      save.disabled = true; save.textContent = 'Saving…';
      try {
        var res = await fetch('/api/esign/envelopes/' + id + '/recipients', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recipients: people }),
        });
        var out = await res.json();
        if(!res.ok || !out.success) throw new Error(out.error || 'Could not save');
        var said = [];
        if(out.added.length)     said.push(out.added.length + ' added');
        if(out.removed.length)   said.push(out.removed.length + ' removed');
        if(out.corrected.length) said.push(out.corrected.length + ' corrected');
        if(out.sent.length)      said.push('link sent to ' + out.sent.join(', '));
        if(out.waiting.length)   said.push(out.waiting.join(', ') + ' waiting their turn');
        showT(said.length ? said.join(' · ') : 'No changes', 'success');
        if(out.failed && out.failed.length){
          showT('Could not reach ' + out.failed[0].email + ' — ' + out.failed[0].error, 'error');
        }
        tr.remove(); btn.textContent = 'Recipients';
        loadList();
      } catch(err){
        note.textContent = err.message;
        save.disabled = false; save.textContent = 'Save recipients';
      }
    };
  } catch(err){
    showT(err.message, 'error');
    btn.textContent = 'Recipients';
  } finally {
    btn.disabled = false;
  }
}

/* Pulls a sent request back. Destructive enough to say so plainly first. */
/* Filing a signed document in HawkSoft.
 *
 * It puts the request away and clears the forms it was built from, which the
 * signed document supersedes. That removes records, so it says exactly what
 * will go before it goes, and the signed document itself is kept. */
async function onHawksoft(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, title = btn.dataset.title || 'this request';
  if(!confirm('Mark "' + title + '" as added on HawkSoft?\n\n' +
    'The signed document is archived here and stays downloadable. The saved forms ' +
    'this request was built from are cleared, since the signed document replaces them.\n\n' +
    'This cannot be undone.')) return;
  var was = btn.textContent; btn.disabled = true; btn.textContent = 'Filing…';
  try {
    var r = await fetch('/api/esign/envelopes/' + id + '/hawksoft', { method: 'POST' });
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'unknown error');
    var freed = d.freedBytes ? ' · ' + mb(d.freedBytes) + ' released' : '';
    showT((d.cleared
      ? 'Filed on HawkSoft · archived · ' + d.cleared + ' saved form' + (d.cleared === 1 ? '' : 's') + ' cleared'
      : 'Filed on HawkSoft · archived · ' + (d.note || 'no saved forms were linked to it')) + freed, 'success');
    loadList();
    loadStorage();
    if(typeof loadHistory === 'function') loadHistory();
  } catch(err){
    showT('Could not file it: ' + err.message, 'error');
    btn.disabled = false; btn.textContent = was;
  }
}

async function onRecall(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, title = btn.dataset.title;
  var signed = Number(btn.dataset.signed || 0);
  var warn = 'Recall "' + title + '"?\n\nThe links already sent will stop working.';
  if(signed) warn += '\n\n' + signed + (signed === 1 ? ' signature that has' : ' signatures that have') +
    ' already been given will be discarded.';
  warn += '\n\nYou can then change the fields and send it again.';
  if(!confirm(warn)) return;
  btn.disabled = true;
  try {
    var r = await fetch('/api/esign/envelopes/' + id + '/recall', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not recall it');
    showT('Recalled. The old links no longer work.', 'success');
    loadList();
    await continueDraft(id);
  } catch(err){
    showT(err.message, 'error');
  } finally { btn.disabled = false; }
}

async function onResend(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, was = btn.textContent;
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    var r = await fetch('/api/esign/envelopes/' + id + '/send', { method: 'POST' });
    var d = await r.json();
    if (d.success) {
      showT('Sent to ' + d.sent.join(', '), 'success');
    } else {
      // The provider's own reason, not a generic failure.
      var why = (d.failed && d.failed.length) ? d.failed[0].error : (d.error || 'Nothing could be sent');
      showT(why, 'error');
    }
  } catch(err){
    showT(err.message, 'error');
  } finally {
    btn.disabled = false; btn.textContent = was;
    loadList();
  }
}

async function onDelete(e){
  e.preventDefault();
  var btn = this, id = btn.dataset.id, title = btn.dataset.title;
  if(!confirm('Delete "' + title + '"?\n\nThis removes the document, its recipients and its audit trail. It cannot be undone.')) return;
  btn.disabled = true;
  try {
    var r = await fetch('/api/esign/envelopes/' + id, { method: 'DELETE' });
    var d = await r.json();
    // A signed document is the record of the signature, so the server asks
    // again before destroying one.
    if (!r.ok && d.needsConfirm === 'signed') {
      if(!confirm(d.error + '\n\nDelete it anyway?')) { btn.disabled = false; return; }
      r = await fetch('/api/esign/envelopes/' + id + '?confirm=signed', { method: 'DELETE' });
      d = await r.json();
    }
    if (!r.ok || !d.success) throw new Error(d.error || 'Could not delete');
    showT('Deleted', 'success');
  } catch(err){
    showT(err.message, 'error');
  } finally {
    btn.disabled = false;
    loadList();
  }
}

/* Which list is on screen, and how far into it. The archive only grows, so it
   is read a page at a time rather than all at once. */
var LIST_VIEW = 'active';
var LIST_PAGE = 25;
var listOffset = 0;

function setView(view){
  var box = document.getElementById('es-q');
  var hadSearch = box && box.value.trim();
  if(LIST_VIEW === view && !hadSearch) return;
  // Choosing a list is also how you leave a search behind.
  if(box) box.value = '';
  LIST_VIEW = view;
  listOffset = 0;
  document.querySelectorAll('.es-view').forEach(function(b){
    b.classList.toggle('is-on', b.dataset.view === view);
  });
  loadList();
}

/* Bytes as somebody would say them. */
function mb(n){
  n = Number(n) || 0;
  if(n < 1024) return n + ' B';
  if(n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  if(n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
  return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

/* What the documents are costing, and the offer to give some of it back.
   Shown rather than hidden in a settings page because the whole reason it
   exists is that somebody wanted to keep an eye on it. */
async function loadStorage(){
  var el = document.getElementById('es-storage');
  if(!el) return;
  try {
    var r = await fetch('/api/esign/storage');
    var d = await r.json();
    if(!r.ok || !d.success) return;
    var line = mb(d.totalBytes) + ' stored · ' + d.envelopes + ' document' +
      (d.envelopes === 1 ? '' : 's');
    if(d.reclaimableBytes > 0){
      line += ' · <button class="es-link" id="es-reclaim" type="button">release ' +
        mb(d.reclaimableBytes) + '</button>';
    }
    el.innerHTML = line;
    var btn = document.getElementById('es-reclaim');
    if(btn) btn.addEventListener('click', onReclaim);
  } catch(e){ /* a storage figure is never worth breaking the page over */ }
}

async function onReclaim(ev){
  ev.preventDefault();
  var btn = ev.currentTarget;
  if(!confirm('Release the working copies of every finished document?\n\n' +
    'The signed PDF and its certificate are kept, and so is the fingerprint ' +
    'proving what was signed. What goes is the unsigned original and the ' +
    'stored signature images, which the signed PDF already contains.\n\n' +
    'This cannot be undone.')) return;
  btn.disabled = true;
  try {
    var r = await fetch('/api/esign/storage/reclaim', { method: 'POST' });
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not release');
    showT('Released ' + mb(d.freedBytes) + ' from ' + d.documents + ' document' +
      (d.documents === 1 ? '' : 's'), 'success');
  } catch(err){
    showT(err.message, 'error');
  } finally {
    loadStorage();
    loadList();
  }
}

async function loadList(){
  var el = document.getElementById('es-list');
  var moreEl = document.getElementById('es-more');
  if(moreEl) moreEl.innerHTML = '';
  try {
    var q = (document.getElementById('es-q') || {}).value || '';
    /* A search looks in both lists, so the view is left out of the request
       while one is typed; the server says which list each hit came from. */
    var r = await fetch('/api/esign/envelopes?' +
      (q.trim() ? 'q=' + encodeURIComponent(q.trim()) : 'view=' + LIST_VIEW) +
      '&limit=' + LIST_PAGE + '&offset=' + listOffset);
    var d = await r.json();
    if(!r.ok || !d.success) throw new Error(d.error || 'Could not load');
    if(!d.envelopes.length){
      el.innerHTML = '<div style="font-size:12.5px;color:var(--muted)">' +
        (d.q
          ? 'Nothing matching “' + esc(d.q) + '”, in either the active list or the archive.'
          : LIST_VIEW === 'archived'
            ? 'Nothing archived yet. A signed request moves here once it is marked as added on HawkSoft.'
            : 'Nothing sent yet.') + '</div>';
      return;
    }
    /* A search spans both lists, so each hit says which one it is in — whether
       a document is filed changes what you do with it next. */
    var searching = !!d.q;
    /* A search is neither list, so neither tab is lit: leaving one highlighted
       says the hit came from there, which is exactly the thing in question. */
    document.querySelectorAll('.es-view').forEach(function(b){
      b.classList.toggle('is-on', !searching && b.dataset.view === LIST_VIEW);
    });

    var rows = d.envelopes.map(function(e){
      var canResend = e.status === 'draft' || e.status === 'sent';
      var who = (e.recipients || []).map(function(p){
        return '<strong>' + esc(p.order) + '.</strong> ' + esc(p.name) +
          ' <span style="color:var(--muted)">(' + esc(p.status === 'pending' && p.order > 1 ? 'waiting in order' : p.status) + ')</span>';
      }).join('<br>');
      var dl = e.status === 'completed'
        ? '<a class="es-link" href="/api/esign/envelopes/' + e.id + '/document?signed=1" target="_blank" rel="noopener">Signed PDF</a>'
        : '<a class="es-link" href="/api/esign/envelopes/' + e.id + '/document" target="_blank" rel="noopener">Original</a>';
      var fail = e.last_failure
        ? '<div style="color:#a32219;font-size:11px;margin-top:3px">Delivery failed (' +
          esc(e.last_failure.channel || 'email') + ' to ' + esc(e.last_failure.to || '') + '): ' +
          esc(e.last_failure.error || '') + '</div>'
        : '';
      var rem = e.status === 'sent' && e.reminders_enabled
        ? '<span class="es-link" title="Automatic reminders at 3 PM Pacific each business day, up to seven times">Reminders on</span>'
        : '';

      var signedCount = (e.recipients || []).filter(function(p){ return p.status === 'signed'; }).length;
      var cont = e.status === 'draft'
        ? '<button class="es-link es-act" data-act="continue" data-id="' + e.id + '" type="button">Continue</button>'
        : '';
      // Recall applies to something out for signature; a finished document is
      // a record, and Delete is the deliberate way to be rid of one.
      // Correcting a typo or adding a signer should not need the whole request
      // pulled back, so this sits in front of Recall.
      var people = e.status === 'sent'
        ? '<button class="es-link es-act" data-act="people" data-id="' + e.id +
          '" data-title="' + esc(e.title) + '" type="button" ' +
          'title="Fix a name, email or mobile number, or add another signer">Recipients</button>'
        : '';
      var recall = e.status === 'sent'
        ? '<button class="es-link es-act" data-act="recall" data-id="' + e.id +
          '" data-title="' + esc(e.title) + '" data-signed="' + signedCount + '" type="button" ' +
          'title="Stop the links that were sent and edit this request">Recall</button>'
        : '';

      /* Filing a signed document in HawkSoft is the end of its life here: it
         puts the request away and clears the forms it was built from, which
         the signed document supersedes. Offered only once it is fully signed,
         and only once. */
      var hawk = e.status === 'completed' && !e.hawksoft_at
        ? '<button class="es-link es-act" data-act="hawksoft" data-id="' + e.id +
          '" data-title="' + esc(e.title) + '" type="button" ' +
          'title="File it in HawkSoft: archives this request and clears the forms behind it">' +
          'Added on HawkSoft</button>'
        : (e.hawksoft_at
            ? '<span class="es-link" title="Filed by ' + esc(e.hawksoft_by || 'the agency') + '" ' +
              'style="color:var(--ok)">On HawkSoft ' + esc(when(e.hawksoft_at)) + '</span>'
            : '');

      // History applies to anything that has been out: a draft has nothing to
      // show beyond its own creation.
      var hist = e.status === 'draft' ? ''
        : '<button class="es-link es-act" data-act="history" data-id="' + e.id +
          '" data-title="' + esc(e.title) + '" type="button" ' +
          'title="Who opened it, when, and everything else on the record">History</button>';

      var actions = cont + hawk + hist + people +
        (canResend ? '<button class="es-link es-act" data-act="resend" data-id="' + e.id + '" type="button">' +
                     (e.status === 'draft' ? 'Send' : 'Resend') + '</button>' : '') + rem + recall +
        '<button class="es-link es-act es-danger" data-act="delete" data-id="' + e.id +
          '" data-title="' + esc(e.title) + '" data-status="' + esc(e.status) + '" type="button">Delete</button>';

      if(!searching && LIST_VIEW === 'archived'){
        /* A filed document is finished: who still has to sign and whether to
           resend are no longer the questions. What it is, when it was put
           away, who put it there, and how to get the signed copy back are. */
        var size = (e.signed_bytes_len ? mb(e.signed_bytes_len) : '—') +
          (e.original_dropped_at
            ? '<div style="color:var(--muted);font-size:11px">original released</div>'
            : '');
        return '<tr>' +
          '<td><div style="font-weight:500">' + esc(e.title) + '</div>' +
            '<div style="color:var(--muted);font-size:11.5px">' + esc(e.file_name) + '</div></td>' +
          '<td>' + esc(e.agent_name || '—') + '</td>' +
          '<td>' + esc((e.recipients || []).map(function(p){ return p.name; }).join(', ') || '—') + '</td>' +
          '<td>' + when(e.archived_at) +
            '<div style="color:var(--muted);font-size:11px">' +
            esc(e.hawksoft_by ? 'by ' + e.hawksoft_by : 'filed') + '</div></td>' +
          '<td>' + size + '</td>' +
          '<td><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' + dl + hist +
            '<button class="es-link es-act es-danger" data-act="delete" data-id="' + e.id +
            '" data-title="' + esc(e.title) + '" data-status="' + esc(e.status) +
            '" type="button">Delete</button></div></td>' +
        '</tr>';
      }

      return '<tr>' +
        '<td><div style="font-weight:500">' + esc(e.title) + '</div>' +
          '<div style="color:var(--muted);font-size:11.5px">' + esc(e.file_name) + '</div>' + fail + '</td>' +
        '<td>' + esc(e.agent_name || '—') + '</td>' +
        '<td>' + who + '</td>' +
        '<td><span class="es-pill es-' + esc(e.status) + '">' + esc(statusLabel(e.status, e)) + '</span>' +
          (searching && e.archived_at
            ? '<div style="color:var(--muted);font-size:11px;margin-top:3px">filed ' +
              esc(when(e.archived_at)) + '</div>'
            : '') + '</td>' +
        '<td>' + when(e.archived_at || e.sent_at || e.created_at) + '</td>' +
        '<td><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' + dl + actions + '</div></td>' +
      '</tr>';
    }).join('');

    var archLayout = searching ? false : LIST_VIEW === 'archived';
    el.innerHTML =
      (searching ? '<div style="font-size:11.5px;color:var(--muted);margin-bottom:8px">' +
        d.envelopes.length + ' match' + (d.envelopes.length === 1 ? '' : 'es') +
        ' for “' + esc(d.q) + '” · ' +
        '<button class="es-link" id="es-clearq" type="button">clear</button></div>' : '') +
      '<table class="es-t' + (archLayout ? ' es-archived' : '') +
      '"><thead><tr>' +
      (archLayout
        ? '<th>Document</th><th>Agent</th><th>Signed by</th><th>Filed</th><th>Size</th><th></th>'
        : '<th>Document</th><th>Agent</th><th>Recipients</th><th>Status</th><th>' +
          (searching ? 'Date' : 'Sent') + '</th><th></th>') +
      '</tr></thead><tbody>' + rows + '</tbody></table>';
    var clr = document.getElementById('es-clearq');
    if(clr) clr.addEventListener('click', function(ev){
      ev.preventDefault();
      var box = document.getElementById('es-q');
      if(box) box.value = '';
      listOffset = 0; loadList();
    });

    if(moreEl && (d.more || listOffset > 0)){
      moreEl.innerHTML =
        (listOffset > 0 ? '<button class="es-link" id="es-prev" type="button">← Newer</button> ' : '') +
        (d.more ? '<button class="es-link" id="es-next" type="button">Older →</button>' : '') +
        '<span style="color:var(--muted);font-size:11.5px;margin-left:8px">' +
        (listOffset + 1) + '–' + (listOffset + d.envelopes.length) + '</span>';
      var pv = document.getElementById('es-prev'), nx = document.getElementById('es-next');
      if(pv) pv.addEventListener('click', function(ev){ ev.preventDefault();
        listOffset = Math.max(0, listOffset - LIST_PAGE); loadList(); });
      if(nx) nx.addEventListener('click', function(ev){ ev.preventDefault();
        listOffset += LIST_PAGE; loadList(); });
    }
    el.querySelectorAll('.es-act').forEach(function(b){
      b.addEventListener('click',
        b.dataset.act === 'resend'   ? onResend :
        b.dataset.act === 'continue' ? onContinue :
        b.dataset.act === 'history'  ? onHistory :
        b.dataset.act === 'people'   ? onRecipients :
        b.dataset.act === 'recall'   ? onRecall :
        b.dataset.act === 'hawksoft' ? onHawksoft : onDelete);
    });
  } catch(e){
    // A raw driver error ("connect ECONNREFUSED 127.0.0.1:5432") tells an agent
    // nothing they can act on. Say what happened and keep the detail available.
    var friendly = /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|NetworkError|Failed to fetch/i.test(e.message)
      ? 'Could not reach the server. Check your connection and try again.'
      : e.message;
    el.innerHTML = '<div style="font-size:12.5px;color:#a32219">' + esc(friendly) +
      ' <button class="es-link" id="es-retry" type="button" style="margin-left:6px">Try again</button></div>' +
      (friendly === e.message ? '' :
        '<div style="font-size:11px;color:var(--muted);margin-top:4px">' + esc(e.message) + '</div>');
    var again = document.getElementById('es-retry');
    if (again) again.addEventListener('click', function(ev){ ev.preventDefault(); loadList(); });
  }
}

function fillIfBlank(id, value){
  var el = document.getElementById(id);
  if(el && !el.value.trim() && value) el.value = String(value).trim();
}

/* ---- a form filled elsewhere on this page, handed straight to a request ----
   The coverage forms and the fee agreement build their PDF in the browser.
   Rather than make the agent download one and then choose it back, they pass
   the file here. It joins whatever is already on the request, so several forms
   filled in one sitting go out as a single document for one signature.
   -------------------------------------------------------------------------- */
var cameFrom = 'auto';           // the form panel the last attachment came from
/* Which kinds of portal form are on this request. Only forms handed over from
   elsewhere in the portal are in here: a PDF chosen from disk could be
   anything, and guessing would be worse than not knowing. */
var attachedKinds = {};
/* The saved submissions this request was built from. The form tells us its id
   once the save comes back, which is after the PDF was handed over, so it is
   registered separately rather than carried with the attachment. Filing the
   signed document later clears these, and only these. */
var attachedSubmissions = [];
window.esignNoteSubmission = function(id){
  if(id && attachedSubmissions.indexOf(id) < 0) attachedSubmissions.push(id);
};
/* What a signature request is called at the end of its name. The request is
   the packet that goes with an application, not any one form in it, so every
   request built from the portal's forms is named the same way. */
var REQUEST_SUFFIX = 'Application';
window.esignAttachPdf = function(file, meta){
  meta = meta || {};
  if(meta.from) cameFrom = meta.from;
  // Named before the file lands, because an untitled request otherwise takes
  // the file name, and "Auto Coverage Recommendation — Maria Hernandez" reads
  // better to the person being asked to sign than "EO-auto_cov-MARIA-...".
  if(meta.kind) attachedKinds[meta.kind] = true;

  /* A request carrying an E&O form or a fee agreement names itself after the
     client and the policy: "ANTONIO CARDENAS GOMEZ — Personal auto —
     Application". The form
     it was built from is the least useful part of that name, since the whole
     point of a request is that several forms travel in one, and a folder of
     requests all called "Auto Coverage Recommendation" tells nobody which
     client they belong to. Falls back to the form's own title where either
     part is missing, and never overwrites a title already typed. */
  var title = document.getElementById('es-title');
  var byPolicy = (meta.insuredName && meta.policyType)
    ? meta.insuredName.trim() + ' \u2014 ' + meta.policyType.trim() + ' \u2014 ' + REQUEST_SUFFIX
    : '';
  if(!title.value.trim()){
    if(byPolicy && (meta.kind === 'coverage' || meta.kind === 'fee')) title.value = byPolicy;
    else if(meta.title) title.value = meta.title;
  }

  // The form knows who it was filled in for and which policy it concerns, and
  // those are what the signed PDF is filed under. Typing them a second time
  // here is how they end up spelled two different ways. Only filled when the
  // box is empty, so a correction made on this screen stands, and so the
  // second form of a sitting cannot overwrite the first form's answer.
  fillIfBlank('es-insured', meta.insuredName);
  fillIfBlank('es-policy',  meta.policyNumber);

  var before = files.length;
  addFiles([file]);
  if(files.length === before){
    showT('That form is already on this request', 'info');
  }

  // The first recipient is the client the form was filled in for — unless
  // someone has already been put there, which is not ours to overwrite.
  var row = rcpts.querySelector('.es-rcpt');
  if(row){
    var n = row.querySelector('.es-name'), m = row.querySelector('.es-email');
    if(n && !n.value.trim() && meta.clientName)  n.value  = meta.clientName;
    if(m && !m.value.trim() && meta.clientEmail) m.value = meta.clientEmail;
  }

  refreshWho();
  refreshFeeRule();
  var note = document.getElementById('es-fromforms');
  if(note) note.hidden = false;
  closePlacer();            // the request has changed; the editor reopens at step 3
  // Deliberately staying put: filling in the next form for the same client is
  // the common next move, and the count below says the last one landed.
  if(files.length > before){
    showT(files.length === 1
      ? 'Saved and added — 1 form ready for signature.'
      : 'Saved and added — ' + files.length + ' forms ready, sent as one document.', 'success');
  }
  return files.length;
};

})();
