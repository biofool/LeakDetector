import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPlan,
  mergeCouncilNames,
  CloudManagementReporter,
  enrichCouncilContacts,
  extractReviewCandidate,
  looksOfficial,
  planEstimate,
  type ContactEntry,
  type FirecrawlGateway,
  type ScrapePage,
} from '../../scripts/firecrawl-council-enrichment.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(testDir, '../fixtures/firecrawl', name), 'utf8'));

const contacts: Record<string, ContactEntry> = {
  $comment: 'metadata',
  'Wellington City': {
    entity: 'Wellington Water',
    emails: ['customer@wellingtonwater.co.nz'],
    phone: '0800 842 549',
    form_url: null,
  },
};

describe('firecrawl council-contact enrichment', () => {
  it('builds exact per-field dry-run queries and a conservative credit estimate', () => {
    const plan = buildPlan(contacts, 1);
    expect(plan).toEqual([{
      council: 'Wellington City',
      field: 'form_url',
      query: 'Wellington City Wellington Water report water leak online form New Zealand',
    }]);
    expect(planEstimate(plan, 0.005)).toMatchObject({
      search_calls: 1,
      scrape_calls_worst_case: 1,
      api_calls_worst_case: 2,
      estimated_firecrawl_credits: 3,
      conservative_budget_cost_usd: 0.015,
    });
  });

  it('adds absent territorial authorities as empty review candidates', () => {
    const merged = mergeCouncilNames(contacts, ['Far North District', 'Wellington City']);
    expect(Object.keys(merged)).toEqual(['Far North District', 'Wellington City']);
    const plan = buildPlan(merged, 1);
    expect(plan.map((row) => row.field)).toEqual(['form_url', 'phone', 'emails']);
  });

  it('recognizes official council and water-entity pages, not unofficial pages', () => {
    expect(looksOfficial('https://wellingtonwater.co.nz/report', 'Wellington City', 'Wellington Water')).toBe(true);
    expect(looksOfficial('https://www.wcc.govt.nz/contact', 'Wellington City')).toBe(true);
    expect(looksOfficial('https://community.example.nz/report', 'Wellington City', 'Wellington Water')).toBe(false);
  });

  it('extracts form URL, phone, email, evidence, confidence, source, and retrieval time from a scrape fixture', () => {
    const scrape = fixture('scrape-wellington.json') as { page: ScrapePage };
    const out = extractReviewCandidate(
      'Wellington City',
      contacts['Wellington City'],
      scrape.page,
      'https://wellingtonwater.co.nz/report-a-problem/',
      '2026-12-13T00:00:00.000Z',
    );
    expect(out.official).toBe(true);
    expect(out.retrieved_at).toBe('2026-12-13T00:00:00.000Z');
    expect(out.candidates.form_url?.value).toBe('https://wellingtonwater.co.nz/report-a-problem/online-form/');
    expect(out.candidates.phone?.values).toContain('0800 842 549');
    expect(out.candidates.emails?.values).toContain('customer@wellingtonwater.co.nz');
    expect(out.extracted_evidence.length).toBeGreaterThan(0);
  });

  it('declares CloudManagement intent and reports actual Firecrawl credits', async () => {
    const oldEnv = { ...process.env };
    process.env.CLOUDMANAGEMENT_URL = 'http://hub.example.test';
    process.env.CLOUDMANAGEMENT_PROJECT_ID = 'leakdetector';
    process.env.CLOUDMANAGEMENT_REPORT_TOKEN = 'unit-token';
    const posts: { url: string; body: Record<string, unknown> }[] = [];
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      posts.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return { ok: true, json: async () => ({ approved: true, intent_id: 'int-unit' }) } as Response;
    };
    try {
      const reporter = new CloudManagementReporter(fakeFetch as typeof fetch);
      const intentId = await reporter.declareIntent('job-unit', 2, 3, 0.005);
      await reporter.reportActual(intentId, 'job-unit', 2, 3, 0.005, 'completed');
      expect(intentId).toBe('int-unit');
      expect(posts.map((post) => post.url)).toEqual(['http://hub.example.test/api/v1/intent', 'http://hub.example.test/api/v1/actual']);
      expect(posts[0].body).toMatchObject({ provider: 'firecrawl', expected_calls: 2, expected_cost_usd: 0.018, source_repo: 'biofool/LeakDetector' });
      expect((posts[0].body.metadata as Record<string, unknown>).estimated_firecrawl_credits).toBe(3);
      expect(posts[1].body).toMatchObject({ intent_id: 'int-unit', actual_calls: 2, actual_cost_usd: 0.015, status: 'completed' });
    } finally {
      process.env = oldEnv;
    }
  });

  it('fails closed when CloudManagement denies the intent', async () => {
    const oldEnv = { ...process.env };
    process.env.CLOUDMANAGEMENT_URL = 'http://hub.example.test';
    process.env.CLOUDMANAGEMENT_PROJECT_ID = 'leakdetector';
    process.env.CLOUDMANAGEMENT_REPORT_TOKEN = 'unit-token';
    const fakeFetch = async () => ({ ok: true, json: async () => ({ approved: false, reason: 'budget cap' }) }) as Response;
    try {
      const reporter = new CloudManagementReporter(fakeFetch as typeof fetch);
      await expect(reporter.declareIntent('job-unit', 2, 3, 0.005)).rejects.toThrow('budget cap');
    } finally {
      process.env = oldEnv;
    }
  });

  it('runs against a fixture-backed gateway and writes review candidates only', async () => {
    const searchFixture = fixture('search-wellington.json') as { items: { url: string; title: string }[]; credits: number };
    const scrapeFixture = fixture('scrape-wellington.json') as { page: ScrapePage; credits: number };
    const calls: string[] = [];
    const gateway: FirecrawlGateway = {
      async search() { calls.push('search'); return searchFixture; },
      async scrape() { calls.push('scrape'); return scrapeFixture; },
    };
    const out = await enrichCouncilContacts({ contacts, client: gateway, limit: 1, jobId: 'fixture-run' });
    expect(calls).toEqual(['search', 'scrape']);
    expect(out.review_only).toBe(true);
    expect(out.usage).toMatchObject({ api_calls: 2, estimated_firecrawl_credits: 3 });
    expect(out.alexandria_evaluation).toContain('US-focused');
    const row = out.results[0] as unknown as { review_candidates: { requested_field: string; candidates: Record<string, unknown> }[] };
    expect(row.review_candidates).toHaveLength(1);
    expect(row.review_candidates[0].requested_field).toBe('form_url');
    expect(row.review_candidates[0].candidates.form_url).toBeTruthy();
  });
});
