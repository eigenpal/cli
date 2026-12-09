import {
  defineCommand,
  emitList,
  LIST_FLAGS,
  localSource,
  paginate,
  resolveContext,
  type HandlerContext,
} from '../../kernel';

interface ModelRow {
  id: string;
  label?: string;
  kind?: string;
  provider?: string;
  capabilities?: string[];
  defaultFor?: string[];
  configured?: boolean;
  location?: string;
}

/** The list item of a model. */
export function compactModel(m: ModelRow) {
  return {
    id: m.id,
    label: m.label ?? null,
    kind: m.kind ?? null,
    provider: m.provider ?? null,
    capabilities: m.capabilities ?? [],
    default: (m.defaultFor ?? []).length > 0,
    defaultFor: m.defaultFor ?? [],
    configured: m.configured ?? null,
    location: m.location ?? null,
  };
}

async function listModels(ctx: HandlerContext): Promise<void> {
  const rc = await resolveContext(ctx);
  const capability = typeof ctx.flags.capability === 'string' ? ctx.flags.capability : undefined;
  const page = await paginate(
    ctx,
    localSource(async () => {
      const body = (await rc.client.get('/v1/models', capability ? { capability } : undefined)) as {
        data?: ModelRow[];
      };
      return (body.data ?? []).map(compactModel);
    })
  );
  emitList(page, {
    noun: 'models',
    columns: [
      { key: 'id', header: 'MODEL' },
      { key: 'provider', header: 'PROVIDER' },
      { key: 'capabilities', header: 'CAPABILITIES', format: (v) => (v as string[]).join(',') },
      {
        key: 'defaultFor',
        header: 'DEFAULT FOR',
        format: (v) => ((v as string[]).length ? (v as string[]).join(',') : '-'),
      },
      { key: 'configured', header: 'CONFIGURED', format: (v) => (v ? 'yes' : 'no') },
    ],
  });
}

export const modelsList = defineCommand({
  path: 'models list',
  sdk: { op: 'models.list' },
  lane: 'O',
  group: 'organization',
  summary: 'The models this server offers, with their capabilities.',
  flags: [
    {
      name: 'capability',
      type: 'string',
      value: '<text|vision|ocr>',
      choices: ['text', 'vision', 'ocr'],
      summary: 'Only models with this capability',
    },
    ...LIST_FLAGS,
  ],
  examples: [
    'eigenpal models list',
    'eigenpal models list --capability vision',
    'eigenpal models list --capability ocr --json',
  ],
  result: [
    'items[]{id,label,kind,provider,capabilities[],default,defaultFor[],configured,location}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed', 4: 'not signed in: eigenpal auth login' },
  confirm: 'read',
  seeAlso: ['eigenpal docs search models'],
  handler: listModels,
});
