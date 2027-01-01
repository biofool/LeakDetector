// tests/unit/contactStaleness.test.ts — #78: import warns on contacts whose
// verification is missing or too old; verified_at/source_url validated.
import { describe, expect, it } from '@jest/globals';
import { applyContacts, staleContacts, STALE_AFTER_DAYS } from '../../scripts/import-contacts.js';

const NOW = new Date('2027-01-01T00:00:00Z');
const fresh = { emails: ['a@b.co.nz'], verified_at: '2026-12-01' };

describe('staleContacts', () => {
  it('flags missing and expired verification, passes fresh ones', () => {
    const stale = staleContacts({
      Fresh: fresh,
      NeverVerified: { emails: ['a@b.co.nz'] },
      Ancient: { emails: ['a@b.co.nz'], verified_at: '2020-06-01' },
      BoundaryIn: { ...fresh, verified_at: new Date(NOW.getTime() - (STALE_AFTER_DAYS - 1) * 86_400_000).toISOString().slice(0, 10) },
      BoundaryOut: { ...fresh, verified_at: new Date(NOW.getTime() - (STALE_AFTER_DAYS + 1) * 86_400_000).toISOString().slice(0, 10) },
    }, NOW);
    expect(stale).toEqual(['Ancient', 'BoundaryOut', 'NeverVerified']);
  });
});

describe('verified_at validation', () => {
  const db = { query: async () => ({ rows: [] }) };
  it('rejects malformed verified_at', async () => {
    await expect(applyContacts(db as never, { X: { emails: ['a@b.co.nz'], verified_at: 'June 2026' } }))
      .rejects.toThrow('verified_at');
  });
  it('rejects non-url source_url', async () => {
    await expect(applyContacts(db as never, { X: { emails: ['a@b.co.nz'], source_url: 'tiakiwai' } }))
      .rejects.toThrow('source_url');
  });
  it('accepts verified contacts', async () => {
    await expect(applyContacts(db as never, {
      X: { emails: ['a@b.co.nz'], verified_at: '2027-01-01', source_url: 'https://x.co.nz/' },
    })).resolves.toBeDefined();
  });
});
