import {
  CliError,
  defineCommand,
  emitContent,
  emitList,
  LIST_FLAGS,
  localSource,
  paginate,
  warning,
  type HandlerContext,
} from '../../kernel';
import { listDocs, resolveDoc, searchDocs } from './lib/docs';

const TOPIC_COLUMNS = [
  { key: 'topic', header: 'TOPIC' },
  { key: 'title', header: 'TITLE' },
];

async function docsList(ctx: HandlerContext): Promise<void> {
  const prefix = typeof ctx.args.prefix === 'string' ? ctx.args.prefix : undefined;
  const items = listDocs(prefix).map((d) => ({
    topic: d.topic,
    title: d.title,
    description: d.description || null,
    source: d.source,
  }));
  emitList(
    await paginate(
      ctx,
      localSource(() => items)
    ),
    {
      noun: 'topics',
      columns: TOPIC_COLUMNS,
    }
  );
}

function docsSearchHandler(ctx: HandlerContext): void {
  const words = (ctx.args.query as string[] | undefined) ?? [];
  const limit = typeof ctx.flags.limit === 'number' ? ctx.flags.limit : 10;
  if (limit < 1)
    throw new CliError('invalid_value', '--limit must be at least 1.', { hint: 'Use --limit 10.' });
  const query = words.join(' ').trim();
  if (!query)
    throw new CliError('missing_argument', 'Say what to search for.', {
      hint: 'Write `eigenpal docs search <words>`.',
    });
  const items = searchDocs(query, limit).map((d) => ({
    topic: d.topic,
    title: d.title,
    excerpt: (d.snippet || d.description || '').replace(/\s+/g, ' ') || null,
  }));
  if (items.length === 0)
    warning(
      'no_match',
      `Nothing in the bundled docs matches "${query}". Try fewer or other words, or see every topic with \`eigenpal docs list\`.`
    );
  emitList(
    { items, nextCursor: null },
    {
      noun: 'matches',
      extra: items.length === 0 ? { next: ['eigenpal docs list'] } : undefined,
      columns: [
        { key: 'topic', header: 'TOPIC' },
        {
          key: 'excerpt',
          header: 'MATCH',
          format: (v) => {
            const text = v ? String(v) : '-';
            return text.length > 90 ? `${text.slice(0, 89)}…` : text;
          },
        },
      ],
    }
  );
}

function docsReadHandler(ctx: HandlerContext): void {
  const topic = String(ctx.args.topic);
  let doc: ReturnType<typeof resolveDoc>;
  try {
    doc = resolveDoc(topic);
  } catch (err) {
    const message = (err as Error).message;
    if (message.includes('ambiguous'))
      throw new CliError('invalid_value', message, { hint: 'Name the topic in full.' });
    throw new CliError('not_found', `There is no documentation topic "${topic}".`, {
      hint: `Search for it with \`eigenpal docs search ${topic}\`, or list the topics with \`eigenpal docs list\`.`,
      next: [`eigenpal docs search ${topic}`],
    });
  }
  const markdown = doc.content.endsWith('\n') ? doc.content : `${doc.content}\n`;
  emitContent(markdown, { topic: doc.topic, title: doc.title, markdown: doc.content });
}

export const docsListCommand = defineCommand({
  path: 'docs list',
  sdk: { local: 'Lists the docs bundled with the CLI.' },
  lane: 'O',
  group: 'organization',
  summary: 'The documentation topics bundled with the CLI.',
  args: [{ name: 'prefix', summary: 'Only topics under this prefix (cli, sdks, steps)' }],
  flags: [...LIST_FLAGS],
  examples: ['eigenpal docs list', 'eigenpal docs list cli', 'eigenpal docs list steps'],
  result: ['items[]{topic,title,description,source}', 'nextCursor'],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal docs read <topic>'],
  handler: docsList,
});

export const docsSearch = defineCommand({
  path: 'docs search',
  sdk: { local: 'Searches the docs bundled with the CLI.' },
  lane: 'O',
  group: 'organization',
  summary: 'Search the bundled documentation.',
  args: [{ name: 'query', summary: 'Words to search for', required: true, variadic: true }],
  flags: [
    { name: 'limit', type: 'number', value: '<n>', summary: 'How many results (default 10)' },
  ],
  examples: [
    'eigenpal docs search transform script',
    'eigenpal docs search dataset review --limit 5',
    'eigenpal docs search release',
  ],
  result: ['items[]{topic,title,excerpt}', 'nextCursor', 'next[] (when nothing matched)'],
  exitCodes: { 0: 'searched' },
  confirm: 'read',
  seeAlso: ['eigenpal docs read <topic>'],
  handler: docsSearchHandler,
});

export const docsRead = defineCommand({
  path: 'docs read',
  sdk: { local: 'Prints a doc bundled with the CLI.' },
  lane: 'O',
  group: 'organization',
  summary: 'Print a documentation page as Markdown.',
  args: [{ name: 'topic', summary: 'Topic, as `docs list` prints it', required: true }],
  examples: [
    'eigenpal docs read cli/run',
    'eigenpal docs read sdks/automations',
    'eigenpal docs read cli/errors',
  ],
  result: ['topic', 'title', 'markdown'],
  exitCodes: { 0: 'printed', 5: 'no such topic: eigenpal docs list' },
  confirm: 'read',
  content: true,
  seeAlso: ['eigenpal docs search <query>'],
  handler: docsReadHandler,
});

export const docsCommands = [docsListCommand, docsSearch, docsRead];
