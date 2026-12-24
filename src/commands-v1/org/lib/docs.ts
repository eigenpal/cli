/** The release-matched docs bundle (`src/docs-bundle.json`) that `eigenpal docs` reads. */
import { existsSync, readFileSync } from 'node:fs';

interface BundledDoc {
  topic: string;
  title: string;
  description: string;
  source: 'public' | 'agent-reference' | 'api';
  content: string;
  [key: string]: unknown;
}

let docsCache: BundledDoc[] | null = null;

function bundledDocs(): BundledDoc[] {
  if (docsCache) return docsCache;
  const candidates = [
    new URL('./docs-bundle.json', import.meta.url),
    new URL('../../../docs-bundle.json', import.meta.url),
  ];
  const bundleUrl = candidates.find((candidate) => existsSync(candidate));
  if (!bundleUrl) {
    throw new Error('Bundled documentation asset is missing. Reinstall the EigenPal CLI.');
  }
  const parsed = JSON.parse(readFileSync(bundleUrl, 'utf8')) as {
    version?: number;
    entries?: Array<Omit<BundledDoc, 'content'> & { lines: string[] }>;
  };
  if (parsed.version !== 2 || !Array.isArray(parsed.entries)) {
    throw new Error('Bundled documentation asset is invalid. Reinstall the EigenPal CLI.');
  }
  docsCache = parsed.entries.map(({ lines, ...doc }) => {
    const content = lines.join('\n');
    return {
      ...doc,
      content: doc.source === 'api' ? content : terminalMarkdown(content),
    } as BundledDoc;
  });
  return docsCache;
}

const ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#123;': '{',
  '&#125;': '}',
  '&#124;': '|',
  '&amp;': '&',
};

/**
 * The page as a person or agent reads it in a terminal: the escapes MDX and GFM tables need
 * (`&lt;`, `&#123;`, `\|`, `\{`) become the characters they stand for. Fenced code is left as
 * written; there the escapes never applied.
 */
export function terminalMarkdown(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```)/g)
    .map((block, i) =>
      i % 2 === 1
        ? block
        : block
            .replace(/&(?:lt|gt|quot|amp|#123|#125|#124);/g, (e) => ENTITIES[e] ?? e)
            .replace(/\\([|{}<>_*])/g, '$1')
    )
    .join('');
}

export function listDocs(prefix?: string, source?: string): BundledDoc[] {
  const docs = bundledDocs();
  const normalizedPrefix = normalizeTopic(prefix ?? '');
  return docs.filter(
    (doc) =>
      (!normalizedPrefix || doc.topic.startsWith(normalizedPrefix)) &&
      (!source || doc.source === source)
  );
}

export function resolveDoc(topic: string): BundledDoc {
  const docs = bundledDocs();
  const normalized = normalizeTopic(topic);
  const exact = docs.find((doc) => doc.topic === normalized);
  if (exact) return exact;

  const suffixMatches = docs.filter(
    (doc) => doc.topic.endsWith(`/${normalized}`) || doc.topic === normalized
  );
  if (suffixMatches.length === 1) return suffixMatches[0];
  // A bare command or guide name is its CLI page: reference/cli/<name> is the skill's copy of it, and the
  // other matches (guides/releases) are reached by their full topic.
  const cliPage = suffixMatches.find((doc) => doc.topic === `cli/${normalized}`);
  if (cliPage) return cliPage;
  if (suffixMatches.length > 1) {
    throw new Error(
      `Documentation topic "${topic}" is ambiguous. Use one of: ${suffixMatches
        .map((doc) => doc.topic)
        .join(', ')}`
    );
  }
  throw new Error(
    `Unknown documentation topic "${topic}". Run \`eigenpal docs search ${JSON.stringify(
      topic
    )}\` or \`eigenpal docs list\`.`
  );
}

/** Words a question carries that say nothing about the topic. */
const STOPWORDS = new Set(
  'a an and are as at be by can do does for from how i in is it my of on or the to what when where which with without you your'.split(
    ' '
  )
);

/** The search words of a query: split on spaces and punctuation (`auto-approval` is two words), stopwords left out. */
export function searchTerms(query: string): string[] {
  const words = query
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}_$.]+/u)
    .map((word) => word.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);
  const kept = words.filter((word) => !STOPWORDS.has(word));
  return [...new Set(kept.length ? kept : words)];
}

/** A word and its singular (`variables` also finds `variable`). */
function forms(term: string): string[] {
  if (term.length > 4 && term.endsWith('ies')) return [term, `${term.slice(0, -3)}y`];
  if (term.length > 3 && term.endsWith('s') && !term.endsWith('ss'))
    return [term, term.slice(0, -1)];
  return [term];
}

/**
 * Ranked search over titles and bodies. A page that holds every word ranks
 * above one that holds some; a word in the title or topic counts more than in
 * the body; the machine-readable API document counts little. A page must
 * hold at least half of the words.
 */
export function searchDocs(query: string, limit = 20): Array<BundledDoc & { snippet: string }> {
  const terms = searchTerms(query);
  if (terms.length === 0) throw new Error('Search query must not be empty.');
  const needed = Math.max(1, Math.ceil(terms.length / 2));

  return bundledDocs()
    .map((doc) => {
      const head = `${doc.topic}\n${doc.title}\n${doc.description}`.toLocaleLowerCase();
      const content = doc.content.toLocaleLowerCase();
      let matched = 0;
      let score = 0;
      const found: string[] = [];
      for (const term of terms) {
        const variants = forms(term);
        const inHead = variants.some((v) => head.includes(v));
        const inBody = Math.max(...variants.map((v) => occurrences(content, v)));
        if (!inHead && inBody === 0) continue;
        matched += 1;
        found.push(...variants);
        score += (inHead ? 10 : 0) + Math.log2(1 + inBody) * 2;
      }
      if (matched < needed) return null;
      // Release notes and the API document mention everything once; they rank below the pages about it.
      const weight =
        doc.source === 'api' || doc.topic === 'changelog' || doc.topic.startsWith('releases/')
          ? 0.3
          : 1;
      return {
        ...doc,
        snippet: matchingSnippet(doc.content, found),
        score: score * weight * (matched / terms.length) ** 2,
      };
    })
    .filter((doc): doc is BundledDoc & { snippet: string; score: number } => doc !== null)
    .sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic))
    .slice(0, Math.max(1, limit))
    .map(({ score: _score, ...doc }) => doc);
}

function normalizeTopic(value: string): string {
  let topic = value.trim();
  try {
    const url = new URL(topic);
    topic = url.pathname;
  } catch {
    // A normal topic, not a URL.
  }
  return topic
    .replace(/^\/+/, '')
    .replace(/^docs\//, '')
    .replace(/\.(md|mdx|json)$/, '')
    .replace(/\/+$/, '');
}

function occurrences(content: string, term: string): number {
  let count = 0;
  let index = 0;
  while ((index = content.indexOf(term, index)) >= 0) {
    count += 1;
    index += term.length;
  }
  return Math.min(count, 20);
}

function matchingSnippet(content: string, terms: string[]): string {
  // The line that holds the most search words.
  let best = '';
  let bestCount = 0;
  for (const candidate of content.split(/\r?\n/)) {
    const lower = candidate.toLocaleLowerCase();
    const count = new Set(terms.filter((term) => lower.includes(term))).size;
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best
    .replace(/^[#>*\s-]+/, '')
    .replace(/[`[\]{}]/g, '')
    .trim()
    .slice(0, 140);
}
