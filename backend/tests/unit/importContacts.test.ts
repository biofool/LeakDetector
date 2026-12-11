import { describe, expect, it, jest } from '@jest/globals';
import { applyContacts, type CouncilContact } from '../../scripts/import-contacts.js';

describe('applyContacts characterization (RR-LD-027 AC1)', () => {
  it('applies contact fields, zone alert emails, and channel config; reports unknown councils', async () => {
    const calls: { text: string; params: unknown[] }[] = [];
    const db = {
      query: jest.fn(async (text: string, params?: unknown[]) => {
        calls.push({ text, params: params ?? [] });
        if (text.startsWith('UPDATE councils')) {
          return { rows: params?.[0] === 'Known Council' ? [{ id: 4 }] : [] };
        }
        return { rows: [], rowCount: 1 };
      }),
    };

    const out = await applyContacts(db as unknown as Parameters<typeof applyContacts>[0], {
      $schema: { notes: 'metadata key must be skipped' } as never,
      'Known Council': {
        entity: 'Water Entity', emails: ['duty@example.nz'], phone: '0800', form_url: 'https://x.nz', app: 'Antenno',
        submission_channel: 'sms', channel_config: { sms_number: '3130' },
      },
      'Missing Council': { entity: 'Missing' },
    });

    expect(out).toEqual({ applied: ['Known Council'], missing: ['Missing Council'] });
    const councilUpdate = calls.find((c) => c.text.startsWith('UPDATE councils'));
    expect(councilUpdate?.params).toEqual([
      'Known Council', 'Water Entity', '0800', 'https://x.nz', 'Antenno', 'sms', JSON.stringify({ sms_number: '3130' }),
    ]);
    const zoneUpdate = calls.find((c) => c.text.startsWith('UPDATE council_zones'));
    expect(zoneUpdate?.params).toEqual([4, ['duty@example.nz']]);
    expect(calls.some((c) => c.params[0] === '$schema')).toBe(false);
  });

  it.each<[string, CouncilContact, RegExp]>([
    ['alert email', { emails: ['duty@example.nz,second@example.nz'] }, /Known Council\.emails\[0\]/],
    ['channel email', { channel_config: { email_to: ['duty@example.nz', 'bad'] } }, /channel_config\.email_to\[1\]/],
    ['form URL', { form_url: 'javascript:alert(1)' }, /form_url must be an absolute http\(s\) URL/],
  ])('rejects an invalid %s before any database write', async (_label, contact, message) => {
    const db = { query: jest.fn() };
    await expect(applyContacts(db as unknown as Parameters<typeof applyContacts>[0], { 'Known Council': contact })).rejects.toThrow(message);
    expect(db.query).not.toHaveBeenCalled();
  });
});
