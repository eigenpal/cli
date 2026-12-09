/**
 * Integrity rules for the compiled code of TypeScript workflows.
 *
 * A definition carries each compiled bundle once, in `bundles`, keyed by its
 * SHA-256; every `transform.custom` step names its bundle by `bundleSha256`.
 * These rules run wherever a definition is accepted (drafts, saved versions,
 * imports, repository builds) so a mismatch fails at deploy time with a
 * clear message instead of when a run reaches the step.
 *
 * The hash function is injected so this module stays usable in the browser.
 */

export interface CodeBundleIssue {
  path: (string | number)[];
  message: string;
  code: 'embedded_bundle' | 'missing_bundle' | 'bundle_hash_mismatch' | 'unused_bundle';
}

const NESTED_STEP_KEYS = ['then', 'else', 'steps', 'default'] as const;

/** Every `transform.custom` step with its path, including steps nested in control flow. */
export function collectCustomSteps(
  steps: unknown,
  path: (string | number)[] = ['steps']
): Array<{ path: (string | number)[]; with: Record<string, unknown> }> {
  if (!Array.isArray(steps)) return [];
  const found: Array<{ path: (string | number)[]; with: Record<string, unknown> }> = [];
  steps.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const step = raw as Record<string, unknown>;
    const stepPath = [...path, index];
    if (step.type === 'transform.custom') {
      const config = step.with && typeof step.with === 'object' ? step.with : {};
      found.push({ path: stepPath, with: config as Record<string, unknown> });
    }
    for (const key of NESTED_STEP_KEYS)
      found.push(...collectCustomSteps(step[key], [...stepPath, key]));
    for (const key of ['cases', 'branches'] as const) {
      const groups = step[key];
      if (!Array.isArray(groups)) continue;
      groups.forEach((group, groupIndex) => {
        if (group && typeof group === 'object')
          found.push(
            ...collectCustomSteps((group as { steps?: unknown }).steps, [
              ...stepPath,
              key,
              groupIndex,
              'steps',
            ])
          );
      });
    }
  });
  return found;
}

/** Problems with a definition's code bundles, or [] when every code step can load its bundle. */
export function findCodeBundleIssues(
  definition: { steps?: unknown; bundles?: unknown; bundleRefs?: unknown },
  sha256: (text: string) => string
): CodeBundleIssue[] {
  const issues: CodeBundleIssue[] = [];
  const bundles =
    definition.bundles && typeof definition.bundles === 'object'
      ? (definition.bundles as Record<string, unknown>)
      : {};
  // Bundles already stored by hash: the store verified their content on the
  // way in and the worker verifies it again on fetch.
  const stored =
    definition.bundleRefs && typeof definition.bundleRefs === 'object'
      ? (definition.bundleRefs as Record<string, unknown>)
      : {};
  const available = (hash: string) => hash in bundles || hash in stored;

  for (const [hash, code] of Object.entries(bundles)) {
    if (typeof code !== 'string' || sha256(code) !== hash) {
      issues.push({
        path: ['bundles', hash],
        message:
          'This bundle does not match its SHA-256. Push the project again (the server rebuilds it) instead of editing compiled output.',
        code: 'bundle_hash_mismatch',
      });
    }
  }

  const referenced = new Set<string>();
  // An SDK 1.0.0 workflow runs one project bundle, named by `bundle`.
  const sdkBundle =
    (definition as { engine?: unknown; bundle?: unknown }).engine === 'sdk'
      ? (definition as { bundle?: unknown }).bundle
      : undefined;
  if (typeof sdkBundle === 'string') {
    referenced.add(sdkBundle);
    if (!available(sdkBundle))
      issues.push({
        path: ['bundle'],
        message: `No bundle with SHA-256 ${sdkBundle.slice(0, 12)}... is included in this workflow. Push the project again: the server rebuilds it.`,
        code: 'missing_bundle',
      });
  }
  for (const step of collectCustomSteps(definition.steps)) {
    if (step.with.bundle !== undefined) {
      issues.push({
        path: [...step.path, 'with', 'bundle'],
        message:
          'Code steps cannot embed their bundle. Keep compiled code in the workflow `bundles` map and reference it with `bundleSha256`; the server build does this for you.',
        code: 'embedded_bundle',
      });
    }
    const hash = step.with.bundleSha256;
    if (typeof hash !== 'string') continue; // the step config schema reports this
    referenced.add(hash);
    if (!available(hash)) {
      issues.push({
        path: [...step.path, 'with', 'bundleSha256'],
        message: `No bundle with SHA-256 ${hash.slice(0, 12)}... is included in this workflow. Push the project again: the server rebuilds it.`,
        code: 'missing_bundle',
      });
    }
  }

  for (const hash of new Set([...Object.keys(bundles), ...Object.keys(stored)])) {
    if (!referenced.has(hash)) {
      issues.push({
        path: [hash in bundles ? 'bundles' : 'bundleRefs', hash],
        message: 'No code step uses this bundle. Push the project again: the server rebuilds it.',
        code: 'unused_bundle',
      });
    }
  }
  return issues;
}
