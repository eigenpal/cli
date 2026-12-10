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
