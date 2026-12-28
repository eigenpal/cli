import { defineCommand, DRY_RUN, type FlagDef } from '../../kernel';
import {
  clearSigningSecret,
  clearVerifyToken,
  getWebhook,
  revokeWebhook,
  rotateWebhook,
  setSigningSecret,
  setVerifyToken,
} from './lib/webhooks';

const AUTOMATION_ARG = {
  name: 'automation',
  summary: 'Name, path or id of a workflow or agent with a webhook trigger',
  required: true,
};
const VALUE_ARG = {
  name: 'value',
  summary: '@file to read a file, or - for stdin (without one a terminal asks for it)',
};
const LOOKUP = ['automations.list', 'automations.get', 'projects.list'];
const STATUS = [
  'id',
  'automation',
  'project',
  'url',
  'secretUrl',
  'bearer',
  'signingSecret',
  'previousSigningSecretExpiresAt',
  'verifyToken',
  'ownerId',
];
const KIND: FlagDef = {
  name: 'kind',
  type: 'string',
  value: '<url|bearer>',
  choices: ['url', 'bearer'],
  summary: 'The secret URL (url) or the bearer secret (bearer)',
};
const NOT_MANAGED = 'no such automation, it is not deployed, or you are not a Manager of it';

export const webhooksGet = defineCommand({
  path: 'webhooks get',
  sdk: { op: 'automations.webhook.get', also: LOOKUP },
  lane: 'O',
  group: 'records',
  summary:
    'Which credentials the webhook of a workflow or agent has and who last set one (`ownerId`). Values are never shown.',
  args: [AUTOMATION_ARG],
  examples: [
    'eigenpal webhooks get slack-events',
    'eigenpal webhooks get slack-events --json',
    'eigenpal webhooks get slack-events --env prod',
  ],
  result: STATUS,
  exitCodes: { 0: 'shown', 4: 'not signed in or not allowed', 5: NOT_MANAGED },
  confirm: 'read',
  seeAlso: ['eigenpal webhooks rotate <automation>'],
  handler: getWebhook,
});

export const webhooksRotate = defineCommand({
  path: 'webhooks rotate',
  sdk: { op: 'automations.webhook.rotate', also: ['automations.webhook.get', ...LOOKUP] },
  lane: 'O',
  group: 'records',
  summary:
    'Create the secret URL or bearer secret of a webhook, or replace it. The new value is printed once.',
  description:
    "Replacing one stops the old value at once. Runs then act as you (the owner of the API key), or as the project's webhook service account when the live trigger names a signingSecret variable. A project API key cannot do this; use an organization key.",
  args: [AUTOMATION_ARG],
  flags: [{ ...KIND, default: 'url', summary: `${KIND.summary} (default url)` }, DRY_RUN],
  examples: [
    'eigenpal webhooks rotate slack-events',
    'eigenpal webhooks rotate deploy-hook --kind bearer',
    'eigenpal webhooks rotate slack-events --env prod --yes --json',
  ],
  result: [
    'id',
    'automation',
    'project',
    'kind',
    'created',
    'webhookUrl',
    'secret',
    'url',
    'changed',
  ],
  exitCodes: {
    0: 'created or rotated',
    2: 'replacing one needs --yes without a terminal',
    4: 'not allowed: you need Manager on the automation and a key that is not a project key',
    5: NOT_MANAGED,
    6: 'the live version has no webhook trigger or does not accept this kind of credential, or it verifies Twilio signatures and the installation has no public base URL',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal webhooks revoke <automation>'],
  handler: rotateWebhook,
});

export const webhooksRevoke = defineCommand({
  path: 'webhooks revoke',
  sdk: { op: 'automations.webhook.revoke', also: ['automations.webhook.get', ...LOOKUP] },
  lane: 'O',
  group: 'records',
  summary: 'Revoke the secret URL, the bearer secret, or both (without --kind).',
  args: [AUTOMATION_ARG],
  flags: [KIND, DRY_RUN],
  examples: [
    'eigenpal webhooks revoke slack-events --kind url --yes',
    'eigenpal webhooks revoke slack-events --dry-run',
    'eigenpal webhooks revoke deploy-hook --yes',
  ],
  result: STATUS.concat('changed'),
  exitCodes: {
    0: 'revoked (changed false when there was nothing to revoke)',
    2: 'needs --yes without a terminal',
    5: NOT_MANAGED,
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal webhooks rotate <automation>'],
  handler: revokeWebhook,
});

export const webhooksSigningSecretSet = defineCommand({
  path: 'webhooks signing-secret set',
  sdk: {
    op: 'automations.webhook.signingSecret.set',
    also: LOOKUP,
  },
  lane: 'O',
  group: 'records',
  summary:
    "Store the sender's signing secret (from @file or stdin, never the command line). It is never shown again.",
  description:
    "The replaced secret keeps verifying for --grace seconds (default 86400) so the sender can switch without gaps. Runs then act as you. When the live trigger names a signingSecret variable, this secret is ignored and runs act as the project's webhook service account.",
  usage: '<automation> [@file|-]',
  args: [AUTOMATION_ARG, VALUE_ARG],
  flags: [
    {
      name: 'grace',
      type: 'string',
      value: '<seconds>',
      summary: 'How long the replaced secret keeps verifying, 0 to 604800 (default 86400)',
    },
  ],
  examples: [
    'eigenpal webhooks signing-secret set github-prs @secret.txt',
    'eigenpal webhooks signing-secret set github-prs - < secret.txt',
    'eigenpal webhooks signing-secret set stripe-payments @whsec.txt --grace 3600',
  ],
  result: STATUS.concat('changed'),
  exitCodes: {
    0: 'set',
    2: 'the secret was given as an argument, is empty, or --grace is not a number of seconds',
    4: 'not allowed: you need Manager on the automation and a key that is not a project key',
    5: NOT_MANAGED,
    6: 'the trigger verifies Twilio signatures and the installation has no public base URL',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal webhooks signing-secret clear <automation>'],
  handler: setSigningSecret,
});

export const webhooksSigningSecretClear = defineCommand({
  path: 'webhooks signing-secret clear',
  sdk: {
    op: 'automations.webhook.signingSecret.clear',
    also: ['automations.webhook.get', ...LOOKUP],
  },
  lane: 'O',
  group: 'records',
  summary: 'Clear the signing secret. Signed requests fail until a new one is set.',
  args: [AUTOMATION_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal webhooks signing-secret clear github-prs --yes',
    'eigenpal webhooks signing-secret clear github-prs --dry-run',
    'eigenpal webhooks signing-secret clear github-prs --env prod --yes',
  ],
  result: STATUS.concat('changed'),
  exitCodes: { 0: 'cleared', 2: 'needs --yes without a terminal', 5: NOT_MANAGED },
  confirm: 'consequential',
  seeAlso: ['eigenpal webhooks signing-secret set <automation>'],
  handler: clearSigningSecret,
});

export const webhooksVerifyTokenSet = defineCommand({
  path: 'webhooks verify-token set',
  sdk: { op: 'automations.webhook.verifyToken.set', also: LOOKUP },
  lane: 'O',
  group: 'records',
  summary:
    'Store the verify token a query handshake must present (Meta hub.verify_token), from @file or stdin.',
  usage: '<automation> [@file|-]',
  args: [AUTOMATION_ARG, VALUE_ARG],
  examples: [
    'eigenpal webhooks verify-token set whatsapp-inbox @token.txt',
    'eigenpal webhooks verify-token set whatsapp-inbox - < token.txt',
    'eigenpal webhooks verify-token set whatsapp-inbox @token.txt --env prod',
  ],
  result: STATUS.concat('changed'),
  exitCodes: {
    0: 'set',
    2: 'the token was given as an argument or is empty',
    4: 'not allowed: you need Manager on the automation and a key that is not a project key',
    5: NOT_MANAGED,
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal webhooks verify-token clear <automation>'],
  handler: setVerifyToken,
});

export const webhooksVerifyTokenClear = defineCommand({
  path: 'webhooks verify-token clear',
  sdk: {
    op: 'automations.webhook.verifyToken.clear',
    also: ['automations.webhook.get', ...LOOKUP],
  },
  lane: 'O',
  group: 'records',
  summary: 'Clear the verify token. Handshakes that need it fail until a new one is set.',
  args: [AUTOMATION_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal webhooks verify-token clear whatsapp-inbox --yes',
    'eigenpal webhooks verify-token clear whatsapp-inbox --dry-run',
    'eigenpal webhooks verify-token clear whatsapp-inbox --env prod --yes',
  ],
  result: STATUS.concat('changed'),
  exitCodes: { 0: 'cleared', 2: 'needs --yes without a terminal', 5: NOT_MANAGED },
  confirm: 'consequential',
  seeAlso: ['eigenpal webhooks verify-token set <automation>'],
  handler: clearVerifyToken,
});

export const webhooksCommands = [
  webhooksGet,
  webhooksRotate,
  webhooksRevoke,
  webhooksSigningSecretSet,
  webhooksSigningSecretClear,
  webhooksVerifyTokenSet,
  webhooksVerifyTokenClear,
];
