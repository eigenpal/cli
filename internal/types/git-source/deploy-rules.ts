import { z } from 'zod';

/**
 * Release rules: what each organization role may make live.
 *
 * Owners and admins always may do everything (the organization role caps the
 * level, and rules only restrict). For the Member role an organization picks,
 * per action, whether people and service accounts may do it; the two rows are
 * separate so a CI service account can deploy `main` while people may only
 * preview, or the other way round. Reviewers and viewers cannot deploy at all.
 *
 * Activating an untracked commit (`anyCommit`) is not a rule: it stays with
 * owners and admins, so the column
 * is shown, locked, for completeness.
 *
 * Stored in `tenants.settings[DEPLOY_RULES_SETTINGS_KEY]`. With nothing stored
 * every rule is allowed, which is exactly what members could do before rules
 * existed.
 */
export const DEPLOY_RULES_SETTINGS_KEY = 'deployRules' as const;

/** Everything that makes a workflow or agent live, in the order the matrix shows. */
export const DEPLOY_RULE_ACTIONS = [
  'previews',
  'development',
  'trackedBranch',
  'anyCommit',
  'promote',
  'rollback',
] as const;
export type DeployRuleAction = (typeof DEPLOY_RULE_ACTIONS)[number];

/** The actions an organization can turn off for the Member role. */
export const EDITABLE_DEPLOY_RULE_ACTIONS = [
  'previews',
  'development',
  'trackedBranch',
  'promote',
  'rollback',
] as const satisfies readonly DeployRuleAction[];
export type EditableDeployRuleAction = (typeof EDITABLE_DEPLOY_RULE_ACTIONS)[number];

/** Who a rule row applies to: people with the Member role, and Member service accounts. */
export const DEPLOY_RULE_SUBJECTS = ['member', 'serviceAccount'] as const;
export type DeployRuleSubject = (typeof DEPLOY_RULE_SUBJECTS)[number];

const DeployRuleRowSchema = z.strictObject({
  previews: z.boolean(),
  development: z.boolean(),
  trackedBranch: z.boolean(),
  promote: z.boolean(),
  rollback: z.boolean(),
});
export type DeployRuleRow = z.infer<typeof DeployRuleRowSchema>;

/** The whole rule set, as the settings route takes and returns it. */
export const DeployRulesSchema = z.strictObject({
  member: DeployRuleRowSchema,
  serviceAccount: DeployRuleRowSchema,
});
export type DeployRules = z.infer<typeof DeployRulesSchema>;

const ALL_ALLOWED: DeployRuleRow = {
  previews: true,
  development: true,
  trackedBranch: true,
  promote: true,
  rollback: true,
};

/** Today's behavior: members and Member service accounts may do every editable action. */
export const DEFAULT_DEPLOY_RULES: DeployRules = {
  member: { ...ALL_ALLOWED },
  serviceAccount: { ...ALL_ALLOWED },
};

/**
 * The saved rules from a tenant's `settings` column, and the cells that were
 * present but malformed. Nothing saved (or a cell left out) reads as allowed,
 * today's behavior; a value that is there but is not a boolean reads as
 * denied, so a corrupted setting never opens more than the organization chose.
 */
export function parseDeployRules(tenantSettings: unknown): {
  rules: DeployRules;
  invalid: string[];
} {
  const raw =
    tenantSettings && typeof tenantSettings === 'object' && !Array.isArray(tenantSettings)
      ? (tenantSettings as Record<string, unknown>)[DEPLOY_RULES_SETTINGS_KEY]
      : undefined;
  const rules: DeployRules = {
    member: { ...DEFAULT_DEPLOY_RULES.member },
    serviceAccount: { ...DEFAULT_DEPLOY_RULES.serviceAccount },
  };
  const invalid: string[] = [];
  if (raw === undefined || raw === null) return { rules, invalid };
  const rawObject = typeof raw === 'object' && !Array.isArray(raw);
  for (const subject of DEPLOY_RULE_SUBJECTS) {
    const row = rawObject ? (raw as Record<string, unknown>)[subject] : null;
    if (rawObject && row === undefined) continue;
    const rowObject = row !== null && typeof row === 'object' && !Array.isArray(row);
    for (const action of EDITABLE_DEPLOY_RULE_ACTIONS) {
      const value = rowObject ? (row as Record<string, unknown>)[action] : null;
      if (rowObject && value === undefined) continue;
      if (typeof value === 'boolean') rules[subject][action] = value;
      else {
        rules[subject][action] = false;
        invalid.push(`${subject}.${action}`);
      }
    }
  }
  return { rules, invalid };
}

/** {@link parseDeployRules} without the list of malformed cells. */
export function readDeployRules(tenantSettings: unknown): DeployRules {
  return parseDeployRules(tenantSettings).rules;
}

/** `member.trackedBranch`-style names of the cells that differ, for the audit event. */
export function changedDeployRuleFields(before: DeployRules, after: DeployRules): string[] {
  const changed: string[] = [];
  for (const subject of DEPLOY_RULE_SUBJECTS)
    for (const action of EDITABLE_DEPLOY_RULE_ACTIONS)
      if (before[subject][action] !== after[subject][action]) changed.push(`${subject}.${action}`);
  return changed;
}

/** One line per action, shared by Studio, the CLI and the docs. */
export const DEPLOY_RULE_COPY: Record<DeployRuleAction, { label: string; description: string }> = {
  previews: {
    label: 'Previews',
    description: 'Upload previews of their own (eigenpal dev). Nothing live changes.',
  },
  development: {
    label: 'Edit in Studio and the API',
    description:
      'Save, activate and restore workflow versions, and change how agents run (models, triggers, templates, email), directly without a repository deploy.',
  },
  trackedBranch: {
    label: 'Deploy main',
    description:
      'Make a commit on main (its head or an older one) or a tag live, builds of them, and releases.',
  },
  anyCommit: {
    label: 'Deploy any commit',
    description: 'Deploy a commit that is not on main or tagged. Owners and admins only.',
  },
  promote: {
    label: 'Promote',
    description: 'Request a release of a workflow to a later environment.',
  },
  rollback: {
    label: 'Roll back',
    description: 'Switch a workflow back to an earlier build.',
  },
};

export const DEPLOY_RULE_SUBJECT_COPY: Record<DeployRuleSubject, string> = {
  member: 'members',
  serviceAccount: 'service accounts with the Member role',
};

/** What the caller may make live here, as `GET /v1/source/repository` reports it. */
export const DeployRightsSchema = z
  .object({
    previews: z.boolean(),
    development: z.boolean(),
    trackedBranch: z.boolean(),
    anyCommit: z.boolean(),
    promote: z.boolean(),
    rollback: z.boolean(),
    restricted: z
      .boolean()
      .describe(
        "True when the organization's release rules take away something the caller's role allows."
      ),
  })
  .meta({ id: 'DeployRights' });
export type DeployRights = z.infer<typeof DeployRightsSchema>;

/** A dry run's answer when the real deploy would be refused by a deploy rule. */
export const DeployRefusalSchema = z.object({
  rule: z.enum(DEPLOY_RULE_ACTIONS),
  message: z.string(),
});
export type DeployRefusal = z.infer<typeof DeployRefusalSchema>;
