// backend/scripts/import-contacts.ts — apply the council contact registry
// (issue #34) to an existing zones import.
//
//   npm run contacts                    # uses backend/data/council-contacts.json
//   tsx scripts/import-contacts.ts <file.json>
//
// Per entry: councils.entity/contact_phone/contact_form_url/contact_app are
// set, and alert_emails is written to every zone of that council. Councils
// absent from the DB are reported and skipped. Idempotent.
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { z } from 'zod';
import { pool } from '../src/db.js';

const file = process.argv[2] ?? 'data/council-contacts.json';

export interface CouncilContact {
  entity?: string | null;
  emails?: string[];
  phone?: string | null;
  form_url?: string | null;
  app?: string | null;
  submission_channel?: 'email' | 'sms' | 'form_automation' | 'vendor_api';
  channel_config?: Record<string, unknown>;
  notes?: string;
  verified_at?: string;
  source_url?: string;
}

/** Contacts older than this warn on import — addresses rot (#78). */
export const STALE_AFTER_DAYS = 183;

type Queryable = Pick<pg.Pool | pg.PoolClient, 'query'>;

const EMAIL = z.string().email().max(320);

function assertEmailList(value: unknown, label: string): void {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  value.forEach((email, i) => {
    if (!EMAIL.safeParse(email).success) {
      throw new Error(`${label}[${i}] is not a valid email address`);
    }
  });
}

export function validateContacts(contacts: Record<string, CouncilContact>): void {
  for (const [name, c] of Object.entries(contacts)) {
    if (name.startsWith('$')) continue;
    if (!name.trim()) throw new Error('council contact key must not be empty');
    assertEmailList(c.emails, `${name}.emails`);
    assertEmailList(c.channel_config?.email_to, `${name}.channel_config.email_to`);
    if (c.form_url != null) {
      if (typeof c.form_url !== 'string' || /\s/.test(c.form_url)) {
        throw new Error(`${name}.form_url must be an absolute http(s) URL`);
      }
      let protocol = '';
      try {
        protocol = new URL(c.form_url).protocol.toLowerCase();
      } catch {
        throw new Error(`${name}.form_url must be an absolute http(s) URL`);
      }
      if (protocol !== 'https:' && protocol !== 'http:') {
        throw new Error(`${name}.form_url must be an absolute http(s) URL`);
      }
    }
    if (c.verified_at != null) {
      if (typeof c.verified_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(c.verified_at)
          || Number.isNaN(Date.parse(c.verified_at))) {
        throw new Error(`${name}.verified_at must be an ISO date (YYYY-MM-DD)`);
      }
    }
    if (c.source_url != null) {
      if (typeof c.source_url !== 'string' || !/^https?:\/\//.test(c.source_url)) {
        throw new Error(`${name}.source_url must be an absolute http(s) URL`);
      }
    }
  }
}

/** Names of contacts whose verification is missing or older than
 *  STALE_AFTER_DAYS — import warns so silent mailbox rot is visible (#78). */
export function staleContacts(
  contacts: Record<string, CouncilContact>,
  now: Date = new Date(),
): string[] {
  const cutoff = now.getTime() - STALE_AFTER_DAYS * 86_400_000;
  return Object.entries(contacts)
    .filter(([name, c]) => {
      if (name.startsWith('$')) return false;
      const verified = c.verified_at ? Date.parse(c.verified_at) : Number.NaN;
      return Number.isNaN(verified) || verified < cutoff;
    })
    .map(([name]) => name)
    .sort();
}

export async function applyContacts(
  db: Queryable,
  contacts: Record<string, CouncilContact>,
): Promise<{ applied: string[]; missing: string[] }> {
  validateContacts(contacts);
  const applied: string[] = [];
  const missing: string[] = [];
  for (const [name, c] of Object.entries(contacts)) {
    if (name.startsWith('$')) continue;
    const { rows } = await db.query(
      `UPDATE councils
       SET entity = $2, contact_phone = $3, contact_form_url = $4, contact_app = $5,
           submission_channel = COALESCE($6, submission_channel),
           channel_config = COALESCE($7::jsonb, channel_config)
       WHERE name = $1 RETURNING id`,
      [name, c.entity ?? null, c.phone ?? null, c.form_url ?? null, c.app ?? null,
       c.submission_channel ?? null, c.channel_config ? JSON.stringify(c.channel_config) : null],
    );
    if (!rows.length) {
      missing.push(name);
      continue;
    }
    if (c.emails?.length) {
      await db.query('UPDATE council_zones SET alert_emails = $2 WHERE council_id = $1', [
        rows[0].id,
        c.emails,
      ]);
    }
    applied.push(name);
  }
  return { applied, missing };
}

async function main() {
  const contacts = JSON.parse(readFileSync(file, 'utf8')) as Record<string, CouncilContact>;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { applied, missing } = await applyContacts(client, contacts);
    await client.query('COMMIT');
    for (const name of applied) console.log(`  ${name}`);
    console.log(`done — ${applied.length} councils updated`);
    if (missing.length) console.warn(`not in DB (skipped): ${missing.join(', ')}`);
    const stale = staleContacts(contacts);
    if (stale.length) {
      console.warn(`WARNING: contacts never verified or older than ${STALE_AFTER_DAYS} days — re-verify: ${stale.join(', ')}`);
    }
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

// Run only as a script, not on import (tests pull in applyContacts).
// shortcut: argv[1] basename check, not import.meta — ts-jest compiles
// scripts/ as CJS so import.meta fails there; upgrade if ts-jest goes full ESM.
if (process.argv[1] && /import-contacts\.(ts|js)$/.test(process.argv[1])) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
