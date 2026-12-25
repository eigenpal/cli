// TODO(1.2.0): remove legacy promotion routes (docs/VUB_1_0_HANDOVER.md, section 9).
import { defineCommand, DRY_RUN, LIST_FLAGS } from '../../kernel';
import { deleteRoute, getRoute, listRoutes, setRoute } from './lib/routes';

const ROUTE_ARG = { name: 'route', summary: 'Route name', required: true };

export const routesList = defineCommand({
  path: 'routes list',
  sdk: { op: 'promotion.routes.list', also: ['promotion.get'] },
  lane: 'O',
  group: 'organization',
  summary: 'Promotion routes: where projects live in each environment.',
  flags: [...LIST_FLAGS],
  examples: [
    'eigenpal routes list',
    'eigenpal routes list --json',
    'eigenpal routes list --env prod',
  ],
  result: [
    'items[]{name,origin,status,projects,<environment>,url}',
    'nextCursor',
    'environment',
    'locked',
  ],
  exitCodes: { 0: 'listed' },
  confirm: 'read',
  seeAlso: ['eigenpal routes get <route>'],
  handler: listRoutes,
});

export const routesGet = defineCommand({
  path: 'routes get',
  sdk: { op: 'promotion.routes.get' },
  lane: 'O',
  group: 'organization',
  summary: 'A route: the repository, branch and folder of each environment.',
  args: [ROUTE_ARG],
  examples: [
    'eigenpal routes get risk',
    'eigenpal routes get risk --json',
    'eigenpal routes get risk --json | eigenpal routes set risk --env prod --config -',
  ],
  result: [
    'name',
    'origin',
    'status',
    'environments[]{name,credential,repository,branch,folder,bot,acceptsFrom}',
    'visible',
    'projects',
    'problems[]',
    'url',
  ],
  exitCodes: { 0: 'shown', 5: 'no such route' },
  confirm: 'read',
  seeAlso: ['eigenpal routes set <name>'],
  handler: getRoute,
});

export const routesSet = defineCommand({
  path: 'routes set',
  sdk: { op: 'promotion.routes.put' },
  lane: 'O',
  group: 'organization',
  summary: 'Create or replace a route from one JSON document.',
  args: [{ name: 'name', summary: 'Route name', required: true }],
  flags: [
    {
      name: 'config',
      type: 'string',
      value: '<@file|->',
      required: true,
      summary: 'The route as JSON ({"environments": [...]}), from a file or stdin',
    },
    DRY_RUN,
  ],
  examples: [
    'eigenpal routes set risk --config @risk.json',
    'eigenpal routes set risk --config @risk.json --dry-run',
    'eigenpal routes get risk --json | eigenpal routes set risk --env prod --config -',
  ],
  result: [
    'name',
    'scope',
    'created',
    'changes[]',
    'checks[]{environment,visible,writesAs,branchExists,problem}',
    'url',
    'changed',
  ],
  exitCodes: {
    0: 'set, or already set',
    1: 'the route is not valid: see issues',
    2: 'not valid JSON, or replacing needs --yes without a terminal',
    6: 'location_taken, branch_taken, route_in_use or routes_locked',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal routes get <route>'],
  handler: setRoute,
});

export const routesDelete = defineCommand({
  path: 'routes delete',
  sdk: { op: 'promotion.routes.delete', also: ['promotion.routes.get'] },
  lane: 'O',
  group: 'organization',
  summary: 'Delete a route added in the app.',
  args: [ROUTE_ARG],
  flags: [DRY_RUN],
  examples: [
    'eigenpal routes delete risk --yes',
    'eigenpal routes delete risk --dry-run',
    'eigenpal routes delete risk --env prod --yes',
  ],
  result: ['name', 'scope', 'deleted', 'changed'],
  exitCodes: {
    0: 'deleted',
    2: 'needs --yes without a terminal',
    5: 'no such route',
    6: 'route_in_use, route_from_config or routes_locked',
  },
  confirm: 'consequential',
  seeAlso: ['eigenpal routes list'],
  handler: deleteRoute,
});

export const routesCommands = [routesList, routesGet, routesSet, routesDelete];
