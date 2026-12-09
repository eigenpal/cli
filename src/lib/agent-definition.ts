import { captureAgentSource, withAgentFolderId } from '@eigenpal/project-compiler';
import {
  automationOfEntry,
  CompiledAgentSnapshotSchema,
  type CapturedSourceFile,
  type CompiledAgentSnapshot,
} from '@eigenpal/types';
import { ApiClient } from './client';
import type { CliConfig } from './config';

export { captureAgentSource };

/** One captured definition (an agent, or a shared resource wrapped as one), compiled on the server. */
export async function compileOnServer(
  source: { entry: string; files: Record<string, CapturedSourceFile> },
  config: CliConfig
): Promise<CompiledAgentSnapshot> {
  return CompiledAgentSnapshotSchema.parse(
    await new ApiClient(config).post('/v1/source/agent-definition', source)
  );
}

/** Agents compile on the server: `config` is the sign-in the kernel resolved for this command. */
export async function compileLocalAgent(
  root: string,
  config: CliConfig
): Promise<CompiledAgentSnapshot> {
  const source = captureAgentSource(root);
  const snapshot = await compileOnServer(source, config);
  // The folder names the agent, in any layout (`greeter/` or legacy `agents/greeter/`),
  // checked by the same rule the server build applies.
  const automation = automationOfEntry(source.entry);
  if (automation?.kind !== 'agent') return snapshot;
  return withAgentFolderId(snapshot, automation.name);
}
