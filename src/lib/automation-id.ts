import { isAutomationIdRef } from '@eigenpal/types';

/**
 * An id the server minted for an automation (`wf_...`, `agent_...`, or `awf_...` for an agent made before 1.1; a
 * rule set's `wfrc_...`), never a name a command takes. Told by the exact form, like the server and the SDK do
 * (`isAutomationIdRef`): a folder may be called `agent_triage` or `wf_notes`.
 */
export function isAutomationId(value: string): boolean {
  return isAutomationIdRef(value) || /^wfrc_[A-Za-z0-9_-]{21}$/.test(value);
}
