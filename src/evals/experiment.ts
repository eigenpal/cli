/**
 * The automation and version of a pinned target such as
 * `workflows.wf_abc@3` or `agents.reviewer@<commit>`.
 */
export function pinnedTarget(target: string): { automationId: string; sourceRef: string } {
  const at = target.indexOf('@');
  if (at <= 0 || at === target.length - 1) throw new Error('Eval runs must be pinned to a version');
  return {
    automationId: target.slice(0, at).replace(/^workflows\.(wf_)/, '$1'),
    sourceRef: target.slice(at + 1),
  };
}
