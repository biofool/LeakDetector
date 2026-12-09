import { describe, expect, it } from '@jest/globals';
import { computeSLA, SLA_HOURS, slaStatus } from '../../src/services/sla.js';
import type { Location, Severity } from '../../src/types.js';

const created = new Date('2026-01-01T00:00:00Z');
const row = (over: Record<string, unknown>) => ({
  is_duplicate_of: null,
  status: 'received',
  resolved_at: null,
  sla_due_at: new Date('2026-01-02T00:00:00Z').toISOString(),
  created_at: created.toISOString(),
  ...over,
}) as never;

describe('computeSLA characterization (RR-LD-017 AC1)', () => {
  it('applies every matrix entry exactly', () => {
    for (const [severity, locations] of Object.entries(SLA_HOURS) as [Severity, Record<Location, number>][]) {
      for (const [location, hours] of Object.entries(locations) as [Location, number][]) {
        expect(computeSLA(severity, location, created).getTime()).toBe(created.getTime() + hours * 3_600_000);
      }
    }
    expect(Object.keys(SLA_HOURS.major)).toHaveLength(6);
    expect(Object.keys(SLA_HOURS.minor)).toHaveLength(6);
  });

  it('throws for an unknown combination', () => {
    expect(() => computeSLA('major' as Severity, 'private_property' as Location, created)).toThrow(/No SLA rule/);
  });
});

describe('slaStatus characterization (RR-LD-017 AC2)', () => {
  const due = new Date('2026-01-02T00:00:00Z');

  it('is n/a for duplicates and closed_private reports', () => {
    expect(slaStatus(row({ is_duplicate_of: 9 }))).toBe('n/a');
    expect(slaStatus(row({ status: 'closed_private' }))).toBe('n/a');
  });

  it('compares resolved_at with sla_due_at for met/missed', () => {
    expect(slaStatus(row({ status: 'resolved', resolved_at: due.toISOString() }))).toBe('met');
    expect(slaStatus(row({ status: 'resolved', resolved_at: new Date(due.getTime() + 1).toISOString() }))).toBe('missed');
  });

  it('classifies open reports as breached, due_soon, or on_track', () => {
    expect(slaStatus(row({}), new Date(due.getTime() + 1))).toBe('breached');
    expect(slaStatus(row({}), new Date(due.getTime() - 2 * 3_600_000))).toBe('due_soon');
    expect(slaStatus(row({}), new Date(due.getTime() - (2 * 3_600_000 + 1)))).toBe('on_track');
  });

  it('uses 25% of the total window when that is shorter than two hours', () => {
    const shortCreated = new Date('2026-01-01T20:00:00Z'); // four-hour total window
    const shortDue = new Date('2026-01-02T00:00:00Z');
    const r = row({ created_at: shortCreated.toISOString(), sla_due_at: shortDue.toISOString() });
    expect(slaStatus(r, new Date(shortDue.getTime() - 60 * 60_000))).toBe('due_soon');
    expect(slaStatus(r, new Date(shortDue.getTime() - (60 * 60_000 + 1)))).toBe('on_track');
  });
});
