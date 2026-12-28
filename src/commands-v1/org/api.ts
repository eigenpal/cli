import { defineCommand } from '../../kernel';
import { api as callApi } from './lib/api';

export const api = defineCommand({
  path: 'api',
  sdk: { local: 'The escape hatch: client.api(method, path) in both SDKs.' },
  lane: 'O',
  group: 'organization',
  summary:
    'Call the REST API with your sign-in and print the response body. For everything without a command.',
  usage: '<METHOD> <path>',
  args: [
    { name: 'method', summary: 'GET, POST, PUT, PATCH or DELETE', required: true },
    { name: 'path', summary: 'Path as in the API reference', required: true },
  ],
  flags: [
    { name: 'data', type: 'string', value: '<json|@file|->', summary: 'Request body' },
    {
      name: 'query',
      type: 'string',
      value: '<key=value>',
      repeatable: true,
      summary: 'Query parameter (repeatable)',
    },
    { name: 'paginate', type: 'boolean', summary: 'Follow every page and print one array' },
  ],
  examples: [
    "eigenpal api GET '/v1/runs?limit=1'",
    'eigenpal api GET /v1/runs --query state=failed --paginate',
    'eigenpal api POST /v1/runs/exec_8f2a/cancel --yes',
    'eigenpal api PATCH /v1/projects/finance-ops --data @patch.json --yes',
  ],
  result: ['the response body'],
  exitCodes: {
    0: 'the server answered 2xx',
    1: 'the server refused the request or failed: see error',
    2: 'a method other than GET needs --yes without a terminal',
    4: 'not signed in or not allowed',
    5: 'the server answered 404',
    6: 'the server answered 409: the state does not allow it',
  },
  // Consequential for every method but GET; the handler calls confirm() for those.
  confirm: 'reversible',
  content: true,
  seeAlso: ['eigenpal docs search api'],
  handler: callApi,
});
