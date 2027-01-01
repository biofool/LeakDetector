// backend/src/services/zones.ts — point-in-polygon zone lookup (spec §2).
// ST_MakePoint takes (lng, lat) — longitude first.
import { query } from '../db.js';
import type { ChannelConfig, SubmissionChannel } from './submission.js';

export interface Zone {
  id: number;
  name: string;
  council_id: number;
  council_name: string;
  alert_emails: string[];
  entity: string | null;
  contact_phone: string | null;
  contact_form_url: string | null;
  contact_app: string | null;
  submission_channel: SubmissionChannel;
  channel_config: ChannelConfig & Record<string, unknown>;
}

const ZONE_COLUMNS = `z.id, z.name, z.council_id, c.name AS council_name, z.alert_emails,
       c.entity, c.contact_phone, c.contact_form_url, c.contact_app,
       c.submission_channel, c.channel_config`;

/** Smallest covering zone wins when zones overlap. Null when uncovered [D-11].
 *  Simplification can leave thin gaps on shared borders: fall back to the
 *  nearest zone inside 100 m so a border leak is not rejected (#79). */
export async function zoneForPoint(lng: number, lat: number): Promise<Zone | null> {
  const point = 'ST_SetSRID(ST_MakePoint($1, $2), 4326)';
  const { rows } = await query(
    `SELECT ${ZONE_COLUMNS}
     FROM council_zones z
     JOIN councils c ON c.id = z.council_id
     WHERE ST_Covers(z.boundary, ${point})
     ORDER BY ST_Area(z.boundary) ASC
     LIMIT 1`,
    [lng, lat],
  );
  if (rows[0]) return rows[0];

  const { rows: nearest } = await query(
    `SELECT ${ZONE_COLUMNS}
     FROM council_zones z
     JOIN councils c ON c.id = z.council_id
     WHERE ST_DWithin(z.boundary::geography, ${point}::geography, 100)
     ORDER BY ST_Distance(z.boundary::geography, ${point}::geography) ASC,
              ST_Area(z.boundary) ASC
     LIMIT 1`,
    [lng, lat],
  );
  return nearest[0] ?? null;
}
