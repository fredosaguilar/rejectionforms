-- E-signature tables.
--
-- Retention: ESIGN §101(d) and RCW 19.360.030 require that a signed record stay
-- accurately reproducible for as long as the law requires the record be kept.
-- Documents are therefore stored as bytes in the database rather than on the
-- container filesystem, which is ephemeral, and the original upload is retained
-- alongside the signed output so both can be reproduced.

CREATE TABLE IF NOT EXISTS envelopes (
  id             SERIAL PRIMARY KEY,
  public_id      TEXT NOT NULL UNIQUE,      -- opaque id used in URLs
  agent_id       INTEGER REFERENCES agents(id),
  agent_name     TEXT,
  agent_email    TEXT,
  title          TEXT NOT NULL,
  message        TEXT,
  status         TEXT NOT NULL DEFAULT 'draft',  -- draft|sent|completed|declined|voided
  file_name      TEXT NOT NULL,
  file_mime      TEXT NOT NULL,
  file_bytes     BYTEA NOT NULL,            -- the document as uploaded
  file_sha256    TEXT NOT NULL,             -- integrity of the original
  signed_bytes   BYTEA,                     -- signed output, with certificate appended
  signed_sha256  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at        TIMESTAMPTZ,
  completed_at   TIMESTAMPTZ,
  voided_at      TIMESTAMPTZ,
  void_reason    TEXT
);

-- Who the document is about, and which policy it belongs to. Both optional,
-- both only ever used to name the file a signed copy is saved under: a signed
-- PDF that lands in a download folder as the name of the file somebody
-- happened to upload is a signed PDF nobody can find again.
-- How wide the signature was actually drawn, as a fraction of the page width.
-- Measured on the signer's screen, where the pad and the page are both
-- visible, because the server has no screen to measure. Without it a
-- signature is stamped at whatever size the field box happens to be.
ALTER TABLE envelope_fields ADD COLUMN IF NOT EXISTS nat_w REAL;

-- Whether the signature was drawn by hand or typed and set in a script face.
-- Both are the signer's electronic signature; the certificate says which,
-- because a record of how a signature was made is part of the record.
ALTER TABLE envelope_recipients ADD COLUMN IF NOT EXISTS signature_mode TEXT;

-- 'parallel' where the recipients may sign in any order, so every link goes
-- out at once. Null or anything else keeps the original behaviour, where each
-- signer waits for the one above them.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS signing_order TEXT;

-- The state the policy is written in, and which portal forms the request was
-- built from. Washington requires the broker fee to be agreed in writing
-- before it is charged, so a WA policy is not sent for signature without its
-- fee agreement; these two are what that check reads.
-- Which saved submissions this request was built from, so that filing the
-- signed document can clear the forms behind it without guessing which ones
-- they were. Recorded when the request is created.
-- Chasing the agent who sent it, which is separate from chasing the signer.
-- The signer gets reminders; the agent gets told their document is sitting
-- unsigned, gently for the first week and as a warning after that.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS agent_nudge_last_at TIMESTAMPTZ;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS agent_nudge_count   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS agent_warning_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS source_submissions TEXT;

-- Filed in the agency management system, and put away here. The signed
-- document is kept: archiving takes it out of the working list, it does not
-- destroy it.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS hawksoft_at TIMESTAMPTZ;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS hawksoft_by TEXT;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;

ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS policy_state TEXT;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS form_kinds   TEXT;

ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS insured_name  TEXT;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS policy_number TEXT;

CREATE TABLE IF NOT EXISTS envelope_recipients (
  id             SERIAL PRIMARY KEY,
  envelope_id    INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  email          TEXT NOT NULL,
  routing_order  INTEGER NOT NULL DEFAULT 1,
  -- Only the hash of the signing token is stored. A leaked database row cannot
  -- be used to sign, and the raw token exists only in the emailed link.
  token_hash     TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'pending',  -- pending|viewed|signed|declined
  consent_at     TIMESTAMPTZ,               -- ESIGN 101(c) affirmative consent
  consent_ip     TEXT,
  consent_ua     TEXT,
  viewed_at      TIMESTAMPTZ,
  signed_at      TIMESTAMPTZ,
  signed_ip      TEXT,
  signed_ua      TEXT,
  signature_png  TEXT,                       -- drawn signature, base64 PNG
  typed_name     TEXT,                       -- name typed as intent to sign
  decline_reason TEXT
);

-- Append-only audit trail. Every row is evidence of attribution, so nothing
-- here is ever updated or deleted once written.
CREATE TABLE IF NOT EXISTS envelope_events (
  id             SERIAL PRIMARY KEY,
  envelope_id    INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  recipient_id   INTEGER REFERENCES envelope_recipients(id) ON DELETE SET NULL,
  event          TEXT NOT NULL,   -- created|sent|viewed|consented|signed|declined|completed|voided|downloaded
  actor          TEXT,
  ip             TEXT,
  user_agent     TEXT,
  detail         JSONB,
  at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_env_agent      ON envelopes(agent_id);
CREATE INDEX IF NOT EXISTS idx_env_status     ON envelopes(status);
CREATE INDEX IF NOT EXISTS idx_env_public     ON envelopes(public_id);
CREATE INDEX IF NOT EXISTS idx_rcpt_envelope  ON envelope_recipients(envelope_id);
CREATE INDEX IF NOT EXISTS idx_rcpt_token     ON envelope_recipients(token_hash);
CREATE INDEX IF NOT EXISTS idx_events_env     ON envelope_events(envelope_id, at);

-- Placed fields.
--
-- Coordinates are normalised 0..1 against the page box with a TOP-LEFT origin,
-- matching how the browser lays the placement overlay out. pdf-lib draws from
-- the bottom left, so the flip happens once, at stamping time. Storing
-- normalised values keeps placement correct whatever zoom the agent used and
-- whatever size the page turns out to be.
CREATE TABLE IF NOT EXISTS envelope_fields (
  id            SERIAL PRIMARY KEY,
  envelope_id   INTEGER NOT NULL REFERENCES envelopes(id) ON DELETE CASCADE,
  recipient_id  INTEGER REFERENCES envelope_recipients(id) ON DELETE CASCADE,
  page          INTEGER NOT NULL,          -- 1-based
  x             REAL NOT NULL,
  y             REAL NOT NULL,
  w             REAL NOT NULL,
  h             REAL NOT NULL,
  type          TEXT NOT NULL,             -- signature|initials|date|checkbox|text
  label         TEXT,
  required      BOOLEAN NOT NULL DEFAULT TRUE,
  value         TEXT,                      -- typed text, or the date as stamped
  value_png     TEXT,                      -- signature/initials image
  filled_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_fields_envelope  ON envelope_fields(envelope_id);
CREATE INDEX IF NOT EXISTS idx_fields_recipient ON envelope_fields(recipient_id);

-- Language of the transaction. ESIGN 101(c) requires the consent disclosure be
-- given in a form the consumer can access and understand; where business is
-- conducted in Spanish the disclosure is presented in Spanish, and the language
-- actually used is recorded on the certificate.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'en';

-- Optional mobile number for SMS delivery of the signing link.
ALTER TABLE envelope_recipients ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE envelope_recipients ADD COLUMN IF NOT EXISTS delivery TEXT NOT NULL DEFAULT 'email';  -- email|sms|both

-- Daily reminders are on for new envelopes, capped at seven sends, and stop
-- when the signing flow completes.
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE envelopes ALTER COLUMN reminders_enabled SET DEFAULT TRUE;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS reminder_last_at  TIMESTAMPTZ;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS reminder_count    INTEGER NOT NULL DEFAULT 0;

-- Reusable placement layouts are gone, replaced by drafts that can be saved
-- part way through and picked up again. The index goes with the table; this
-- file runs on every boot, so both statements have to tolerate being repeated.
DROP INDEX IF EXISTS idx_esign_layout_agent;
DROP TABLE IF EXISTS esign_field_layouts;

-- Storage after filing.
--
-- A signed document is kept three times over: the file as uploaded, a copy of
-- every signature as a PNG on each field it was placed on, and the signed PDF,
-- which already contains both — every page of the original, the signatures
-- stamped into it, and the certificate. Only the third is the record. The
-- other two are working copies that nothing reads once the document is built.
--
-- Dropping them loses no part of the record: file_sha256 stays, so the bytes
-- that were signed can still be proven, and ESIGN 101(d) asks that the record
-- stay accurately reproducible, which the signed PDF is on its own. What does
-- go is the ability to download the unsigned original and to rebuild the
-- signed PDF from scratch, so it is only ever done to a document that is
-- finished and filed.
ALTER TABLE envelopes ALTER COLUMN file_bytes DROP NOT NULL;
ALTER TABLE envelopes ADD COLUMN IF NOT EXISTS original_dropped_at TIMESTAMPTZ;

-- What the schedulers did, so "is it working" has an answer.
--
-- A background job that leaves no trace cannot be told apart from one that
-- never ran. Each pass writes a row here: when it ran, what it looked at, what
-- it sent, and what went wrong if anything. Kept small by pruning on write.
CREATE TABLE IF NOT EXISTS job_runs (
  id          SERIAL PRIMARY KEY,
  job         TEXT NOT NULL,
  ran_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  considered  INTEGER NOT NULL DEFAULT 0,
  sent        INTEGER NOT NULL DEFAULT 0,
  warned      INTEGER NOT NULL DEFAULT 0,
  skipped     TEXT,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS job_runs_job_at ON job_runs (job, ran_at DESC);
