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
    'items[]{name,scope,project,secret,value,description,inEffect,overriddenIn,updatedAt,url}',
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
    "With --scope project (the default) it writes this project's variable; a project variable wins over an organization variable of the same name for that project's automations.",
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
        'A secret: the value comes from @file or - (stdin), never the command line. A replace keeps a secret secret; --no-secret makes it a plain variable',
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
    'eigenpal variables set SANCTIONS_API_URL https://api.example.test',
    'eigenpal variables set SANCTIONS_API_KEY @key.txt --secret',
    'eigenpal variables set SANDBOX_API_KEY @sandbox-key.txt --secret --drafts',
    'eigenpal variables set SANDBOX_API_KEY --drafts --scope organization',
    'eigenpal variables set LIMIT_EUR 7500 --type number --scope organization --description "Approval limit"',
  ],
  result: [
    'name',
    'scope',
    'secret',
    'availableToDrafts',
    'type',
    'description',
    'overrides',
    'overriddenBy',
    'changed',
    'updatedAt',
  ],
  exitCodes: {
    0: 'set (changed false when it was already so)',
    2: 'a secret value given as an argument, no value, or a value that is not of its --type',
    4: 'not allowed: organization variables need an owner or admin, project variables the right to release the project',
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
  result: ['name', 'scope', 'deleted', 'changed'],
  exitCodes: { 0: 'deleted', 2: 'needs --yes without a terminal', 5: 'no such variable' },
  confirm: 'consequential',
  seeAlso: ['eigenpal variables list'],
  handler: deleteVariable,
});

export const variablesCommands = [variablesList, variablesSet, variablesDelete];
