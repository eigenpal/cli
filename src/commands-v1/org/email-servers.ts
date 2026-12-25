import { defineCommand, DRY_RUN, LIST_FLAGS } from '../../kernel';
import { deleteServer, getServer, listServers, setServer, testServer } from './lib/email-servers';

const SERVER_ARG = { name: 'server', summary: 'Email server name or id', required: true };

export const emailServersList = defineCommand({
  path: 'email-servers list',
  sdk: { op: 'emailServers.list' },
  lane: 'O',
  group: 'organization',
  summary: 'The email servers automations can read from and send through.',
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal email-servers list',
    'eigenpal email-servers list --json',
    'eigenpal email-servers list --env prod',
  ],
  result: ['items[]{id,name,kind,host,from,status,updatedAt,url}', 'nextCursor'],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal email-servers get <server>'],
  handler: listServers,
});

export const emailServersGet = defineCommand({
  path: 'email-servers get',
  sdk: { op: 'emailServers.get', also: ['emailServers.list'] },
  lane: 'O',
  group: 'organization',
  summary: 'An email server and its settings, without secrets.',
  args: [SERVER_ARG],
  examples: [
    'eigenpal email-servers get inbox',
    'eigenpal email-servers get inbox --json',
    'eigenpal email-servers get ems_1a2',
  ],
  result: [
    'id',
    'name',
    'kind',
    'status',
    'fromEmail',
    'host',
    'port',
    'security',
    'username',
    'passwordSet',
    'updatedAt',
    'url',
  ],
  exitCodes: { 0: 'shown', 5: 'no such email server' },
  confirm: 'read',
  seeAlso: ['eigenpal email-servers test <server>'],
  handler: getServer,
});

export const emailServersSet = defineCommand({
  path: 'email-servers set',
  sdk: {
    op: 'emailServers.create',
    custom: true,
    also: ['emailServers.list', 'emailServers.update'],
  },
  lane: 'O',
  group: 'organization',
  summary: 'Create or replace an email server from one JSON document.',
  args: [{ name: 'name', summary: 'Email server name', required: true }],
  flags: [
    {
      name: 'config',
      type: 'string',
      value: '<@file|->',
      required: true,
      summary: 'The settings as JSON, from a file or stdin',
    },
  ],
  examples: [
    'eigenpal email-servers set inbox --config @inbox.json',
    'eigenpal email-servers set inbox --config - < inbox.json',
    'eigenpal email-servers set outbox --config @smtp.json',
  ],
  result: ['id', 'name', 'scope', 'kind', 'status', 'host', 'created', 'url', 'changed'],
  exitCodes: { 0: 'set', 1: 'the server refused the settings: see issues', 2: 'not valid JSON' },
  confirm: 'reversible',
  seeAlso: ['eigenpal email-servers test <server>'],
  handler: setServer,
});

export const emailServersTest = defineCommand({
  path: 'email-servers test',
  sdk: { op: 'emailServers.test', also: ['emailServers.list', 'emailServers.get'] },
  lane: 'O',
  group: 'organization',
  summary: 'Send a test message through an email server to check that it works.',
  args: [SERVER_ARG],
  flags: [
    {
      name: 'to',
      type: 'string',
      value: '<address>',
      required: true,
      summary: 'Send the test message to this address',
    },
  ],
  examples: [
    'eigenpal email-servers test outbox --to ops@example.com',
    'eigenpal email-servers test ems_1a2 --to ops@example.com',
    'eigenpal email-servers test outbox --to ops@example.com --json',
  ],
  result: ['id', 'name', 'ok', 'to', 'checks[]{name,ok,message}'],
  exitCodes: { 0: 'it works', 1: 'a check failed: see checks', 5: 'no such email server' },
  confirm: 'read',
  seeAlso: ['eigenpal email-servers set <name>'],
  handler: testServer,
});

export const emailServersDelete = defineCommand({
  path: 'email-servers delete',
  sdk: { op: 'emailServers.delete', also: ['emailServers.get', 'emailServers.list'] },
  lane: 'O',
  group: 'organization',
  summary: 'Delete an email server.',
  args: [SERVER_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal email-servers delete inbox --yes',
    'eigenpal email-servers delete inbox --dry-run',
    'eigenpal email-servers delete ems_1a2 --yes',
  ],
  result: ['id', 'name', 'scope', 'deleted', 'changed'],
  exitCodes: { 0: 'deleted', 2: 'needs --yes without a terminal', 5: 'no such email server' },
  confirm: 'consequential',
  seeAlso: ['eigenpal email-servers list'],
  handler: deleteServer,
});

export const emailServersCommands = [
  emailServersList,
  emailServersGet,
  emailServersSet,
  emailServersTest,
  emailServersDelete,
];
