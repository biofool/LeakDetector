// backend/scripts/firecrawl-council-enrichment.ts — offline council-contact discovery.
// Reads council-contacts.json, searches public web results with Firecrawl, retrieves
// the best official page, extracts contact evidence, and writes review candidates.
// It never updates the database or the registry file.
//
//   tsx scripts/firecrawl-council-enrichment.ts --limit 3 --dry-run
//   tsx scripts/firecrawl-council-enrichment.ts --limit 3 --out data/audit/firecrawl-contacts.json

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ContactEntry {
  entity?: string | null;
  emails?: string[];
  phone?: string | null;
  form_url?: string | null;
  app?: string | null;
}

export interface SearchItem { url?: string; title?: string; description?: string }
export interface ScrapePage {
  markdown?: string;
  links?: string[];
  metadata?: { sourceURL?: string; url?: string; statusCode?: number; title?: string };
}

export interface FirecrawlGateway {
  search(query: string): Promise<{ items: SearchItem[]; credits: number }>;
  scrape(url: string): Promise<{ page: ScrapePage; credits: number }>;
}

type MissingField = 'form_url' | 'phone' | 'emails';
type Confidence = 'high' | 'medium' | 'low';

interface PlannedQuery {
  council: string;
  field: MissingField;
  query: string;
}

const SEARCH_CREDITS = 2; // 2 credits per 10 results; this script asks for 5.
const SCRAPE_CREDITS = 1; // markdown + links are base scrape formats.
const DEFAULT_USD_PER_CREDIT = 0.005; // CloudManagement conservative budget unit, not invoice price.

function warn(message: string): void {
  console.warn(`[firecrawl-enrichment] WARNING: ${message}`);
}

function argsMap(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dry-run') out.set('dry-run', '1');
    else if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const value = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : '';
      out.set(key, value);
      if (value) i += 1;
    }
  }
  return out;
}

export class FirecrawlApiError extends Error {}

export class FirecrawlClient implements FirecrawlGateway {
  constructor(private readonly apiKey: string, private readonly fetchImpl: typeof fetch = fetch) {
    if (!apiKey) throw new FirecrawlApiError('FIRECRAWL_API_KEY is required for a live enrichment run. Use --dry-run to inspect planned queries without the key.');
  }

  private async post(path: string, payload: Record<string, unknown>): Promise<unknown> {
    const res = await this.fetchImpl(`https://api.firecrawl.dev${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new FirecrawlApiError(`firecrawl ${path} HTTP ${res.status}`);
    const body = await res.json() as { success?: boolean; data?: unknown };
    if (!body.success) throw new FirecrawlApiError(`firecrawl ${path} returned success=false`);
    return body.data;
  }

  async search(query: string): Promise<{ items: SearchItem[]; credits: number }> {
    const data = await this.post('/v2/search', { query, limit: 5, sources: ['web'] }) as { web?: SearchItem[] } | SearchItem[];
    return { items: Array.isArray(data) ? data : data.web ?? [], credits: SEARCH_CREDITS };
  }

  async scrape(url: string): Promise<{ page: ScrapePage; credits: number }> {
    const data = await this.post('/v2/scrape', { url, formats: ['markdown', 'links'] }) as ScrapePage;
    return { page: data, credits: SCRAPE_CREDITS };
  }
}

export class CloudManagementReporter {
  readonly enabled: boolean;
  private readonly url = process.env.CLOUDMANAGEMENT_URL?.replace(/\/$/, '') ?? '';
  private readonly projectId = process.env.CLOUDMANAGEMENT_PROJECT_ID ?? '';
  private readonly token = process.env.CLOUDMANAGEMENT_REPORT_TOKEN ?? '';
  private readonly gateToken = process.env.CLOUDMANAGEMENT_GATE_TOKEN ?? '';
  private readonly application = process.env.CLOUDMANAGEMENT_APPLICATION ?? 'LeakDetector';

  constructor(private readonly fetchImpl: typeof fetch = fetch) {
    this.enabled = Boolean(this.url && this.projectId && this.token);
    if (!this.enabled) warn('CloudManagement reporting disabled: CLOUDMANAGEMENT_URL, CLOUDMANAGEMENT_PROJECT_ID, or CLOUDMANAGEMENT_REPORT_TOKEN is unset');
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` };
    if (this.gateToken) headers['X-Gate-Token'] = this.gateToken;
    return headers;
  }

  private async post(path: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    if (!this.enabled) return null;
    try {
      const res = await this.fetchImpl(`${this.url}${path}`, { method: 'POST', headers: this.headers(), body: JSON.stringify(payload) });
      if (!res.ok) {
        warn(`CloudManagement ${path} HTTP ${res.status}`);
        return null;
      }
      return await res.json() as Record<string, unknown>;
    } catch (error) {
      warn(`CloudManagement ${path} failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  async declareIntent(jobId: string, expectedCalls: number, estimatedCredits: number, usdPerCredit: number): Promise<string> {
    const expectedCost = Number((estimatedCredits * usdPerCredit * 1.2).toFixed(4));
    const data = await this.post('/api/v1/intent', {
      project_id: this.projectId,
      job_id: jobId,
      job_name: 'firecrawl-council-contact-enrichment',
      provider: 'firecrawl',
      api: 'search+scrape/council-contact-enrichment',
      expected_calls: expectedCalls,
      expected_cost_usd: expectedCost,
      rate_limit_rpm: 2,
      source_repo: 'biofool/LeakDetector',
      application: this.application,
      metadata: {
        integration: 'firecrawl_search_scrape',
        planned_units: expectedCalls,
        unit_label: 'api_call',
        estimated_firecrawl_credits: estimatedCredits,
        budget_usd_per_firecrawl_credit: usdPerCredit,
        cost_basis: 'budget_estimate_not_invoice',
        contract_cost_amount: 1,
        contract_cost_unit: 'firecrawl_credit',
        contract_cost_per: 'page_or_search_unit',
      },
    });
    if (data?.approved === false) throw new Error(`CloudManagement denied Firecrawl intent: ${String(data.reason ?? 'budget denied')}`);
    return typeof data?.intent_id === 'string' ? data.intent_id : '';
  }

  async reportActual(intentId: string, jobId: string, actualCalls: number, actualCredits: number, usdPerCredit: number, status: 'completed' | 'failed'): Promise<void> {
    if (!intentId) return;
    await this.post('/api/v1/actual', {
      project_id: this.projectId,
      intent_id: intentId,
      job_id: jobId,
      provider: 'firecrawl',
      api: 'search+scrape/council-contact-enrichment',
      actual_calls: actualCalls,
      actual_cost_usd: Number((actualCredits * usdPerCredit).toFixed(4)),
      status,
      application: this.application,
      client_seq: 1,
    });
  }
}

function missingFields(entry: ContactEntry): MissingField[] {
  const out: MissingField[] = [];
  if (!entry.form_url) out.push('form_url');
  if (!entry.phone) out.push('phone');
  if (!(entry.emails?.length)) out.push('emails');
  return out;
}

function queryFor(council: string, entry: ContactEntry, field: MissingField): string {
  const who = entry.entity ? `${council} ${entry.entity}` : `${council} council`;
  if (field === 'form_url') return `${who} report water leak online form New Zealand`;
  if (field === 'phone') return `${who} water fault phone urgent New Zealand`;
  return `${who} water leak contact email New Zealand`;
}

export function mergeCouncilNames(contacts: Record<string, ContactEntry>, councilNames: string[]): Record<string, ContactEntry> {
  const merged: Record<string, ContactEntry> = {};
  for (const name of councilNames) merged[name] = contacts[name] ?? {};
  for (const [name, entry] of Object.entries(contacts)) {
    if (!name.startsWith('$') && !(name in merged)) merged[name] = entry;
  }
  return merged;
}

export function loadCouncilNames(path: string): string[] {
  const geojson = JSON.parse(readFileSync(path, 'utf8')) as { features?: { properties?: { name?: unknown } }[] };
  const names = (geojson.features ?? []).map((feature) => feature.properties?.name).filter((name): name is string => typeof name === 'string' && Boolean(name.trim()));
  if (!names.length) throw new Error(`No territorial-authority names found in ${path}`);
  return unique(names.map((name) => name.trim()));
}

export function buildPlan(contacts: Record<string, ContactEntry>, limit: number, offset = 0): PlannedQuery[] {
  return Object.entries(contacts)
    .filter(([name]) => !name.startsWith('$'))
    .slice(offset, offset + limit)
    .flatMap(([council, entry]) => missingFields(entry).map((field) => ({ council, field, query: queryFor(council, entry, field) })));
}

function tokens(value: string): string[] {
  return value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((part) => part.length >= 4 && !['city', 'district', 'regional', 'council', 'territorial', 'authority'].includes(part));
}

export function hostOf(url: string): string {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

export function looksOfficial(url: string, council: string, entity = ''): boolean {
  const host = hostOf(url);
  if (!host) return false;
  const names = [...tokens(council), ...tokens(entity)];
  const acronym = council.toLowerCase().replace(/[^a-z ]/g, ' ').split(/\s+/).filter(Boolean).map((part) => part[0]).join('') + 'c';
  const matched = names.some((part) => host.includes(part)) || (acronym.length >= 3 && host.includes(acronym));
  return (host.endsWith('.govt.nz') && matched) || (matched && Boolean(entity) && tokens(entity).some((part) => host.includes(part)));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function extractEmails(markdown: string): string[] {
  const matches = markdown.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  return unique(matches.map((value) => value.replace(/[),.;:]+$/, '').toLowerCase()).filter((value) => !value.endsWith('.png') && !value.includes('example.'))).slice(0, 8);
}

export function extractPhones(markdown: string): string[] {
  const matches = markdown.match(/(?:\+64\s?\d{1,2}|0\d{1,3})(?:[\s-]?\d){6,11}/g) ?? [];
  return unique(matches.map((value) => value.replace(/\s+/g, ' ').replace(/[),.;:]+$/, '').trim())
    .filter((value) => value.replace(/\D/g, '').length >= 8)).slice(0, 8);
}

function absoluteHttp(url: string, base: string): string | null {
  try {
    const out = new URL(url, base);
    return out.protocol === 'http:' || out.protocol === 'https:' ? out.toString() : null;
  } catch { return null; }
}

function scoreFormUrl(url: string): number {
  const text = url.toLowerCase();
  let score = 0;
  for (const word of ['report', 'fault', 'leak', 'water', 'contact', 'fix', 'service-request']) if (text.includes(word)) score += 2;
  if (text.includes('facebook') || text.includes('twitter') || text.includes('linkedin')) score -= 10;
  return score;
}

export function chooseFormUrl(page: ScrapePage, sourceUrl: string): string | null {
  const candidates = (page.links ?? [])
    .map((link) => absoluteHttp(link, sourceUrl))
    .filter((link): link is string => Boolean(link))
    .map((link) => ({ link, score: scoreFormUrl(link) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score);
  if (candidates[0]) return candidates[0].link;
  return scoreFormUrl(sourceUrl) > 0 ? sourceUrl : null;
}

function evidenceLines(markdown: string, needles: RegExp): string[] {
  return markdown.split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 20 && needles.test(line))
    .slice(0, 4)
    .map((line) => line.slice(0, 300));
}

function confidence(official: boolean, found: boolean): Confidence {
  if (official && found) return 'high';
  if (official) return 'medium';
  return 'low';
}

export function extractReviewCandidate(council: string, entry: ContactEntry, page: ScrapePage, sourceUrl: string, retrievedAt: string) {
  const markdown = page.markdown ?? '';
  const official = looksOfficial(sourceUrl, council, entry.entity ?? '');
  const emails = extractEmails(markdown);
  const phones = extractPhones(markdown);
  const formUrl = chooseFormUrl(page, sourceUrl);
  const contactEvidence = evidenceLines(markdown, /water|leak|fault|outage|contact|phone|email|report/i);
  return {
    council,
    source_url: sourceUrl,
    retrieved_at: retrievedAt,
    official,
    extracted_evidence: contactEvidence,
    candidates: {
      form_url: formUrl ? { value: formUrl, confidence: confidence(official, true), evidence: contactEvidence } : null,
      phone: phones.length ? { values: phones, confidence: confidence(official, true), evidence: evidenceLines(markdown, /phone|call|0800|contact|urgent/i) } : null,
      emails: emails.length ? { values: emails, confidence: confidence(official, true), evidence: evidenceLines(markdown, /@|email/i) } : null,
    },
  };
}

export function planEstimate(plan: PlannedQuery[], usdPerCredit = DEFAULT_USD_PER_CREDIT) {
  const searches = plan.length;
  const scrapes = plan.length; // worst case: one official result per field.
  const credits = searches * SEARCH_CREDITS + scrapes * SCRAPE_CREDITS;
  return {
    planned_queries: plan,
    search_calls: searches,
    scrape_calls_worst_case: scrapes,
    api_calls_worst_case: searches + scrapes,
    estimated_firecrawl_credits: credits,
    budget_usd_per_firecrawl_credit: usdPerCredit,
    conservative_budget_cost_usd: Number((credits * usdPerCredit).toFixed(4)),
    cost_note: 'Credits use Firecrawl list credit accounting: search is 2 credits per up to 10 results, scrape is 1 credit per page. USD is CloudManagement conservative budget conversion, not invoice cost.',
  };
}

export async function enrichCouncilContacts(options: {
  contacts: Record<string, ContactEntry>;
  client: FirecrawlGateway;
  limit: number;
  offset?: number;
  reporter?: CloudManagementReporter;
  jobId?: string;
  usdPerCredit?: number;
}) {
  const usdPerCredit = options.usdPerCredit ?? DEFAULT_USD_PER_CREDIT;
  const offset = options.offset ?? 0;
  const jobId = options.jobId ?? `firecrawl-council-enrichment-${new Date().toISOString()}`;
  const entries = Object.entries(options.contacts).filter(([name]) => !name.startsWith('$')).slice(offset, offset + options.limit);
  const plan = buildPlan(options.contacts, options.limit, offset);
  const estimate = planEstimate(plan, usdPerCredit);
  let intentId = '';
  if (options.reporter) intentId = await options.reporter.declareIntent(jobId, estimate.api_calls_worst_case, estimate.estimated_firecrawl_credits, usdPerCredit);

  const results = [];
  let actualCalls = 0;
  let actualCredits = 0;
  const scrapeCache = new Map<string, { page: ScrapePage; credits: number }>();
  try {
    for (const [council, entry] of entries) {
      const missing = missingFields(entry);
      if (!missing.length) continue;
      const row: Record<string, unknown> = { council, missing_fields: missing, status: 'ok', review_candidates: [] };
      for (const field of missing) {
        const query = queryFor(council, entry, field);
        try {
          const searchResult = await options.client.search(query);
          actualCalls += 1;
          actualCredits += searchResult.credits;
          const best = searchResult.items.find((item) => item.url && looksOfficial(item.url, council, entry.entity ?? ''));
          if (!best?.url) {
            (row.review_candidates as unknown[]).push({ council, requested_field: field, query, status: 'no_official_result', search_results: searchResult.items.slice(0, 5) });
            continue;
          }
          let scraped = scrapeCache.get(best.url);
          if (!scraped) {
            scraped = await options.client.scrape(best.url);
            scrapeCache.set(best.url, scraped);
            actualCalls += 1;
            actualCredits += scraped.credits;
          }
          const retrievedAt = new Date().toISOString();
          (row.review_candidates as unknown[]).push({
            requested_field: field,
            query,
            selected_result: { url: best.url, title: best.title ?? '', description: best.description ?? '' },
            ...extractReviewCandidate(council, entry, scraped.page, best.url, retrievedAt),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[firecrawl-enrichment] ERROR: ${council} ${field}: ${message}`);
          (row.review_candidates as unknown[]).push({ council, requested_field: field, query, status: 'error', error: message });
        }
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      results.push(row);
    }
    if (options.reporter) await options.reporter.reportActual(intentId, jobId, actualCalls, actualCredits, usdPerCredit, 'completed');
  } catch (error) {
    if (options.reporter) await options.reporter.reportActual(intentId, jobId, actualCalls, actualCredits, usdPerCredit, 'failed');
    throw error;
  }
  return {
    generated_at: new Date().toISOString(),
    job_id: jobId,
    dry_run: false,
    results,
    usage: { api_calls: actualCalls, estimated_firecrawl_credits: actualCredits, budget_usd_per_firecrawl_credit: usdPerCredit, conservative_budget_cost_usd: Number((actualCredits * usdPerCredit).toFixed(4)) },
    alexandria_evaluation: 'Alexandria was not used: its firecrawl-gov-index provider is US-focused, and no NZ council, NZ local-government, or NZ water-utility provider was found. Ordinary Firecrawl search plus targeted scrape is the pilot path.',
    review_only: true,
  };
}

async function main(): Promise<void> {
  const args = argsMap(process.argv.slice(2));
  const limit = Number(args.get('limit') ?? '10');
  const offset = Number(args.get('offset') ?? '0');
  const input = args.get('input') ?? 'data/council-contacts.json';
  const out = args.get('out') ?? `data/audit/firecrawl-council-enrichment-${new Date().toISOString().replaceAll(':', '').slice(0, 15)}.json`;
  const usdPerCredit = Number(process.env.FIRECRAWL_BUDGET_USD_PER_CREDIT ?? DEFAULT_USD_PER_CREDIT);
  const registry = JSON.parse(readFileSync(input, 'utf8')) as Record<string, ContactEntry>;
  const councilNames = loadCouncilNames(args.get('councils') ?? 'data/zones/ta-2026-clipped.geojson');
  const contacts = mergeCouncilNames(registry, councilNames);
  const plan = buildPlan(contacts, limit, offset);
  const estimate = planEstimate(plan, usdPerCredit);
  if (args.has('dry-run')) {
    console.log(JSON.stringify({ ...estimate, alexandria_evaluation: 'not used: no suitable NZ provider' }, null, 2));
    return;
  }

  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) throw new FirecrawlApiError('FIRECRAWL_API_KEY is required for a live enrichment run. Refusing to make billable calls. Use --dry-run to inspect planned queries.');
  const client = new FirecrawlClient(key);
  const reporter = new CloudManagementReporter();
  const report = await enrichCouncilContacts({ contacts, client, limit, offset, reporter, usdPerCredit });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ out, councils: report.results.length, errors: report.results.flatMap((r) => r.review_candidates as { status?: string }[]).filter((r) => r.status === 'error').length, usage: report.usage }, null, 2));
}

const invokedAsScript = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedAsScript) main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
