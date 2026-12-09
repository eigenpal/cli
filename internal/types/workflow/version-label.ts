/** How workflow versions read: releases and the dev drafts the CLI uploads. */

/**
 * A dev draft workflow version (`0.0.<ms>`), uploaded by `eigenpal run` or
 * `eigenpal dev` from local source. Never a release.
 */
export function isDevDraftVersion(version: string | null | undefined): boolean {
  return typeof version === 'string' && /^0\.0\.\d{10,}$/.test(version);
}

const RELEASE_NUMBER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** A release number, or null: a draft label, a branch name or an old label is none. */
export function releaseNumber(label: string | null | undefined): string | null {
  return label && RELEASE_NUMBER.test(label) && !isDevDraftVersion(label) ? label : null;
}

/**
 * A workflow version as people read it: `v1.4.0`, or for a dev draft (whose
 * patch number is its upload time in milliseconds) `draft of 2026-11-20 14:03 UTC`.
 * UTC, so a page rendered on the server and in the browser shows the same text.
 */
export function workflowVersionLabel(version: string): string {
  if (!isDevDraftVersion(version)) return `v${version}`;
  const at = new Date(Number(version.slice('0.0.'.length)));
  return `draft of ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
