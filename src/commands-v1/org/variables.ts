import { defineCommand, DRY_RUN, LIST_FLAGS, type FlagDef } from '../../kernel';
import { deleteVariable, listVariables, setVariable } from './lib/variables';

const NAME_ARG = { name: 'name', summary: 'Variable name (UPPER_SNAKE_CASE)', required: true };

const SCOPE: FlagDef = {
  name: 'scope',
  type: 'string',
  value: '<organization|project>',
  choices: ['organization', 'project'],
  default: 'project',
  summary: 'The whole organization, or only this project (default project)',
};

export const variablesList = defineCommand({
  path: 'variables list',
  sdk: { op: 'variables.list', also: ['projects.list'] },
  lane: 'O',
  group: 'records',
  summary: "The organization's variables and each project's own. Secret values are never shown.",
  description:
    "Outside a project it lists every project you can open; --project narrows it to one. A project's own value wins over the organization's for its automations: inEffect says whether a value is read, overriddenIn names the projects that have their own.",
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal variables list',
    'eigenpal variables list --project finance-ops',
    'eigenpal variables list --env prod',
  ],
  result: [
    'items[]{id,name,scope,project,secret,availableToDrafts,type,value,description,inEffect,overriddenIn,updatedAt,url}',
    'nextCursor',
  ],
  exitCodes: { 0: 'listed', 4: 'not signed in or not allowed' },
  confirm: 'read',
  seeAlso: ['eigenpal variables set <NAME>'],
  handler: listVariables,
});

export const variablesSet = defineCommand({
  path: 'variables set',
  sdk: { op: 'variables.set', also: ['variables.list', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary:
    'Create or replace a variable. A secret value comes from @file or - (stdin), never from the command line, and is never printed.',
  description:
    "Pass --secret or --no-secret when creating a variable: without either it is created plain, as before, with a secret_choice_missing warning; a replace keeps what it is. With --scope project (the default) it writes this project's variable; a project variable wins over an organization variable of the same name for that project's automations. Run records mask a secret's exact value and its JSON-escaped form, not a value a step transforms or deliberately sends elsewhere.",
  usage: '<NAME> [value|@file|-]',
  args: [
    NAME_ARG,
    {
      name: 'value',
      summary:
        'The value, @file to read a file, or - for stdin (a secret: only @file or -; without one a terminal asks for it)',
    },
  ],
  flags: [
    {
      name: 'secret',
      type: 'boolean',
      summary:
        'A secret: encrypted, never shown, the value from @file or - (stdin), never the command line. Pass it, or --no-secret (a plain value anyone who can see workflows reads), when creating a variable; without either it is plain, with a warning. A replace keeps what it is; --secret on a plain variable encrypts it in place, --no-secret makes a secret plain',
    },
    {
      name: 'drafts',
      type: 'boolean',
      summary:
        'Let drafts (eigenpal run, eigenpal dev) and branch or pull request previews read this secret. Without it a secret reaches only released runs. A replace keeps the setting; --no-drafts takes it back. Without a value it changes only this setting of an existing secret',
    },
    {
      name: 'description',
      type: 'string',
      value: '<text|@file|->',
      summary: 'What it is for',
    },
    {
      name: 'type',
      type: 'string',
      choices: ['string', 'number', 'boolean'],
      summary:
        'What its value is, checked when it is saved: string (text), number or boolean (true or false). Default string for a new variable; a replace keeps its type',
    },
    SCOPE,
  ],
  examples: [
    'eigenpal variables set SANCTIONS_API_URL https://api.example.test --no-secret',
    'eigenpal variables set SANCTIONS_API_KEY @key.txt --secret',
    'eigenpal variables set SANDBOX_API_KEY @sandbox-key.txt --secret --drafts',
    'eigenpal variables set SANDBOX_API_KEY --drafts --scope organization',
    'eigenpal variables set LIMIT_EUR 7500 --type number --no-secret --scope organization --description "Approval limit"',
  ],
  result: [
    'id',
    'name',
    'scope',
    'project',
    'secret',
    'availableToDrafts',
    'type',
    'value (null for a secret)',
    'description',
    'created',
    'overrides',
    'overriddenBy',
    'changed',
    'updatedAt',
    'url',
  ],
  exitCodes: {
    0: 'set (changed false when it was already so)',
    1: 'the server refused it: a name with other characters than A-Z, 0-9 and _, or a value that is not of its --type',
    2: 'a secret value given as an argument, or no value',
    4: 'not allowed: organization variables need an organization-wide key of an owner or admin, project variables the right to release the project',
  },
  confirm: 'reversible',
  seeAlso: ['eigenpal variables list'],
  handler: setVariable,
});

export const variablesDelete = defineCommand({
  path: 'variables delete',
  sdk: { op: 'variables.delete', also: ['variables.list', 'projects.list'] },
  lane: 'O',
  group: 'records',
  summary: 'Delete a variable.',
  usage: '<NAME>',
  args: [NAME_ARG],
  flags: [SCOPE, DRY_RUN],
  examples: [
    'eigenpal variables delete SANCTIONS_API_URL --yes',
    'eigenpal variables delete SANCTIONS_API_URL --dry-run',
    'eigenpal variables delete LIMIT_EUR --scope organization --yes',
  ],
  result: ['name', 'scope', 'project', 'deleted', 'changed'],
  exitCodes: {
    0: 'deleted',
    2: 'needs --yes without a terminal',
    4: 'not allowed: organization variables need an organization-wide key of an owner or admin',
    5: 'no such variable',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal variables list'],
  handler: deleteVariable,
});

export const variablesCommands = [variablesList, variablesSet, variablesDelete];
