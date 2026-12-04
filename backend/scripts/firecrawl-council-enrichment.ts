// backend/scripts/firecrawl-council-enrichment.ts — offline council-contact discovery.
// Reads council-contacts.json, searches public web results with Firecrawl, and writes
// review candidates. It never updates the database or the registry file.
//
//   tsx scripts/firecrawl-council-enrichment.ts --limit 3 --dry-run
//   tsx scripts/firecrawl-council-enrichment.ts --limit 3 --out data/audit/firecrawl-contacts.json

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

interface ContactEntry {
  entity?: string | null;
  emails?: string[];
  phone?: string | null;
  form_url?: string | null;
  app?: string | null;
}

interface SearchItem { url?: string; title?: string; description?: string }

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i] === '--dry-run') args.set('dry-run', '1');
  else if (process.argv[i].startsWith('--')) args.set(process.argv[i].slice(2), process.argv[i + 1] ?? '');
}

const limit = Number(args.get('limit') ?? '10');
const input = args.get('input') ?? 'data/council-contacts.json';
const out = args.get('out') ?? `data/audit/firecrawl-council-enrichment-${new Date().toISOString().replaceAll(':', '').slice(0, 15)}.json`;
const dryRun = args.has('dry-run');

async function search(query: string): Promise<SearchItem[]> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.FIRECRAWL_API_KEY) headers.Authorization = `Bearer ${process.env.FIRECRAWL_API_KEY}`;
  const res = await fetch('https://api.firecrawl.dev/v2/search', {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, limit: 5, sources: ['web'] }),
  });
  if (!res.ok) throw new Error(`firecrawl search HTTP ${res.status}`);
  const body = await res.json() as { success?: boolean; data?: { web?: SearchItem[] } };
  if (!body.success) throw new Error('firecrawl search returned success=false');
  return body.data?.web ?? [];
}

function needsResearch(c: ContactEntry): boolean {
  return !c.form_url || !c.phone || !(c.emails?.length);
}

async function main() {
  const contacts = JSON.parse(readFileSync(input, 'utf8')) as Record<string, ContactEntry>;
  const councils = Object.entries(contacts)
    .filter(([name, c]) => !name.startsWith('$') && needsResearch(c))
    .slice(0, limit)
    .map(([name, c]) => ({
      council: name,
      missing: {
        form_url: !c.form_url,
        phone: !c.phone,
        emails: !(c.emails?.length),
      },
      query: `${name} council water leak contact New Zealand`,
    }));
  if (dryRun) {
    console.log(JSON.stringify({ councils, estimated_search_credits: councils.length * 2 }, null, 2));
    return;
  }
  const results = [];
  for (const row of councils) {
    try {
      const web = await search(row.query);
      results.push({ ...row, status: 'ok', candidates: web });
    } catch (e) {
      results.push({ ...row, status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ generated_at: new Date().toISOString(), results }, null, 2));
  console.log(JSON.stringify({ out, councils: results.length, errors: results.filter((r) => r.status === 'error').length }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
