/**
 * What to do about a failed build, by whose problem the server says it is (`failureCause` of a build). Only the
 * project's own errors are the user's to fix; an older server does not say, and then the source is checked.
 */
export function buildFailureHint(cause: string | null | undefined, fix: string): string {
  if (cause === 'eigenpal')
    return "This is a problem on EigenPal's side, not in your project: there is nothing to fix in your source. Look again in a few minutes; if it stays, show the message to the people who run this EigenPal installation.";
  if (cause === 'other')
    return 'Your source is not the cause. Look again in a few minutes; if it stays, solve the reason the message gives, or ask a project admin or the people who run this EigenPal installation.';
  return fix;
}
