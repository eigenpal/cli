/**
 * The requests and data the public docs show, checked without a server: every JSON, YAML and JavaScript
 * block parses, and the requests (`curl`, `eigenpal api`, `client.api(...)`, `POST /v1/...` in the text) fit the API
 * description: its path, method, query parameters, form fields and JSON body.
 *
 * The other samples have their own tests: `eigenpal ...` commands in docs-commands.test.ts, TypeScript in
 * apps/docs/scripts/agent-authoring-examples.test.ts, Python in packages/sdk-python/tests/test_docs_samples.py.
 */
import Ajv from 'ajv/dist/2020';
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAllDocuments } from 'yaml';

const ROOT = join(import.meta.dir, '../../..');
const PAGES = [
  ...new Bun.Glob(
    'apps/docs/{api-reference,cli,concepts,guides,sdks,self-hosting,steps}/**/*.mdx'
  ).scanSync(ROOT),
  ...new Bun.Glob('packages/cli/src/skill/**/*.md').scanSync(ROOT),
  'packages/automations/AUTHORING.md',
  'packages/sdk-python/README.md',
  'packages/sdk-typescript/README.md',
].sort();

/** What the upgrade guides show on purpose: requests of the version before. */
const BEFORE: Record<string, string[]> = {
  'apps/docs/guides/upgrading-to-1-0.mdx': [
    'POST /v1/runs: no parameter project',
    'GET /v1/runs/{id}/steps: no such path',
    'GET /v1/automations: no parameter offset',
    'POST /v1/runs/{id}/promote: no such path',
    'PUT /v1/automations/{id}/evaluators: no such method',
    'PATCH /v1/automations/{id}: no such method',
    '/v1/workflows/*: no such path',
    '/v1/human-reviews: no such path',
    '/v1/runs/{id}/reviews: no such path',
    '/v1/folders: no such path',
    '/v1/folders/{id}: no such path',
    '/v1/package-registry: no such path',
  ],
  'apps/docs/guides/upgrading-to-1-1.mdx': [
    'GET /v1/agents: no such path',
    'GET /v1/agents/{id}/versions: no such path',
    '/v1/agents: no such path',
  ],
};

interface Operation {
  parameters?: Array<{ $ref?: string; name?: string }>;
  requestBody?: { content: Record<string, { schema: { $ref?: string } }> };
}
interface Schema {
  properties?: Record<string, unknown>;
  required?: string[];
}
const api = JSON.parse(
  readFileSync(join(ROOT, 'apps/docs/api-reference/openapi.json'), 'utf8')
) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema>; parameters?: Record<string, { name: string }> };
};
const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema(api, 'api');
const routes = Object.keys(api.paths).map((path) => ({
  path,
  // `{path}` is the path of a file, with its folders.
  matches: new RegExp(`^${path.replace(/\{path\}/g, '.+').replace(/\{[^}]+\}/g, '[^/]+')}$`),
}));

interface Request {
  /** Null: the text names only the path. */
  method: string | null;
  url: string;
  json?: string;
  form?: string[];
}

/** What is wrong with one request, or null. */
function problemOf({ method, url, json, form }: Request): string | null {
  const [path, query] = url.replace(/^\/api(?=\/)/, '').split('?') as [string, string?];
  const name = `${method ?? ''} ${path}`.trim();
  const found = routes.filter((route) => route.matches.test(path));
  const route = found.find((one) => one.path === path) ?? found[0];
  // The text may name what several routes start with (`/v1/tools/anonymize`).
  if (!method && routes.some((one) => one.path.startsWith(`${path.replace(/\/\.\.\.$/, '')}/`)))
    return null;
  if (!route) return `${name}: no such path`;
  if (!method) return null;
  const verb = method.toLowerCase();
  const operation = api.paths[route.path]![verb];
  if (!operation) return `${name}: no such method`;
  const parameters = (operation.parameters ?? []).map((parameter) =>
    parameter.$ref
      ? api.components.parameters?.[parameter.$ref.split('/').at(-1)!]?.name
      : parameter.name
  );
  for (const [key] of new URLSearchParams(query))
    if (!parameters.includes(key)) return `${name}: no parameter ${key}`;
  const content = operation.requestBody?.content ?? {};
  if (form) {
    const schema = content['multipart/form-data']?.schema;
    if (!schema) return `${name}: takes no form`;
    const { properties = {}, required = [] } = schema.$ref
      ? api.components.schemas[schema.$ref.split('/').at(-1)!]!
      : (schema as Schema);
    // A run takes its files as `files.<field>`.
    const wrong = form.find((key) => !(key in properties) && !key.startsWith('files.'));
    if (wrong) return `${name}: no form field ${wrong}`;
    const missing = required.find((key) => !form.includes(key));
    if (missing) return `${name}: needs the form field ${missing}`;
  }
  if (json === undefined) return null;
  if (!content['application/json']) return `${name}: takes no JSON body`;
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    return `${name}: the body is not JSON`;
  }
  const at = `/paths/${route.path.replaceAll('/', '~1')}/${verb}/requestBody/content/application~1json/schema`;
  const validate = ajv.compile({ $ref: `api#${encodeURI(at)}` });
  if (validate(body)) return null;
  const { instancePath, message, params } = validate.errors![0]!;
  return `${name}: ${`${instancePath} ${message} ${JSON.stringify(params)}`.trim()}`;
}

/**
 * A page may call other servers, such as a model server. So an example for the EigenPal API needs `eigenpal` or
 * a variable in its address, else it is not checked.
 */
const isOurs = (command: string) => {
  const host = /https?:\/\/([^/\s"']+)/.exec(command)?.[1];
  return !host || host.includes('eigenpal') || host.includes('$') || host.includes('<');
};

/** One command as a request; null when it calls something else. */
function requestOf(shown: string): Request | null {
  // `--json` is a switch without a value here, and the body for curl.
  const command = shown.startsWith('eigenpal') ? shown.replace(/\s--json\b/g, '') : shown;
  const url = /(?:\/api)?\/v1\/[^\s"']*/.exec(command)?.[0];
  if (!url || !isOurs(command)) return null;
  const method = /\s(?:-X|--request)[ =]?['"]?([A-Z]+)|eigenpal api ([A-Z]+)/.exec(command);
  const form = [...command.matchAll(/\s(?:-F|--form)[ =]['"]?([\w.]+)=/g)].map(
    (match) => match[1]!
  );
  const [, flag, single, double, bare] =
    /\s(-d|--data(?:-raw|-binary)?|--json)[ =]?(?:'([^']*)'|"((?:\\.|[^"\\])*)"|(\S+))/.exec(
      command
    ) ?? [];
  const query = [...command.matchAll(/\s--query[ =]['"]?([^\s'"]+)/g)].map((match) => match[1]!);
  // With -G the data is the query.
  const isQuery = /\s(?:-G|--get)\b/.test(command);
  const json = single ?? double?.replace(/\\(.)/g, '$1') ?? bare;
  if (isQuery && json) query.push(json);
  return {
    method: method?.[1] ?? method?.[2] ?? ((flag && !isQuery) || form.length > 0 ? 'POST' : 'GET'),
    url: query.length > 0 ? `${url}${url.includes('?') ? '&' : '?'}${query.join('&')}` : url,
    // The content of a file is not on the page.
    ...(json !== undefined && !isQuery && !json.startsWith('@') ? { json } : {}),
    ...(form.length > 0 ? { form } : {}),
  };
}

/**
 * The requests of a page: commands, `client.api('METHOD', '/v1/...')`, and `METHOD /v1/...` or a path alone
 * in the text. Whether a body or a parameter is missing is not checked: the text often names only the route.
 */
function requestsOf(text: string): Request[] {
  const out: Request[] = [];
  const joined = text.replace(/\\\n\s*/g, ' ');
  for (const [command] of joined.matchAll(
    /(?:\bcurl|\beigenpal api)\s(?:'[^']*'|"(?:\\.|[^"\\])*"|[^'"\n`])*/g
  )) {
    const request = requestOf(command);
    if (request) out.push(request);
  }
  for (const pattern of [
    /\b(GET|POST|PUT|PATCH|DELETE) ((?:\/api)?\/v1\/[^\s`"')|\\]*)/g,
    /\bapi\(\s*['"]([A-Z]+)['"],\s*[`'"]((?:\/api)?\/v1\/[^\s`"')]*)/g,
  ])
    for (const [, method, url] of text.matchAll(pattern))
      out.push({ method: method!, url: url!.replace(/[.,;:]+$/, '') });
  for (const [, url] of text.matchAll(/`((?:\/api)?\/v1\/[^`\s]+)`/g))
    out.push({ method: null, url: url! });
  return out;
}

/** The JSON, YAML and JavaScript blocks of a page that do not parse. */
function unreadable(text: string): string[] {
  return [...text.matchAll(/^([ \t]*)```(json|ya?ml|js)\b[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].flatMap(
    ([block, indent, language, body]) => {
      const source = body!.replaceAll(new RegExp(`^${indent}`, 'gm'), '');
      try {
        if (language === 'json') JSON.parse(source);
        else if (language === 'js') new Bun.Transpiler({ loader: 'js' }).scanImports(source);
        else for (const { errors } of parseAllDocuments(source)) if (errors[0]) throw errors[0];
        return [];
      } catch (error) {
        const line = text.slice(0, text.indexOf(block)).split('\n').length;
        return [`line ${line}: ${language} does not parse: ${String(error).split('\n')[0]}`];
      }
    }
  );
}

const problemsOf = (text: string): string[] => [
  ...new Set([...unreadable(text), ...requestsOf(text).flatMap((one) => problemOf(one) ?? [])]),
];

test('every request and data block of the docs fits the API', () => {
  const found = Object.fromEntries(
    PAGES.map((page) => [page, problemsOf(readFileSync(join(ROOT, page), 'utf8'))] as const).filter(
      ([, problems]) => problems.length > 0
    )
  );
  // Both ways: an entry of BEFORE that is no longer shown has to go.
  expect(found).toEqual(BEFORE);
});

test('a removed route, a wrong field and a broken block are reported', () => {
  const block = (language: string, body: string) => `\`\`\`${language}\n${body}\n\`\`\`\n`;
  expect(problemsOf('Ask `GET /v1/nothing`.')).toEqual(['GET /v1/nothing: no such path']);
  expect(problemsOf('Send `PATCH /v1/runs`.')).toEqual(['PATCH /v1/runs: no such method']);
  expect(problemsOf('curl "https://eigenpal.example.com/v1/runs?colour=red"')).toEqual([
    'GET /v1/runs: no parameter colour',
  ]);
  const run = (data: string) =>
    block('bash', `curl https://eigenpal.example.com/v1/runs \\\n  -d '${data}'`);
  expect(problemsOf(run('{"project":"a","automation":"b","input":{"n":1}}'))).toEqual([]);
  expect(problemsOf(run('{"automation":"b","input":{...}}'))).toEqual([
    'POST /v1/runs: the body is not JSON',
  ]);
  expect(problemsOf(run('{"automation":"b","target":"c"}'))).toHaveLength(1);
  expect(problemsOf("curl https://eigenpal.example.com/v1/files -F 'files=@a.pdf'")).toEqual([
    'POST /v1/files: no form field files',
  ]);
  const send = (rest: string) =>
    problemsOf(block('bash', `curl https://eigenpal.example.com/v1/runs ${rest}`));
  for (const data of ['-d "{\\"nope\\":1}"', `--data-raw '{"nope":1}'`, `--json '{"nope":1}'`])
    expect(send(data), data).toHaveLength(1);
  const own = 'eigenpal api GET /v1/runs';
  expect(problemsOf(block('bash', `${own} --query colour=red --paginate`))).toHaveLength(1);
  expect(problemsOf(block('bash', `${own} --query state=failed --json --profile prod`))).toEqual(
    []
  );
  expect(problemsOf(`eigenpal api POST /v1/runs --json --data '{"nope":1}'`)).toHaveLength(1);
  expect(send('-d @run.json')).toEqual([]);
  expect(send("-G -d 'limit=5'")).toEqual([]);
  for (const flag of ['--request DELETE', '-XDELETE'])
    expect(send(flag)).toEqual(['DELETE /v1/runs: no such method']);
  expect(problemsOf("Use `client.api('PATCH', '/v1/runs')`.")).toHaveLength(1);
  expect(problemsOf('curl http://vllm:8000/v1/chat/completions')).toEqual([]);
  expect(problemsOf(block('json', '{ "a": 1, }'))).toHaveLength(1);
  expect(problemsOf(block('yaml', 'a: [1'))).toHaveLength(1);
  expect(problemsOf(block('js', 'const = 1;'))).toHaveLength(1);
});
