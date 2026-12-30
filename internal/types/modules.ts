/**
 * The installable surface of EigenPal. Keep this data-only: the proxy, the
 * dashboard and the CLI can all inspect it without loading app or worker code.
 * A route owns the named path and its descendants. A colon matches one segment.
 * Shared routes (e.g. /runs) check the actual resource after resolving its name.
 */
export interface ModuleDefinition {
  label: string;
  /** Existing features stay available on upgrade. New opt-in features need an operator grant. */
  defaultOn: boolean;
  /**
   * What a hosted organization gets once the deployment offers the module,
   * when no operator decided otherwise. Defaults to `defaultOn`. The tools set
   * it, so listing them in `EIGENPAL_MODULES` is enough; Process Discovery
   * keeps needing a grant per organization.
   */
  organizationDefaultOn?: boolean;
  /** The module requires an inference provider, even when used on its own. */
  requiresModels?: boolean;
  pages?: readonly string[];
  api?: readonly string[];
  actions?: readonly string[];
  jobs?: readonly string[];
  kind?: string;
  /** Capabilities (`@eigenpal/auth`) that decide who may use the module. */
  capabilities?: readonly string[];
  /** Audit actions (`@eigenpal/logger`) the module records. */
  auditActions?: readonly string[];
}

/** Infer module keys, but check each definition against the exact set of supported fields. */
export function defineModuleRegistry<K extends string>(input: Record<K, ModuleDefinition>) {
  const claimed = new Set<string>();
  for (const [key, definition] of Object.entries<ModuleDefinition>(input)) {
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(key)) throw new Error(`Invalid module key "${key}".`);
    for (const field of ['pages', 'api', 'actions', 'jobs', 'kind'] as const) {
      const entries = definition[field] ?? [];
      for (const value of typeof entries === 'string' ? [entries] : entries) {
        const path = field === 'pages' || field === 'api';
        if (!value || (path && (!value.startsWith('/') || value.endsWith('/'))))
          throw new Error(`Invalid ${field} entry for ${key}.`);
        // Pages and APIs share one index. Parameter names do not affect matching.
        const claim = path ? 'path:' + value.replace(/\/:[^/]*/g, '/:') : field + ':' + value;
        if (claimed.has(claim)) throw new Error(`Duplicate module ${field} entry "${value}".`);
        claimed.add(claim);
      }
    }
  }
  return input;
}

export const MODULES = {
  workflows: {
    // `/api/workflow-drafts` is shared: parsers and extractors are drafted there too.
    label: 'Workflows',
    defaultOn: true,
    requiresModels: true,
    kind: 'workflow',
  },
  agents: {
    label: 'Agents',
    defaultOn: true,
    requiresModels: true,
    kind: 'agent',
    api: ['/api/agent-drafts', '/api/v1/source/agent-definition'],
  },
  parse: {
    label: 'Parse',
    defaultOn: true,
    requiresModels: true,
    kind: 'parser',
    actions: ['ai.parse', 'ai.parse-v2'],
  },
  extract: {
    label: 'Extract',
    defaultOn: true,
    requiresModels: true,
    kind: 'extractor',
    actions: ['ai.extract'],
  },
  verification: {
    label: 'Verification',
    defaultOn: true,
    pages: ['/reviews'],
    api: [
      '/api/v1/reviews',
      '/api/v1/verification',
      '/api/v1/queues',
      '/api/v1/runs/:id/review',
      '/api/v1/runs/health/reviews',
      '/api/v1/automations/:id/reviews',
    ],
    actions: ['review', 'control.human_review'],
    jobs: ['verification.delivery', 'verification.intake'],
    capabilities: ['reviews.decide'],
  },
  evaluation: {
    label: 'Evaluation',
    defaultOn: true,
    pages: ['/reviews/dsr', '/automations/:name/evals', '/previews/:id/evals'],
    api: [
      '/api/v1/experiments',
      '/api/v1/dataset-review-requests',
      '/api/v1/runs/:id/example',
      '/api/v1/runs/:id/scores',
      '/api/v1/automations/:id/dataset-review-requests',
      '/api/v1/automations/:id/dataset',
      '/api/v1/automations/:id/experiments',
      '/api/v1/automations/:id/examples',
      '/api/v1/automations/:id/evaluators',
      '/api/v1/automations/:id/calibration',
    ],
    capabilities: ['datasetReviews.request', 'datasetReviews.edit'],
  },
  promotion: {
    label: 'Promotion',
    defaultOn: true,
    pages: ['/environments', '/settings/promotion'],
    api: [
      '/api/promotion/setup',
      '/api/promotion/overview',
      '/api/v1/promotion',
      '/api/v1/projects/:id/promote',
      '/api/v1/projects/:id/environments',
    ],
  },
  // The editor checks this at the write boundary. Status, source reads and
  // retrying an existing release share the same paths and must stay available.
  studio_editing: {
    label: 'Studio editing',
    defaultOn: false,
  },
  process_discovery: {
    label: 'Process Discovery',
    defaultOn: false,
    requiresModels: true,
    pages: ['/process-discovery'],
    api: ['/api/v1/process-discovery', '/api/v1/capture'],
    jobs: ['process_discovery'],
    capabilities: ['processDiscovery.use'],
  },
  anonymizer: {
    // `/api/anonymize/*` (the per-run Anonymize dialog) is not part of this module.
    label: 'Document anonymizer',
    defaultOn: false,
    organizationDefaultOn: true,
    requiresModels: true,
    pages: ['/tools/anonymize'],
    api: ['/api/v1/tools/anonymize'],
    jobs: ['anonymizer.document'],
    capabilities: ['anonymizer.use', 'anonymizer.manage'],
    auditActions: [
      'anonymizer.batch_created',
      'anonymizer.batch_updated',
      'anonymizer.document_added',
      'anonymizer.document_processed',
      'anonymizer.document_opened',
      'anonymizer.review_saved',
      'anonymizer.document_rerun',
      'anonymizer.document_downloaded',
      'anonymizer.batch_downloaded',
      'anonymizer.document_deleted',
      'anonymizer.batch_deleted',
      'anonymizer.batch_expired',
      'anonymizer.batches_listed',
    ],
  },
  playground: {
    label: 'Document reading playground',
    defaultOn: false,
    organizationDefaultOn: true,
    requiresModels: true,
    pages: ['/tools/playground'],
    api: ['/api/tools/playground'],
    jobs: ['playground.run'],
    capabilities: ['playground.use'],
    auditActions: [
      'playground.run_created',
      'playground.run_processed',
      'playground.run_opened',
      'playground.run_deleted',
      'playground.run_expired',
    ],
  },
} as const satisfies Record<string, ModuleDefinition>;

export type TenantModule = keyof typeof MODULES;
export const TENANT_MODULES = Object.keys(MODULES) as [TenantModule, ...TenantModule[]];
export const STUDIO_EDITING_MODULE = 'studio_editing' satisfies TenantModule;
export const PROCESS_DISCOVERY_MODULE = 'process_discovery' satisfies TenantModule;
export const ANONYMIZER_MODULE = 'anonymizer' satisfies TenantModule;
export const PLAYGROUND_MODULE = 'playground' satisfies TenantModule;

export function isTenantModule(value: string): value is TenantModule {
  return Object.hasOwn(MODULES, value);
}

export const DEFAULT_MODULES = TENANT_MODULES.filter((key) => MODULES[key].defaultOn);

/** Whether a hosted organization has a deployed module when no operator overrode it. */
export function organizationDefault(key: TenantModule): boolean {
  const definition: ModuleDefinition = MODULES[key];
  return definition.organizationDefaultOn ?? definition.defaultOn;
}

export type ModuleEnvironment = {
  EIGENPAL_MODULES?: string;
  EIGENPAL_AGENTS_ENABLED?: boolean;
  EIGENPAL_PROCESS_DISCOVERY_ENABLED?: boolean;
};

/** A specified list is exhaustive, including for legacy switches. A typo must never enable the defaults. */
export function deployedModules(source: ModuleEnvironment): TenantModule[] {
  const configured = source.EIGENPAL_MODULES;
  if (configured === undefined) {
    return TENANT_MODULES.filter((key) => {
      if (key === PROCESS_DISCOVERY_MODULE)
        return source.EIGENPAL_PROCESS_DISCOVERY_ENABLED === true;
      if (key === 'agents') return source.EIGENPAL_AGENTS_ENABLED !== false;
      return MODULES[key].defaultOn;
    });
  }
  if (configured.trim() === 'none') return [];
  const enabled = new Set<TenantModule>();
  for (const part of configured.split(',')) {
    const key = part.trim();
    if (!isTenantModule(key))
      throw new Error(
        `Unknown EIGENPAL_MODULES entry "${key}". Choose from ${TENANT_MODULES.join(', ')} or none.`
      );
    enabled.add(key);
  }
  return TENANT_MODULES.filter((key) => enabled.has(key));
}

/** One decoded segment: Next matches a route on the decoded path, so `%72eviews` is `reviews` here too. */
function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Build once per process. Exact segment matching protects names like /reviews-archive. */
export function moduleIndex<T extends string>(input: Record<T, ModuleDefinition>) {
  const registry = defineModuleRegistry(input);
  const routes: { parts: string[]; key: T }[] = [];
  const jobs = new Map<string, T>();
  const actions = new Map<string, T>();
  const kinds = new Map<string, T>();
  const keys = Object.keys(registry) as T[];
  for (const key of keys) {
    const entry = registry[key];
    for (const path of [...(entry.pages ?? []), ...(entry.api ?? [])])
      routes.push({ parts: path.slice(1).split('/'), key });
    for (const job of entry.jobs ?? []) jobs.set(job, key);
    for (const action of entry.actions ?? []) actions.set(action, key);
    if (entry.kind) kinds.set(entry.kind, key);
  }
  // Longest matching prefix wins. At equal depth, prefer the first literal
  // over a parameter, e.g. /tools/status over /tools/:id in either order.
  routes.sort((a, b) => {
    if (a.parts.length !== b.parts.length) return b.parts.length - a.parts.length;
    for (let i = 0; i < a.parts.length; i++) {
      const left = a.parts[i]!.startsWith(':');
      const right = b.parts[i]!.startsWith(':');
      if (left !== right) return left ? 1 : -1;
    }
    return 0;
  });
  const segments = (pathname: string) =>
    pathname
      .replace(/^\/v1(?=\/|$)/, '/api/v1')
      .split('/')
      .filter(Boolean)
      .map(decodeSegment);
  const owner = (parts: string[]) =>
    routes.find(
      (route) =>
        parts.length >= route.parts.length &&
        route.parts.every((part, i) => part.startsWith(':') || parts[i] === part)
    )?.key;
  return {
    usesModels: (enabled: readonly T[]) => enabled.some((key) => registry[key].requiresModels),
    /** Candidate modules for a shared landing page. Permissions still apply per item. */
    forPageSection(section: string): T[] {
      const root = section.replace(/\/$/, '');
      return keys.filter((key) =>
        registry[key].pages?.some((path) => path === root || path.startsWith(root + '/'))
      );
    },
    forPath: (pathname: string): T | undefined => owner(segments(pathname)),
    /** `forPath` for API requests only: a page is refused by the dashboard, not by the proxy. */
    forApiPath(pathname: string): T | undefined {
      const parts = segments(pathname);
      return parts[0] === 'api' ? owner(parts) : undefined;
    },
    forJob: (name: string) => jobs.get(name),
    forAction: (name: string) => actions.get(name),
    forKind: (kind: string) => kinds.get(kind),
  };
}
export const moduleOwners = moduleIndex(MODULES);

export const DOCUMENT_KINDS = ['parser', 'extractor'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const PUBLIC_AUTOMATION_KINDS = ['workflow', 'agent', ...DOCUMENT_KINDS] as const;
export type PublicAutomationKind = (typeof PUBLIC_AUTOMATION_KINDS)[number];

/**
 * What a release also covers and its reader cannot open: how many of each kind, never a name. `removed`: how many
 * of them the release takes away.
 */
export const HIDDEN_ITEM_KINDS = [...PUBLIC_AUTOMATION_KINDS, 'queue'] as const;
export type HiddenItems = {
  kind: (typeof HIDDEN_ITEM_KINDS)[number];
  count: number;
  removed?: number;
}[];

/** "2 workflows (1 removed) and 1 review queue". */
export function hiddenItemsText(hidden: HiddenItems): string {
  const parts = hidden.map(({ kind, count, removed }) => {
    const noun = kind === 'queue' ? 'review queue' : kind;
    return `${count} ${noun}${count === 1 ? '' : 's'}${removed ? ` (${removed} removed)` : ''}`;
  });
  return [parts.slice(0, -1).join(', '), ...parts.slice(-1)].filter(Boolean).join(' and ');
}

export function automationFamily(kind: PublicAutomationKind): 'workflow' | 'agent' {
  return kind === 'agent' ? 'agent' : 'workflow';
}

export function automationModule(kind: PublicAutomationKind): TenantModule {
  const owner = moduleOwners.forKind(kind);
  if (!owner) throw new Error(`Unknown automation kind "${kind}".`);
  return owner;
}

/** A project and its source are still useful with only queues. Execution surfaces are shared by runnable kinds. */
export function enabledAutomationKinds(modules: readonly TenantModule[]) {
  return PUBLIC_AUTOMATION_KINDS.filter((kind) => modules.includes(automationModule(kind)));
}

export function hasRunnableModules(modules: readonly TenantModule[]): boolean {
  return PUBLIC_AUTOMATION_KINDS.some((kind) => modules.includes(automationModule(kind)));
}

/** Review, queue publication and promotion work without inference credentials. */
export function modulesUseModels(modules: readonly TenantModule[]): boolean {
  return moduleOwners.usesModels(modules);
}

export function modulePageAvailable(pathname: string, enabled: readonly TenantModule[]): boolean {
  if (pathname === '/reviews')
    return moduleOwners.forPageSection(pathname).some((key) => enabled.includes(key));
  // The shared landing page of the tools: on when any module with a page under /tools is.
  if (pathname === '/tools' || pathname === '/tools/')
    return moduleOwners.forPageSection('/tools').some((key) => enabled.includes(key));
  if (
    /^\/(?:automations|runs?|monitoring|previews|local)(?:\/|$)/.test(pathname) &&
    !hasRunnableModules(enabled)
  )
    return false;
  const owner = moduleOwners.forPath(pathname);
  return !owner || enabled.includes(owner);
}

/** Stable code of a refusal because a module is off, as the API answers it (404). */
export type ModuleDisabledCode = `${TenantModule}_disabled`;

/** Other codes end in `_disabled` too (`api_trigger_disabled`), so match against the registry. */
export function isModuleDisabledCode(code: unknown): code is ModuleDisabledCode {
  return (
    typeof code === 'string' &&
    code.endsWith('_disabled') &&
    isTenantModule(code.slice(0, -'_disabled'.length))
  );
}

/** The db package's `ModuleDisabledError`, by name: callers that stay free of that package need it too. */
export function isModuleDisabledError(
  error: unknown
): error is Error & { code: ModuleDisabledCode } {
  return error instanceof Error && error.name === 'ModuleDisabledError';
}

/**
 * The 404 body of a module that is off, in the route envelope (root `code`,
 * `message` and `issues`, so the SDKs and the CLI read it like any other
 * error) plus the nested `error` object older clients read, such as the
 * EigenPal Capture app.
 */
export function moduleDisabledError(
  module: TenantModule,
  scope: 'deployment' | 'organization'
): ModuleDisabledBody {
  const message =
    scope === 'deployment'
      ? `${MODULES[module].label} is not available on this EigenPal deployment.`
      : `${MODULES[module].label} is not enabled for this organization.`;
  const code: ModuleDisabledCode = `${module}_disabled`;
  return {
    code,
    message,
    issues: [{ field: '<root>', message, code }],
    error: { code, message },
  };
}

/** What a run needs from a module, in the words of the person who starts it. */
const RUN_NEEDS: Partial<Record<TenantModule, string>> = {
  verification: 'a review by a person',
  parse: 'document parsing',
  extract: 'data extraction',
};

/** Why a run cannot start: the person who starts it knows the automation, not the installation's modules. */
export function runModuleOffMessage(
  module: TenantModule,
  scope: 'deployment' | 'organization'
): string {
  const { label } = MODULES[module];
  const where = scope === 'deployment' ? 'on this EigenPal deployment' : 'for this organization';
  return `This automation needs ${RUN_NEEDS[module] ?? label.toLowerCase()}, but the ${label} module is off ${where}. Ask an administrator to turn it on.`;
}

export interface ModuleDisabledBody {
  code: ModuleDisabledCode;
  message: string;
  issues: [{ field: '<root>'; message: string; code: ModuleDisabledCode }];
  error: { code: ModuleDisabledCode; message: string };
}
