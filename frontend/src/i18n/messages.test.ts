import { describe, expect, it } from 'vitest';
import enJson from './messages.en.json';
import miJson from './messages.mi.json';
import { messages } from './messages.js';

type Shape = Record<string, unknown> | unknown[] | string;

function assertSameShape(en: Shape, mi: Shape, path = 'root'): void {
  if (typeof en === 'string' || typeof mi === 'string') {
    expect(typeof mi, path).toBe(typeof en);
    return;
  }
  if (Array.isArray(en) || Array.isArray(mi)) {
    expect(Array.isArray(mi), path).toBe(Array.isArray(en));
    expect((mi as unknown[]).length, path).toBe((en as unknown[]).length);
    (en as unknown[]).forEach((v, i) => assertSameShape(v as Shape, (mi as unknown[])[i] as Shape, `${path}[${i}]`));
    return;
  }
  const eo = en as Record<string, unknown>;
  const mo = mi as Record<string, unknown>;
  expect(Object.keys(mo).sort(), path).toEqual(Object.keys(eo).sort());
  for (const key of Object.keys(eo)) assertSameShape(eo[key] as Shape, mo[key] as Shape, `${path}.${key}`);
}

describe('bilingual copy structure (RR-LD-037 AC1)', () => {
  it('en and mi JSON trees are structurally identical', () => {
    assertSameShape(enJson, miJson);
  });

  it('hydrates template leaves into formatting functions with named interpolation', () => {
    expect(messages.en.form.routedTo('Demo Council', 'Citywide')).toBe('Routed to Demo Council (Citywide).');
    expect(messages.mi.volunteerPage.doneBody('Citywide')).toContain('Citywide');
  });

  it('implements the English {s} plural marker from the numeric argument', () => {
    expect(messages.en.time.hoursAgo(1)).toBe('1 hour ago');
    expect(messages.en.time.hoursAgo(2)).toBe('2 hours ago');
    expect(messages.en.common.seenByOthers(1)).toBe('Seen by 1 other');
    expect(messages.en.common.seenByOthers(3)).toBe('Seen by 3 others');
  });
});
