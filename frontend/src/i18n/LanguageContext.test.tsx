import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import LanguageToggle from '../components/LanguageToggle.js';
import { LanguageProvider } from './LanguageContext.js';

function stubStorage(initial: string | null) {
  const values = new Map<string, string>();
  if (initial !== null) values.set('leakdetector.lang', initial);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => values.set(k, v),
    removeItem: (k: string) => values.delete(k),
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

describe('LanguageProvider/toggle characterization (RR-LD-037 AC2)', () => {
  it('renders both language choices and uses English by default', () => {
    stubStorage(null);
    const html = renderToString(<LanguageProvider><LanguageToggle /></LanguageProvider>);
    expect(html).toContain('Māori');
    expect(html).toContain('EN');
    expect(html.indexOf('Māori')).toBeLessThan(html.indexOf('EN'));
  });

  it('hydrates the persisted te reo choice from localStorage', () => {
    stubStorage('mi');
    const html = renderToString(<LanguageProvider><LanguageToggle /></LanguageProvider>);
    const maoriButton = html.slice(html.indexOf('Māori') - 180, html.indexOf('Māori'));
    expect(maoriButton).toContain('bg-cyan-700');
  });
});
