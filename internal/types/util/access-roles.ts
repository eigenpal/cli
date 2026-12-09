import { ACCESS_GRANT_LEVELS, type AccessGrantLevel } from '../access-levels';

/** An organization role, as `tenant_memberships.role` stores it. */
export type AccessRole = 'owner' | 'admin' | 'member' | 'reviewer' | 'viewer';

/**
 * What every member gets at the top level of an open project: until something
 * is private, members can edit everything their role allows.
 */
export const ROOT_DEFAULT_LEVEL: AccessGrantLevel = 'editor';

/**
 * Highest level a role can ever reach, regardless of grants. The
 * organization-wide permission matrix still gates individual actions; this
 * ceiling only caps the access result. Reviewers open no workflow, agent or
 * source (they decide review tasks).
 */
export function roleCeiling(role: AccessRole): AccessGrantLevel | null {
  switch (role) {
    case 'owner':
    case 'admin':
    case 'member':
      return 'manager';
    case 'viewer':
      return 'viewer';
    case 'reviewer':
      return null;
  }
}

/** Owners and admins always see everything, so they can repair access. */
export function roleBypassesRestrictions(role: AccessRole): boolean {
  return role === 'owner' || role === 'admin';
}

const rank = (level: AccessGrantLevel) => ACCESS_GRANT_LEVELS.indexOf(level);

/**
 * A member's level on a project's top level: owners and admins Manager; an
 * open project gives everyone else {@link ROOT_DEFAULT_LEVEL}, a private one
 * nothing; the project's own grants that match the member (their user, one of
 * their groups, `everyone`) add; the role's ceiling caps the result. Null:
 * the member cannot open the project. The same rule as
 * `AccessResolver.project` in `@eigenpal/auth`, for callers without the
 * access graph (the Git server).
 */
export function projectAccessLevel(input: {
  role: AccessRole;
  restricted: boolean;
  grantLevels: readonly AccessGrantLevel[];
}): AccessGrantLevel | null {
  if (roleBypassesRestrictions(input.role)) return 'manager';
  const ceiling = roleCeiling(input.role);
  if (ceiling === null) return null;
  let best: AccessGrantLevel | null = input.restricted ? null : ROOT_DEFAULT_LEVEL;
  for (const level of input.grantLevels)
    if (best === null || rank(level) > rank(best)) best = level;
  if (best === null) return null;
  return rank(best) > rank(ceiling) ? ceiling : best;
}
