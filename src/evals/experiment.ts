/**
 * The automation and version of a pinned target such as
 * `wf_abc@0.0.1733000000000` or `agent_abc@<commit>`.
 */
export function pinnedTarget(target: string): { automationId: string; sourceRef: string } {
  const at = target.indexOf('@');
  if (at <= 0 || at === target.length - 1) throw new Error('Eval runs must be pinned to a version');
  return {
    automationId: target.slice(0, at),
    sourceRef: target.slice(at + 1),
  };
}
