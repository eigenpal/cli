/**
 * What a draft or preview run may read. Run start and the worker both ask this, so a run the worker would
 * refuse is never queued.
 */

/** A secret a draft or preview may not read, and where it is set. */
export interface WithheldSecret {
  name: string;
  scope: 'organization' | 'project';
}

/**
 * The secrets among a run's variables that a draft or preview may not read: those not available to drafts,
 * sorted by name. Plain variables always reach drafts.
 */
export function secretsWithheldFromDrafts(
  variables: ReadonlyArray<{
    name: string;
    secret: boolean;
    availableToDrafts: boolean;
    projectId: string | null;
  }>
): WithheldSecret[] {
  return variables
    .filter((variable) => variable.secret && !variable.availableToDrafts)
    .map((variable) => ({
      name: variable.name,
      scope: variable.projectId ? ('project' as const) : ('organization' as const),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Said with a missing variable of a draft or preview run: a secret set the usual way is refused next. */
export const DRAFT_SECRET_NOTE =
  'This run is a draft or preview, and only released runs may read a secret: when you set one, add `--drafts` to let drafts and previews read it too.';

/** Said with a missing variable of a run below a deleted one ({@link withheldBelowDeletedRunMessage}). */
export const DELETED_PARENT_SECRET_NOTE =
  'This run, or a run above it, was started by a run that has been deleted, so it cannot read secrets that only released runs may read: start a new run instead of continuing this one.';

/**
 * Which secrets a run below a deleted run may not read. It may have been a released run, so this does not
 * call it a draft, or advise to open the secret to drafts.
 */
export function withheldBelowDeletedRunMessage(withheld: ReadonlyArray<WithheldSecret>): string {
  const list = withheld.map((secret) => secret.name).join(', ');
  return (
    `This run reads the secret${withheld.length === 1 ? '' : 's'} ${list}, which only released runs may read. ` +
    'This run, or a run above it, was started by a run that has been deleted, so EigenPal can no longer tell whether it belongs to a released run or to a draft or preview. ' +
    'Start a new run of the released version instead.'
  );
}

/** Which secrets are withheld, and how to let drafts read them. */
export function withheldSecretsMessage(withheld: ReadonlyArray<WithheldSecret>): string {
  const list = withheld.map((secret) => secret.name).join(', ');
  const one = withheld.length === 1;
  // Changes only the setting, in the scope the secret is set in: its value stays, and a project secret of the
  // same name does not appear in front of an organization one.
  const commands = withheld
    .map((secret) => `\`eigenpal variables set ${secret.name} --drafts --scope ${secret.scope}\``)
    .join(', ');
  return (
    `This draft or preview reads the secret${one ? '' : 's'} ${list}, which only released runs may read. ` +
    `To let drafts and previews read ${one ? 'it' : 'them'}, turn on "Available to drafts" for ${one ? 'it' : 'each one'} on the Variables page, ` +
    `or run ${commands}. ` +
    'Otherwise release the project and run the released version.'
  );
}
