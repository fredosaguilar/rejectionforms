const db = require('../db');
const mail = require('./email');
const { deliverSigningLinks, pendingRecipients } = require('./delivery');

/* Daily reminders for documents still waiting on a signature.
 *
 * Enabled for new envelopes. The cap exists because an unattended loop pointed at a
 * client's phone is a way to lose a client: after MAX_REMINDERS the envelope
 * stops nudging and stays for the agent to deal with.
 *
 * Environment:
 *   REMINDERS            'off' disables the scheduler entirely
 *   REMINDER_HOUR        hour of the day to send, Pacific (default 15, i.e. 3pm)
 *   REMINDER_MAX         how many reminders before giving up (default 7)
 *   REMINDER_TIMEZONE    IANA zone for REMINDER_HOUR (default America/Los_Angeles)
 */

const TZ    = process.env.REMINDER_TIMEZONE || 'America/Los_Angeles';
const HOUR  = Math.min(23, Math.max(0, parseInt(process.env.REMINDER_HOUR || '15', 10) || 15));
const MAX   = Math.max(1, parseInt(process.env.REMINDER_MAX || '7', 10) || 7);

/* The hour where the agency is, so a reminder does not arrive at 3am. Reading
   it from the zone rather than computing an offset keeps it right across the
   daylight-saving change. */
function localHour(now = new Date()) {
  const h = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ, hour: 'numeric', hour12: false,
  }).format(now);
  return parseInt(h, 10) % 24;
}

/* Envelopes with reminders enabled, still out for signature, and not reminded in
   the last 20 hours — a margin under 24 so a daily run never skips a day by
   drifting a few minutes later each time. */
function dueEnvelopes() {
  return db.query(
    `SELECT * FROM envelopes
      WHERE reminders_enabled = TRUE
        AND status = 'sent'
        AND reminder_count < $1
        AND (reminder_last_at IS NULL OR reminder_last_at < NOW() - INTERVAL '20 hours')
      ORDER BY id`, [MAX]).then((r) => r.rows);
}

function baseUrl() {
  return (process.env.APP_BASE_URL || '').replace(/\/$/, '');
}

/* One pass. Exported so it can be run and tested without waiting for a clock. */
/* The weekday where the agency is, read from the zone for the same reason the
   hour is: it stays right across the daylight saving change. */
function localWeekday(now = new Date()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short' }).format(now);
}

function isBusinessDay(now = new Date()) {
  const d = localWeekday(now);
  return d !== 'Sat' && d !== 'Sun';
}

async function runOnce({ force = false } = {}) {
  // Nothing at the weekend: a signing reminder at 3pm on a Sunday is not a
  // nudge, and it spends a text to make that impression.
  if (!force && !isBusinessDay()) return { skipped: 'not a business day', sent: 0 };
  if (!force && localHour() !== HOUR) return { skipped: 'outside the reminder hour', sent: 0 };
  if (!baseUrl()) {
    console.warn('reminders: APP_BASE_URL is not set, so signing links would be wrong — skipping');
    return { skipped: 'APP_BASE_URL is not set', sent: 0 };
  }

  const envs = await dueEnvelopes();
  let reminded = 0, failures = 0;

  for (const env of envs) {
    const recipients = await pendingRecipients(env.id);
    if (!recipients.length) {
      // Everyone signed; nothing to chase. Stop asking.
      await db.query(`UPDATE envelopes SET reminders_enabled = FALSE WHERE id = $1`, [env.id]);
      continue;
    }

    const { sent, failed } = await deliverSigningLinks({
      env, recipients, baseUrl: baseUrl(), kind: 'reminded', actor: 'reminder',
    });

    // Counted whether or not delivery succeeded: a channel that fails every
    // day should still run out of attempts rather than retry forever.
    await db.query(
      `UPDATE envelopes SET reminder_last_at = NOW(), reminder_count = reminder_count + 1 WHERE id = $1`,
      [env.id]);

    if (sent.length) reminded += 1;
    if (failed.length) failures += 1;
    console.log(`reminders: envelope ${env.id} "${env.title}" — sent ${sent.length}, failed ${failed.length}, ` +
                `reminder ${env.reminder_count + 1} of ${MAX}`);
  }

  return { considered: envs.length, sent: reminded, failed: failures };
}

/* ---------------------------------------------------------------------------
   Telling the agent their document is still unsigned.

   Separate from the reminders above, which chase the signer. This chases the
   person who sent it, because a document nobody has signed is the agency's
   problem before it is the client's: an agency fee cannot be charged on an
   agreement that was never signed.

   Two days of silence is normal and not worth an email. After that:

     days 2 to 7   a nudge, twice a day, at 9am and 4pm Pacific
     a week on     a warning, and then another every three days

   The warnings are counted against the agent, which is the point of the
   count: one climbing says a client is not responding, or that somebody is
   sending documents and not following them up.

   Environment:
     AGENT_NUDGES         'off' disables these while leaving signer reminders on
     AGENT_NUDGE_HOURS    comma-separated hours, Pacific (default '9,16')
     AGENT_NUDGE_AFTER    days of silence before the first one (default 2)
     AGENT_NUDGE_WARN_AT  days before they become warnings (default 7)
     AGENT_NUDGE_EVERY    days between warnings after that (default 3)
   --------------------------------------------------------------------------- */

const NUDGE_HOURS = String(process.env.AGENT_NUDGE_HOURS || '9,16')
  .split(',').map((h) => parseInt(h, 10)).filter((h) => h >= 0 && h <= 23);
const NUDGE_AFTER = Math.max(0, parseFloat(process.env.AGENT_NUDGE_AFTER || '2') || 2);
const WARN_AT     = Math.max(1, parseFloat(process.env.AGENT_NUDGE_WARN_AT || '7') || 7);
const WARN_EVERY  = Math.max(1, parseFloat(process.env.AGENT_NUDGE_EVERY || '3') || 3);

/* Documents still out for signature, old enough to chase, and not chased too
   recently. The gap is the thing that makes the cadence: six hours lets both
   of a day's two slots through and nothing else, and the warning gap of just
   under three days lets one through on the right day. Measured in the
   database so a restart cannot reset anybody's cadence.

   The first warning is spaced like a nudge, not like a warning: a document
   that crosses the week while being chased twice a day should be escalated at
   its next slot, not left in silence for the three days that separate the
   warnings from each other. */
function dueAgentNudges() {
  return db.query(
    `SELECT e.*,
            EXTRACT(EPOCH FROM (NOW() - COALESCE(e.sent_at, e.created_at))) / 86400 AS age_days,
            a.email AS agent_login_email
       FROM envelopes e
       LEFT JOIN agents a ON a.id = e.agent_id
      WHERE e.status = 'sent'
        AND e.archived_at IS NULL
        AND COALESCE(e.sent_at, e.created_at) < NOW() - ($1 || ' days')::interval
        AND (
          e.agent_nudge_last_at IS NULL
          OR (COALESCE(e.sent_at, e.created_at) >= NOW() - ($2 || ' days')::interval
              AND e.agent_nudge_last_at < NOW() - INTERVAL '6 hours')
          OR (COALESCE(e.sent_at, e.created_at) <  NOW() - ($2 || ' days')::interval
              AND ((e.agent_warning_count = 0 AND e.agent_nudge_last_at < NOW() - INTERVAL '6 hours')
                OR (e.agent_warning_count > 0
                    AND e.agent_nudge_last_at < NOW() - (($3 - 0.1) || ' days')::interval)))
        )
      ORDER BY e.id`, [NUDGE_AFTER, WARN_AT, WARN_EVERY]).then((r) => r.rows);
}

async function nudgeAgentsOnce({ force = false } = {}) {
  if (process.env.AGENT_NUDGES === 'off') return { skipped: 'disabled', sent: 0 };
  if (!force && NUDGE_HOURS.indexOf(localHour()) < 0) {
    return { skipped: 'outside the nudge hours', sent: 0 };
  }

  const envs = await dueAgentNudges();
  let sent = 0, warned = 0;

  for (const env of envs) {
    const to = env.agent_email || env.agent_login_email;
    if (!to) {
      console.warn(`agent nudge: envelope ${env.id} has no agent email — skipping`);
      continue;
    }
    const days = Math.floor(Number(env.age_days));
    const stage = Number(env.age_days) >= WARN_AT ? 'warning' : 'reminder';
    const waiting = await db.query(
      `SELECT name FROM envelope_recipients
        WHERE envelope_id = $1 AND status <> 'signed' ORDER BY routing_order, id`, [env.id]);

    try {
      await mail.send({
        to,
        subject: (stage === 'warning' ? 'Still unsigned after ' : 'Unsigned: ')
               + (stage === 'warning' ? days + ' days — ' : '') + env.title,
        html: mail.unsignedNotice({
          agentName: env.agent_name,
          title: env.title,
          clientNames: waiting.rows.map((r) => r.name),
          days,
          sentAt: new Date(env.sent_at || env.created_at).toUTCString(),
          url: baseUrl() ? baseUrl() + '/esign' : '',
          stage,
          warningCount: stage === 'warning' ? (env.agent_warning_count || 0) + 1 : 0,
        }),
      });
      sent += 1;
    } catch (e) {
      // Counted anyway, below: an address that bounces every time should not
      // make the document chase forever.
      console.error(`agent nudge: envelope ${env.id} to ${to} failed — ${e.message}`);
    }

    await db.query(
      `UPDATE envelopes
          SET agent_nudge_last_at = NOW(),
              agent_nudge_count = agent_nudge_count + 1,
              agent_warning_count = agent_warning_count + $2
        WHERE id = $1`, [env.id, stage === 'warning' ? 1 : 0]);

    // The count that is kept for tracking is the warnings, not the nudges: a
    // document running two days late is ordinary, one running a fortnight is
    // not.
    if (stage === 'warning' && env.agent_id) {
      warned += 1;
      await db.query(
        `UPDATE agents SET warning_count = warning_count + 1, warning_last_at = NOW() WHERE id = $1`,
        [env.agent_id]);
    }
    await logNudge(env, stage, days, to);
    console.log(`agent nudge: envelope ${env.id} "${env.title}" — ${stage} at ${days} days to ${to}`);
  }

  return { considered: envs.length, sent, warned };
}

/* Every pass leaves a row, including the quiet ones: "it ran and there was
   nothing to do" and "it never ran" look identical from outside otherwise.
   Pruned here rather than on a schedule, so the table cannot grow unwatched. */
async function recordRun(job, r) {
  try {
    await db.query(
      `INSERT INTO job_runs (job, considered, sent, warned, skipped, error)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [job, r.considered || 0, r.sent || 0, r.warned || 0, r.skipped || null, r.error || null]);
    await db.query(
      `DELETE FROM job_runs WHERE job = $1 AND id NOT IN (
         SELECT id FROM job_runs WHERE job = $1 ORDER BY ran_at DESC LIMIT 500)`, [job]);
  } catch (e) {
    console.error('job log:', e.message);
  }
}

async function logNudge(env, stage, days, to) {
  try {
    await db.query(
      `INSERT INTO envelope_events (envelope_id, event, actor, detail)
       VALUES ($1, $2, $3, $4)`,
      [env.id, stage === 'warning' ? 'agent_warned' : 'agent_nudged',
       'reminder', { days, to, stage }]);
  } catch (e) {
    console.error('agent nudge log:', e.message);
  }
}

let timer = null;
let startedAt = null;

/* Checks hourly and sends in the configured hour, so the cadence survives a
   restart without needing to remember when it last woke up. */
function start() {
  if (process.env.REMINDERS === 'off') {
    console.log('reminders: disabled by REMINDERS=off');
    return null;
  }
  if (timer) return timer;

  const tick = () => {
    runOnce()
      .then((r) => recordRun('signer_reminders', r || {}))
      .catch((e) => { console.error('reminders:', e.message);
                      return recordRun('signer_reminders', { error: e.message }); });
    nudgeAgentsOnce()
      .then((r) => recordRun('agent_nudges', r || {}))
      .catch((e) => { console.error('agent nudges:', e.message);
                      return recordRun('agent_nudges', { error: e.message }); });
  };
  startedAt = new Date();
  timer = setInterval(tick, 60 * 60 * 1000);
  if (timer.unref) timer.unref();
  setTimeout(tick, 30 * 1000).unref?.();   // once shortly after boot, not during it
  console.log(`reminders: on — ${HOUR}:00 ${TZ} on business days, up to ${MAX} per document`);
  if (process.env.AGENT_NUDGES === 'off') console.log('agent nudges: disabled by AGENT_NUDGES=off');
  else console.log(`agent nudges: on — ${NUDGE_HOURS.join(':00, ')}:00 ${TZ}, from ${NUDGE_AFTER} days, ` +
                   `warning from ${WARN_AT} days then every ${WARN_EVERY}`);
  return timer;
}

function stop() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { start, stop, runOnce, dueEnvelopes, localHour, MAX, HOUR, TZ, localWeekday, isBusinessDay,
  nudgeAgentsOnce, dueAgentNudges, NUDGE_HOURS, NUDGE_AFTER, WARN_AT, WARN_EVERY,
  recordRun, nudgesEnabled: () => process.env.REMINDERS !== 'off' && process.env.AGENT_NUDGES !== 'off',
  startedAt: () => startedAt };
