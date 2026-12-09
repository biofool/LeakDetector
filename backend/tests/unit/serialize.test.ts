import { describe, expect, it } from '@jest/globals';
import { councilContact, toReport } from '../../src/util/serialize.js';
import type { PhotoRow, ReportRow } from '../../src/types.js';

const baseRow = (): ReportRow & { lat: number; lng: number } => ({
  id: 7,
  geom: null,
  gps_accuracy_m: 12,
  category: 'berm',
  location_type: 'road',
  severity: 'major',
  description: 'water everywhere',
  status: 'received',
  public_note: null,
  reporter_name: 'Reporter Name',
  reporter_contact: 'reporter@example.nz',
  council_zone_id: 3,
  sla_due_at: new Date(Date.now() + 12 * 3_600_000).toISOString(),
  verified: false,
  is_duplicate_of: null,
  confirmation_count: 2,
  resolved_at: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
  zone_name: 'Citywide',
  council_id: 1,
  council_name: 'Demo Council',
  entity: 'Demo Water',
  contact_phone: '0800 000 000',
  contact_form_url: 'https://council.example/form',
  contact_app: 'Antenno',
  submission_channel: 'sms',
  channel_config: { sms_number: '3130' },
  lat: -41.28,
  lng: 174.77,
});

const photo = (id: number, hidden: boolean): PhotoRow => ({
  id,
  report_id: 7,
  storage_key: `reports/${id}.webp`,
  thumb_key: `reports/${id}_t.webp`,
  content_type: 'image/webp',
  is_hidden: hidden,
});

describe('toReport characterization (RR-LD-005 AC1-3, RR-LD-024 AC1)', () => {
  const history = [{ from_status: null, to_status: 'received', changed_at: '2026-01-01T00:00:00Z' }];

  it('strips reporter identity, contact, GPS accuracy, and hidden photos in public view', () => {
    const pub = toReport(baseRow(), [photo(1, false), photo(2, true)], false, history) as Record<string, unknown>;
    expect(pub.reporter_name).toBeUndefined();
    expect(pub.reporter_contact).toBeUndefined();
    expect(pub.gps_accuracy_m).toBeUndefined();
    expect((pub.photos as { id: number }[]).map((p) => p.id)).toEqual([1]);
  });

  it('keeps private fields and hidden photos in staff view', () => {
    const staff = toReport(baseRow(), [photo(1, false), photo(2, true)], true, history) as Record<string, unknown>;
    expect(staff.reporter_name).toBe('Reporter Name');
    expect(staff.reporter_contact).toBe('reporter@example.nz');
    expect(staff.gps_accuracy_m).toBe(12);
    expect((staff.photos as { id: number }[]).map((p) => p.id)).toEqual([1, 2]);
  });

  it('serializes public status history without staff identity and computes sla_status', () => {
    const pub = toReport(baseRow(), [], false, history) as Record<string, unknown>;
    expect(pub.status_history).toEqual([{ from_status: null, to_status: 'received', at: '2026-01-01T00:00:00Z' }]);
    expect(pub.sla_status).toBe('on_track');
  });
});

describe('councilContact characterization', () => {
  it('exposes sms_number only for an sms submission channel', () => {
    expect(councilContact(baseRow()).sms_number).toBe('3130');
    expect(councilContact({ ...baseRow(), submission_channel: 'email' }).sms_number).toBeNull();
  });
});
