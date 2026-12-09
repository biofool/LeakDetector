import { describe, expect, it } from '@jest/globals';
import { effectiveRadius } from '../../src/services/duplicates.js';

describe('effectiveRadius characterization (RR-LD-004 AC2)', () => {
  it('defaults to 30 m and clamps the requested radius to 10–200 m', () => {
    expect(effectiveRadius()).toBe(30);
    expect(effectiveRadius(1)).toBe(10);
    expect(effectiveRadius(10)).toBe(10);
    expect(effectiveRadius(200)).toBe(200);
    expect(effectiveRadius(500)).toBe(200);
  });

  it('widens for poor GPS accuracy, capped at 100 m of accuracy contribution', () => {
    expect(effectiveRadius(30, 5)).toBe(30);
    expect(effectiveRadius(30, 80)).toBe(80);
    expect(effectiveRadius(30, 150)).toBe(100);
    expect(effectiveRadius(5, 80)).toBe(80);
  });
});
