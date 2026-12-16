/**
 * The global scope an agent's code is loaded in, on this machine. The server loads it in QuickJS, which has the
 * JavaScript language and nothing else: no Node.js or web API. `matchAgentSandbox` takes away from Node
 * everything QuickJS does not have, so that what loads here loads there.
 *
 * `SANDBOX_GLOBALS` is written from QuickJS itself (scripts/gen-sandbox-globals.ts); agent-parity.test.ts
 * fails when the two differ.
 */

/** A scope's globals with their own names, separated by spaces: `name` for a member, `.name` for one of its prototype. */
export type GlobalMembers = Record<string, string>;

/**
 * Lists a scope's globals. Runs in QuickJS as source text, so it uses nothing from outside it. Symbol keys are
 * left out: the language's own ones do not differ.
 */
export function describeGlobals(): GlobalMembers {
  const names = (value: unknown) =>
    value !== null && (typeof value === 'object' || typeof value === 'function')
      ? Object.getOwnPropertyNames(value)
      : [];
  const out: GlobalMembers = {};
  for (const name of Object.getOwnPropertyNames(globalThis).sort()) {
    const value = (globalThis as Record<string, unknown>)[name];
    out[name] =
      value === globalThis
        ? ''
        : [
            ...names(value).sort(),
            ...names((value as { prototype?: unknown } | undefined)?.prototype)
              .sort()
              .map((member) => `.${member}`),
          ].join(' ');
  }
  return out;
}

/**
 * Makes this process's global scope the sandbox's. Runs in the child process that loads the agents, as source
 * text, after the SDK is loaded and before any agent is. Returns the names of the globals it removed.
 */
export function matchAgentSandbox(allowed: GlobalMembers): string[] {
  const removed: string[] = [];
  const scope = globalThis as unknown as Record<string, { prototype?: object } | undefined>;
  const prune = (target: object, keep: string[]) => {
    for (const name of Object.getOwnPropertyNames(target))
      if (!keep.includes(name)) Reflect.deleteProperty(target, name);
  };
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    const members = allowed[name]?.split(' ');
    if (!members) {
      if (Reflect.deleteProperty(globalThis, name)) removed.push(name);
      continue;
    }
    const value = scope[name];
    if (!allowed[name] || !value) continue;
    // Without stackTraceLimit V8 records no stack, and an error would not name its line.
    prune(value, [...members, 'stackTraceLimit']);
    if (value.prototype)
      prune(
        value.prototype,
        members.filter((member) => member.startsWith('.')).map((member) => member.slice(1))
      );
  }
  // QuickJS has these methods without any locale data.
  const { toString } = Number.prototype;
  const { normalize, toLowerCase, toUpperCase } = String.prototype;
  Number.prototype.toLocaleString = function () {
    return toString.call(this);
  };
  String.prototype.toLocaleLowerCase = function () {
    return toLowerCase.call(this);
  };
  String.prototype.toLocaleUpperCase = function () {
    return toUpperCase.call(this);
  };
  String.prototype.localeCompare = function (other) {
    const a = Array.from(normalize.call(this));
    const b = Array.from(normalize.call(other));
    for (let i = 0; i < a.length && i < b.length; i++)
      if (a[i] !== b[i]) return a[i]!.codePointAt(0)! - b[i]!.codePointAt(0)!;
    return Math.sign(a.length - b.length);
  };
  // The server takes these away too: an agent's definition is the same whenever it is compiled.
  Reflect.deleteProperty(globalThis, 'Date');
  scope.Date = undefined;
  Reflect.set(Math, 'random', undefined);
  return removed;
}
