// backend/src/worker.ts — drains notification_outbox every 30 s and runs
// the SLA sweep every 5 min [D-04]. Separate Railway service: `npm run worker`.
import { pool } from './db.js';
import { config } from './config.js';
import { emailConfigured, queue, send } from './services/outbox.js';
import { sendSms, smsBody } from './services/submission.js';
import { toRef, trackingUrl } from './util/ref.js';
import { OPEN_STATUSES_SQL } from './types.js';

const TEMPLATES: Record<string, (p: Record<string, unknown>) => { subject: string; text: string }> = {
  new_report: (p) => ({
    subject: `[LeakDetector] New ${p.category} leak — ${p.ref}`,
    text: `A new ${p.severity} ${p.category} leak was reported in ${p.zone}.\nSLA due: ${p.sla_due_at}\n${p.tracking_url}`,
  }),
  sla_due_soon: (p) => ({
    subject: `[LeakDetector] SLA due soon — ${p.ref}`,
    text: `${p.ref} (${p.severity} ${p.category}) is due at ${p.sla_due_at}.\n${p.tracking_url}`,
  }),
  sla_breached: (p) => ({
    subject: `[LeakDetector] SLA BREACHED — ${p.ref}`,
    text: `${p.ref} (${p.severity} ${p.category}) breached its SLA at ${p.sla_due_at}.\n${p.tracking_url}`,
  }),
  reporter_receipt: (p) => ({
    subject: `We’ve logged your leak report ${p.ref}`,
    text: `Thanks — ${p.ref} is now with the council. Track it here: ${p.tracking_url}`,
  }),
  reporter_resolved: (p) => ({
    subject: `${p.ref} has been marked fixed`,
    text: `Good news — ${p.ref} has been marked resolved.${p.parent_ref ? ` (It was a duplicate of ${p.parent_ref}.)` : ''}`,
  }),
  reporter_private: (p) => ({
    subject: `${p.ref} is on private property`,
    text: `${p.ref} was checked and the leak is on the owner’s side — please contact the owner or a plumber.${p.parent_ref ? ` (It was a duplicate of ${p.parent_ref}.)` : ''}`,
  }),
  // Volunteer heads-up (#37) — one email per report per zone volunteer.
  volunteer_new_report: (p) => ({
    subject: `[LeakDetector] Volunteer: new ${p.category} leak in ${p.zone} — ${p.ref}`,
    text: `Kia ora ${p.volunteer_name},\n\nA new ${p.severity} ${p.category} leak was reported in ${p.zone}.\n${p.tracking_url}\n\nYou’re getting this because you registered as a LeakDetector volunteer — council staff may be in touch if your help is needed.\n\nUnsubscribe: ${p.unsubscribe_url}`,
  }),
  // Signup confirmation (#51) — volunteers only get report alerts after
  // clicking verify_url. Carries the unsubscribe link too, so a victim of a
  // stranger's signup can opt out from this one email.
  volunteer_verify: (p) => ({
    subject: `[LeakDetector] Confirm your volunteer signup`,
    text: `Kia ora ${p.volunteer_name},\n\nConfirm you'd like volunteer alert emails for ${p.zone}:\n${p.verify_url}\n\nNot you? Ignore this email — unconfirmed signups get no alerts — or unsubscribe here:\n${p.unsubscribe_url}`,
  }),
  // story_graph export (#43) — the story-graph-email worker extracts every
  // URL in the subject/body, so api_url (public JSON) is the only URL: /r/{id} is a
  // client-rendered SPA that yields no text to a non-JS fetcher. The public
  // page is written scheme-less so a human can find it without the ingest
  // picking it up as a second URL. Public fields only — never reporter contact.
  story_graph_export: (p) => ({
    subject: `[LeakDetector] ${p.ref} — ${p.severity} ${p.category} leak in ${p.zone}`,
    text: `${p.api_url}\n\nref: ${p.ref}\ncategory: ${p.category}\nseverity: ${p.severity}\nzone: ${p.zone}\ncreated_at: ${p.created_at}\npublic page: ${String(p.tracking_url ?? '').replace(/^https?:\/\//, '')}\nsource: LeakDetector citizen water-leak report\n`,
  }),
  // Ops copy to the leakreports@ inbox — a human forwards it on. Field by
  // field like story_graph_export: no reporter name/contact. authority_note
  // is prebuilt from the same alertTargets the real alert used.
  leak_report_copy: (p) => ({
    subject: `[LeakDetector] Report ${p.ref} — ${p.severity} ${p.category} leak in ${p.zone}`,
    text: `New leak report — forward it to the correct authority listed below.\n\nref: ${p.ref}\ncategory: ${p.category}\nseverity: ${p.severity}\ncouncil: ${p.council}\nzone: ${p.zone}\nlocation: ${p.lat}, ${p.lng}\nreported: ${p.created_at}\ndescription: ${p.description}\ntrack/photos: ${p.tracking_url}\n\nSend to the correct authority:\n${p.authority_note}\n`,
  }),
  // Compact authority SMS (e.g. Watercare 3130) — subject unused on sms [#35].
  authority_sms: (p) => ({
    subject: '',
    text: smsBody({ category: String(p.category), lat: Number(p.lat), lng: Number(p.lng), tracking_url: String(p.tracking_url) }),
  }),
};

// NOTE: row locks are held while sends are in flight (correctness — a second
// worker can't double-send the same row). Bounded to 20 rows per cycle;
// revisit if multiple workers run at scale (e.g. a claimed_at column).
let draining = false;
async function drainOutbox(): Promise<void> {
  if (draining) return; // previous cycle still running — don't overlap
  draining = true;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM notification_outbox
       WHERE status = 'pending' AND send_after <= now()
       ORDER BY id LIMIT 20
       FOR UPDATE SKIP LOCKED`,
    );
    let deferred = 0;
    for (const row of rows) {
      const failPermanently = (err: string) => client.query(
        `UPDATE notification_outbox SET status = 'failed', last_error = $1 WHERE id = $2`,
        [err, row.id],
      );
      // Unknown template is a permanent failure — mark failed, never defer.
      if (!TEMPLATES[row.template]) {
        await failPermanently(`unknown template ${row.template}`);
        console.error(`[worker] outbox ${row.id} failed permanently: unknown template ${row.template}`);
        continue;
      }
      // Channel adapters (#35): 'email' → Postmark, 'sms' → SMS gateway.
      // Anything else is a permanent failure — never silently dropped.
      if (row.channel !== 'email' && row.channel !== 'sms') {
        await failPermanently(`unsupported channel ${row.channel}`);
        console.warn(`[worker] outbox ${row.id} failed permanently: unsupported channel ${row.channel}`);
        continue;
      }
      // Missing provider config is not a delivery failure — don't burn
      // attempts; defer and leave the row pending (see .env.example).
      if ((row.channel === 'email' && !emailConfigured())
          || (row.channel === 'sms' && !config.smsGateway.url)) {
        await client.query(
          `UPDATE notification_outbox SET send_after = now() + interval '10 minutes' WHERE id = $1`,
          [row.id],
        );
        deferred++;
        continue;
      }
      const msg = TEMPLATES[row.template](row.payload ?? {});
      // Never honour a payload `cc`: the reporter contact is unverified, so
      // any CC on an authority alert would expose the council's private duty
      // mailbox and enable abuse mail to arbitrary addresses (adversarial
      // review 2026-11-29, tickets/001). Reporters get reporter_receipt only.
      try {
        if (row.channel === 'sms') {
          await sendSms(row.recipient, msg.text);
        } else {
          await send(row.recipient, msg.subject, msg.text);
        }
        await client.query(
          `UPDATE notification_outbox SET status = 'sent', sent_at = now() WHERE id = $1`,
          [row.id],
        );
      } catch (e) {
        const attempts = row.attempts + 1;
        const err = e instanceof Error ? e.message : String(e);
        if (attempts >= 5) {
          await client.query(
            `UPDATE notification_outbox SET status = 'failed', attempts = $1, last_error = $2 WHERE id = $3`,
            [attempts, err, row.id],
          );
          console.error(`[worker] outbox ${row.id} failed permanently: ${err}`);
        } else {
          await client.query(
            `UPDATE notification_outbox SET attempts = $1, last_error = $2,
               send_after = now() + (interval '1 minute' * $3) WHERE id = $4`,
            [attempts, err, 2 ** attempts, row.id],
          );
          console.warn(`[worker] outbox ${row.id} attempt ${attempts} failed: ${err}`);
        }
      }
    }
    if (deferred) console.warn(`[worker] ${deferred} outbox row(s) deferred — notification provider not configured`);
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[worker] drain failed:', e);
  } finally {
    client.release();
    draining = false;
  }
}

let sweeping = false;
async function slaSweep(): Promise<void> {
  if (sweeping) return; // previous sweep still running — don't overlap (#57)
  sweeping = true;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT r.id, r.category, r.severity, r.sla_due_at, z.name AS zone_name,
              z.alert_emails,
              CASE WHEN r.sla_due_at < now() THEN 'sla_breached' ELSE 'sla_due_soon' END AS tpl
       FROM reports r
       JOIN council_zones z ON z.id = r.council_zone_id
       WHERE r.status IN ${OPEN_STATUSES_SQL}
         AND r.is_duplicate_of IS NULL
         AND ( r.sla_due_at < now()
               OR r.sla_due_at - now() <= LEAST(interval '2 hours', (r.sla_due_at - r.created_at) * 0.25) )`,
    );
    for (const r of rows) {
      const payload = {
        ref: toRef(r.id), category: r.category, severity: r.severity,
        zone: r.zone_name, sla_due_at: r.sla_due_at,
        tracking_url: trackingUrl(r.id),
      };
      const alertEmails = (r.alert_emails as string[]).length
        ? (r.alert_emails as string[])
        : config.alertFallbackEmail ? [config.alertFallbackEmail] : [];
      for (const email of alertEmails) {
        await queue(client, { report_id: Number(r.id), channel: 'email', recipient: email, template: r.tpl, payload, dedupe_key: `${r.tpl}:${r.id}:${email}` });
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[worker] SLA sweep failed:', e);
  } finally {
    client.release();
    sweeping = false;
  }
}

console.log(`worker started: outbox every ${config.outboxIntervalMs}ms, SLA sweep every ${config.slaSweepMs}ms`);
setInterval(drainOutbox, config.outboxIntervalMs);
setInterval(slaSweep, config.slaSweepMs);
void drainOutbox();
void slaSweep();
