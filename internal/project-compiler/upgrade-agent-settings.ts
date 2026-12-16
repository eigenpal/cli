/**
 * The settings of an agent that 1.0 let Studio hold on top of the code and 1.1 reads from `agent.ts` only: the turn
 * and time limits, the reasoning effort, the API and manual starts, and the email addresses. {@link readAgentValues}
 * says what an `agent.ts` states of them and {@link writeAgentSettings} sets the ones it is given, and nothing else:
 * no title, no description, no schema. What the values should be is not decided here.
 *
 * Text in, text out; TypeScript is read, never run. A value that is not written as a plain literal is named
 * (`unread`) or refused (`left`), never guessed.
 */
import ts from 'typescript-api';
import { unparen } from './check/reader';
import { upgradeBindings, upgradeOptionName } from './upgrade-bindings';

export interface AgentAddress {
  /** Who may write to it. Absent in 1.0 code that left the list to Studio. */
  allowlist?: string[];
  /** Absent when the code does not name it: the defaults, as `{}` is. */
  replyConfig?: { on?: string; mode?: string };
  /** Absent when the code does not name it: it is required. */
  requireSenderAuth?: boolean;
  /** Whether it takes mail: its own switch and the agent's email switch. */
  enabled: boolean;
}

export interface AgentValues {
  maxTurns?: number;
  /** Milliseconds. */
  timeout?: number;
  reasoningEffort?: string;
  api: boolean;
  manual: boolean;
  /** By the chosen part of the address, lower case: `intake`. */
  addresses: Record<string, AgentAddress>;
}

export type AgentField = keyof AgentValues;

export interface AgentSettingsEdit {
  text: string;
  changed: string[];
  left: string[];
}

const UNIT: Record<string, number> = {
  seconds: 1000,
  minutes: 60_000,
  hours: 3_600_000,
  days: 86_400_000,
};
const DOMAIN = 'agent.eigenpal.com';

const keyOf = (p: ts.ObjectLiteralElementLike): string | undefined =>
  p.name && upgradeOptionName(p.name);

/** A literal value of plain data (`minutes(10)` counts as its number); `UNREAD` for anything else. */
const UNREAD = Symbol('not a literal');
type Bindings = ReturnType<typeof upgradeBindings>;
function literal(node: ts.Expression, bindings: Bindings): unknown {
  const x = unparen(node);
  if (ts.isNumericLiteral(x)) return Number(x.text.replace(/_/g, ''));
  if (ts.isStringLiteralLike(x)) return x.text;
  if (x.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (x.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isCallExpression(x) && x.arguments.length === 1) {
    const unit = bindings.sdkName(x.expression);
    if (!unit || !Object.hasOwn(UNIT, unit)) return UNREAD;
    const n = literal(x.arguments[0]!, bindings);
    return typeof n === 'number' ? n * UNIT[unit]! : UNREAD;
  }
  if (ts.isArrayLiteralExpression(x)) {
    const items = x.elements.map((item) => literal(item, bindings));
    return items.includes(UNREAD) ? UNREAD : items;
  }
  if (ts.isObjectLiteralExpression(x)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const p of x.properties) {
      const key = keyOf(p);
      const value = ts.isPropertyAssignment(p) ? literal(p.initializer, bindings) : UNREAD;
      if (key === undefined || Object.hasOwn(out, key) || value === UNREAD) return UNREAD;
      out[key] = value;
    }
    return out;
  }
  return UNREAD;
}

/** The options of the file's `createAgent` call, when they are one object written out in place. */
function optionsOf(
  sf: ts.SourceFile,
  bindings = upgradeBindings(sf)
): ts.ObjectLiteralExpression | undefined {
  const found: Array<ts.Expression | undefined> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && bindings.sdkName(node.expression) === 'createAgent')
      found.push(node.arguments[0] && unparen(node.arguments[0]));
    ts.forEachChild(node, visit);
  };
  visit(sf);
  const [only] = found;
  return found.length === 1 && only && ts.isObjectLiteralExpression(only) ? only : undefined;
}

/** A spread, dynamic key or second declaration can override a setting after we read or change it. */
function open(object: ts.ObjectLiteralExpression): boolean {
  const keys = new Set<string>();
  for (const p of object.properties) {
    const key = keyOf(p);
    if (key === undefined || keys.has(key)) return true;
    keys.add(key);
  }
  return false;
}

/** The value of a property: undefined when the object has none, the expression when it is a plain assignment. */
function propertyOf(object: ts.ObjectLiteralExpression, key: string) {
  const node = object.properties.find((p) => keyOf(p) === key);
  return {
    node,
    value: node && ts.isPropertyAssignment(node) ? unparen(node.initializer) : undefined,
  };
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/**
 * The addresses of an email trigger as 1.0 wrote it (in code, or in a compiled manifest), by their chosen part. Null
 * when it is not one.
 */
export function addressesOf(email: unknown): AgentValues['addresses'] | null {
  if (email === undefined) return {};
  const trigger = record(email);
  if (!trigger) return null;
  const aliases = trigger.aliases ?? [];
  if (!Array.isArray(aliases)) return null;
  const out: AgentValues['addresses'] = {};
  for (const entry of aliases) {
    const alias = typeof entry === 'string' ? { address: entry } : record(entry);
    if (!alias || typeof alias.address !== 'string') return null;
    const local = alias.address.toLowerCase().split('@')[0]!.split('+')[0]!;
    const reply = record(alias.replyConfig);
    const on = reply?.on === 'always' || reply?.on === 'never' ? reply.on : undefined;
    const mode = reply?.mode === 'sender' || reply?.mode === 'all' ? reply.mode : undefined;
    out[local] = {
      ...(Array.isArray(alias.allowlist) ? { allowlist: alias.allowlist.map(String) } : {}),
      ...(reply ? { replyConfig: { ...(on ? { on } : {}), ...(mode ? { mode } : {}) } } : {}),
      ...(typeof alias.requireSenderAuth === 'boolean'
        ? { requireSenderAuth: alias.requireSenderAuth }
        : {}),
      enabled: alias.enabled !== false && trigger.enabled !== false,
    };
  }
  return out;
}

/** What an `agent.ts` states, with 1.0's defaults for what it leaves out, and the fields that could not be read. */
export function readAgentValues(
  file: string,
  text: string
): { values: AgentValues; unread: AgentField[] } {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const values: AgentValues = { api: true, manual: true, addresses: {} };
  const bindings = upgradeBindings(sf);
  const options = optionsOf(sf, bindings);
  if (!options || open(options))
    return {
      values,
      unread: ['maxTurns', 'timeout', 'reasoningEffort', 'api', 'manual', 'addresses'],
    };
  const unread: AgentField[] = [];
  const read = (object: ts.ObjectLiteralExpression, key: string): unknown => {
    const { node } = propertyOf(object, key);
    if (!node) return undefined;
    return ts.isPropertyAssignment(node) ? literal(node.initializer, bindings) : UNREAD;
  };
  for (const key of ['maxTurns', 'timeout'] as const) {
    const value = read(options, key);
    if (typeof value === 'number') values[key] = value;
    else if (value !== undefined) unread.push(key);
  }
  const effort = read(options, 'reasoningEffort');
  if (typeof effort === 'string') values.reasoningEffort = effort;
  else if (effort !== undefined) unread.push('reasoningEffort');

  const { node, value: triggers } = propertyOf(options, 'triggers');
  if (!node) return { values, unread };
  if (!triggers || !ts.isObjectLiteralExpression(triggers) || open(triggers))
    return { values, unread: [...unread, 'api', 'manual', 'addresses'] };
  for (const key of ['api', 'manual'] as const) {
    const value = read(triggers, key);
    if (typeof value === 'boolean') values[key] = value;
    else if (value !== undefined) unread.push(key);
  }
  const email = read(triggers, 'email');
  // Only the addresses matter here: another key of the trigger (its input mapping) may be any expression.
  const { value: written } = propertyOf(triggers, 'email');
  let stated = email;
  if (email === UNREAD && written && ts.isObjectLiteralExpression(written) && !open(written)) {
    const aliases = read(written, 'aliases');
    const enabled = read(written, 'enabled');
    stated = aliases === UNREAD || enabled === UNREAD ? UNREAD : { aliases, enabled };
  }
  const addresses = stated === UNREAD ? null : addressesOf(stated);
  if (addresses) values.addresses = addresses;
  else unread.push('addresses');
  return { values, unread };
}

const quote = (value: string) =>
  `'${value.replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;

function addressText(local: string, address: AgentAddress): string {
  const reply = address.replyConfig
    ? Object.entries(address.replyConfig).map(([key, value]) => `${key}: ${quote(value)}`)
    : [];
  return `{ ${[
    `address: ${quote(`${local}@${DOMAIN}`)}`,
    `allowlist: [${(address.allowlist ?? []).map(quote).join(', ')}]`,
    ...(reply.length ? [`replyConfig: { ${reply.join(', ')} }`] : []),
    ...(address.requireSenderAuth === false ? ['requireSenderAuth: false'] : []),
    ...(address.enabled ? [] : ['enabled: false']),
  ].join(', ')} }`;
}

/**
 * Sets the given settings in the options of `createAgent`. A key that is absent is left as the code has it;
 * `addresses` is the whole list the agent has afterwards. Either everything is set or nothing is: `left` names what
 * is not written in a way that can be edited.
 */
export function writeAgentSettings(
  file: string,
  text: string,
  settings: Partial<AgentValues>
): AgentSettingsEdit {
  const keys = (Object.keys(settings) as AgentField[]).filter((key) => settings[key] !== undefined);
  if (!keys.length) return { text, changed: [], left: [] };
  const refuse = (what: string) => ({
    text,
    changed: [],
    left: [`${file}: ${what} not written out, so what Studio held could not be set`],
  });
  let out = text;
  const changed: string[] = [];
  // One setting at a time, each on a fresh parse: an earlier edit moves what a later one points at.
  for (const key of keys) {
    const sf = ts.createSourceFile(file, out, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const options = optionsOf(sf);
    if (!options || open(options)) return refuse('the options of createAgent are');
    const splice = (start: number, end: number, by: string) => {
      out = out.slice(0, start) + by + out.slice(end);
    };
    /** Puts `name: value` first in `object`, on its own line when the others are. */
    const insert = (object: ts.ObjectLiteralExpression, name: string, value: string) => {
      const first = object.properties[0];
      const at = object.getStart(sf) + 1;
      const space = first ? out.slice(at, first.getStart(sf)) : '';
      splice(at, at, `${/^\s+$/.test(space) ? space : ' '}${name}: ${value},${first ? '' : ' '}`);
    };
    const set = (object: ts.ObjectLiteralExpression, name: string, value: string) => {
      const { node } = propertyOf(object, name);
      if (!node) insert(object, name, value);
      else if (ts.isPropertyAssignment(node))
        splice(node.initializer.getStart(sf), node.initializer.end, value);
      else return false;
      return true;
    };
    if (key === 'maxTurns' || key === 'timeout' || key === 'reasoningEffort') {
      const value = settings[key]!;
      if (!set(options, key, typeof value === 'string' ? quote(value) : String(value)))
        return refuse(`${key} is`);
    } else {
      const addresses = key === 'addresses' ? settings.addresses! : undefined;
      const list =
        addresses &&
        Object.entries(addresses).map(([local, address]) => addressText(local, address));
      const email = list ? `{ aliases: [${list.join(', ')}] }` : undefined;
      const { node, value: triggers } = propertyOf(options, 'triggers');
      if (!node) {
        if (list && !list.length) continue;
        insert(
          options,
          'triggers',
          `{ ${email ? `email: ${email}` : `${key}: ${settings[key]}`} }`
        );
      } else if (!triggers || !ts.isObjectLiteralExpression(triggers) || open(triggers)) {
        return refuse('triggers is');
      } else if (!list) {
        if (!set(triggers, key, String(settings[key]))) return refuse(`triggers.${key} is`);
      } else {
        const mail = propertyOf(triggers, 'email');
        if (!mail.node) {
          if (!list.length) continue;
          insert(triggers, 'email', email!);
        } else if (!mail.value || !ts.isObjectLiteralExpression(mail.value) || open(mail.value)) {
          return refuse('triggers.email is');
        } else if (!list.length) {
          const comma = /^\s*,/.exec(out.slice(mail.node.end))?.[0].length ?? 0;
          splice(mail.node.getFullStart(), mail.node.end + comma, '');
        } else {
          // The list says which addresses take mail, so a switch for all of them goes.
          const { node: off, value: on } = propertyOf(mail.value, 'enabled');
          // Unless the code says no mail at all: then no address that takes mail is written in its place.
          if (
            off &&
            on?.kind !== ts.SyntaxKind.TrueKeyword &&
            Object.values(addresses!).some((address) => address.enabled)
          )
            return {
              text,
              changed: [],
              left: [
                `${file}: triggers.email is switched off in the code, but an address of the agent takes mail in EigenPal. Say in the code which one is right`,
              ],
            };
          const aliases = propertyOf(mail.value, 'aliases');
          if (aliases.node && !ts.isPropertyAssignment(aliases.node))
            return refuse('triggers.email.aliases is');
          const edits: Array<[number, number, string]> = [];
          if (aliases.node && ts.isPropertyAssignment(aliases.node))
            edits.push([
              aliases.node.initializer.getStart(sf),
              aliases.node.initializer.end,
              `[${list.join(', ')}]`,
            ]);
          else
            edits.push([
              mail.value.getStart(sf) + 1,
              mail.value.getStart(sf) + 1,
              ` aliases: [${list.join(', ')}],`,
            ]);
          if (off) {
            const comma = /^\s*,/.exec(out.slice(off.end))?.[0].length ?? 0;
            edits.push([off.getFullStart(), off.end + comma, '']);
          }
          // From the end; at one place the removal first, so that it does not take what is inserted there.
          edits.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
          for (const [start, end, by] of edits) splice(start, end, by);
        }
      }
    }
    changed.push(
      `${file}: ${key === 'addresses' ? 'email addresses' : key} set to what Studio held`
    );
  }
  return out === text ? { text, changed: [], left: [] } : { text: out, changed, left: [] };
}
