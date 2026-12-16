import { z } from 'zod';
import { engineSpelling, sdkSpelling } from './sdk-values';

/**
 * Inbound webhook trigger configuration: how a sender authenticates, which
 * handshakes are answered, which events are skipped or deduplicated, and how
 * the body maps to workflow input. Pure data shared by the definition schema,
 * the receiver and Studio. Secret values are never part of it: a trigger names
 * the secret variable that holds its signing secret (`signingSecret`), or the
 * secret is stored per instance in Studio.
 */

function isJsonPointer(value: string): boolean {
  return value === '' || (value.startsWith('/') && !/~(?![01])/u.test(value));
}

/** RFC 6901 JSON pointer: '' (whole document) or '/a/b', with `~0`/`~1` escapes. */
export const WebhookJsonPointerSchema = z
  .string()
  .max(512)
  .refine(isJsonPointer, 'Use a JSON pointer such as /event/text');

const HeaderNameSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/u, 'Use an HTTP header name such as X-Hub-Signature-256');

export const WEBHOOK_AUTH_MODES = ['url', 'signature', 'bearer'] as const;
export const WebhookAuthModeSchema = z.enum(WEBHOOK_AUTH_MODES);
export type WebhookAuthMode = z.infer<typeof WebhookAuthModeSchema>;

const PLACEHOLDER = /\{([^{}]*)\}/gu;
const ALLOWED_PLACEHOLDER = /^(body|timestamp|id|header\.[A-Za-z0-9!#$%&'*+.^_`|~-]+)$/u;

export const WebhookHmacConfigSchema = z
  .strictObject({
    type: z.literal('hmac'),
    algorithm: z.enum(['sha256', 'sha1', 'sha512']).optional().describe('Default sha256.'),
    header: HeaderNameSchema.describe('Header carrying the signature.'),
    format: z
      .enum(['plain', 'stripe', 'standard-webhooks', 'twilio'])
      .optional()
      .describe(
        'plain: one value with an optional prefix. stripe: t=<ts>,v1=<sig>[,v1=<sig>]. ' +
          'standard-webhooks: space-separated v1,<base64> entries. ' +
          'twilio: the signed payload is the public request URL plus the sorted form parameters ' +
          '(signedPayload is ignored); needs SERVER_BASE_URL. Default plain.'
      ),
    prefix: z.string().max(32).optional().describe('Prefix before a plain value, e.g. sha256=.'),
    scheme: z
      .string()
      .max(16)
      .optional()
      .describe('Signature version key for stripe and standard-webhooks formats. Default v1.'),
    encoding: z.enum(['hex', 'base64']).optional().describe('Signature encoding. Default hex.'),
    secretEncoding: z
      .enum(['utf8', 'base64'])
      .optional()
      .describe('How the signing secret becomes key bytes. base64 strips a whsec_ prefix.'),
    signedPayload: z
      .string()
      .min(1)
      .max(200)
      .refine(
        (value) =>
          [...value.matchAll(PLACEHOLDER)].every((match) =>
            ALLOWED_PLACEHOLDER.test(match[1] ?? '')
          ),
        'Use only {body}, {timestamp}, {id} and {header.<name>} placeholders'
      )
      .optional()
      .describe('What is signed. Default {body}.'),
    idHeader: HeaderNameSchema.optional().describe('Header read by the {id} placeholder.'),
    timestamp: z
      .union([
        z.strictObject({ header: HeaderNameSchema, unit: z.enum(['s', 'ms']).optional() }),
        z.strictObject({ pointer: WebhookJsonPointerSchema, unit: z.enum(['s', 'ms']).optional() }),
      ])
      .optional()
      .describe('Where the signed timestamp is. The stripe format reads t= itself.'),
    toleranceSeconds: z
      .number()
      .int()
      .min(1)
      .max(86_400)
      .optional()
      .describe('Maximum clock difference for the timestamp. Default 300.'),
  })
  .describe('Generic HMAC verification of the raw request body.');
export type WebhookHmacConfig = z.infer<typeof WebhookHmacConfigSchema>;

export const WEBHOOK_VERIFY_PRESETS = {
  slack: {
    type: 'hmac',
    header: 'x-slack-signature',
    prefix: 'v0=',
    signedPayload: 'v0:{timestamp}:{body}',
    timestamp: { header: 'x-slack-request-timestamp' },
  },
  github: { type: 'hmac', header: 'x-hub-signature-256', prefix: 'sha256=' },
  meta: { type: 'hmac', header: 'x-hub-signature-256', prefix: 'sha256=' },
  stripe: {
    type: 'hmac',
    header: 'stripe-signature',
    format: 'stripe',
    signedPayload: '{timestamp}.{body}',
  },
  linear: {
    type: 'hmac',
    header: 'linear-signature',
    timestamp: { pointer: '/webhookTimestamp', unit: 'ms' },
    toleranceSeconds: 60,
  },
  shopify: { type: 'hmac', header: 'x-shopify-hmac-sha256', encoding: 'base64' },
  'standard-webhooks': {
    type: 'hmac',
    header: 'webhook-signature',
    format: 'standard-webhooks',
    encoding: 'base64',
    secretEncoding: 'base64',
    signedPayload: '{id}.{timestamp}.{body}',
    idHeader: 'webhook-id',
    timestamp: { header: 'webhook-timestamp' },
  },
  svix: {
    type: 'hmac',
    header: 'svix-signature',
    format: 'standard-webhooks',
    encoding: 'base64',
    secretEncoding: 'base64',
    signedPayload: '{id}.{timestamp}.{body}',
    idHeader: 'svix-id',
    timestamp: { header: 'svix-timestamp' },
  },
  /** Signs the public URL plus sorted form parameters, so the instance needs SERVER_BASE_URL. */
  twilio: {
    type: 'hmac',
    algorithm: 'sha1',
    header: 'x-twilio-signature',
    format: 'twilio',
    encoding: 'base64',
  },
} as const satisfies Record<string, WebhookHmacConfig>;
export type WebhookVerifyPreset = keyof typeof WEBHOOK_VERIFY_PRESETS;
const VERIFY_PRESET_NAMES = Object.keys(WEBHOOK_VERIFY_PRESETS) as [
  WebhookVerifyPreset,
  ...WebhookVerifyPreset[],
];

const ScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type WebhookScalar = z.infer<typeof ScalarSchema>;

/** Answer a handshake from a value in the (authenticated) POST body. */
export const WebhookBodyChallengeRuleSchema = z.strictObject({
  when: z
    .record(z.string(), ScalarSchema)
    .describe('Every pointer must equal its value, e.g. { "/type": "url_verification" }.'),
  respond: z.strictObject({
    pointer: WebhookJsonPointerSchema.describe('The value to echo, e.g. /challenge.'),
    as: z.enum(['text', 'json']).optional().describe('Default text.'),
    key: z.string().min(1).max(100).optional().describe('JSON key when as is json.'),
  }),
});

/** Answer a handshake by echoing a query parameter (GET, or POST for Microsoft Graph). */
export const WebhookQueryChallengeRuleSchema = z.strictObject({
  query: z.string().min(1).max(100).describe('Query parameter to echo as text/plain.'),
  when: z
    .record(z.string().min(1).max(100), z.string().max(200))
    .optional()
    .describe('Other query parameters that must have these values.'),
  verifyToken: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe('Query parameter that must match the verify token stored in Studio.'),
});
export type WebhookBodyChallengeRule = z.infer<typeof WebhookBodyChallengeRuleSchema>;
export type WebhookQueryChallengeRule = z.infer<typeof WebhookQueryChallengeRuleSchema>;
export type WebhookChallengeRule = WebhookBodyChallengeRule | WebhookQueryChallengeRule;

export const WEBHOOK_CHALLENGE_PRESETS = {
  slack: [{ when: { '/type': 'url_verification' }, respond: { pointer: '/challenge' } }],
  meta: [
    { query: 'hub.challenge', when: { 'hub.mode': 'subscribe' }, verifyToken: 'hub.verify_token' },
  ],
  'microsoft-graph': [{ query: 'validationToken' }],
} as const satisfies Record<string, WebhookChallengeRule[]>;
export type WebhookChallengePreset = keyof typeof WEBHOOK_CHALLENGE_PRESETS;
const CHALLENGE_PRESET_NAMES = Object.keys(WEBHOOK_CHALLENGE_PRESETS) as [
  WebhookChallengePreset,
  ...WebhookChallengePreset[],
];

const ChallengeRuleSchema = z.union([
  WebhookBodyChallengeRuleSchema,
  WebhookQueryChallengeRuleSchema,
]);

export const WebhookDedupeSchema = z.union([
  WebhookJsonPointerSchema,
  z.strictObject({ header: HeaderNameSchema }),
  z.strictObject({ pointer: WebhookJsonPointerSchema }),
]);
export type WebhookDedupe = z.infer<typeof WebhookDedupeSchema>;

/**
 * A filter value that is exactly `{{ env.NAME }}` reads the workflow's
 * non-secret installation variable NAME when the request arrives, so an
 * installation-specific value (a channel id) stays out of the source.
 */
export const WEBHOOK_FILTER_ENV_PATTERN = /^\{\{\s*env\.([A-Z][A-Z0-9_]*)\s*\}\}$/u;

/** The variable a filter value reads, or null for a literal. */
export function webhookFilterEnvName(value: unknown): string | null {
  return typeof value === 'string' ? (WEBHOOK_FILTER_ENV_PATTERN.exec(value)?.[1] ?? null) : null;
}

/**
 * The variable a `signingSecret` names: exactly `{{ env.NAME }}`, one name.
 * Null for anything else (the schema refuses it).
 */
export function webhookSigningSecretVariable(options: { signingSecret?: string }): string | null {
  return webhookFilterEnvName(options.signingSecret);
}

function filterValues(condition: WebhookFilterCondition): unknown[] {
  if (condition !== null && typeof condition === 'object') {
    if ('in' in condition) return condition.in;
    if ('equals' in condition) return [condition.equals];
    return [];
  }
  return [condition];
}

/** Every installation variable a filter reads, sorted. */
export function webhookFilterEnvNames(filter: Record<string, WebhookFilterCondition>): string[] {
  const names = new Set<string>();
  for (const condition of Object.values(filter))
    for (const value of filterValues(condition)) {
      const name = webhookFilterEnvName(value);
      if (name) names.add(name);
    }
  return [...names].sort();
}

export const WebhookFilterConditionSchema = z.union([
  ScalarSchema,
  z.strictObject({ equals: ScalarSchema }),
  z.strictObject({ in: z.array(ScalarSchema).min(1).max(100) }),
  z.strictObject({ exists: z.boolean() }),
]);
export type WebhookFilterCondition = z.infer<typeof WebhookFilterConditionSchema>;

export const WebhookInputMappingEntrySchema = z.union([
  WebhookJsonPointerSchema,
  z
    .strictObject({
      pointer: WebhookJsonPointerSchema,
      default: ScalarSchema.optional().describe('Used when the pointer is missing.'),
    })
    .describe(
      'An optional input: when the pointer is missing, default is used, or the input is left out when there is no default.'
    ),
]);
export type WebhookInputMappingEntry = z.infer<typeof WebhookInputMappingEntrySchema>;

const InputMappingSchema = z.record(z.string().min(1), WebhookInputMappingEntrySchema);

/** Fields shared by the definition form and the TypeScript shorthand. */
export const WebhookTriggerOptionsSchema = z.strictObject({
  auth: z
    .array(WebhookAuthModeSchema)
    .min(1)
    .max(3)
    .optional()
    .describe(
      "Every listed mode must pass. Default ['signature'] when verify is set, else ['bearer']."
    ),
  verify: z
    .union([z.enum(VERIFY_PRESET_NAMES), WebhookHmacConfigSchema])
    .optional()
    .describe('Signature check: a provider preset or { type: "hmac", ... }.'),
  challenge: z
    .union([z.enum(CHALLENGE_PRESET_NAMES), ChallengeRuleSchema, z.array(ChallengeRuleSchema)])
    .optional()
    .describe('Handshakes answered without starting a run.'),
  dedupe: WebhookDedupeSchema.optional().describe(
    'Delivery id: a body pointer such as /event_id, or { header: "x-github-delivery" }.'
  ),
  filter: z
    .record(z.string(), WebhookFilterConditionSchema)
    .optional()
    .describe(
      'Conditions on the request payload; events that do not match start no run. A value of exactly {{ env.NAME }} reads a non-secret installation variable.'
    ),
  signingSecret: z
    .string()
    .max(200)
    .optional()
    .describe(
      'The secret variable that holds the signing secret, written exactly as {{ env.NAME }}. ' +
        'Read per request (the project variable over the organization one). When set, a signing secret pasted in Studio is ignored and runs act as the project webhook service account.'
    ),
  inputMapping: InputMappingSchema.optional().describe(
    'Input field names mapped to RFC 6901 JSON pointers in the request body. A missing pointer is refused (422) unless the entry is { pointer, default? }.'
  ),
  ack: z
    .enum(['run', 'empty'])
    .optional()
    .describe(
      'run (default): 202 with the run id. empty: an empty 200 for accepted, duplicate and filtered events (Slack slash commands and interactivity).'
    ),
});
export type WebhookTriggerOptions = z.infer<typeof WebhookTriggerOptionsSchema>;

/** The path of the first string holding `{{`, or null. */
function templatePath(value: unknown, path: string[]): string[] | null {
  if (typeof value === 'string') return value.includes('{{') ? path : null;
  if (value && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) {
      const found = templatePath(child, [...path, key]);
      if (found) return found;
    }
  return null;
}

/** Cross-field rules, reported with paths relative to the trigger object. */
export function webhookTriggerIssues(
  options: WebhookTriggerOptions
): Array<{ path: string[]; message: string }> {
  const issues: Array<{ path: string[]; message: string }> = [];
  const auth = options.auth;
  for (const [key, condition] of Object.entries(options.filter ?? {})) {
    if (!isJsonPointer(key))
      issues.push({
        path: ['filter', key],
        message: `Filter keys are JSON pointers: write /${key.replaceAll('.', '/')} rather than ${key}.`,
      });
    if (
      filterValues(condition).some(
        (value) => typeof value === 'string' && value.includes('{{') && !webhookFilterEnvName(value)
      )
    )
      issues.push({
        path: ['filter', key],
        message:
          'Filter values are literals or exactly {{ env.NAME }} (an installation variable); other templates are not evaluated.',
      });
  }
  if (options.signingSecret !== undefined && !webhookSigningSecretVariable(options))
    issues.push({
      path: ['signingSecret'],
      message:
        'signingSecret is exactly {{ env.NAME }}: one secret variable, with no other text around it.',
    });
  if (options.signingSecret !== undefined && !options.verify)
    issues.push({
      path: ['signingSecret'],
      message:
        "signingSecret is set but verify is not. Set verify to a preset such as 'slack' or to { type: 'hmac', ... }.",
    });
  for (const [key, value] of Object.entries(options)) {
    if (key === 'filter' || key === 'signingSecret') continue;
    const path = templatePath(value, [key]);
    if (path)
      issues.push({
        path,
        message:
          'Templates are read only in filter values and signingSecret; write a literal value here.',
      });
  }
  const rules =
    options.challenge === undefined || typeof options.challenge === 'string'
      ? []
      : Array.isArray(options.challenge)
        ? options.challenge
        : [options.challenge];
  rules.forEach((rule, index) => {
    if ('respond' in rule)
      for (const key of Object.keys(rule.when))
        if (!isJsonPointer(key))
          issues.push({
            path: [
              'challenge',
              ...(Array.isArray(options.challenge) ? [String(index)] : []),
              'when',
              key,
            ],
            message: `Body handshake keys are JSON pointers such as /type, not ${key}.`,
          });
  });
  if (auth && new Set(auth).size !== auth.length)
    issues.push({ path: ['auth'], message: 'List each auth mode once.' });
  if (auth?.includes('signature') && !options.verify)
    issues.push({
      path: ['verify'],
      message:
        "auth includes 'signature', so set verify to a preset such as 'github' or to { type: 'hmac', ... }.",
    });
  if (auth && !auth.includes('signature') && options.verify)
    issues.push({
      path: ['auth'],
      message: "verify is set but auth does not include 'signature'. Add 'signature' to auth.",
    });
  return issues;
}

export const WebhookTriggerMethodSchema = WebhookTriggerOptionsSchema.extend({
  type: z.literal('webhook'),
}).superRefine((value, ctx) => {
  for (const issue of webhookTriggerIssues(value))
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});
export type WebhookTriggerMethod = z.infer<typeof WebhookTriggerMethodSchema>;

export type ResolvedWebhookHmac = Required<
  Pick<
    WebhookHmacConfig,
    'algorithm' | 'header' | 'format' | 'encoding' | 'secretEncoding' | 'signedPayload' | 'scheme'
  >
> &
  Pick<WebhookHmacConfig, 'prefix' | 'idHeader' | 'timestamp'> & { toleranceSeconds: number };

export type ResolvedWebhookTrigger = {
  auth: WebhookAuthMode[];
  verify?: ResolvedWebhookHmac;
  /** The secret variable holding the signing secret (`signingSecret`); absent when Studio holds it. */
  signingSecretVariable?: string;
  challenges: WebhookChallengeRule[];
  dedupe?: { header: string } | { pointer: string };
  filter: Record<string, WebhookFilterCondition>;
  inputMapping?: Record<string, WebhookInputMappingEntry>;
  ack: 'run' | 'empty';
};

export function resolveWebhookHmac(
  verify: WebhookVerifyPreset | WebhookHmacConfig
): ResolvedWebhookHmac {
  const config: WebhookHmacConfig =
    typeof verify === 'string' ? WEBHOOK_VERIFY_PRESETS[verify] : verify;
  return {
    algorithm: config.algorithm ?? 'sha256',
    header: config.header.toLowerCase(),
    format: config.format ?? 'plain',
    encoding: config.encoding ?? 'hex',
    secretEncoding: config.secretEncoding ?? 'utf8',
    signedPayload: config.signedPayload ?? '{body}',
    scheme: config.scheme ?? 'v1',
    prefix: config.prefix,
    idHeader: config.idHeader?.toLowerCase(),
    timestamp:
      config.timestamp && 'header' in config.timestamp
        ? { ...config.timestamp, header: config.timestamp.header.toLowerCase() }
        : config.timestamp,
    toleranceSeconds: config.toleranceSeconds ?? 300,
  };
}

/** True when the trigger verifies Twilio signatures, which cover the public request URL. */
export function webhookVerifiesTwilio(method: Pick<WebhookTriggerOptions, 'verify'>): boolean {
  return !!method.verify && resolveWebhookHmac(method.verify).format === 'twilio';
}

/** Expand presets and defaults. The input must already satisfy the schema. */
export function resolveWebhookTrigger(method: WebhookTriggerOptions): ResolvedWebhookTrigger {
  const challenge = method.challenge;
  const challenges: WebhookChallengeRule[] =
    challenge === undefined
      ? []
      : typeof challenge === 'string'
        ? [...WEBHOOK_CHALLENGE_PRESETS[challenge]]
        : Array.isArray(challenge)
          ? challenge
          : [challenge];
  const dedupe = method.dedupe;
  return {
    auth: method.auth ?? (method.verify ? ['signature'] : ['bearer']),
    verify: method.verify ? resolveWebhookHmac(method.verify) : undefined,
    signingSecretVariable: webhookSigningSecretVariable(method) ?? undefined,
    challenges,
    dedupe:
      dedupe === undefined
        ? undefined
        : typeof dedupe === 'string'
          ? { pointer: dedupe }
          : 'header' in dedupe
            ? { header: dedupe.header.toLowerCase() }
            : dedupe,
    filter: method.filter ?? {},
    inputMapping: method.inputMapping,
    ack: method.ack ?? 'run',
  };
}

/** Studio presets: one choice fills verify, challenge and dedupe together. */
export const WEBHOOK_PROVIDER_PRESETS = {
  slack: {
    label: 'Slack',
    verify: 'slack',
    challenge: 'slack',
    dedupe: '/event_id',
  },
  github: { label: 'GitHub', verify: 'github', dedupe: { header: 'x-github-delivery' } },
  stripe: { label: 'Stripe', verify: 'stripe', dedupe: '/id' },
  linear: { label: 'Linear', verify: 'linear', dedupe: { header: 'linear-delivery' } },
  shopify: { label: 'Shopify', verify: 'shopify', dedupe: { header: 'x-shopify-webhook-id' } },
  'standard-webhooks': {
    label: 'Standard Webhooks',
    verify: 'standard-webhooks',
    dedupe: { header: 'webhook-id' },
  },
  svix: { label: 'Svix', verify: 'svix', dedupe: { header: 'svix-id' } },
  twilio: { label: 'Twilio', verify: 'twilio', dedupe: { header: 'i-twilio-idempotency-token' } },
  meta: { label: 'Meta (WhatsApp, Messenger)', verify: 'meta', challenge: 'meta' },
  'microsoft-graph': { label: 'Microsoft Graph', challenge: 'microsoft-graph' },
} as const satisfies Record<
  string,
  { label: string } & Pick<WebhookTriggerOptions, 'verify' | 'challenge' | 'dedupe'>
>;
export type WebhookProviderPreset = keyof typeof WEBHOOK_PROVIDER_PRESETS;

/**
 * The SDK spells every value an author writes in snake_case (`standard_webhooks`, `microsoft_graph`); the
 * engine's webhook schema keeps its spelling. One table, read both ways: an SDK manifest's webhook options are
 * translated when they become trigger methods (`sdkTriggerMethods`), and the SDK's parity test maps the
 * engine's values before it compares the schemas.
 */
export const SDK_WEBHOOK_VALUES: Readonly<Record<string, string>> = {
  standard_webhooks: 'standard-webhooks',
  microsoft_graph: 'microsoft-graph',
};

/** Only these three fields are preset names. Filters, headers and mapping defaults are user data. */
function translateWebhookOptions(
  options: Record<string, unknown>,
  spell: (value: unknown) => unknown
) {
  const result = { ...options };
  const { verify, challenge } = options;
  if (typeof verify === 'string') result.verify = spell(verify);
  else if (verify && typeof verify === 'object' && 'format' in verify)
    result.verify = { ...verify, format: spell(verify.format) };
  if (typeof challenge === 'string') result.challenge = spell(challenge);
  return result;
}

export const engineWebhookOptions = (options: Record<string, unknown>) =>
  translateWebhookOptions(options, (value) => engineSpelling(SDK_WEBHOOK_VALUES, value));
export const sdkWebhookOptions = (options: Record<string, unknown>) =>
  translateWebhookOptions(options, (value) => sdkSpelling(SDK_WEBHOOK_VALUES, value));

/** The API returns the options as declared in the SDK, before the receiver translates presets. */
const sdkEnum = (names: readonly string[]) =>
  z.enum(names.map((name) => String(sdkSpelling(SDK_WEBHOOK_VALUES, name))));
export const SdkWebhookTriggerOptionsSchema = WebhookTriggerOptionsSchema.extend({
  verify: z
    .union([
      sdkEnum(VERIFY_PRESET_NAMES),
      WebhookHmacConfigSchema.extend({
        format: sdkEnum(WebhookHmacConfigSchema.shape.format.unwrap().options).optional(),
      }),
    ])
    .optional(),
  challenge: z
    .union([sdkEnum(CHALLENGE_PRESET_NAMES), ChallengeRuleSchema, z.array(ChallengeRuleSchema)])
    .optional(),
});
